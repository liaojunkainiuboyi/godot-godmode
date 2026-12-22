@tool
extends RefCounted

var reason := ""

func make(key: String,p: Dictionary) -> Variant:
	var item = _create(key,p)
	if item is Node:
		item.name = p.get("name",key.to_pascal_case())
		for n in item.find_children("*","",true,false):
			if not n.owner:
				n.owner = item
	return item

func tint(p: Dictionary,fallback := Color("78d5d0")) -> Color:
	return Color.from_string(str(p.get("color",fallback.to_html())),fallback)

func child(parent: Node,node: Node,id: String) -> Node:
	node.name = id
	parent.add_child(node)
	return node

func material(p: Dictionary) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = tint(p)
	m.metallic = clampf(float(p.get("metallic",0.0)),0,1)
	m.roughness = clampf(float(p.get("roughness",0.55)),0,1)
	return m

func _create(key: String,p: Dictionary) -> Variant:
	var size := clampf(float(p.get("size",1.0)),0.01,10000.0)
	var amount := clampi(int(p.get("amount",48)),1,50000)
	match key:
		"material3d":
			return material(p)
		"theme":
			var theme := Theme.new()
			theme.default_font_size = clampi(int(p.get("font_size",18)),6,140)
			var bg := StyleBoxFlat.new()
			bg.bg_color = tint(p,Color("15313c"))
			bg.set_corner_radius_all(7)
			bg.set_content_margin_all(10)
			theme.set_stylebox("panel","PanelContainer",bg)
			theme.set_color("font_color","Label",Color.from_string(str(p.get("text_color","eff8fb")),Color.WHITE))
			return theme
		"shader_material":
			var m := ShaderMaterial.new()
			m.shader = Shader.new()
			if p.get("file"):
				var shader = load(p.file)
				if not shader is Shader:
					reason = "Expected shader resource"
					return null
				m.shader = shader
			else:
				m.shader.code = "shader_type spatial;\nuniform vec4 tint : source_color = vec4(0.4,0.7,0.8,1.0);\nvoid fragment() { ALBEDO=tint.rgb; ROUGHNESS=0.55; }"
				m.set_shader_parameter("tint",tint(p))
			return m
		"body3d","trigger3d","player3d":
			var body: CollisionObject3D
			if key=="trigger3d":
				body = Area3D.new()
			elif key=="player3d":
				body = CharacterBody3D.new()
			else:
				body = RigidBody3D.new() if p.get("dynamic",false) else StaticBody3D.new()
			var col: CollisionShape3D = child(body,CollisionShape3D.new(),"Collision")
			if key=="player3d":
				var cap := CapsuleShape3D.new()
				cap.height = size*1.75
				cap.radius = size*0.28
				col.shape = cap
				col.position.y = cap.height*0.5
				var cam: Camera3D = child(body,Camera3D.new(),"Camera")
				cam.position.y = size*1.62
				cam.near = 0.05
			else:
				var box := BoxShape3D.new()
				box.size = Vector3.ONE*size
				col.shape = box
				if key!="trigger3d":
					var mesh: MeshInstance3D = child(body,MeshInstance3D.new(),"Visual")
					var cube := BoxMesh.new()
					cube.size = box.size
					mesh.mesh = cube
					mesh.material_override = material(p)
			return body
		"body2d","trigger2d","player2d":
			var body: CollisionObject2D
			if key=="player2d":
				body = CharacterBody2D.new()
			elif key=="trigger2d":
				body = Area2D.new()
			else:
				body = RigidBody2D.new() if p.get("dynamic",false) else StaticBody2D.new()
			var col: CollisionShape2D = child(body,CollisionShape2D.new(),"Collision")
			var box := RectangleShape2D.new()
			box.size = Vector2.ONE*size*32.0
			col.shape = box
			if key!="trigger2d":
				var rect: Polygon2D = child(body,Polygon2D.new(),"Visual")
				var r: float = box.size.x/2
				rect.polygon = PackedVector2Array([Vector2(-r,-r),Vector2(r,-r),Vector2(r,r),Vector2(-r,r)])
				rect.color = tint(p)
			return body
		"studio3d":
			var root := Node3D.new()
			var env: WorldEnvironment = child(root,WorldEnvironment.new(),"Sky")
			env.environment = Environment.new()
			env.environment.background_mode = Environment.BG_SKY
			env.environment.sky = Sky.new()
			env.environment.sky.sky_material = ProceduralSkyMaterial.new()
			var light: DirectionalLight3D = child(root,DirectionalLight3D.new(),"Key")
			light.rotation_degrees = Vector3(-42,-24,0)
			light.light_energy = float(p.get("energy",1.1))
			light.shadow_enabled = true
			var cam: Camera3D = child(root,Camera3D.new(),"Camera")
			cam.transform = Transform3D(Basis.IDENTITY,Vector3(3,2,4)*size).looking_at(Vector3.ZERO)
			cam.current = true
			return root
		"grid_map":
			var grid := GridMap.new()
			grid.mesh_library = MeshLibrary.new()
			grid.mesh_library.create_item(0)
			grid.mesh_library.set_item_name(0,"Tile")
			var cube := BoxMesh.new()
			cube.size = Vector3(size,size*.1,size)
			cube.material = material(p)
			grid.mesh_library.set_item_mesh(0,cube)
			var shape := BoxShape3D.new()
			shape.size = cube.size
			grid.mesh_library.set_item_shapes(0,[shape,Transform3D.IDENTITY])
			grid.cell_size = Vector3.ONE*size
			grid.set_cell_item(Vector3i.ZERO,0)
			return grid
		"navigation3d":
			var region := NavigationRegion3D.new()
			var mesh := NavigationMesh.new()
			var r := size*0.5
			mesh.set_vertices(PackedVector3Array([Vector3(-r,0,-r),Vector3(r,0,-r),Vector3(r,0,r),Vector3(-r,0,r)]))
			mesh.add_polygon(PackedInt32Array([0,1,2,3]))
			region.navigation_mesh = mesh
			return region
		"navigation2d":
			var region := NavigationRegion2D.new()
			var polygon := NavigationPolygon.new()
			var r := size*64.0
			polygon.set_vertices(PackedVector2Array([Vector2(-r,-r),Vector2(r,-r),Vector2(r,r),Vector2(-r,r)]))
			polygon.add_polygon(PackedInt32Array([0,1,2,3]))
			region.navigation_polygon = polygon
			return region
		"sound2d","sound3d":
			var player = AudioStreamPlayer3D.new() if key=="sound3d" else AudioStreamPlayer2D.new()
			if p.has("file"):
				var audio = load(p.file)
				if not audio is AudioStream:
					reason = "Expected audio stream"
					player.free()
					return null
				player.stream = audio
			player.volume_db = clampf(float(p.get("db",-6)),-80,12)
			player.max_distance = float(p.get("distance",12 if key=="sound3d" else 750))
			player.autoplay = p.get("autoplay",false)
			return player
		"hud":
			var hud := CanvasLayer.new()
			var panel: PanelContainer = child(hud,PanelContainer.new(),"Panel")
			panel.theme = _create("theme",p)
			panel.position = Vector2(24,24)
			var label: Label = child(panel,Label.new(),"Label")
			label.text = str(p.get("text","Objective"))
			return hud
		"particles2d","particles3d":
			return particles(key=="particles3d",amount,p)
		"animation_state","animation_blend":
			return animations(key,p)
		"joystick":
			return joystick(p)
		"interaction3d":
			var node := Node3D.new()
			var area: Area3D = child(node,Area3D.new(),"Interaction")
			var col: CollisionShape3D = child(area,CollisionShape3D.new(),"Shape")
			var shape := SphereShape3D.new()
			shape.radius = size
			col.shape = shape
			var script := GDScript.new()
			script.source_code = "extends Node3D\nsignal changed(value: bool)\n@export var checked := false\n@export var prompt := \"Interact\"\nfunc get_prompt_text() -> String:\n\treturn prompt\nfunc interact() -> bool:\n\tchecked = not checked\n\tchanged.emit(checked)\n\treturn checked\nfunc toggle() -> void:\n\tinteract()\n"
			if script.reload()!=OK:
				node.free()
				return null
			node.set_script(script)
			node.set("prompt",str(p.get("text","Interact")))
			return node
	reason = "Unknown recipe"
	return null

