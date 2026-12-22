extends SceneTree

# Private engine process. Both members of a pair use one set of camera transforms.
const Difference = preload("res://image_diff.gd")
var viewport: SubViewport
var eye: Camera3D
var bounds: AABB
var mesh_count := 0
var params: Dictionary

func _initialize() -> void:
	call_deferred("run")

func finish(doc: Dictionary) -> void:
	var out := FileAccess.open("res://result.json", FileAccess.WRITE)
	if out:
		out.store_string(JSON.stringify(doc,"",false,true))
		out.close()
	quit(0 if doc.get("ok",false) else 1)

func lamp(pos: Vector3, energy: float, color: Color) -> void:
	var light := DirectionalLight3D.new()
	light.light_energy = energy
	light.light_color = color
	light.shadow_enabled = false
	viewport.add_child(light)
	light.look_at_from_position(pos, Vector3.ZERO, Vector3.UP)

func setup() -> void:
	viewport = SubViewport.new()
	viewport.size = Vector2i(params.size_px,params.size_px)
	viewport.transparent_bg = true
	viewport.own_world_3d = true
	viewport.render_target_update_mode = SubViewport.UPDATE_DISABLED
	root.add_child(viewport)
	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = Color(0,0,0,0)
	env.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.ambient_light_color = Color(0.89,0.94,1.0)
	env.ambient_light_energy = 0.38
	env.reflected_light_source = Environment.REFLECTION_SOURCE_DISABLED
	var background := WorldEnvironment.new()
	background.environment = env
	viewport.add_child(background)
	lamp(Vector3(4,7,5),0.81,Color(1.0,0.96,0.9))
	lamp(Vector3(-4,2,1),0.42,Color(0.81,0.9,1.0))
	lamp(Vector3(-1,4,-5),0.85,Color(0.95,0.98,1.0))
	eye = Camera3D.new()
	viewport.add_child(eye)
	eye.make_current()

func prepare(node: Node) -> void:
	if node is Light3D:
		node.visible = false
	if node is Camera3D:
		node.current = false
	if node is AnimationPlayer:
		node.autoplay = ""
		node.active = false
	for child in node.get_children():
		prepare(child)

func measure(node: Node) -> void:
	if node is MeshInstance3D and node.mesh and node.is_visible_in_tree():
		var box: AABB = node.global_transform * node.get_aabb()
		if box.is_finite() and box.size.length() > 0.0:
			bounds = bounds.merge(box) if mesh_count > 0 else box
			mesh_count += 1
	for child in node.get_children():
		measure(child)

func as_vec(a: Array) -> Vector3:
	return Vector3(a[0],a[1],a[2])

func triplet(v: Vector3) -> Array:
	return [v.x,v.y,v.z]

func frames() -> Array:
	var settings := []
	for spec in params.views:
		var direction := as_vec(spec.direction).normalized()
		var pivot := bounds.get_center() + bounds.size * as_vec(spec.focus)
		var up := Vector3.BACK if absf(direction.dot(Vector3.UP)) > 0.999 else Vector3.UP
		var basis := Basis.looking_at(-direction,up)
		var aligned: AABB = Transform3D(basis.inverse(),Vector3.ZERO) * bounds
		var side := maxf(maxf(aligned.size.x,aligned.size.y),bounds.size.length()*0.001)
		var span := maxf(bounds.size.length(),0.0001)
		var pos := pivot + direction * span * 2.5
		settings.append({"name":spec.name,"pos":triplet(pos),"focus":triplet(pivot),"up":triplet(up),
			"size":side * 1.14 * float(spec.scale),"near":span*0.001,"far":span*6.0})
	return settings

func sample(file: String, prefix: String, cameras: Array) -> Dictionary:
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var code := doc.append_from_file(file,state)
	if code != OK:
		return {"error":"GLB import failed","code":code}
	var obj := doc.generate_scene(state)
	if not obj:
		return {"error":"GLB could not be instantiated"}
	prepare(obj)
	viewport.add_child(obj)
	eye.make_current()
	mesh_count = 0
	measure(obj)
	if mesh_count == 0:
		obj.free()
		return {"error":"No visible mesh bounds"}
	if cameras.is_empty():
		cameras.append_array(frames())
	var result := {"mesh_count":mesh_count,"center":triplet(bounds.get_center()),"size":triplet(bounds.size),"shots":[]}
	for frame in cameras:
		eye.set_orthogonal(frame.size,frame.near,frame.far)
		eye.look_at_from_position(as_vec(frame.pos),as_vec(frame.focus),as_vec(frame.up))
		# SceneTree updates transforms and visibility after process_frame. Flush
		# both the outgoing and incoming instances before reading this camera.
		eye.force_update_transform()
		await process_frame
		await process_frame
		# Force the isolated render target even with the game window minimized.
		viewport.render_target_update_mode = SubViewport.UPDATE_ALWAYS
		for tick in 3:
			RenderingServer.force_draw(false,1.0/60.0)
		var shot := viewport.get_texture().get_image()
		viewport.render_target_update_mode = SubViewport.UPDATE_DISABLED
		if not shot or shot.is_empty() or shot.get_size() != viewport.size:
			result.error = "No usable render target"
			break
		shot.convert(Image.FORMAT_RGBA8)
		var region := shot.get_used_rect()
		var target: String = prefix + "-" + frame.name + ".png"
		if shot.save_png(target) != OK:
			result.error = "Cannot write PNG"
			break
		result.shots.append({"file":target,"name":frame.name,"visible":region.has_area(),
			"bounds":[region.position.x,region.position.y,region.size.x,region.size.y]})
	obj.free()
	return result

func pair(entry: Dictionary) -> Dictionary:
	var cameras := []
	var result := {"name":entry.name,"cameras":cameras,"comparisons":[],"passed":true}
	if entry.has("reference"):
		result.reference = await sample(entry.reference,entry.stem+"-ref",cameras)
		if result.reference.has("error"):
			return {"error":result.reference.error,"name":entry.name,"role":"reference"}
	result.candidate = await sample(entry.file,entry.stem+"-test",cameras)
	if result.candidate.has("error"):
		return {"error":result.candidate.error,"name":entry.name,"role":"candidate"}
	for i in cameras.size():
		var shot: Dictionary = result.candidate.shots[i]
		if not shot.visible:
			result.passed = false
		if result.has("reference"):
			var ref: Dictionary = result.reference.shots[i]
			if not ref.visible:
				result.passed = false
			if not shot.visible and not ref.visible:
				result.comparisons.append({"passed":false,"name":shot.name,"reason":"empty_views"})
				continue
			var row := await Difference.compare(root,{"reference":ref.file,"actual":shot.file,
				"diff_path":entry.stem+"-diff-"+shot.name+".png","tolerance":params.tolerance,
				"max_diff_ratio":params.max_diff_ratio},true)
			if not row.has("passed"):
				return {"error":row.get("message","Comparison failed"),"name":entry.name}
			row.name = shot.name
			result.comparisons.append(row)
			if not row.passed:
				result.passed = false
	return result

func run() -> void:
	params = JSON.parse_string(FileAccess.get_file_as_string("res://request.json"))
	setup()
	var out := {"ok":true,"engine":Engine.get_version_info().string,
		"device":RenderingServer.get_video_adapter_name(),"items":[]}
	for item in params.items:
		var row := await pair(item)
		out.items.append(row)
		if row.has("error"):
			out.ok = false
			break
		await process_frame
	viewport.free()
	finish(out)