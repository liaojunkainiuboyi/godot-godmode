@tool
extends RefCounted

# Optional Streamable HTTP subset in EditorPlugin. It has a different
# credential from the private bridge and no eval. Previewing explicitly
# runs trusted project code and is enabled only by the play profile.
const Codec = preload("variant_codec.gd")
const MODERN := "2026-07-28"
const PROTO := "io.modelcontextprotocol/protocolVersion"
const CAPS := "io.modelcontextprotocol/clientCapabilities"
const IDENTITY := {"name":"godot-pipeline-editor","version":"3.1.0"}
const VERSIONS := ["2025-11-25","2025-06-18","2025-03-26"]
const Studio = preload("editor_studio.gd")
var studio := false
var headless := false
var ROUTES := {
	"godot_state":["Inspect project title, entry scene, engine, renderer, viewport, opened scenes, selection and edit revision.",{}],
	"godot_scene":["Read the active scene tree with transforms up to a bounded depth.",{"depth":"integer"}],
	"godot_node":["Read inspector values and signals for one node under the scene root.",{"path":"string"}],
	"godot_resources":["List editor-indexed project resources with an optional extension filter.",{"ext":"string","limit":"integer"}],
	"godot_api":["Query ClassDB class names, members, methods, arguments and return types.",{"class":"string","query":"string","limit":"integer","inherit":"boolean"}],
	"godot_view":["Read a 3D or 2D editor viewport as inline PNG without writing a file.",{"view":"string","max_resolution":"integer"}],
	"godot_batch":["Preview or apply create, set or delete steps in one undo action. Apply requires current revision.",{"steps":"array","apply":"boolean","revision":"string"}],
	"godot_history":["Undo or redo one action at the current scene revision.",{"action":"string","revision":"string"}],
	"godot_game_start":["Launch the project's saved main scene in a separate game process. Use confirm=true for a trusted project. Poll game_status for ready.",{"confirm":"boolean"}],
	"godot_game_status":["Inspect this editor's game, readiness, frame counters and session instance.",{}],
	"godot_game_tree":["Search the running scene by node name or class. Returns bounded absolute paths and positions.",{"instance":"string","path":"string","query":"string","limit":"integer"}],
	"godot_game_get":["Read a public node property in the running scene.",{"instance":"string","path":"string","prop":"string"}],
	"godot_game_view":["Capture the actual game viewport as an inline PNG without writing a file.",{"instance":"string","max_resolution":"integer"}],
	"godot_game_logs":["Read the live game's recent messages on engines with Logger support.",{"instance":"string","limit":"integer"}],
	"godot_game_perf":["Read the live game's performance counters.",{"instance":"string"}],
	"godot_game_ui":["Find visible game controls and their viewport rectangles.",{"instance":"string"}],
	"godot_game_click":["Activate one visible control at its exact scene path.",{"instance":"string","path":"string"}],
	"godot_game_input":["Send one action (press, release, hold) or key (press, release, tap), or move/click/wheel the mouse at x,y.",{"instance":"string","action":"string","key":"string","mode":"string","mouse":"string","button":"string","x":"integer","y":"integer","duration_ms":"integer"}],
	"godot_game_pause":["Pause or resume the preview.",{"instance":"string","enabled":"boolean"}],
	"godot_game_step":["Advance 1 to 120 real physics ticks. Leaves the game paused.",{"instance":"string","frames":"integer"}],
	"godot_game_stop":["Close the owned preview channel. Poll game_status until stopped.",{"instance":"string"}]
}
var WRITES := ["godot_batch","godot_history",
	"godot_game_start","godot_game_click","godot_game_input","godot_game_pause","godot_game_step","godot_game_stop"]
