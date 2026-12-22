@tool
extends RefCounted

const Files = preload("studio_files.gd")
const Geo = preload("geometry.gd")
const Workshop = preload("workshop.gd")

func disk(root: Node) -> Dictionary:
	if not root or not Files.allowed(root.scene_file_path):
		return Files.error("Open a saved scene to inspect its disk revision")
	var file := root.scene_file_path
	return {"file":file,"sha256":FileAccess.get_sha256(file),"text_scene":file.ends_with(".tscn"),
		"dirty":EditorInterface.call("get_unsaved_scenes").has(file) if EditorInterface.has_method("get_unsaved_scenes") else null}

func save(root: Node,expected: String,apply: bool,dispatch: Callable) -> Dictionary:
	var row := disk(root)
	if not row.get("text_scene",false) or row.file.begins_with("res://addons/"):
		return Files.error("Only a saved project .tscn can be saved directly")
	if not expected or row.sha256!=expected:
		return Files.error("Scene on disk changed","CONFLICT")
	row["applied"] = false
	if not apply:
		return row
	var folder := ProjectSettings.globalize_path("user://godot-pipeline/scene-backups")
	var old := ProjectSettings.globalize_path(row.file)
	var backup := folder.path_join(expected+".tscn.bak")
	if DirAccess.make_dir_recursive_absolute(folder)!=OK:
		return Files.error("Cannot create scene backup directory")
	if not FileAccess.file_exists(backup) and DirAccess.copy_absolute(old,backup)!=OK:
		return Files.error("Cannot back up the edited scene")
	if FileAccess.get_sha256(backup)!=expected or FileAccess.get_sha256(old)!=expected or root!=EditorInterface.get_edited_scene_root():
		return Files.error("Scene changed during backup","CONFLICT")
	var saved: Dictionary = await dispatch.call("editor.save_scene",{})
	if saved.has("errorCode"):
		saved["backup"] = backup
		return saved
	row.merge({"applied":true,"backup":backup,"after":FileAccess.get_sha256(old)},true)
	return row

func inspect(op: String,o: Dictionary,root: Node,host: EditorPlugin,dispatch: Callable,limit: int) -> Dictionary:
	if op=="statistics":
		var files: Dictionary = await dispatch.call("resource.list",{})
		var types := {}
		for file in files.get("files",[]):
			var ext := str(file).get_extension()
			types[ext] = types.get(ext,0)+1
		var classes := {}
		var nodes := 0
		if root:
			var list := [root]
			list.append_array(root.find_children("*","",true,false))
			nodes = list.size()
			for n in list:
				var kind := str(n.get_class())
				classes[kind] = classes.get(kind,0)+1
		return {"assets":files.get("count",0),"extensions":types,"nodes":nodes,"classes":classes}
	var source: Node = host._lookup(root,o.get("path",".")) if root else null
	if not source:
		return Files.error("Choose a node inside the active scene","NOT_FOUND")
	var pending: Array[Node] = [source]
	var rows := []
	var visited := 0
	var q := str(o.get("query",""))
	var cls := str(o.get("class",""))
	if cls and not ClassDB.class_exists(cls):
		return Files.error("Unknown engine class")
	while pending and visited<25000 and rows.size()<limit:
		var n: Node = pending.pop_back()
		visited += 1
		var rel := str(root.get_path_to(n))
		for i in range(n.get_child_count()-1,-1,-1):
			pending.append(n.get_child(i))
		match op:
			"find_nodes":
				var script: Script = n.get_script() as Script
				var file := script.resource_path if script else ""
				if (not cls or n.is_class(cls)) and (not q or (str(n.name)+" "+file+" "+n.get_class()).findn(q)>=0):
					rows.append({"path":rel,"class":n.get_class(),"script":file,"scene":n.scene_file_path,"index":n.get_index()})
			"signals":
				for signal_info in n.get_signal_list():
					if rows.size()>=limit:
						break
					for entry in n.get_signal_connection_list(signal_info.name):
						var dst: Object = entry.callable.get_object()
						if dst is Node and (dst==root or root.is_ancestor_of(dst)):
							rows.append({"source":rel,"signal":str(signal_info.name),"target":str(root.get_path_to(dst)),
								"method":str(entry.callable.get_method()),"persistent":bool(entry.flags&Object.CONNECT_PERSIST)})
							if rows.size()>=limit:
								break
			"mesh_info":
				if n is MeshInstance3D and n.mesh:
					var data := Geo.stats(n.mesh)
					var materials := []
					for i in mini(32,n.mesh.get_surface_count()):
						var mat: Material = n.get_active_material(i)
						materials.append({"slot":i,"name":mat.resource_name if mat else "","class":mat.get_class() if mat else "",
							"file":mat.resource_path if mat else ""})
					data.merge({"path":rel,"file":n.mesh.resource_path,"bounds":n.global_transform*n.get_aabb(),"materials":materials,
						"materials_truncated":n.mesh.get_surface_count()>32,"visible":n.is_visible_in_tree(),"lod_bias":n.lod_bias})
					rows.append(data)
	return {"items":rows,"visited":visited,"truncated":not pending.is_empty() or rows.size()>=limit}

