extends RefCounted
const Server=preload("http_bridge.gd")
var host:Node
var source:Node
var ticket:Dictionary
var o:Dictionary
var ignore:Array[RID]=[]
var mask:=4294967295
var areas:=false
var space:PhysicsDirectSpaceState2D
var body:=PhysicsShapeQueryParameters2D.new()
var casts:=0
var tested:=0
var obstructed:=0

func _error(message:String,code:String="INVALID_ARGUMENT") -> Dictionary:
	return {"errorCode":code,"message":message}

func _pos(a:Array) -> Vector2:
	return Vector2(a[0],a[1])

func _array(v:Vector2) -> Array:
	return [v.x,v.y]

func _xyz(v:Vector3) -> Array:
	return [v.x,v.y,v.z]

func _node(key:String) -> Node:
	var node:Node=host.state._node(key)
	var scene:=host.get_tree().current_scene
	if not scene or not node or (node!=scene and not scene.is_ancestor_of(node)):return null
	return node

func run(h:Node,op:String,opts:Dictionary,req:Dictionary) -> Dictionary:
	host=h
	o=opts
	ticket=req
	await host.get_tree().physics_frame
	if Server.aborted(ticket):return Server.abort_result(ticket)
	source=_node(o.get("path","."))
	if not source:return _error("Choose a node in the current scene","NOT_FOUND")
	if op=="nearby":return _nearby()
	mask=int(o.get("mask",mask))
	areas=o.get("areas",false)
	for key in o.get("exclude",[]):
		var n:=_node(key)
		if not n:return _error("Exclusion not found: "+key,"NOT_FOUND")
		for child in [n]+n.find_children("*","",true,false):
			if child is CollisionObject2D or child is CollisionObject3D:ignore.append(child.get_rid())
	var v:=source.get_viewport()
	space=v.find_world_2d().direct_space_state
	if op=="screen":return _screen(v)
	if not host.get_tree().paused:return _error("Pause the scene before planning a route","BUSY")
	return _route()

func _nearby() -> Dictionary:
	var two:bool=o.origin.size()==2
	var center:Variant=_pos(o.origin) if two else Vector3(o.origin[0],o.origin[1],o.origin[2])
	var radius:float=o.get("radius",INF)
	var rows:Array=[]
	var kind:String=o.get("class","")
	var count:=0
	var query:=str(o.get("query","")).to_lower()
	for n in [source]+source.find_children("*","Node2D" if two else "Node3D",true,false):
		count+=1
		if count%256==0 and Server.aborted(ticket):return Server.abort_result(ticket)
		if (two and not n is Node2D) or (not two and not n is Node3D):continue
		if n.get_viewport()!=source.get_viewport():continue
		if not kind.is_empty() and not n.is_class(kind):continue
		if o.has("group") and not n.is_in_group(o.group):continue
		if not query.is_empty() and not str(n.name).to_lower().contains(query):continue
		if o.get("only_visible",false) and not n.is_visible_in_tree():continue
		var d:float=center.distance_to(n.global_position)
		if not is_finite(d) or d>radius:continue
		rows.append({"path":str(n.get_path()),"class":n.get_class(),"distance":d,"position":_array(n.global_position) if two else _xyz(n.global_position),"visible":n.is_visible_in_tree()})
	rows.sort_custom(func(a,b):return a.distance<b.distance or (a.distance==b.distance and a.path<b.path))
	var total:=rows.size()
	if rows.size()>int(o.get("limit",80)):rows.resize(int(o.get("limit",80)))
	return {"origin":o.origin,"count":total,"items":rows,"truncated":rows.size()!=total,"dimension":o.origin.size()}

func _collider(hit:Dictionary) -> Dictionary:
	var node:Variant=hit.get("collider")
	return {"path":str(node.get_path()) if node is Node else null,"shape":hit.get("shape"),"id":str(hit.get("collider_id",0))}