var REQUIRED := {"godot_batch":["steps"],"godot_history":["action","revision"],
	"godot_game_start":["confirm"],
	"godot_game_tree":["instance"],
	"godot_game_get":["instance","path","prop"],
	"godot_game_view":["instance"],
	"godot_game_logs":["instance"],
	"godot_game_perf":["instance"],
	"godot_game_ui":["instance"],
	"godot_game_click":["instance","path"],
	"godot_game_input":["instance"],
	"godot_game_pause":["instance","enabled"],
	"godot_game_step":["instance","frames"],
	"godot_game_stop":["instance"]}
var secret := PackedByteArray()
var writable := false
var play: RefCounted

func available(key: String) -> bool:
	if headless and key in ["godot_view","godot_dialogs","godot_script_buffer","godot_script_open"]:
		return false
	if key.begins_with("godot_game_"):
		return play!=null
	return key not in WRITES or writable

func setup(protected: bool, dedicated: bool = false) -> bool:
	headless = dedicated
	var mode := OS.get_environment("GP_EMBEDDED_MCP")
	var bearer := OS.get_environment("GP_EMBEDDED_BEARER")
	OS.unset_environment("GP_EMBEDDED_BEARER")
	OS.unset_environment("GP_EMBEDDED_MCP")
	if mode.is_empty() or (headless and mode=="play"):
		return false
	if mode not in ["read","edit","play","studio"] or bearer.length()!=64 or not bearer.is_valid_hex_number(false):
		push_warning("Editor MCP disabled. Expected read, edit, play or studio mode and a 64-digit hex credential.")
		return false
	secret = ("Bearer "+bearer).to_utf8_buffer()
	studio = mode=="studio" and not protected
	writable = (mode=="edit" or studio) and not protected
	if studio:
		ROUTES.merge(Studio.ROUTES)
		REQUIRED.merge(Studio.REQUIRED)
		WRITES.append_array(Studio.WRITES)
	if not headless and (mode=="play" or studio) and not protected:
		play = preload("editor_play.gd").new()
	return true

func gate(headers: Dictionary,port: int,verb: String) -> int:
	var host := "127.0.0.1:"+str(port)
	if headers.get("host")!=host or headers.get("origin","http://"+host)!="http://"+host:
		return 403
	var auth := str(headers.get("authorization","")).to_utf8_buffer()
	if secret.is_empty() or auth.size()!=secret.size() or not Crypto.new().constant_time_compare(secret,auth):
		return 401
	if verb!="POST":
		return 405
	var accept := str(headers.get("accept","")).to_lower()
	if not accept.contains("application/json") or not accept.contains("text/event-stream"):
		return 406
	if str(headers.get("content-type","")).to_lower().get_slice(";",0).strip_edges()!="application/json":
		return 415
	return 200

func specs() -> Array:
	var items := []
	for key in ROUTES:
		if not available(key):
			continue
		var spec: Array = ROUTES[key]
		var props := {}
		for k in spec[1]:
			props[k] = {"type":spec[1][k]}
			if spec[1][k]=="text":
				props[k] = {"type":"string","maxLength":131072}
			elif spec[1][k]=="scalar":
				props[k] = {"anyOf":[{"type":"boolean"},{"type":"number"},{"type":"string"}]}
			elif k=="paths":
				props[k]["items"] = {"type":"string"}
			elif k=="pos":
				props[k]["items"] = {"type":"number"}
			elif k=="steps":
				props[k]["items"] = {"type":"object","required":["op"],"properties":{"op":{"type":"string","enum":["create","set","delete"]}}}
			elif k=="action" and key=="godot_history":
				props[k]["enum"] = ["undo","redo"]
			elif k=="mode":
				props[k]["enum"] = ["press","release","hold","tap"]
			elif k=="mouse":
				props[k]["enum"] = ["move","click","wheel"]
			elif k=="button":
				props[k]["enum"] = ["left","right","middle"]
			elif k=="view":
				props[k]["enum"] = ["2d","3d"]
		items.append({"name":key,"description":spec[0],"inputSchema":{"type":"object","properties":props,
			"required":REQUIRED.get(key,[]),"additionalProperties":false},
			"annotations":{"readOnlyHint":key not in WRITES,"destructiveHint":key in WRITES,"openWorldHint":(key.begins_with("godot_game_") and key in WRITES) or (studio and key in Studio.WRITES)}})
	return items

