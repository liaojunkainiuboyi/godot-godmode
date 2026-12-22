extends RefCounted
# Read physical obstructions without changing player, layer or scene settings.
const Server = preload("http_bridge.gd")

static func describe(object: Object) -> Dictionary:
	if not is_instance_valid(object):
		return {"path":"","class":""}
	return {"path":str(object.get_path()) if object is Node and object.is_inside_tree() else "",
		"class":object.get_class(),"instance_id":str(object.get_instance_id())}

static func contacts(host: Node,p: Dictionary) -> Dictionary:
	var body: Node = host.state._node(p.path)
	if not (body is CharacterBody3D or body is CharacterBody2D):
		return {"errorCode":"INVALID_ARGUMENT","message":"Expected CharacterBody3D or CharacterBody2D"}
	var rows := []
	for i in body.get_slide_collision_count():
		var slide: Variant = body.get_slide_collision(i)
		var count: int = slide.get_collision_count() if body is CharacterBody3D else 1
		for j in count:
			var collider: Object = slide.get_collider(j) if body is CharacterBody3D else slide.get_collider()
			var hit := describe(collider)
			hit.merge({"slide":i,"position":slide.get_position(j) if body is CharacterBody3D else slide.get_position(),
				"normal":slide.get_normal(j) if body is CharacterBody3D else slide.get_normal()})
			rows.append(hit)
	return {"path":str(body.get_path()),"floor":body.is_on_floor(),"ceiling":body.is_on_ceiling(),
		"wall":body.is_on_wall(),"contacts":rows,"physics_tick":host._physics}

static func raycast(host: Node,p: Dictionary) -> Dictionary:
	var viewport := host.get_viewport()
	var is_3d: bool = p.from.size() == 3
	var omitted: Array[RID] = []
	if p.has("path"):
		var node: Node = host.state._node(p.path)
		if (is_3d and not node is CollisionObject3D) or (not is_3d and not node is CollisionObject2D):
			return {"errorCode":"INVALID_ARGUMENT","message":"Optional path must be a same-dimension CollisionObject to exclude"}
		omitted.append(node.get_rid())
		viewport = node.get_viewport()
	await host.get_tree().physics_frame
	if Server.aborted(p._gp):
		return Server.abort_result(p._gp)
	if not is_instance_valid(viewport):
		return {"errorCode":"RUNTIME_EXCEPTION","message":"Viewport removed"}
	var hit: Dictionary
	var origin: Variant
	var mask := int(p.get("collision_mask",4294967295))
	if is_3d:
		origin = Vector3(p.from[0],p.from[1],p.from[2])
		var target := Vector3(p.to[0],p.to[1],p.to[2])
		var query := PhysicsRayQueryParameters3D.create(origin,target,mask,omitted)
		query.collide_with_areas = p.get("areas",false)
		hit = viewport.find_world_3d().direct_space_state.intersect_ray(query)
	else:
		origin = Vector2(p.from[0],p.from[1])
		var target := Vector2(p.to[0],p.to[1])
		var query := PhysicsRayQueryParameters2D.create(origin,target,mask,omitted)
		query.collide_with_areas = p.get("areas",false)
		hit = viewport.find_world_2d().direct_space_state.intersect_ray(query)
	var result := {"hit":not hit.is_empty(),"dimension":p.from.size(),"physics_tick":host._physics}
	if not hit.is_empty():
		result.merge(describe(hit.collider))
		result.merge({"position":hit.position,"normal":hit.normal,"shape":hit.shape,"distance":origin.distance_to(hit.position)})
	return result
