extends SceneTree

# Separate game process. Reuse the ordinary runtime's input and exact physics
# stepping, without opening an HTTP bridge for a preview-only game.
const Runtime = preload("runtime_bridge.gd")
const Codec = preload("variant_codec.gd")
const MAX_PACKET := 8 * 1024 * 1024

class PrivateServer extends "http_bridge.gd":
	func start(node: Node, _role: String, fn: Callable, instance: String = "") -> bool:
		host = node
		dispatch = fn
		instance_name = instance
		if not logger is LogTail:
			OS.call("add_logger",logger)
		return true
	func poll(_read_window := false) -> void:
		pass
	func close() -> void:
		if not logger is LogTail:
			OS.call("remove_logger",logger)
		dispatch = Callable()
		host = null

var socket := StreamPeerTCP.new()
var channel := PacketPeerStream.new()
var session := ""
var key := ""
var connecting := true
var active := false
var running := false
var bridge
var deadline := 0

func _initialize() -> void:
	key = OS.get_environment("GP_INTERNAL_PREVIEW_KEY")
	OS.unset_environment("GP_INTERNAL_PREVIEW_KEY")
	var port := 0
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--gp-instance="):
			session = arg.trim_prefix("--gp-instance=")
		elif arg.begins_with("--gp-preview-port="):
			port = int(arg.trim_prefix("--gp-preview-port="))
	if key.length()!=64 or not key.is_valid_hex_number(false) or port<1 or port>65535 or session.length()!=26 or not session.begins_with("direct"):
		quit(2)
		return
	if socket.connect_to_host("127.0.0.1",port)!=OK:
		quit(3)
		return
	channel.input_buffer_max_size = 65536
	channel.output_buffer_max_size = MAX_PACKET
	channel.stream_peer = socket
	deadline = Time.get_ticks_msec()+12000
	process_frame.connect(_poll)

func _send(message: Dictionary) -> void:
	var body := JSON.stringify(message,"",false,true).to_utf8_buffer()
	if body.size()>MAX_PACKET-64:
		body = JSON.stringify({"id":message.get("id"),"result":{"errorCode":"TOO_LARGE","message":"Choose a smaller query or image"}}).to_utf8_buffer()
	if channel.put_packet(body)!=OK:
		quit(4)

func _launch() -> void:
	bridge = get_first_node_in_group(&"_godot_pipeline_runtime")
	if not bridge:
		bridge = Runtime.new()
		bridge.name = "PreviewRuntime"
		bridge.server = PrivateServer.new()
		root.add_child(bridge)
	var target := str(ProjectSettings.get_setting("application/run/main_scene",""))
	if target.is_empty() or target=="res://addons/godot_pipeline/runtime_launcher.tscn" or change_scene_to_file(target)!=OK:
		quit(6)

func _poll() -> void:
	socket.poll()
	if not active and Time.get_ticks_msec()>deadline:
		quit(5)
		return
	if socket.get_status()==StreamPeerTCP.STATUS_CONNECTING:
		return
	if socket.get_status()!=StreamPeerTCP.STATUS_CONNECTED:
		quit()
		return
	if connecting:
		socket.set_no_delay(true)
		connecting = false
		_send({"pid":OS.get_process_id(),"instance":session,"key":key})
		key = ""
	if channel.get_available_packet_count()==0:
		return
	var data = JSON.parse_string(channel.get_packet().get_string_from_utf8())
	if not data is Dictionary:
		quit(7)
		return
	if not active:
		if data.get("accepted")!=true:
			quit(8)
			return
		active = true
		_launch()
		return
	if running:
		_send({"id":data.id,"result":{"errorCode":"BUSY","message":"A preview request is still running"}})
		return
	running = true
	var result: Dictionary = await _run(data.op,data.args)
	running = false
	_send({"id":data.id,"result":Codec.encode(result,false)})