func fail(message: String,code := -32602) -> Dictionary:
	return {"error":{"code":code,"message":message}}

func value(data: Dictionary,image := "",encoded := false) -> Dictionary:
	var body: Dictionary = data if encoded else Codec.encode(data,false)
	var failed := data.has("errorCode")
	body["ok"] = not failed
	var content := [{"type":"text","text":JSON.stringify(body,"",false,true)}]
	if image:
		content.append({"type":"image","mimeType":"image/png","data":image})
	return {"result":{"isError":failed,"content":content,"structuredContent":body}}

func api(args: Dictionary) -> Dictionary:
	var kind: String = args.get("class","")
	var query: String = args.get("query","").to_lower()
	var limit := clampi(int(args.get("limit",60)),1,256)
	var count := 0
	var items := []
	if not kind:
		for k in ClassDB.get_class_list():
			if not k.to_lower().contains(query):
				continue
			count += 1
			if items.size()<limit:
				items.append(k)
	else:
		if not ClassDB.class_exists(kind):
			return value({"errorCode":"UNKNOWN_CLASS","message":kind})
		var local_only: bool = not args.get("inherit",true)
		var sections := {"method":ClassDB.class_get_method_list(kind,local_only),
			"signal":ClassDB.class_get_signal_list(kind,local_only),"property":ClassDB.class_get_property_list(kind,local_only)}
		for section in sections:
			for m in sections[section]:
				var label := str(m.name)
				if not label.to_lower().contains(query) or label.begins_with("_"):
					continue
				count += 1
				if items.size()>=limit:
					continue
				var item := {"name":label,"kind":section}
				if m.has("type"):
					item["type"] = type_string(m.type)
				if m.has("return"):
					item["returns"] = type_string(m["return"].type)
				if m.has("args"):
					item["args"] = []
					for p in m.args:
						item.args.append({"name":str(p.name),"type":type_string(p.type)})
				items.append(item)
	return value({"count":count,"items":items,"truncated":count>items.size()})

func revision(plugin: EditorPlugin) -> String:
	var root := EditorInterface.get_edited_scene_root()
	if not root:
		return ""
	var undo := plugin.get_undo_redo()
	var history := undo.get_history_undo_redo(undo.get_object_history_id(root))
	return str(root.get_instance_id())+"-"+str(history.get_version() if history else 0)

func view(args: Dictionary) -> Dictionary:
	var kind: String = args.get("view","3d")
	if kind not in ["2d","3d"]:
		return fail("Expected 2d or 3d viewport")
	var vp := EditorInterface.get_editor_viewport_3d(0) if kind=="3d" else EditorInterface.get_editor_viewport_2d()
	var img: Image = vp.get_texture().get_image() if vp and vp.get_texture() else null
	if not img or img.is_empty():
		return value({"errorCode":"NO_IMAGE","message":"Open the requested viewport first"})
	if img.get_format() not in [Image.FORMAT_RGB8,Image.FORMAT_RGBA8]:
		img.convert(Image.FORMAT_RGB8)
		img.linear_to_srgb()
	var ratio := float(clampi(int(args.get("max_resolution",960)),64,1600))/maxi(img.get_width(),img.get_height())
	if ratio<1:
		img.resize(maxi(1,roundi(img.get_width()*ratio)),maxi(1,roundi(img.get_height()*ratio)),Image.INTERPOLATE_LANCZOS)
	return value({"view":kind,"width":img.get_width(),"height":img.get_height()},Marshalls.raw_to_base64(img.save_png_to_buffer()))

