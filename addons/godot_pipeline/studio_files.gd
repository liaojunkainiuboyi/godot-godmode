@tool
extends RefCounted

const TEXT := ["gd","cs","gdshader","gdshaderinc","tscn","tres"]
const MAX_TEXT := 524288
const MAX_TOTAL := 4194304

static func error(message: String,kind := "INVALID_ARGUMENT") -> Dictionary:
	return {"errorCode":kind,"message":message}

# A project-relative path must stay local even through a Windows junction
# or symbolic link. Never read dot directories, bridge state, imports or keys.
static func allowed(file: String,directory := false) -> bool:
	if file=="res://":
		return directory
	if not file.begins_with("res://") or "\\" in file or ":" in file.substr(6) or file.length()>1024:
		return false
	var parent := "res://"
	for part in file.substr(6).split("/"):
		if not part or part.begins_with(".") or part.ends_with(".") or part.strip_edges()!=part or not part.is_valid_filename():
			return false
		var dir := DirAccess.open(parent)
		if not dir or dir.is_link(part):
			return false
		parent = parent.path_join(part)
	return DirAccess.dir_exists_absolute(file) if directory else FileAccess.file_exists(file)

static func safe_text(file: String) -> bool:
	return file.get_extension().to_lower() in TEXT and allowed(file)

static func text_of(file: String) -> Dictionary:
	if not safe_text(file):
		return error("Expected an existing project script, shader, text scene or text resource")
	var stream := FileAccess.open(file,FileAccess.READ)
	if not stream or stream.get_length()>MAX_TEXT:
		return error("Expected a readable project file of at most 512 KiB")
	var data := stream.get_as_text()
	stream.close()
	return {"file":file,"content":data,"sha256":FileAccess.get_sha256(file)}

func validate(file: String,body: String) -> Dictionary:
	if not file.ends_with(".gd") or not allowed(file) or body.length()>131072 or not body.strip_edges():
		return error("Use an existing project .gd file and at most 131072 source characters")
	# Keep the temporary script separate. Never take over a cached script's
	# resource path, attach it to an editor object, or save it to disk.
	# Reserve the real file's GDScript cache entry before compiling a draft.
	# Otherwise an unopened file could later resolve to the temporary source.
	var owner := ResourceLoader.load(file,"GDScript") as GDScript
	if not owner:
		return error("Cannot resolve original GDScript","COMPILATION_ERROR")
	var test := GDScript.new()
	# A global class_name and relative preloads require the source file's
	# own identity. Set its path without replacing ResourceLoader's entry.
	test.set_path_cache(file)
	# In Godot 4.4 GDScript also holds a separate parser path. Assign the
	# same path *after* set_path_cache so Resource keeps the cached owner.
	test.resource_path = file
	test.source_code = body
	var status := test.reload()
	if ResourceLoader.load(file,"GDScript")!=owner:
		return error("Original GDScript changed during validation","CONFLICT")
	var result := {"file":file,"valid":status==OK,"engine_code":status,"hash":body.sha256_text(),"saved":false}
	if status!=OK:
		result.merge(error("GDScript compiler returned "+error_string(status)+". See the editor log.","COMPILATION_ERROR"))
	return result

