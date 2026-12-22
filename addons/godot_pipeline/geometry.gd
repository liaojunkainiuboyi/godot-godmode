@tool
extends RefCounted

static func v(raw: Variant) -> Vector3:
	if raw is Vector3:
		return raw
	return Vector3(raw[0],raw[1],raw[2])

static func xyz(t: Vector3) -> Array:
	return [t.x,t.y,t.z]

static func walk(node: Node, parent_xf: Transform3D, out: Array) -> void:
	var xf := parent_xf
	if node is Node3D:
		xf = node.transform if node.top_level else parent_xf * node.transform
	if node is MeshInstance3D and node.mesh:
		out.append({"mesh":node,"xf":xf,"bounds":xf * node.get_aabb()})
	for child in node.get_children():
		walk(child,xf,out)

static func merged(items: Array) -> AABB:
	if not items:
		return AABB()
	var box: AABB = items[0].bounds
	for m in items.slice(1):
		box = box.merge(m.bounds)
	return box

static func pack(box: AABB) -> Dictionary:
	return {"min":xyz(box.position),"max":xyz(box.end),"center":xyz(box.get_center()),"size":xyz(box.size)}

static func stats(mesh: Mesh) -> Dictionary:
	var triangles := 0
	var verts := 0
	var lods := []
	# Godot 4.x serializes the alternate index buffers with each surface.
	var stored = mesh.get("_surfaces") if mesh is ArrayMesh else []
	for i in mesh.get_surface_count():
		var attrs := mesh.surface_get_arrays(i)
		if attrs.is_empty():
			continue
		var count: int = attrs[Mesh.ARRAY_VERTEX].size()
		verts += count
		if not mesh is ArrayMesh or mesh.surface_get_primitive_type(i) == Mesh.PRIMITIVE_TRIANGLES:
			triangles += int((attrs[Mesh.ARRAY_INDEX].size() if attrs[Mesh.ARRAY_INDEX] != null else count) / 3.0)
		var levels: Array = stored[i].get("lods",[]) if stored is Array and stored.size() > i else []
		lods.append(int(levels.size()/2.0))
	var morphs := []
	if mesh is ArrayMesh:
		for i in mesh.get_blend_shape_count():
			morphs.append(str(mesh.get_blend_shape_name(i)))
	return {"triangles":triangles,"vertices":verts,"surfaces":mesh.get_surface_count(),"lod_levels":lods,"morphs":morphs}