# Mirror validation takes place only after parsing the body. No connection
# state or credentials are carried into another request, including keep-alive.
func _name_matches(raw,expected: String) -> bool:
	if not raw is String:
		return false
	if raw.begins_with("=?base64?") and raw.ends_with("?="):
		return raw == "=?base64?"+Marshalls.raw_to_base64(expected.to_utf8_buffer())+"?="
	return raw==expected

func transport(request:Dictionary,h:Dictionary,dispatch:Callable,plugin:EditorPlugin) -> Dictionary:
	var p: Dictionary = request.get("params",{})
	var meta = p.get("_meta",{})
	var ver = h.get("mcp-protocol-version",VERSIONS[0])
	var method: String = request.method
	var modern: bool = method=="server/discover" or ver not in VERSIONS or h.has("mcp-method") or h.has("mcp-name") or (meta is Dictionary and (meta.has(PROTO) or meta.has(CAPS)))
	if not modern:
		return await handle(request,dispatch,plugin)
	if not meta is Dictionary or not meta.get(PROTO) is String or not meta.get(CAPS) is Dictionary:
		return {"status":400,"error":{"code":-32602,"message":"Expected per-request metadata"}}
	var named := method in ["tools/call","resources/read","prompts/get"]
	var label = p.get("uri" if method=="resources/read" else "name")
	if named and not label is String:
		return {"status":400,"error":{"code":-32602,"message":"Missing name or URI"}}
	if not h.has("mcp-protocol-version") or h.get("mcp-method")!=method or ver!=meta[PROTO] or (named and not _name_matches(h.get("mcp-name"),label)) or (not named and h.has("mcp-name")):
		return {"status":400,"error":{"code":-32020,"message":"Missing or mismatched MCP headers"}}
	var supported: Array = [MODERN]
	supported.append_array(VERSIONS)
	if ver!=MODERN:
		return {"status":400,"error":{"code":-32022,"message":"Unsupported protocol version","data":{"requested":ver,"supported":supported}}}
	var response: Dictionary
	if method=="server/discover":
		var caps := {"tools":{}}
		if studio:
			caps.merge({"resources":{},"prompts":{}})
		response={"result":{"supportedVersions":supported,"capabilities":caps}}
	elif method=="initialize":
		response=fail("Use server/discover",-32601)
	else:
		response=await handle(request,dispatch,plugin)
	if response.has("error"):
		if response.error.code==-32601:
			response.status=404
		if response.error.code==-32002:
			response.error.code=-32602
	else:
		response.result.resultType="complete"
		response.result._meta={"io.modelcontextprotocol/serverInfo":IDENTITY}
		if method in ["tools/list","resources/list","resources/templates/list","resources/read","prompts/list","server/discover"]:
			response.result.ttlMs=60000 if method in ["server/discover","tools/list","prompts/list"] else 0
			response.result.cacheScope="private"
	return response