func _node(path: String) -> Node:
	if not current_scene or ":" in path or ".." in path.split("/"):
		return null
	if path in ["",".",str(current_scene.get_path())]:
		return current_scene
	var found := current_scene.get_node_or_null(NodePath(path))
	return found if found and (found==current_scene or current_scene.is_ancestor_of(found)) else null

func _search(args: Dictionary) -> Dictionary:
	var source := _node(args.get("path","."))
	if not source:
		return {"errorCode":"NOT_FOUND","message":"Expected path inside the current scene"}
	var query := str(args.get("query",""))
	var limit := clampi(int(args.get("limit",128)),1,512)
	var stack: Array[Node] = [source]
	var rows := []
	var visited := 0
	while not stack.is_empty() and visited<25000 and rows.size()<limit:
		var node: Node = stack.pop_back()
		visited += 1
		if not query or str(node.name).findn(query)>=0 or node.get_class().findn(query)>=0:
			var row := {"path":str(node.get_path()),"class":node.get_class(),"name":str(node.name)}
			if node is Node3D or node is Node2D:
				row["global_position"] = node.global_position
			rows.append(row)
		for i in range(node.get_child_count()-1,-1,-1):
			stack.append(node.get_child(i))
	return {"nodes":rows,"visited":visited,"truncated":not stack.is_empty()}

func _view(args: Dictionary) -> Dictionary:
	await RenderingServer.frame_post_draw
	var img: Image = root.get_texture().get_image() if root.get_texture() else null
	if not img or img.is_empty():
		return {"errorCode":"NO_IMAGE","message":"No game frame available"}
	if img.get_format() not in [Image.FORMAT_RGB8,Image.FORMAT_RGBA8]:
		img.convert(Image.FORMAT_RGBA8)
		img.linear_to_srgb()
	var ratio := float(clampi(int(args.get("max_resolution",960)),64,1600))/maxi(img.get_width(),img.get_height())
	if ratio<1:
		img.resize(maxi(1,roundi(img.get_width()*ratio)),maxi(1,roundi(img.get_height()*ratio)),Image.INTERPOLATE_LANCZOS)
	return {"width":img.get_width(),"height":img.get_height(),"png":Marshalls.raw_to_base64(img.save_png_to_buffer())}