func particles(is_3d: bool,amount: int,p: Dictionary) -> Node:
	var preset := str(p.get("preset","sparks"))
	# lifetime, gravity, launch speed, spread, colour
	var options := {"fire":[1.1,0.45,1.5,14,"ff882d"],"smoke":[3.0,0.22,0.7,22,"839099"],
		"sparks":[0.7,-9.0,4.0,40,"ffc86c"],"rain":[1.1,-5.0,7.5,4,"a8d4fa"],
		"snow":[4.0,-0.25,0.6,13,"e8f8ff"],"explosion":[0.8,-1.9,5.2,180,"ffb63e"]}
	if not options.has(preset):
		reason = "Unknown particle preset"
		return null
	var def: Array = options[preset]
	var emitter = GPUParticles3D.new() if is_3d else GPUParticles2D.new()
	var mat := ParticleProcessMaterial.new()
	var scale := 1.0 if is_3d else 75.0
	var fall := preset in ["rain","snow"]
	var up := 1.0 if is_3d else -1.0
	mat.particle_flag_disable_z = not is_3d
	mat.direction = Vector3(0,-up if fall else up,0)
	mat.gravity = Vector3(0,float(def[1])*up*scale,0)
	mat.initial_velocity_min = float(def[2])*scale*0.7
	mat.initial_velocity_max = float(def[2])*scale
	mat.spread = def[3]
	mat.color = tint(p,Color(def[4]))
	var ramp := Gradient.new()
	ramp.set_color(0,Color.WHITE)
	ramp.set_color(1,Color(1,1,1,0))
	var texture := GradientTexture1D.new()
	texture.gradient = ramp
	mat.color_ramp = texture
	if fall:
		mat.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
		mat.emission_box_extents = Vector3(3,.1,3)*scale
	emitter.amount = amount
	emitter.lifetime = float(def[0])
	emitter.process_material = mat
	emitter.one_shot = preset=="explosion"
	emitter.explosiveness = 1.0 if emitter.one_shot else 0.0
	if is_3d:
		var quad := QuadMesh.new()
		quad.size = Vector2(.035,.14) if preset=="rain" else Vector2.ONE*(.4 if preset=="smoke" else .09)
		var paint := StandardMaterial3D.new()
		paint.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		paint.billboard_mode = BaseMaterial3D.BILLBOARD_PARTICLES
		paint.vertex_color_use_as_albedo = true
		paint.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		quad.material = paint
		emitter.draw_pass_1 = quad
	else:
		mat.scale_min = 2.0
		mat.scale_max = 5.0
	return emitter

