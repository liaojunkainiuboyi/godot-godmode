extends RefCounted
# Godot cannot use a concave mesh as a convex shape query. Build a native
# triangle BVH per collider and test the finite edges in both directions.
const Geo = preload("geometry.gd")
const Http = preload("http_bridge.gd")
var tested_edges := 0
var capped := false
var budget := 0
var fallback_checks := 0
var fast := ClassDB.class_has_method("TriangleMesh","intersect_segment") and ClassDB.class_has_method("TriangleMesh","create_from_faces")

func fallback_hit(p: Vector3,q: Vector3,faces: PackedVector3Array) -> Dictionary:
	for i in range(0,faces.size(),3):
		fallback_checks += 1
		if fallback_checks>1000000:
			capped = true
			return {}
		var point = Geometry3D.segment_intersects_triangle(p,q,faces[i],faces[i+1],faces[i+2])
		if point != null:
			return {"position":point,"face_index":int(i/3.0)}
	return {}


func build(shape: CollisionShape3D) -> Dictionary:
	var faces: PackedVector3Array = shape.global_transform * shape.shape.get_faces()
	if faces.size()<3:
		return {}
	var bounds := AABB(faces[0],Vector3.ZERO)
	for point in faces:
		bounds = bounds.expand(point)
	return {"shape":shape,"body":shape.get_parent(),"faces":faces,"bounds":bounds,"path":str(shape.get_path())}

func crosses(a: Dictionary,b: Dictionary) -> Dictionary:
	if fast and not b.has("tree"):
		var tree := TriangleMesh.new()
		if not tree.create_from_faces(b.faces):
			return {}
		b["tree"] = tree
	var padded: AABB = b.bounds.grow(0.0002)
	var faces: PackedVector3Array = a.faces
	var target = b.get("tree")
	for index in range(0,faces.size(),3):
		for offset in 3:
			tested_edges += 1
			if tested_edges>budget:
				capped = true
				return {}
			var p := faces[index+offset]
			var q := faces[index+(offset+1)%3]
			if p.is_equal_approx(q) or (not padded.has_point(p) and not padded.has_point(q) and padded.intersects_segment(p,q)==null):
				continue
			var hit: Dictionary = target.intersect_segment(p,q) if fast else fallback_hit(p,q,b.faces)
			if fallback_checks>1000000:
				return {}
			if hit:
				var point: Vector3 = hit.position
				if point.distance_to(p)>0.0001 and point.distance_to(q)>0.0001:
					return {"point":Geo.xyz(point),"edge_triangle":int(index/3.0),"target_triangle":hit.get("face_index",-1)}
	return {}

func run(w,rows: Array,remaining: int,depth: float) -> Dictionary:
	var entries := []
	var selected := 0
	var triangles := 0
	var missing := 0
	budget = clampi(int(w.options.get("edge_budget",3000000)),100,6000000)
	var triangle_limit := clampi(int(w.options.get("triangle_budget",1500000)),100,2000000)
	for c in w.source.get_tree().current_scene.find_children("*","CollisionShape3D",true,false):
		if c.disabled or not c.shape is ConcavePolygonShape3D or not c.get_parent() is CollisionObject3D:
			continue
		var body: Node = c.get_parent()
		if body.get_rid() in w.exclude or not (body.collision_layer & w.mask) or (body is Area3D and not w.options.get("areas",false)):
			continue
		var focus: bool = (c==w.source or w.source.is_ancestor_of(c)) and w.matches(c)
		if focus and selected>=remaining:
			capped = true
			continue
		var entry := build(c)
		if not entry:
			missing += 1
			continue
		triangles += int(entry.faces.size()/3.0)
		if triangles>triangle_limit:
			capped = true
			break
		entry["focus"] = focus
		if focus:
			selected += 1
		entries.append(entry)
		if entries.size()%100==0:
			await w.host.get_tree().physics_frame
			if Http.aborted(w.ticket):
				return Http.abort_result(w.ticket)
	entries.sort_custom(func(a,b):return a.bounds.position.x<b.bounds.position.x)
	var start := rows.size()
	var candidates := 0
	var last_yield := 0
	for i in entries.size():
		var a: Dictionary = entries[i]
		if fallback_checks>1000000 or (capped and tested_edges>budget) or rows.size()>=w.limit:
			capped = true
			break
		for j in range(i+1,entries.size()):
			var b: Dictionary = entries[j]
			if b.bounds.position.x>=a.bounds.end.x:
				break
			if (not a.focus and not b.focus) or a.body==b.body or not a.bounds.intersects(b.bounds) or not is_instance_valid(a.body) or not is_instance_valid(b.body):
				continue
			var masks: bool = bool(a.body.collision_mask & b.body.collision_layer) or bool(b.body.collision_mask & a.body.collision_layer)
			if w.options.get("respect_mask",false) and not masks:
				continue
			var box: AABB = a.bounds.intersection(b.bounds)
			var estimate := box.size[box.size.min_axis_index()]
			if estimate<depth:
				continue
			candidates += 1
			var hit := crosses(a,b)
			var reversed := not hit
			if reversed and not capped:
				hit = crosses(b,a)
			if hit:
				rows.append({"a":a.path,"b":b.path,"bodies":[str(a.body.get_path()),str(b.body.get_path())],"a_type":"ConcavePolygonShape3D","b_type":"ConcavePolygonShape3D",
					"mask_pair":masks,"aabb_overlap_min":estimate,"method":"triangle_segment","hit":hit,"reversed":reversed})
			if fallback_checks>1000000 or rows.size()>=w.limit or tested_edges>=budget:
				capped = true
				break
			if tested_edges-last_yield>=16000:
				last_yield = tested_edges
				await w.host.get_tree().physics_frame
				if Http.aborted(w.ticket):
					return Http.abort_result(w.ticket)
	return {"tested":selected,"world_meshes":entries.size(),"accelerated":fast,"fallback_checks":fallback_checks,"tested_edges":tested_edges,"triangles":triangles,"candidates":candidates,
		"pairs":rows.size()-start,"truncated":capped,"empty":missing,"method":"two-way mesh edge/triangle intersections; excludes containment and coplanar contact"}
