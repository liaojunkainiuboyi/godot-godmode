extends SceneTree

func _initialize() -> void:
	verify.call_deferred()

func verify() -> void:
	var args := OS.get_cmdline_user_args()
	var shader := load(args[0]) as Shader
	if not shader:
		printerr("Missing shader resource")
		quit(1)
		return
	var material := ShaderMaterial.new()
	material.shader = shader
	var kind := shader.get_mode()
	var path := "compile"
	match kind:
		Shader.MODE_CANVAS_ITEM:
			var quad := ColorRect.new()
			quad.material = material
			quad.size = Vector2(128,128)
			root.add_child(quad)
			path = "canvas"
		Shader.MODE_SPATIAL:
			var mesh := MeshInstance3D.new()
			mesh.mesh = BoxMesh.new()
			mesh.material_override = material
			root.add_child(mesh)
			var camera := Camera3D.new()
			camera.position.z = 2
			root.add_child(camera)
			path = "spatial"
		Shader.MODE_PARTICLES:
			var gpu := GPUParticles3D.new()
			gpu.process_material = material
			gpu.draw_pass_1 = BoxMesh.new()
			gpu.amount = 4
			root.add_child(gpu)
			var camera := Camera3D.new()
			camera.position.z = 4
			root.add_child(camera)
			path = "particles"
		Shader.MODE_SKY:
			var world := WorldEnvironment.new()
			world.environment = Environment.new()
			world.environment.background_mode = Environment.BG_SKY
			world.environment.sky = Sky.new()
			world.environment.sky.sky_material = material
			root.add_child(world)
			root.add_child(Camera3D.new())
			path = "sky"
		Shader.MODE_FOG:
			var world := WorldEnvironment.new()
			world.environment = Environment.new()
			world.environment.volumetric_fog_enabled = true
			root.add_child(world)
			var box := FogVolume.new()
			box.material = material
			root.add_child(box)
			root.add_child(Camera3D.new())
			path = "fog"
	var uniforms := []
	for info in shader.get_shader_uniform_list(false):
		uniforms.append({"name":str(info.name),"type":type_string(info.type)})
	var rid := material.get_rid()
	for i in 5:
		await RenderingServer.frame_post_draw
	print("GP_SHADER ",JSON.stringify({"adapter":RenderingServer.get_video_adapter_name(),"renderer":RenderingServer.get_current_rendering_method(),
		"valid_rid":rid.is_valid(),"path":path,"uniforms":uniforms,"frames":Engine.get_frames_drawn()}))
	quit()