func _screen(v:Viewport) -> Dictionary:
	var two:bool=o.view=="2d"
	var camera:Camera3D
	if not two:
		camera=(_node(o.camera) as Camera3D) if o.has("camera") else v.get_camera_3d()
		if not camera or camera.get_viewport()!=v:return _error("Choose a 3D camera in this viewport","NOT_FOUND")
	var visible:=v.get_visible_rect()
	var result:={"view":o.view,"viewport":str(v.get_path()),"size":_array(visible.size),"targets":[],"hits":[]}
	if not two:result["camera"]=str(camera.get_path())
	for key in o.get("targets",[]):
		var n:=_node(key)
		if not n or n.get_viewport()!=v:return _error("Target missing in viewport: "+key,"NOT_FOUND")
		var behind:=false
		var screen:Vector2
		var in_frame:=false
		if two:
			if not n is CanvasItem:return _error("Expected a canvas item")
			screen=n.get_global_transform_with_canvas().origin
			in_frame=visible.has_point(screen)
		else:
			if not n is Node3D:return _error("Expected a 3D node")
			behind=camera.is_position_behind(n.global_position)
			if not behind:
				screen=camera.unproject_position(n.global_position)
				in_frame=camera.is_position_in_frustum(n.global_position) and visible.has_point(screen)
		result.targets.append({"path":str(n.get_path()),"screen":null if behind else _array(screen),"behind":behind,"in_frame":in_frame,"tree_visible":n.is_visible_in_tree()})
	if o.has("point"):
		var p:=_pos(o.point)
		if not visible.has_point(p):return _error("Point outside viewport")
		result["point"]=o.point
		if two:
			var params:=PhysicsPointQueryParameters2D.new()
			params.position=v.get_canvas_transform().affine_inverse()*p
			params.collision_mask=mask
			params.collide_with_areas=areas
			params.exclude=ignore
			result["world"]=_array(params.position)
			for hit in space.intersect_point(params,int(o.get("limit",32))):result.hits.append(_collider(hit))
		else:
			var from:=camera.project_ray_origin(p)
			var to:=from+camera.project_ray_normal(p)*float(o.get("length",camera.far))
			var params:=PhysicsRayQueryParameters3D.create(from,to,mask,ignore)
			params.collide_with_areas=areas
			var hit:=camera.get_world_3d().direct_space_state.intersect_ray(params)
			result["ray"]={"from":_xyz(from),"to":_xyz(to)}
			if hit:
				var item:=_collider(hit)
				item["position"]=_xyz(hit.position)
				item["normal"]=_xyz(hit.normal)
				item["distance"]=from.distance_to(hit.position)
				result.hits.append(item)
	return result

func _obstacle(p:Vector2) -> Dictionary:
	tested+=1
	body.transform=Transform2D(0,p)
	body.motion=Vector2.ZERO
	var hits:=space.intersect_shape(body,1)
	if hits:obstructed+=1
	return _collider(hits[0]) if hits else {}

func _clear(a:Vector2,b:Vector2) -> bool:
	if a.is_equal_approx(b):return true
	casts+=1
	body.transform=Transform2D(0,a)
	body.motion=b-a
	var result:=space.cast_motion(body)
	return result.size()==2 and result[0]>=1.0

func _answer(points:PackedVector2Array,why:String,obstacle:Dictionary={}) -> Dictionary:
	var length:=0.0
	var rows:Array=[]
	for i in points.size():
		if i>0:length+=points[i-1].distance_to(points[i])
		rows.append(_array(points[i]))
	return {"reachable":not points.is_empty(),"reason":why,"blocker":obstacle,"points":rows,"distance":length,
		"tested_centers":tested,"blocked_centers":obstructed,"sweeps":casts,"radius":body.shape.radius,"margin":body.margin,"bounds":o.bounds,
		"scope":"Swept disk in a paused World2D. Search bounds constrain centers. No locomotion or moving hazards modeled."}

func _route() -> Dictionary:
	var a:=_pos(o.from)
	var b:=_pos(o.to)
	var shape:=CircleShape2D.new()
	shape.radius=float(o.get("radius",4))
	body.shape=shape
	body.margin=float(o.get("margin",0.05))
	body.collision_mask=mask
	body.collide_with_areas=areas
	body.exclude=ignore
	var start:=_obstacle(a)
	if start:return _answer([],"START_BLOCKED",start)
	var finish:=_obstacle(b)
	if finish:return _answer([],"END_BLOCKED",finish)
	if _clear(a,b):return _answer([a,b],"DIRECT")
	var cell:=float(o.get("step",16))
	var left:=Vector2(o.bounds[0],o.bounds[1])
	var width:=floori(o.bounds[2]/cell)+1
	var height:=floori(o.bounds[3]/cell)+1
	if width<1 or height<1 or width*height>6400:return _error("Grid exceeds 6400 centers")
	var graph:=AStar2D.new()
	graph.add_point(0,a)
	graph.add_point(1,b)
	for y in height:
		if Server.aborted(ticket):return Server.abort_result(ticket)
		for x in width:
			var p:=left+Vector2(x,y)*cell
			if _obstacle(p):continue
			var id:=2+y*width+x
			graph.add_point(id,p)
			if p.distance_to(a)<=cell*1.5 and _clear(a,p):graph.connect_points(0,id)
			if p.distance_to(b)<=cell*1.5 and _clear(p,b):graph.connect_points(id,1)
			for delta:Vector2i in [Vector2i(-1,0),Vector2i(-1,-1),Vector2i(0,-1),Vector2i(1,-1)]:
				var j:=x+delta.x
				if j<0 or j>=width or y+delta.y<0:continue
				var other:=id+delta.y*width+delta.x
				if graph.has_point(other) and _clear(graph.get_point_position(other),p):graph.connect_points(other,id)
	var path:=graph.get_point_path(0,1)
	if path.is_empty():return _answer([],"NO_GRID_PATH")
	# Check the direction of travel again. A long reduction still stays
	# within a small bounded lookahead and never jumps across a thin wall.
	var reduced:=PackedVector2Array([a])
	var at:=0
	while at<path.size()-1:
		if Server.aborted(ticket):return Server.abort_result(ticket)
		var target:=mini(path.size()-1,at+32)
		while target>at and not _clear(path[at],path[target]):target-=1
		if target==at:return _answer([],"UNVERIFIED_EDGE")
		reduced.append(path[target])
		at=target
	return _answer(reduced,"DETOUR")