func handle(request: Dictionary,dispatch: Callable,plugin: EditorPlugin) -> Dictionary:
	var p: Dictionary = request.get("params",{})
	match request.method:
		"initialize":
			var v: String = str(p.get("protocolVersion",""))
			var capabilities := {"tools":{"listChanged":false}}
			if studio:
				capabilities.merge({"resources":{"listChanged":false,"subscribe":false},"prompts":{"listChanged":false}})
			return {"result":{"protocolVersion":v if v in VERSIONS else VERSIONS[0],
				"serverInfo":IDENTITY,"capabilities":capabilities}}
		"resources/list","resources/read","resources/templates/list","prompts/get","prompts/list":
			if not studio:
				return fail("Unknown method",-32601)
			return await Studio.new().context(request.method,p,plugin,dispatch,self)
		"ping":
			return {"result":{}}
		"tools/list":
			return {"result":{"tools":specs()}}
		"tools/call":
			pass
		_:
			return fail("Unknown method",-32601)
	var name := str(p.get("name",""))
	if not ROUTES.has(name) or not available(name):
		return fail("Unknown or unavailable tool")
	if not p.get("arguments",{}) is Dictionary:
		return fail("Expected tool arguments")
	var args: Dictionary = p.get("arguments",{})
	var schema: Dictionary = ROUTES[name][1]
	for k in REQUIRED.get(name,[]):
		if not args.has(k):
			return fail("Missing "+k)
	for k in args:
		var a = args[k]
		match schema.get(k):
			"integer":
				if typeof(a) not in [TYPE_INT,TYPE_FLOAT] or not is_finite(a) or absf(a)>100000 or a!=floor(a):
					return fail("Expected bounded integer "+k)
			"string":
				if not a is String or a.length()>1024:
					return fail("Expected short string "+k)
			"text":
				if not a is String or a.length()>131072:
					return fail("Expected source text "+k)
			"scalar":
				if typeof(a) not in [TYPE_STRING,TYPE_BOOL,TYPE_FLOAT,TYPE_INT] or (a is String and a.length()>4096) or (a is float and not is_finite(a)):
					return fail("Expected finite scalar "+k)
			"array":
				if not a is Array:
					return fail("Expected array "+k)
			"boolean":
				if not a is bool:
					return fail("Expected boolean "+k)
			_:
				return fail("Unexpected field "+k)
	if name.begins_with("godot_game_"):
		var game: Dictionary = await play.request(name.trim_prefix("godot_game_"),args,plugin)
		var image := str(game.get("png",""))
		game.erase("png")
		return value(game,image,true)
	if studio and name in WRITES and play and play.pid>0:
		return value({"errorCode":"BUSY","message":"Stop the owned game before editing"})
	if name in WRITES and (name=="godot_history" or args.get("apply",false)) and name!="godot_script_patch":
		if not args.get("revision") or args.revision!=revision(plugin):
			return value({"errorCode":"CONFLICT","message":"Read the current scene revision before editing"})
	var data: Dictionary
	if studio and name in Studio.ROUTES:
		data = await Studio.new().run(name.trim_prefix("godot_"),args,plugin,dispatch,self)
		data["revision"] = revision(plugin)
		return value(data)
	match name:
		"godot_state":
			data = await dispatch.call("workshop.state",{})
			data["revision"] = revision(plugin)
			data["writes"] = writable
			data["play"] = play!=null
		"godot_scene":
			data = await dispatch.call("scene.tree",{"max_depth":clampi(int(args.get("depth",5)),0,24),"include_transforms":true})
		"godot_node":
			var target := {"path":args.get("path",".")}
			data = await dispatch.call("node.get",target)
			if not data.has("errorCode"):
				data.merge(await dispatch.call("signal.list",target))
		"godot_resources":
			data = await dispatch.call("resource.list",{"ext":args.get("ext","")})
			if data.has("files"):
				data.files = data.files.slice(0,clampi(int(args.get("limit",128)),1,1024))
		"godot_api":
			return api(args)
		"godot_view":
			return view(args)
		"godot_batch":
			for step in args.steps:
				if not step is Dictionary or step.get("op") not in ["create","set","delete"]:
					return fail("Expected create, set or delete")
				var props: Dictionary = {}
				if step.op=="create":
					if not step.get("props",{}) is Dictionary:
						return fail("Expected property map")
					props = step.get("props",{})
				if step.op=="set":
					props[str(step.get("prop",""))] = step.get("value")
				for key in props:
					if key in ["rotation_degrees","position","rotation","scale"] and props[key] is Array:
						for component in props[key]:
							if typeof(component) not in [TYPE_FLOAT,TYPE_INT] or not is_finite(component):
								return fail("Expected finite vector components")
			data = await dispatch.call("workshop.batch",{"options":args})
			data["revision"] = revision(plugin)
		"godot_history":
			if args.action not in ["undo","redo"]:
				return fail("Expected undo or redo")
			data = await dispatch.call("editor."+args.action,{})
			data["revision"] = revision(plugin)
	return value(data)
