extends RefCounted
const Geo = preload("geometry.gd")
const Http = preload("http_bridge.gd")
var host: Node
var options: Dictionary
var ticket: Dictionary
var space: PhysicsDirectSpaceState3D
var source: Node
var mask := 4294967295
var exclude: Array[RID] = []
var radius := 0.28
var height := 1.75
var foot := 0.025
var capsule := CapsuleShape3D.new()
var params := PhysicsShapeQueryParameters3D.new()
var limit := 100
var query := ""

func error(s: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":s}

func run(h: Node,op: String,o: Dictionary,request: Dictionary) -> Dictionary:
	host = h
	ticket = request
	options = o
	mask = int(o.get("mask",mask))
	radius = float(o.get("radius",radius))
	height = maxf(float(o.get("height",height)),radius*2.0)
	foot = float(o.get("margin",foot))
	limit = int(o.get("limit",100))
	query = str(o.get("query","")).to_lower()
	await host.get_tree().physics_frame
	if Http.aborted(ticket):
		return Http.abort_result(ticket)
	source = host.state._node(o.get("path","."))
	if not source:
		return error("Node not found")
	var world: World3D = source.get_world_3d() if source is Node3D else source.get_viewport().find_world_3d()
	space = world.direct_space_state
	for key in o.get("exclude",[]):
		var omitted: Node = host.state._node(key)
		if not omitted:
			return error("No such exclusion: "+str(key))
		collect_rids(omitted,exclude)
	capsule.height = height
	capsule.radius = radius
	params.shape = capsule
	params.exclude = exclude
	params.collision_mask = mask
	match op:
		"asset":
			return asset()
		"pose":
			return pose()
		"survey":
			return survey()
		"viewpoints":
			return viewpoints()
		"inspect":
			return inspect()
		"overlap":
			return await overlaps()
		"support":
			return support()
		"map","navigation":
			return routes(world.navigation_map,op)
		"scan":
			return await preload("world_grid.gd").new().scan(self)
		"materials":
			return materials()
	return error("Unknown world operation")

func collect_rids(node: Node,out: Array[RID]) -> void:
	if node is CollisionObject3D:
		out.append(node.get_rid())
	for child in node.find_children("*","CollisionObject3D",true,false):
		out.append(child.get_rid())

func all_nodes(kind := "") -> Array:
	var result := []
	if not kind or source.is_class(kind):
		result.append(source)
	result.append_array(source.find_children("*",kind,true,false))
	return result

func matches(n: Node) -> bool:
	return not query or query in str(n.get_path()).to_lower() or query in n.get_class().to_lower()

func ray(a: Vector3,b: Vector3,omit: Array[RID],hit_inside := false) -> Dictionary:
	var test := PhysicsRayQueryParameters3D.create(a,b,mask,omit)
	test.hit_from_inside = hit_inside
	return space.intersect_ray(test)

func hit_name(hit: Dictionary) -> String:
	return str(hit.collider.get_path()) if hit and hit.collider is Node else ""

func probe(pos: Vector3) -> Dictionary:
	params.motion = Vector3.ZERO
	params.transform = Transform3D(Basis.IDENTITY,pos+Vector3.UP*(height*0.5+foot))
	var contacts := space.intersect_shape(params,1)
	return contacts[0] if contacts else {}

func sweep(a: Vector3,b: Vector3) -> float:
	params.transform = Transform3D(Basis.IDENTITY,a+Vector3.UP*(height*0.5+foot))
	params.motion = b-a
	var safe := space.cast_motion(params)
	return safe[0] if safe.size() else 0.0

# Report the direction of projected triangles, without assuming which ones
# reach the framebuffer. In viewport coordinates +Y points down.
func _sample_winding(n: MeshInstance3D, camera: Camera3D, surface: int, counters: Dictionary) -> Dictionary:
	var mesh := n.mesh
	if not mesh is ArrayMesh or mesh.surface_get_primitive_type(surface) != Mesh.PRIMITIVE_TRIANGLES or counters.left < 1:
		return {}
	var arrays := mesh.surface_get_arrays(surface)
	if arrays.is_empty() or not arrays[Mesh.ARRAY_VERTEX] is PackedVector3Array:
		return {}
	var points: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
	var indices = arrays[Mesh.ARRAY_INDEX]
	var size: int = indices.size() if indices != null else points.size()
	var faces := int(size / 3.0)
	var take := mini(64,mini(faces,counters.left))
	var clockwise := 0
	var counterclockwise := 0
	for k in take:
		var first := 3*floori((k+0.5)*faces/float(take))
		var projected: Array[Vector2] = []
		for j in 3:
			var idx: int = indices[first+j] if indices != null else first+j
			if idx < 0 or idx >= points.size():
				break
			var pos := n.global_transform*points[idx]
			if camera.is_position_behind(pos):
				break
			var pixel := camera.unproject_position(pos)
			if not pixel.is_finite():
				break
			projected.append(pixel)
		if projected.size() == 3:
			var side := (projected[1]-projected[0]).cross(projected[2]-projected[0])
			if side > 0.0001:
				clockwise += 1
			elif side < -0.0001:
				counterclockwise += 1
	counters.left -= take
	return {"sampled":take,"triangles":faces,"clockwise":clockwise,"counterclockwise":counterclockwise,
		"not_classified":take-clockwise-counterclockwise}

func _camera_check(mesh_node: MeshInstance3D, budget: Dictionary) -> Dictionary:
	var plane_names := ["near","far","left","top","right","bottom"]
	var view: Viewport = mesh_node.get_viewport()
	var camera: Camera3D = view.get_camera_3d()
	var reasons: Array = []
	var hints: Array = []
	var row := {"path":str(mesh_node.get_path()),"reasons":reasons,"hints":hints,
		"layers":mesh_node.layers,"visible_in_tree":mesh_node.is_visible_in_tree(),"materials":[]}
	if not mesh_node.is_visible_in_tree():
		reasons.append("hidden_in_tree")
		var cursor: Node = mesh_node
		while cursor:
			if cursor is Node3D and not cursor.visible:
				row["hidden_by"] = str(cursor.get_path())
				break
			cursor = cursor.get_parent()
	row["mirrored"] = mesh_node.global_transform.basis.determinant() < 0
	if not camera:
		reasons.append("no_active_camera")
	if mesh_node.cast_shadow == GeometryInstance3D.SHADOW_CASTING_SETTING_SHADOWS_ONLY:
		reasons.append("shadows_only")
	if mesh_node.transparency >= 1.0:
		hints.append("fully_transparent_instance")
	if not mesh_node.mesh or mesh_node.mesh.get_surface_count() == 0:
		reasons.append("empty_mesh")
	else:
		row["surfaces"] = mesh_node.mesh.get_surface_count()
		for i in mini(mini(row.surfaces, 16), budget.surfaces):
			budget.surfaces -= 1
			var material: Material = mesh_node.get_active_material(i)
			var desc := {"surface":i,"type":material.get_class() if material else "default"}
			if material is BaseMaterial3D:
				var mat := material as BaseMaterial3D
				desc["cull_mode"] = ["back","front","disabled"][mat.cull_mode]
				desc["albedo_alpha"] = mat.albedo_color.a
				desc["transparency"] = int(mat.transparency)
				if mat.transparency != BaseMaterial3D.TRANSPARENCY_DISABLED and mat.albedo_color.a <= 0.0001:
					hints.append("zero_alpha_surface_"+str(i))
			elif material is ShaderMaterial:
				hints.append("check_custom_shader_"+str(i))
			if camera and budget.left>0:
				var orientation := _sample_winding(mesh_node,camera,i,budget)
				if orientation:
					desc["winding"] = orientation
			row.materials.append(desc)
		row["materials_truncated"] = row.materials.size() < row.surfaces
	if camera:
		row["camera"] = str(camera.get_path())
		row["camera_mask"] = camera.cull_mask
		row["viewport"] = [view.get_visible_rect().size.x, view.get_visible_rect().size.y]
		if (mesh_node.layers & camera.cull_mask) == 0:
			reasons.append("camera_layer_mismatch")
		if view.disable_3d:
			reasons.append("viewport_3d_disabled")
		if mesh_node.mesh:
			var box := mesh_node.custom_aabb
			row["custom_aabb"] = box != AABB()
			if not row.custom_aabb:
				box = mesh_node.get_aabb()
			var world_box: AABB = (mesh_node.global_transform * box).grow(mesh_node.extra_cull_margin)
			var middle: Vector3 = world_box.get_center()
			row["center_behind"] = camera.is_position_behind(middle)
			row["center_inside"] = camera.is_position_in_frustum(middle)
			if not row.center_behind:
				var pixel := camera.unproject_position(middle)
				if pixel.is_finite():
					row["center_px"] = [pixel.x, pixel.y]
			row["outside_planes"] = []
			var planes := camera.get_frustum()
			for i in mini(planes.size(),plane_names.size()):
				var outside := true
				for j in 8:
					if planes[i].distance_to(world_box.get_endpoint(j)) <= 0.00001:
						outside = false
						break
				if outside:
					row.outside_planes.append(plane_names[i])
			if not row.outside_planes.is_empty():
				reasons.append("bounds_outside_frustum")
			var distance := camera.get_camera_transform().origin.distance_to(middle)
			row["distance"] = distance
			var first := mesh_node.visibility_range_begin
			var last := mesh_node.visibility_range_end
			if first > 0.0 and distance < first - mesh_node.visibility_range_begin_margin:
				hints.append("below_visibility_range")
			if last > 0.0 and distance > last + mesh_node.visibility_range_end_margin:
				hints.append("beyond_visibility_range")
			if mesh_node.skeleton != NodePath("") and mesh_node.skin:
				hints.append("check_animated_bounds")
	return row

func asset() -> Dictionary:
	if not source is Node3D:
		return error("Expected a Node3D asset")
	var meshes := []
	var shapes := []
	var boxes := []
	var total := 0
	var slots := 0
	var direct := []
	var require_candidate: bool = options.get("require_camera_candidate",false)
	var inspect_camera: bool = require_candidate or options.get("camera_check",false)
	var camera_check := {"tested":0,"candidates":0,"flags":{},
		"note":"Geometry and camera filters only. Occlusion, shader output, animation and pixel coverage require a real render."}
	var skeletons:Array=[]
	var animations:Array=[]
	var budget := {"surfaces":512,"left":2048}
	for n in all_nodes():
		if Http.aborted(ticket):
			return Http.abort_result(ticket)
		if n is MeshInstance3D and n.mesh:
			var row := Geo.stats(n.mesh)
			var box: AABB = n.global_transform*n.get_aabb()
			boxes.append({"bounds":box})
			row["path"] = str(source.get_path_to(n))
			if inspect_camera:
				var info := _camera_check(n,budget)
				row["camera_check"] = info
				camera_check.tested += 1
				if info.reasons.is_empty():
					camera_check.candidates += 1
				for reason in info.reasons:
					camera_check.flags[reason] = camera_check.flags.get(reason,0)+1
			row["lod_bias"] = n.lod_bias
			row["materials"] = []
			for i in n.mesh.get_surface_count():
				var mat = n.get_active_material(i)
				if mat:
					slots += 1
					var data := {"name":mat.resource_name,"class":mat.get_class(),"path":mat.resource_path}
					if mat is BaseMaterial3D:
						data["albedo"] = mat.albedo_color.to_html()
						data["roughness"] = mat.roughness
						data["metallic"] = mat.metallic
						if mat.anisotropy_enabled:
							data["anisotropy"] = mat.anisotropy
							if mat.anisotropy_flowmap:
								var flow: Texture2D = mat.anisotropy_flowmap
								data["flow_size"] = [flow.get_width(),flow.get_height()]
					row.materials.append(data)
			total += row.triangles
			meshes.append(row)
		elif n is Skeleton3D:
			var bones:Array=[]
			for index in n.get_bone_count():bones.append(str(n.get_bone_name(index)))
			skeletons.append({"path":str(source.get_path_to(n)),"bones":bones,"count":bones.size()})
		elif n is AnimationPlayer:
			animations.append({"path":str(source.get_path_to(n)),"clips":Array(n.get_animation_list())})
		elif n is CollisionShape3D and n.shape and not n.disabled and n.get_parent() is CollisionObject3D:
			shapes.append({"path":str(source.get_path_to(n)),"class":n.shape.get_class(),"layer":n.get_parent().collision_layer})
		if n.has_method("interact"):
			direct.append(str(source.get_path_to(n)))
	var bounds := Geo.merged(boxes)
	var failures := []
	if not meshes or total == 0:
		failures.append("missing_geometry")
	if options.has("expected_size"):
		var residual := (bounds.size-Geo.v(options.expected_size)).abs()
		if residual[residual.max_axis_index()] > float(options.get("tolerance",0.002)):
			failures.append("dimensions")
	if options.get("expected_meshes",meshes.size()) != meshes.size():
		failures.append("mesh_count")
	if options.get("expected_shapes",shapes.size()) != shapes.size():
		failures.append("shape_count")
	var hits := []
	var hit_ok := false
	if options.get("probe",true) and boxes:
		for part in [Vector2(0,0),Vector2(-0.3,-0.3),Vector2(0.3,-0.3),Vector2(0.3,0.3),Vector2(-0.3,0.3)]:
			var center := bounds.get_center()+Vector3(bounds.size.x*part.x,0,bounds.size.z*part.y)
			var dy := Vector3.UP*(bounds.size.y*0.5+0.1)
			var hit := ray(center+dy,center-dy,exclude,true)
			if hit:
				var own: bool = hit.collider == source or (hit.collider is Node and source.is_ancestor_of(hit.collider))
				hit_ok = hit_ok or own
				hits.append({"collider":hit_name(hit),"asset":own,"point":Geo.xyz(hit.position)})
	if options.get("require_collision",true) and (not shapes or (options.get("probe",true) and not hit_ok)):
		failures.append("collision")
	if options.get("require_material",false) and slots == 0:
		failures.append("materials")
	if options.get("require_interaction",false) and not direct:
		failures.append("interaction")
	if require_candidate and camera_check.candidates == 0:
		failures.append("no_camera_candidate")
	var result := {"passed":not failures,"failures":failures,"path":str(source.get_path()),"bounds":Geo.pack(bounds),
		"meshes":meshes,"triangles":total,"materials":slots,"skeletons":skeletons,"animations":animations,"shapes":shapes,"rays":hits,"hit":hit_ok,"interactions":direct,
		"script":source.get_script().resource_path if source.get_script() else ""}
	if inspect_camera:
		camera_check["triangles_sampled"] = 2048-budget.left
		camera_check["surfaces_checked"] = 512-budget.surfaces
		result["camera_check"] = camera_check
	return result

func survey() -> Dictionary:
	var counts := {}
	var items := []
	var doors := []
	var actors := []
	var bounds: Array = []
	var filtered := 0
	for n in all_nodes():
		if not n is Node3D:
			continue
		var kind: String = n.get_class()
		counts[kind] = counts.get(kind,0)+1
		if not matches(n):
			continue
		filtered += 1
		var row := {"class":kind,"path":str(n.get_path()),"pos":Geo.xyz(n.global_position),"rot":Geo.xyz(n.global_rotation_degrees),"visible":n.is_visible_in_tree()}
		if n is MeshInstance3D and n.mesh:
			var aabb: AABB = n.global_transform*n.get_aabb()
			row["bounds"] = Geo.pack(aabb)
			bounds.append({"bounds":aabb})
		if n is CollisionObject3D:
			row["layer"] = n.collision_layer
			row["mask"] = n.collision_mask
		if n is CollisionShape3D:
			row["disabled"] = n.disabled
			if n.shape:
				row["shape"] = n.shape.get_class()
		if n.get_script():
			row["script"] = n.get_script().resource_path
		if n is CharacterBody3D or n is Camera3D or n is NavigationRegion3D:
			actors.append(row)
		var lower := str(n.name).to_lower()
		var actions := []
		for m in ["interact","use","open_door","get_interaction_text","get_prompt","toggle_door","toggle","get_prompt_text"]:
			if n.has_method(m):
				actions.append(m)
		if actions or "door" in lower or "门" in lower or "exit" in lower:
			row["actions"] = actions
			doors.append(row)
		if items.size() < limit:
			items.append(row)
	return {"items":items,"count":filtered,"truncated":filtered>limit,"counts":counts,"actors":actors.slice(0,limit),"doors":doors.slice(0,limit),
		"door_candidates":doors.size(),"bounds":Geo.pack(Geo.merged(bounds)) if bounds else null}

func viewpoints() -> Dictionary:
	var results := []
	var omit := exclude.duplicate()
	if source != host.get_tree().current_scene:
		collect_rids(source,omit)
	var gap := float(options.get("padding",0.18))
	for spec in options.targets:
		var pos := Geo.v(spec.pos)
		var pivot := Geo.v(spec.look_at)
		var direction := pos-pivot
		var ideal := direction.length()
		var hit := ray(pivot,pos+direction.normalized()*gap,omit,true)
		var row: Dictionary = spec.duplicate()
		if hit:
			var best := maxf(0.0,pivot.distance_to(hit.position)-gap)
			row["blocker"] = hit_name(hit)
			if best < ideal*0.68:
				var best_dir := direction.normalized()
				var best_score := best
				for da in [15,-15,30,-30,45,-45,60,-60]:
					var trial := direction.normalized().rotated(Vector3.UP,deg_to_rad(float(da)))
					var test := ray(pivot,pivot+trial*(ideal+gap),omit,true)
					var span := maxf(0.0,pivot.distance_to(test.position)-gap) if test else ideal
					var score := span-absf(da)*ideal*0.005
					if score>best_score:
						best_dir = trial
						best = span
						best_score = score
				direction = best_dir*ideal
			if best < ideal*0.42:
				row["occluded"] = true
			else:
				row.pos = Geo.xyz(pivot+direction.normalized()*best)
				row.fov = clampf(rad_to_deg(2.0*atan(tan(deg_to_rad(float(row.fov)*0.5))*ideal/best)),float(row.fov),100.0)
				row["adjusted"] = true
		results.append(row)
	return {"targets":results}

# Navigation meshes can sit well above the collision floor. Validate the
# actual capsule at ground height, including the space between corners.
var route_checks := 0
func check_corridor(nav: PackedVector3Array,row: Dictionary) -> void:
	var project_floor := bool(options.get("ground",true))
	var stride := maxf(0.04,float(options.get("stride",minf(radius,0.25))))
	var step := float(options.get("max_step",0.24))
	var drop := float(options.get("floor_drop",1.1))
	var rise := float(options.get("rise",0.18))
	var previous: Vector3 = nav[0]
	var grounded: Vector3 = previous
	var samples := 0
	row["ground_points"] = []
	row["physics_checked"] = false
	for pt in nav:
		var count := maxi(1,ceili(previous.distance_to(pt)/stride))
		for j in range(1,count+1):
			if route_checks>=24000:
				row["reason"] = "physics_check_budget"
				return
			route_checks += 1
			var pos := previous.lerp(pt,float(j)/count)
			if project_floor:
				var floor_hit := ray(pos+Vector3.UP*rise,pos-Vector3.UP*drop,exclude,true)
				if not floor_hit or floor_hit.normal.y<float(options.get("min_normal_y",0.70)):
					row["reason"] = "no_support" if not floor_hit else "steep_or_inside"
					row["blocked_at"] = Geo.xyz(pos)
					row["blocker"] = hit_name(floor_hit)
					return
				pos = floor_hit.position
				if samples and absf(pos.y-grounded.y)>step:
					row["reason"] = "step_too_high"
					row["blocked_at"] = Geo.xyz(pos)
					row["blocker"] = hit_name(floor_hit)
					return
			var collision := probe(pos)
			var a := grounded if samples else pos
			var b := pos
			if project_floor:
				a.y = maxf(a.y,b.y)
				b.y = a.y
			var safe := sweep(a,b) if a.distance_to(b)>0.0001 else 1.0
			if collision or safe<0.999:
				var point := a.lerp(b,safe)
				if not collision:
					collision = probe(point+a.direction_to(b)*0.04)
				row["reason"] = "physics_blocked"
				row["blocker"] = hit_name(collision)
				row["blocked_at"] = Geo.xyz(point)
				return
			grounded = pos
			samples += 1
		row.ground_points.append(Geo.xyz(grounded))
		previous = pt
	row["samples"] = samples
	row["physics_checked"] = true

func routes(map: RID,op: String) -> Dictionary:
	var active := map.is_valid() and NavigationServer3D.map_is_active(map)
	var iteration := NavigationServer3D.map_get_iteration_id(map) if active else 0
	var regions := []
	if active:
		for rid in NavigationServer3D.map_get_regions(map):
			var owner := instance_from_id(NavigationServer3D.region_get_owner_id(rid))
			regions.append({"path":str(owner.get_path()) if owner is Node else "","enabled":NavigationServer3D.region_get_enabled(rid),
				"layers":NavigationServer3D.region_get_navigation_layers(rid),"connections":NavigationServer3D.region_get_connections_count(rid)})
	var data := {"active":active,"iteration":iteration,"regions":regions,"links":NavigationServer3D.map_get_links(map).size() if active else 0,"routes":[]}
	var a := Geo.v(options.get("from",options.get("origin",[0,0,0])))
	var goals: Array = [{"pos":options.to}] if op == "navigation" else options.get("goals",[])
	var snap := float(options.get("snap",0.6))
	var tolerance := float(options.get("tolerance",0.2))
	var layers := int(options.get("layers",1))
	var ok := 0
	for goal in goals.slice(0,limit):
		var b := Geo.v(goal.pos)
		var row := {"name":goal.get("name",""),"origin":Geo.xyz(a),"goal":Geo.xyz(b),"points":[],"reachable":false,"length":0.0}
		data.routes.append(row)
		if not regions or not iteration:
			row["reason"] = "no_navigation_regions" if not regions else "map_not_synchronized"
			continue
		var start := NavigationServer3D.map_get_closest_point(map,a)
		var end := NavigationServer3D.map_get_closest_point(map,b)
		row["offsets"] = [a.distance_to(start),b.distance_to(end)]
		if a.distance_to(start)>snap or b.distance_to(end)>snap:
			row["reason"] = "outside_map"
			continue
		var nav := NavigationServer3D.map_get_path(map,a,b,true,layers)
		var last := start
		for pt in nav:
			row.points.append(Geo.xyz(pt))
			row.length += pt.distance_to(last)
			last = pt
		if not nav or nav[0].distance_to(start)>tolerance or last.distance_to(end)>tolerance:
			row["reason"] = "disconnected_or_layer_mismatch"
		else:
			row["connected"] = true
			check_corridor(nav,row)
			if row.physics_checked:
				row.reachable = true
				ok += 1
	data["samples"] = route_checks
	data["grounded"] = bool(options.get("ground",true))
	data["truncated"] = goals.size()>limit
	data["reachable_count"] = ok
	data["ready"] = not regions.is_empty() and iteration>0
	if op == "navigation":
		data.merge(data.routes[0])
		data.erase("routes")
	return data

func shape_box(shape: Shape3D,xf: Transform3D) -> AABB:
	var debug := shape.get_debug_mesh()
	return xf*debug.get_aabb() if debug else AABB()

func overlaps() -> Dictionary:
	var rows := []
	var seen := {}
	var tested := 0
	var skipped := 0
	var max_shapes := int(options.get("max_shapes",2000))
	var depth := float(options.get("min_depth",0.002))
	var full := false
	var test := PhysicsShapeQueryParameters3D.new()
	test.collide_with_areas = options.get("areas",false)
	for c in all_nodes("CollisionShape3D"):
		if not is_instance_valid(c) or not c.shape or c.disabled or not matches(c):
			continue
		var owner: Node = c.get_parent()
		if not owner is CollisionObject3D or owner.get_rid() in exclude or (owner is Area3D and not options.get("areas",false)):
			continue
		if c.shape is ConcavePolygonShape3D or c.shape is WorldBoundaryShape3D or c.shape is HeightMapShape3D:
			skipped += 1
			continue
		if tested>=max_shapes or rows.size()>=limit:
			full = true
			break
		tested += 1
		test.shape = c.shape
		test.transform = c.global_transform
		test.collision_mask = mask & (owner.collision_mask if options.get("respect_mask",false) else 4294967295)
		var omitted := exclude.duplicate()
		omitted.append(owner.get_rid())
		test.exclude = omitted
		var hits := space.intersect_shape(test,64)
		if hits.size()==64:
			full = true
		for hit in hits:
			var other = hit.collider
			if not other is CollisionObject3D:
				continue
			var idx: int = other.shape_find_owner(hit.shape)
			var second = other.shape_owner_get_owner(idx)
			var b := str(second.get_path()) if second is Node else str(other.get_path())+"#"+str(idx)
			var a := str(c.get_path())
			var key := a+"~"+b if a<b else b+"~"+a
			if key in seen:
				continue
			seen[key] = true
			var row := {"a":a,"b":b,"bodies":[str(owner.get_path()),str(other.get_path())],"a_type":c.shape.get_class(),"mask_pair":bool(owner.collision_mask & other.collision_layer) or bool(other.collision_mask & owner.collision_layer)}
			if second is CollisionShape3D and second.shape:
				var overlap := shape_box(c.shape,c.global_transform).intersection(shape_box(second.shape,second.global_transform))
				var estimate := overlap.size[overlap.size.min_axis_index()]
				if estimate<depth:
					continue
				row["aabb_overlap_min"] = estimate
				row["aabb_center"] = Geo.xyz(overlap.get_center())
				row["b_type"] = second.shape.get_class()
			rows.append(row)
			if rows.size()>=limit:
				full = true
				break
		if tested%200==0:
			await host.get_tree().physics_frame
			if Http.aborted(ticket):
				return Http.abort_result(ticket)
			if not is_instance_valid(source):
				return error("Scene changed")
	var meshes := {}
	if skipped and options.get("concave",true) and rows.size()<limit:
		meshes = await preload("mesh_overlap.gd").new().run(self,rows,max_shapes-tested,depth)
		if meshes.has("errorCode"):
			return meshes
	return {"tested":tested+meshes.get("tested",0),"convex_queries":tested,"mesh_queries":meshes,"unsupported_query_shapes":maxi(0,skipped-meshes.get("tested",0)),"truncated":full or meshes.get("truncated",false),"pairs":rows,"method":"shape queries plus triangle intersections, filtered by minimum AABB overlap; not penetration depth"}

func support() -> Dictionary:
	var rows := []
	var unsupported := 0
	var tested := 0
	var up := float(options.get("up",0.035))
	var clearance := float(options.get("clearance",0.06))
	var drop := float(options.get("floor_drop",6.0))
	var full := false
	for m in all_nodes("MeshInstance3D"):
		if not m.mesh or not m.is_visible_in_tree() or not matches(m):
			continue
		if rows.size()>=limit or tested>=int(options.get("max_shapes",3000)):
			full = true
			break
		tested += 1
		var aabb: AABB = m.global_transform*m.get_aabb()
		var bottom := aabb.get_center()
		bottom.y = aabb.position.y
		var omit := exclude.duplicate()
		var parent: Node = m
		while parent and parent != source:
			if parent is CollisionObject3D:
				omit.append(parent.get_rid())
			if parent.has_meta("pipeline_asset"):
				collect_rids(parent,omit)
				break
			parent = parent.get_parent()
		var closest := INF
		var owner := ""
		var supports := 0
		for part in [Vector2.ZERO,Vector2(0.39,0.39),Vector2(-0.39,0.39),Vector2(0.39,-0.39),Vector2(-0.39,-0.39)]:
			var point := bottom+Vector3(aabb.size.x*part.x,0,aabb.size.z*part.y)
			var hit := ray(point+Vector3.UP*up,point-Vector3.UP*drop,omit)
			if hit:
				var gap: float = bottom.y-hit.position.y
				if gap<closest:
					closest = gap
					owner = hit_name(hit)
				if gap<=clearance:
					supports += 1
		if not supports:
			unsupported += 1
		if not supports or options.get("include_supported",false):
			rows.append({"path":str(m.get_path()),"gap":closest if is_finite(closest) else null,"support":owner,"rays":supports,
				"candidate":not supports,"bounds":Geo.pack(aabb)})
	return {"tested":tested,"candidates":unsupported,"items":rows,"truncated":full,"method":"5 lower-bound rays per mesh; wall-mounted and multi-part meshes require review"}

func materials() -> Dictionary:
	var rows := []
	var lights := []
	var issues := []
	var shaders := {}
	var textures := {}
	var surfaces := 0
	var meshes := 0
	for n in all_nodes():
		if not matches(n):
			continue
		if n is Light3D:
			if lights.size()<limit:
				lights.append({"path":str(n.get_path()),"class":n.get_class(),"shadow":n.shadow_enabled,"energy":n.light_energy,"visible":n.is_visible_in_tree()})
		elif n is MeshInstance3D and n.mesh:
			meshes += 1
			for i in n.mesh.get_surface_count():
				surfaces += 1
				var m: Material = n.get_active_material(i)
				var row := {"path":str(n.get_path()),"surface":i,"override":n.material_override != null or n.get_surface_override_material(i) != null,
					"visible":n.is_visible_in_tree(),"textures":[],"issues":[]}
				if not m:
					row.issues.append("default_material")
				else:
					row["material"] = m.resource_path
					row["class"] = m.get_class()
					if m is BaseMaterial3D:
						row["transparency"] = m.transparency
						row["shading_mode"] = m.shading_mode
						row["roughness"] = m.roughness
						row["metallic"] = m.metallic
						if m.normal_enabled and not m.normal_texture:
							row.issues.append("normal_map_missing")
						if n.mesh is ArrayMesh:
							var flags = n.mesh.surface_get_format(i)
							if not (flags & Mesh.ARRAY_FORMAT_NORMAL) and m.shading_mode != BaseMaterial3D.SHADING_MODE_UNSHADED:
								row.issues.append("missing_normals")
							if not (flags & Mesh.ARRAY_FORMAT_TEX_UV) and m.albedo_texture and not m.uv1_triplanar:
								row.issues.append("check_uv")
					if m is ShaderMaterial:
						if not m.shader or not m.shader.code.strip_edges():
							row.issues.append("missing_shader")
						else:
							row["shader"] = m.shader.resource_path
							shaders[m.shader.get_instance_id()] = true
					for prop in m.get_property_list():
						if prop.type != TYPE_OBJECT:
							continue
						var tex = m.get(prop.name)
						if tex is Texture2D:
							textures[tex.get_instance_id()] = true
							row.textures.append({"slot":str(prop.name),"path":tex.resource_path,"size":[tex.get_width(),tex.get_height()]})
				if row.issues and issues.size()<limit:
					issues.append(row)
				if rows.size()<limit:
					rows.append(row)
	return {"meshes":meshes,"surfaces":surfaces,"textures":textures.size(),"shaders":shaders.size(),"items":rows,"lights":lights,"findings":issues,"truncated":rows.size()<surfaces}

func pose() -> Dictionary:
	if not source is Node3D:
		return error("player must be a Node3D")
	var cam: Camera3D = host.state._node(options.camera) as Camera3D if options.get("camera") else source.get_viewport().get_camera_3d()
	var from: Vector3 = source.global_position
	var row := {"pos":Geo.xyz(from),"rot":Geo.xyz(source.global_rotation),"camera":str(cam.get_path()) if cam else "",
		"eye":Geo.xyz(cam.global_position if cam else from),"view":Geo.xyz(cam.global_rotation if cam else source.global_rotation),
		"tick":host._physics,"hz":Engine.physics_ticks_per_second,"scene":host.get_tree().current_scene.scene_file_path,
		"headless":DisplayServer.get_name()=="headless"}
	var stretch: Vector2 = source.get_viewport().get_final_transform().get_scale()
	row["input_scale"] = [stretch.x,stretch.y]
	if source is CharacterBody3D:
		row["on_floor"] = source.is_on_floor()
		row["velocity"] = Geo.xyz(source.velocity)
	for key in ["walk_speed","mouse_sensitivity","_cursor_locked","_focused_door"]:
		var v = source.get(key)
		if v!=null:
			row[key] = str(v.get_path()) if v is Node else v
	if options.has("goal"):
		var goal := Geo.v(options.goal)
		goal.y = from.y
		row["safe_fraction"] = sweep(from,goal) if from.distance_to(goal)>0.005 else 1.0
		if row.safe_fraction<0.999:
			var impact: Vector3 = from.lerp(goal,row.safe_fraction)
			row["obstacle"] = hit_name(probe(impact+from.direction_to(goal)*0.04))
	if options.get("target"):
		var target: Node = host.state._node(options.target)
		if target is Node3D:
			var info := {"path":str(target.get_path()),"pos":Geo.xyz(target.global_position)}
			for key in ["is_open","checked","count","active","open","disabled"]:
				var v = target.get(key)
				if v is bool or v is int or v is float:
					info[key] = v
			row["target"] = info
	if cam:
		var hit := ray(cam.global_position,cam.global_position-cam.global_basis.z*5,exclude)
		if hit:
			row["aim"] = {"path":hit_name(hit),"point":Geo.xyz(hit.position),"distance":cam.global_position.distance_to(hit.position)}
	return row

func inspect() -> Dictionary:
	var items := []
	var count := 0
	var budget := limit
	for n in all_nodes():
		if not matches(n):
			continue
		var item := {"path":str(n.get_path()),"class":n.get_class()}
		if n is AnimationPlayer:
			item["playing"] = n.is_playing()
			item["current"] = n.current_animation
			item["clips"] = []
			for key in n.get_animation_list():
				var clip: Animation = n.get_animation(key)
				var tracks := []
				for idx in clip.get_track_count():
					var track := {"type":clip.track_get_type(idx),"path":str(clip.track_get_path(idx)),"count":clip.track_get_key_count(idx),"keys":[]}
					for j in mini(budget,clip.track_get_key_count(idx)):
						track.keys.append({"time":clip.track_get_key_time(idx,j),"value":clip.track_get_key_value(idx,j),"transition":clip.track_get_key_transition(idx,j)})
						budget -= 1
					tracks.append(track)
					if budget<=0:
						break
				item.clips.append({"name":str(key),"length":clip.length,"loop":clip.loop_mode,"tracks":tracks})
				if budget<=0:
					break
		elif n is TileMapLayer:
			var coords = n.get_used_cells()
			item["total"] = coords.size()
			item["rect"] = n.get_used_rect()
			item["cells"] = []
			for i in mini(budget,coords.size()):
				var cell: Vector2i = coords[i]
				item.cells.append({"cell":[cell.x,cell.y],"source":n.get_cell_source_id(cell),"atlas":n.get_cell_atlas_coords(cell),"alternative":n.get_cell_alternative_tile(cell)})
				budget -= 1
		elif n is NavigationRegion3D and n.navigation_mesh:
			var mesh: NavigationMesh = n.navigation_mesh
			var vertices := mesh.get_vertices()
			item["vertices"] = vertices.size()
			item["polygon_count"] = mesh.get_polygon_count()
			item["polygons"] = []
			item["layers"] = n.navigation_layers
			for i in mini(budget,mesh.get_polygon_count()):
				var points := []
				for idx in mesh.get_polygon(i):
					points.append(Geo.xyz(n.to_global(vertices[idx])))
				item.polygons.append(points)
				budget -= 1
		elif n is NavigationRegion2D and n.navigation_polygon:
			item["polygon_count"] = n.navigation_polygon.get_polygon_count()
			item["vertices"] = n.navigation_polygon.get_vertices().size()
		elif options.get("connections",false) or options.get("groups",false):
			var groups := []
			for g in n.get_groups():
				if not str(g).begins_with("_"):
					groups.append(str(g))
			var incoming := []
			for sig in n.get_incoming_connections():
				var sender: Object = sig.signal.get_object()
				if sender is Node:
					incoming.append({"from":str(sender.get_path()),"signal":str(sig.signal.get_name()),"method":str(sig.callable.get_method())})
			if not groups and not incoming:
				continue
			item["groups"] = groups
			item["incoming"] = incoming
		else:
			continue
		count += 1
		if items.size()<limit:
			items.append(item)
	return {"count":count,"items":items,"truncated":count>limit or budget<=0}