func owned(root: Node,n: Node) -> bool:
	return n!=null and (n==root or n.owner==root)

func run(op: String,o: Dictionary,root: Node,host: EditorPlugin,dispatch: Callable) -> Dictionary:
	var apply: bool = o.get("apply",false)
	var file := str(o.get("file",""))
	if op=="open_scene":
		if not Files.allowed(file) or file.get_extension() not in ["tscn","scn"] or file.begins_with("res://addons/"):
			return Files.error("Choose a saved project scene")
		if not host._unsaved_scenes().is_empty():
			return Files.error("Save or undo unsaved scene edits before opening another scene","CONFLICT")
		return await dispatch.call("editor.open_scene",{"path":file})
	if not root:
		return Files.error("Choose an edited scene first")
	match op:
		"save_scene":
			return await save(root,o.expected,apply,dispatch)
		"select":
			if o.paths.size()>256 or o.paths.any(func(p): return not p is String or p.length()>1024):
				return Files.error("Select up to 256 scene paths")
			return await dispatch.call("workshop.select",{"options":o})
		"instance","recipe":
			if op=="instance" and (not Files.allowed(file) or file.get_extension().to_lower() not in ["tscn","scn","glb","gltf","fbx","obj"]):
				return Files.error("Expected a project scene or imported model")
			if o.has("pos") and (o.pos.size() not in [2,3] or o.pos.any(func(x): return typeof(x) not in [TYPE_INT,TYPE_FLOAT] or not is_finite(x) or absf(x)>1000000)):
				return Files.error("Use a bounded 2D or 3D position")
			return await dispatch.call("workshop."+op,{"options":o})
		"connect","disconnect":
			var src: Node = host._lookup(root,o.source)
			var dest: Node = host._lookup(root,o.target)
			if not owned(root,src) or not owned(root,dest) or not src.has_signal(o.signal):
				return Files.error("Choose local endpoints and an existing signal")
			var fn := Callable(dest,o.method)
			var on := op=="connect"
			var scripted: bool = dest.get_script()!=null and dest.get_script().has_script_method(o.method)
			if on and not scripted and (not fn.is_valid() or o.method not in ["show","hide","grab_focus","release_focus","play","stop","start","queue_redraw"]):
				return Files.error("Choose an existing script method or a supported UI or playback method")
			if src.is_connected(o.signal,fn)==on:
				return Files.error("Connection already in requested state","CONFLICT")
			if not on:
				var can_remove := false
				for link in src.get_signal_connection_list(o.signal):
					if link.callable==fn and link.flags&Object.CONNECT_PERSIST:
						can_remove = true
				if not can_remove:
					return Files.error("Only saved scene connections may be removed")
			if not apply:
				return {"applied":false,"would_connect":on}
			var result: Dictionary = await dispatch.call("signal."+op,o)
			result["applied"] = result.get("connected",null)==on
			return result
	var n: Node = host._lookup(root,o.get("path","."))
	if not owned(root,n) or n==root:
		return Files.error("Choose a locally owned child")
	var parent := n.get_parent()
	if not owned(root,parent):
		return Files.error("Choose a local parent")
	var undo := host.get_undo_redo()
	var label := str(o.get("name",""))
	if op in ["duplicate","rename"] and (not label or label.length()>128 or label!=label.validate_node_name() or label.begins_with("@") or label.strip_edges()!=label or parent.has_node(NodePath(label))):
		return Files.error("Invalid or conflicting sibling name")
	var result := {"applied":false,"path":o.path,"operation":op}
	match op:
		"duplicate":
			var tree := [n]
			tree.append_array(n.find_children("*","",true,false))
			if tree.size()>1000 or tree.any(func(child): return child.owner!=root or not child.scene_file_path.is_empty()):
				return Files.error("Duplicate at most 1000 local nodes. Use instance for linked scenes.")
			result["nodes"] = tree.size()
			if apply:
				var clone := n.duplicate(Node.DUPLICATE_SIGNALS|Node.DUPLICATE_GROUPS|Node.DUPLICATE_SCRIPTS)
				if not clone:
					return Files.error("Cannot duplicate this node")
				clone.name = label
				var work := Workshop.new()
				work.root = root
				work.host = host
				var children := work.nodes_in(clone)
				if not clone or children.size()!=tree.size():
					clone.free()
					return Files.error("Duplicate differs from the original subtree")
				work.transact([{"op":"create","node":clone,"owned":children,"parent":parent}],"Duplicate "+label)
				n = clone
		"rename":
			if apply:
				undo.create_action("Rename "+str(n.name),UndoRedo.MERGE_DISABLE,root)
				undo.add_do_property(n,"name",StringName(label))
				undo.add_undo_property(n,"name",n.name)
				undo.commit_action()
		"move":
			if o.index<0 or o.index>=parent.get_child_count() or o.index==n.get_index():
				return Files.error("Choose a different valid sibling index")
			if apply:
				undo.create_action("Move "+str(n.name),UndoRedo.MERGE_DISABLE,root)
				undo.add_do_method(parent,"move_child",n,int(o.index))
				undo.add_undo_method(parent,"move_child",n,n.get_index())
				undo.commit_action()
		"reparent":
			var dest: Node = host._lookup(root,o.parent)
			if not owned(root,dest) or n==dest or n.is_ancestor_of(dest) or dest.has_node(NodePath(n.name)):
				return Files.error("Choose a different local parent without a name conflict")
			if apply:
				var moved: Dictionary = await dispatch.call("node.reparent",{"path":o.path,"new_parent":o.parent})
				if moved.has("errorCode"):
					return moved
		"assign_resource","attach_script":
			if not Files.allowed(file) or file.begins_with("res://addons/") or not ResourceLoader.exists(file):
				return Files.error("Choose a project asset")
			if op=="attach_script" and (not file.ends_with(".gd") or n.get_script()):
				return Files.error("Choose an unscripted node and an existing GDScript")
			if op=="assign_resource" and file.get_extension().to_lower() not in ["png","svg","jpg","webp","tres","res","ogg","wav","mp3","ttf","otf","gdshader"]:
				return Files.error("Choose a supported non-script resource")
			if op=="attach_script":
				var read := Files.text_of(file)
				if not read.has("content") or not Files.new().validate(file,read.content).get("valid",false):
					return Files.error("Saved script does not compile","COMPILATION_ERROR")
			var asset := ResourceLoader.load(file)
			var prop := str(o.get("prop","script"))
			if not asset:
				return Files.error("Cannot load project asset")
			if op=="attach_script":
				if not asset is GDScript or asset.is_tool() or not n.is_class(asset.get_instance_base_type()):
					return Files.error("Choose a compatible non-tool GDScript")
			else:
				var compatible := false
				for info in n.get_property_list():
					if info.name==prop and info.type==TYPE_OBJECT and info.hint==PROPERTY_HINT_RESOURCE_TYPE and (info.usage&PROPERTY_USAGE_EDITOR):
						for kind in str(info.hint_string).split(","):
							if asset.is_class(kind.strip_edges()):
								compatible = true
				if not compatible or asset is Script or prop=="script":
					return Files.error("Incompatible resource property")
			if apply:
				undo.create_action("Set "+prop,UndoRedo.MERGE_DISABLE,root)
				undo.add_do_property(n,prop,asset)
				undo.add_undo_property(n,prop,n.get(prop))
				undo.commit_action()
				if n.get(prop)!=asset:
					return Files.error("Inspect the changed property before retrying","UNCERTAIN")
		_:
			return Files.error("Unknown edit")
	result["applied"] = apply
	result["path"] = str(root.get_path_to(n))
	result["index"] = n.get_index()
	return result