func patch(o: Dictionary) -> Dictionary:
	var current := EditorInterface.get_script_editor()
	var area := current.get_current_editor()
	var script := current.get_current_script()
	if not script or not area or not area.get_base_editor() is TextEdit or script.resource_path!=o.file or not safe_text(o.file) or o.file.begins_with("res://addons/"):
		return error("Open the exact local GDScript in the editor first")
	var edit := area.get_base_editor() as TextEdit
	if not edit.editable or edit.get_caret_count()!=1 or edit.text.sha256_text()!=o.expected:
		return error("Script buffer changed or has multiple carets","CONFLICT")
	var before: String = o.before
	var start := edit.text.find(before)
	if before.is_empty() or start<0 or edit.text.find(before,start+1)>=0 or before==o.after:
		return error("Expected one unique nonempty source fragment and a different replacement")
	var prefix := edit.text.left(start)
	var end := start+before.length()
	var through := edit.text.left(end)
	var body: String = prefix+o.after+edit.text.substr(end)
	var result := validate(o.file,body)
	if not result.get("valid",false):
		return result
	var first := prefix.count("\n")
	var last := through.count("\n")
	result.merge({"before":o.expected,"line":first+1,"applied":false,"undoable":true})
	if o.get("apply",false):
		if edit.text.sha256_text()!=o.expected:
			return error("Script buffer changed","CONFLICT")
		edit.begin_complex_operation()
		edit.select(first,prefix.length()-prefix.rfind("\n")-1,last,through.length()-through.rfind("\n")-1)
		edit.insert_text_at_caret(o.after)
		edit.end_complex_operation()
		result.applied = edit.text==body
		if not result.applied:
			result.merge(error("Unexpected new buffer. Inspect before retrying.","UNCERTAIN"))
	return result

func lookup(value: String) -> Dictionary:
	var file := value
	var id := -1
	if value.begins_with("uid://"):
		id = ResourceUID.text_to_id(value)
		if id<0 or not ResourceUID.has_id(id):
			return error("Unresolved UID","NOT_FOUND")
		file = ResourceUID.get_id_path(id)
	if not allowed(file):
		return error("Expected indexed project asset","NOT_FOUND")
	if id<0:
		id = ResourceLoader.get_resource_uid(file)
	return {"path":file,"uid":ResourceUID.id_to_text(id) if id>=0 else "","resolved":id>=0 and ResourceUID.has_id(id)}

func search(o: Dictionary,files: Array,limit: int) -> Dictionary:
	var q := str(o.query)
	var ext := str(o.get("ext","")).to_lower().trim_prefix(".")
	if not q.strip_edges() or (ext and ext not in TEXT):
		return error("Expected literal query in project scripts, shaders or text scenes")
	var rows := []
	var skipped := 0
	var total := 0
	var scanned := 0
	for f in files:
		var file := str(f)
		if file.get_extension() not in TEXT or (ext and file.get_extension()!=ext) or file.begins_with("res://addons/"):
			continue
		if total>=MAX_TOTAL or scanned>=256 or rows.size()>=limit:
			return {"scanned":scanned,"skipped":skipped,"matches":rows,"truncated":true}
		var data := text_of(file)
		if not data.has("content"):
			skipped += 1
			continue
		total += data.content.to_utf8_buffer().size()
		scanned += 1
		var number := 0
		for line in data.content.split("\n"):
			number += 1
			var col: int = line.findn(q)
			if col>=0:
				rows.append({"file":file,"line":number,"column":col+1,"text":line.substr(maxi(0,col-100),300)})
				if rows.size()>=limit:
					return {"scanned":scanned,"skipped":skipped,"matches":rows,"truncated":true}
	return {"scanned":scanned,"skipped":skipped,"matches":rows,"truncated":false}