func animations(key: String,p: Dictionary) -> Node:
	var root := Node3D.new()
	var player: AnimationPlayer = child(root,AnimationPlayer.new(),"AnimationPlayer")
	var library := AnimationLibrary.new()
	var tree: AnimationTree = child(root,AnimationTree.new(),"AnimationTree")
	tree.anim_player = NodePath("../AnimationPlayer")
	var blend := AnimationNodeBlendSpace1D.new()
	var machine := AnimationNodeStateMachine.new()
	var state: bool = key=="animation_state"
	var clips: Array = p.get("clips",["Idle","Walk","Run"])
	if clips.size()<2 or clips.size()>16:
		reason = "Expected 2..16 clips"
		root.free()
		return null
	blend.min_space = 0
	blend.max_space = clips.size()-1
	for i in clips.size():
		var id := str(clips[i])
		var clip := Animation.new()
		clip.length = 1.0
		clip.loop_mode = Animation.LOOP_LINEAR
		library.add_animation(id,clip)
		var node := AnimationNodeAnimation.new()
		node.animation = id
		if state:
			machine.add_node(id,node,Vector2(220+i*180,100))
			var trans := AnimationNodeStateMachineTransition.new()
			trans.xfade_time = 0.2
			if i==0:
				trans.advance_mode = AnimationNodeStateMachineTransition.ADVANCE_MODE_AUTO
			machine.add_transition("Start" if i==0 else clips[i-1],id,trans)
			if i>0:
				machine.add_transition(id,clips[i-1],AnimationNodeStateMachineTransition.new())
		else:
			if Engine.get_version_info().hex>=0x040800:
				blend.call("add_blend_point",node,float(i),-1,id)
			else:
				blend.add_blend_point(node,float(i))
	player.add_animation_library("",library)
	tree.tree_root = machine if state else blend
	return root

func joystick(p: Dictionary) -> Node:
	var input := Control.new()
	input.custom_minimum_size = Vector2(180,180)
	input.size = input.custom_minimum_size
	var script := GDScript.new()
	script.source_code = """extends Control
signal changed(axis: Vector2)
var axis := Vector2.ZERO
var finger := -1
func _gui_input(ev):
	if ev is InputEventScreenTouch:
		if finger == -1 and ev.pressed:
			finger = ev.index
		if finger != ev.index:
			return
		if not ev.pressed:
			finger = -1
	elif ev is InputEventScreenDrag:
		if ev.index != finger:
			return
	else:
		return
	axis = ((ev.position-size*0.5)/maxf(1.0,size.x*0.38)).limit_length() if finger>=0 else Vector2.ZERO
	changed.emit(axis)
	queue_redraw()
	accept_event()
func _draw():
	draw_circle(size*0.5,size.x*0.49,Color(0.12,0.17,0.23,0.55))
	draw_circle(size*0.5+axis*size.x*0.38,size.x*0.1,Color(0.82,0.98,0.98,0.9))
"""
	if script.reload()!=OK:
		input.free()
		return null
	input.set_script(script)
	input.position = Vector2(float(p.get("x",24)),float(p.get("y",24)))
	return input