func _run(op: String, args: Dictionary) -> Dictionary:
	if not is_instance_valid(bridge) or not bridge.is_inside_tree():
		return {"errorCode":"UNAVAILABLE","message":"The preview bridge is no longer in the game"}
	var ticket := {"until":Time.get_ticks_msec()+5500,"cancelled":false}
	var p := {"_gp":ticket}
	match op:
		"status","perf":
			pass
		"tree":
			return _search(args)
		"wait":
			var until := Time.get_ticks_msec()+clampi(int(args.get("timeout_ms",1500)),1,4000)
			var node := _node(args.path)
			while not node and Time.get_ticks_msec()<until:
				await process_frame
				node = _node(args.path)
			if not node:
				return {"errorCode":"NOT_FOUND","message":"No matching node under the current scene before the deadline"}
			return {"path":str(node.get_path()),"class":node.get_class(),"name":str(node.name)}
		"contacts","probe","project":
			var target := _node(args.path)
			if not target:
				return {"errorCode":"NOT_FOUND","message":"Expected a scene node"}
			p["path"] = str(target.get_path())
			if op=="contacts":
				return await bridge._dispatch("runtime.contacts",p)
			if not target is Node3D:
				return {"errorCode":"INVALID_ARGUMENT","message":"Expected a 3D node"}
			if op=="probe":
				var stack: Array[Node] = [target]
				var visited := 0
				var meshes := 0
				while stack:
					var item: Node = stack.pop_back()
					visited += 1
					if item is MeshInstance3D:
						meshes += 1
					if meshes>128 or visited>1500:
						return {"errorCode":"TOO_LARGE","message":"Select a smaller 3D subtree"}
					stack.append_array(item.get_children())
				p["options"] = {"path":p.path,"camera_check":true,"probe":false,"require_collision":false}
				return await bridge._dispatch("world.asset",p)
			var vp := target.get_viewport()
			var camera := vp.get_camera_3d()
			if not camera:
				return {"errorCode":"NOT_FOUND","message":"No active camera in this viewport"}
			var origin: Vector3 = target.global_position
			var behind := camera.is_position_behind(origin)
			var pixel := camera.unproject_position(origin) if not behind else Vector2.ZERO
			return {"path":p.path,"behind":behind,"pixel":[pixel.x,pixel.y] if not behind else null,
				"in_frustum":camera.is_position_in_frustum(origin),"viewport":[vp.get_visible_rect().size.x,vp.get_visible_rect().size.y]}
		"pick":
			var camera := root.get_camera_3d()
			var xy := Vector2(args.x,args.y)
			if not camera or not root.get_visible_rect().has_point(xy):
				return {"errorCode":"INVALID_ARGUMENT","message":"Choose an in-bounds camera pixel"}
			var a := camera.project_ray_origin(xy)
			var b := a+camera.project_ray_normal(xy)*clampf(float(args.get("distance",100)),1,10000)
			p["from"] = [a.x,a.y,a.z]
			p["to"] = [b.x,b.y,b.z]
			var picked: Dictionary = await bridge._dispatch("runtime.raycast",p)
			if picked.get("hit",false) and not _node(picked.get("path","")):
				return {"hit":false,"outside_scene":true}
			return picked
		"get","assert":
			var node := _node(args.path)
			var name := str(args.prop)
			if not node or not name.is_valid_identifier() or name.begins_with("_") or name.to_lower() in ["script","token","key","server","password","secret"]:
				return {"errorCode":"INVALID_ARGUMENT","message":"Expected a public property inside the game scene"}
			p["path"] = str(node.get_path())
			p["prop"] = name
			if op=="assert":
				var observed: Dictionary = await bridge._dispatch("runtime.get_prop",p)
				if observed.has("errorCode"):
					return observed
				var actual = observed.get("value")
				var same_type := typeof(actual)==typeof(args.expected) or (typeof(actual) in [TYPE_INT,TYPE_FLOAT] and typeof(args.expected) in [TYPE_INT,TYPE_FLOAT]) or (actual is StringName and args.expected is String)
				if not same_type or actual!=args.expected:
					return {"errorCode":"ASSERTION_FAILED","message":"Live property differs","path":p.path,"prop":name,"expected":args.expected,"actual":actual if same_type else null}
				return {"passed":true,"path":p.path,"prop":name,"value":actual}
			op = "get_prop"
		"view":
			return await _view(args)
		"ui":
			op = "ui_tree"
			p["only_visible"] = true
		"click":
			var target := _node(args.path)
			if not target is Control:
				return {"errorCode":"INVALID_ARGUMENT","message":"Select a Control under the current scene"}
			op = "ui_click"
			p["path"] = str(target.get_path())
		"input":
			var count := int(args.has("action"))+int(args.has("key"))+int(args.has("mouse"))
			if count!=1 or (args.has("mouse") and (not args.has("x") or not args.has("y"))):
				return {"errorCode":"INVALID_ARGUMENT","message":"Choose one action, key or mouse event with x and y"}
			for k in ["action","key","mouse","mode","x","y","button"]:
				if args.has(k):
					p[k] = args[k]
			p["duration_ms"] = clampi(int(args.get("duration_ms",100)),1,2000)
		"pause":
			p["enabled"] = args.enabled
		"step":
			if args.frames<1 or args.frames>120:
				return {"errorCode":"INVALID_ARGUMENT","message":"Step 1 to 120 physics ticks at a time"}
			p["frames"] = int(args.frames)
			p["kind"] = "physics"
		"logs":
			if not OS.has_method("add_logger"):
				return {"errorCode":"UNAVAILABLE","message":"Live preview logs require Godot Logger support"}
			p["limit"] = clampi(int(args.get("limit",50)),1,200)
		_:
			return {"errorCode":"INVALID_ARGUMENT","message":"Unrecognized preview operation"}
	return await bridge._dispatch("runtime."+op,p)