func run(op: String,o: Dictionary,dispatch: Callable,limit: int) -> Dictionary:
	var file := str(o.get("file",""))
	var query := str(o.get("query",""))
	var rows := []
	match op:
		"find_methods":
			var cls := str(o.get("class",""))
			if not query.strip_edges() or (cls and not ClassDB.class_exists(cls)):
				return error("Choose an existing optional class and a nonempty method query")
			var classes := PackedStringArray([cls]) if cls else ClassDB.get_class_list()
			classes.sort()
			for kind in classes:
				for m in ClassDB.class_get_method_list(kind,true):
					if not str(m.name).begins_with("_") and str(m.name).findn(query)>=0:
						rows.append({"class":kind,"method":str(m.name),"args":m.args.size(),"return":type_string(m["return"].type)})
						if rows.size()>=limit:
							return {"matches":rows,"truncated":true}
			return {"matches":rows,"truncated":false}
		"project_setting":
			if o.key not in ["application/config/name","application/config/version","application/run/main_scene","physics/common/physics_ticks_per_second","physics/3d/default_gravity","physics/2d/default_gravity","display/window/size/viewport_width","display/window/size/viewport_height","rendering/renderer/rendering_method","rendering/renderer/rendering_method.mobile","display/window/stretch/mode","display/window/vsync/vsync_mode"]:
				return error("Choose a documented non-sensitive project setting")
			return {"key":o.key,"value":ProjectSettings.get_setting(o.key,null),"present":ProjectSettings.has_setting(o.key)}
		"input_map":
			for info in ProjectSettings.get_property_list():
				var key := str(info.name)
				if not key.begins_with("input/") or (query and key.findn(query)<0):
					continue
				var raw = ProjectSettings.get_setting(key)
				if not raw is Dictionary or not raw.has("events"):
					continue
				var bindings := []
				for e in raw.events:
					if e is InputEvent:
						bindings.append(e.as_text())
				rows.append({"action":key.trim_prefix("input/"),"deadzone":raw.get("deadzone",0.5),"events":bindings})
				if rows.size()>=limit:
					break
			return {"actions":rows,"truncated":rows.size()>=limit}
		"dependencies":
			if not allowed(file) or not ResourceLoader.exists(file):
				return error("Expected a project resource")
			var deps := ResourceLoader.get_dependencies(file)
			for d in deps:
				var parts := str(d).split("::")
				var target := str(parts[0])
				var uri := target if target.begins_with("uid://") else ""
				if uri:
					var id := ResourceUID.text_to_id(uri)
					target = ResourceUID.get_id_path(id) if id>=0 and ResourceUID.has_id(id) else str(parts[2]) if parts.size()>=3 else ""
				rows.append({"uid":uri,"path":target,"exists":allowed(target)})
				if rows.size()>=limit:
					break
			return {"file":file,"items":rows,"count":deps.size(),"truncated":deps.size()>rows.size()}
		"uid":
			return lookup(o.value)
		"directory":
			var folder := str(o.get("path","res://"))
			if folder!="res://":
				folder = folder.trim_suffix("/")
			if not allowed(folder,true):
				return error("Expected a local project directory")
			var dir := EditorInterface.get_resource_filesystem().get_filesystem_path(folder)
			if not dir:
				return error("Directory not indexed yet")
			for i in mini(limit,dir.get_subdir_count()):
				rows.append({"path":dir.get_subdir(i).get_path(),"directory":true})
			for i in mini(limit-rows.size(),dir.get_file_count()):
				rows.append({"path":dir.get_file_path(i),"type":dir.get_file_type(i),"directory":false})
			var count := dir.get_file_count()+dir.get_subdir_count()
			return {"items":rows,"count":count,"truncated":rows.size()<count}
		"search_files":
			var list: Dictionary = await dispatch.call("resource.list",{})
			return search(o,list.get("files",[]),limit)
		"source","script_validate":
			var data := text_of(file)
			if not data.has("content"):
				return data
			if op=="script_validate":
				return validate(file,o.get("text",data.content))
			var lines: PackedStringArray = data.content.split("\n")
			var first := clampi(int(o.get("line",1)),1,lines.size()+1)-1
			var content := "\n".join(lines.slice(first,mini(lines.size(),first+limit)))
			return {"file":file,"sha256":data.sha256,"line":first+1,"lines":lines.size(),"text":content.left(32768),
				"truncated":first+limit<lines.size() or content.length()>32768}
		"script_patch":
			return patch(o)
		"script_open":
			if file.get_extension() not in ["gd","cs"] or not allowed(file):
				return error("Expected project script")
			return await dispatch.call("workshop.script",{"options":{"path":o.file,"line":o.get("line",1)}})
	return error("Unknown project query")
