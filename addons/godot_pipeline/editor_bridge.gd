@tool
extends EditorPlugin

const Server = preload("http_bridge.gd")
var server = Server.new()
var _saved_versions := {}
var _active := false
var _original_low_power := false
var _capturing := false
var _protected := false
var _textures: Array[CompressedTexture2D] = []

# Preserve the resource and its image (including mip levels), without GPU
# callbacks that trigger an automatic .import rewrite in a read-only project.
func _protect_imports() -> void:
	var file := "res://.godot/godot_pipeline_guard.json"
	if not OS.has_environment("GODOT_PIPELINE_READ_ONLY") or not FileAccess.file_exists(file):
		return
	var guard = JSON.parse_string(FileAccess.get_file_as_string(file))
	if not guard is Dictionary or guard.get("id") != OS.get_environment("GODOT_PIPELINE_READ_ONLY"):
		return
	_protected = true
	for item in guard.files:
		var path := "res://" + str(item).replace("\\", "/")
		if not path.ends_with(".import"):
			continue
		path = path.trim_suffix(".import")
		if path.get_extension().to_lower() not in ["png", "jpg", "jpeg"] or not ResourceLoader.exists(path):
			continue
		var tex := ResourceLoader.load(path) as CompressedTexture2D
		if not tex:
			continue
		var pixels := tex.get_image()
		if not pixels or pixels.is_empty():
			continue
		var rid := tex.get_rid()
		var size := tex.get_size()
		RenderingServer.texture_replace(rid, RenderingServer.texture_2d_create(pixels))
		RenderingServer.texture_set_size_override(rid, int(size.x), int(size.y))
		_textures.append(tex)

# A normal import, export or CLI job must never start a listener. A dedicated
# headless editor has a separate PID-scoped record and no private RPC route.
func _dedicated_endpoint() -> bool:
	if "--gp-headless-mcp" not in OS.get_cmdline_user_args():
		return false
	for arg in OS.get_cmdline_args():
		if arg in ["--import","--script","-s","--check-only","--quit","--build-solutions"] or arg.begins_with("--export"):
			return false
	return true

func _enter_tree() -> void:
	var headless := DisplayServer.get_name() == "headless"
	if headless and not _dedicated_endpoint():
		set_process(false)
		return
	_protect_imports()
	if not EditorInterface.has_method("get_unsaved_scenes"):
		scene_saved.connect(_remember_saved)
	_original_low_power = OS.low_processor_usage_mode
	process_mode = Node.PROCESS_MODE_ALWAYS
	var direct = preload("editor_mcp.gd").new()
	if direct.setup(_protected,headless):
		server.embedded = direct
	elif headless:
		set_process(false)
		return
	var instance := "headless_"+str(OS.get_process_id()) if headless else ""
	server.mcp_only = headless
	_active = server.start(self, "editor", _dispatch, instance)
	if _active and OS.get_environment("GP_EDITOR_ACTIVITY")!="0":
		server.activity = preload("editor_activity.gd").new()
		server.activity.attach(self,server.port,_protected,server.embedded!=null)
	set_process(_active)

func _exit_tree() -> void:
	if _active:
		if server.activity:
			server.activity.detach(self)
		if server.embedded and server.embedded.play:
			server.embedded.play.close()
		server.close()
		OS.low_processor_usage_mode = _original_low_power
		_active = false

func _process(_delta: float) -> void:
	if _active:
		if server.embedded and server.embedded.play:
			server.embedded.play.poll()
		server.poll()

func _error(message: String, code := "RUNTIME_EXCEPTION") -> Dictionary:
	return {"errorCode": code, "message": message}

func _open_roots() -> Array:
	if EditorInterface.has_method("get_open_scene_roots"):
		return Array(EditorInterface.call("get_open_scene_roots"))
	return [EditorInterface.get_edited_scene_root()]

func _remember_saved(file: String) -> void:
	var manager := get_undo_redo()
	for root in _open_roots():
		if root and root.scene_file_path == file:
			var history: UndoRedo = manager.get_history_undo_redo(manager.get_object_history_id(root))
			if history:
				_saved_versions[root.get_instance_id()] = history.get_version()

func _unsaved_scenes() -> Array:
	if EditorInterface.has_method("get_unsaved_scenes"):
		return Array(EditorInterface.call("get_unsaved_scenes"))
	# 4.6 has no native dirty-scene query. Track each scene's saved history
	# version and the editor's unsaved marker. Report this fallback in status.
	var dirty := []
	var manager := get_undo_redo()
	for root in _open_roots():
		if root == null:
			continue
		var history := manager.get_history_undo_redo(manager.get_object_history_id(root))
		if root.scene_file_path.is_empty() or (history and history.get_version() != _saved_versions.get(root.get_instance_id(),1)):
			dirty.append(root.scene_file_path if not root.scene_file_path.is_empty() else "<unsaved>")
	if dirty.is_empty() and get_window().title.contains("(*)"):
		dirty.append("<editor-dirty>")
	return dirty

func _status() -> Dictionary:
	var root := EditorInterface.get_edited_scene_root()
	var fs := EditorInterface.get_resource_filesystem()
	var scanning: bool = fs.is_scanning() or (fs.has_method("is_importing") and fs.call("is_importing"))
	return {
		"pid": OS.get_process_id(), "role": "editor", "headless": server.mcp_only,
		"ready": not scanning and not (EditorInterface.has_method("is_exiting") and EditorInterface.call("is_exiting")),
		"dirty_tracking":"native" if EditorInterface.has_method("get_unsaved_scenes") else "history",
		"scanning": scanning, "playing": EditorInterface.is_playing_scene(),
		"scene": root.scene_file_path if root else "",
		"root": str(root.get_path()) if root else "",
		"unsaved_scenes": Array(_unsaved_scenes()),
		"activity":server.activity.snapshot() if server.activity else {"enabled":false},
		"auto_tick": not OS.low_processor_usage_mode, "read_only": _protected, "protected_textures": _textures.size()
	}

func _dispatch(method: String, p: Dictionary) -> Variant:
	var root := EditorInterface.get_edited_scene_root()
	if method=="workshop.state" and p.get("options",{}).has("activity_limit"):
		var limit = p.options.activity_limit
		if (typeof(limit) not in [TYPE_INT,TYPE_FLOAT]) or limit<0 or limit>512 or floor(limit)!=limit:
			return _error("Expected activity_limit from 0 to 512","INVALID_ARGUMENT")
		var status:Dictionary = preload("workshop.gd").new().run(self,root,"state",p.options,_protected)
		if server.activity:
			status.activity = server.activity.snapshot(int(limit))
		return status
	if method.begins_with("workshop."):
		return preload("workshop.gd").new().run(self,root,method.trim_prefix("workshop."),p.get("options",{}),_protected)
	match method:
		"editor.status":
			return _status()
		"editor.set_auto_tick":
			OS.low_processor_usage_mode = not p.enabled
			return _status()
		"editor.reload_fs":
			var fs := EditorInterface.get_resource_filesystem()
			if not fs.is_scanning() and not (fs.has_method("is_importing") and fs.call("is_importing")):
				fs.scan()
			return _status()
		"editor.open_scene":
			if not ResourceLoader.exists(p.path, "PackedScene"):
				return _error("Scene not found: " + p.path)
			EditorInterface.open_scene_from_path(p.path)
			for i in 30:
				await get_tree().process_frame
				var current := EditorInterface.get_edited_scene_root()
				if current and current.scene_file_path == p.path:
					return _status()
			return _error("Could not activate scene: " + p.path)
		"editor.save_scene":
			if _protected:
				return _error("This project is protected from scene writes")
			if not root or root.scene_file_path.is_empty():
				return _error("Open a saved scene before calling save_scene")
			# A dedicated --headless editor has no texture backend for a scene
			# preview. Save to the current path and verify editor state instead.
			if DisplayServer.get_name() == "headless":
				var target := root.scene_file_path
				var before := FileAccess.get_sha256(target)
				if before.is_empty():
					return _error("Cannot confirm an existing saved scene", "CONFLICT")
				# READ_WRITE opens an existing file without truncating it.
				var access := FileAccess.open(target, FileAccess.READ_WRITE)
				if access == null:
					return _error("The scene is not writable", "ENGINE_ERROR")
				access.close()
				var dirty := _unsaved_scenes().has(target)
				if EditorInterface.get_edited_scene_root() != root or FileAccess.get_sha256(target) != before:
					return _error("Scene changed while checking write access", "CONFLICT")
				EditorInterface.save_scene_as(target, false)
				var written := FileAccess.get_sha256(target)
				if written.is_empty() or EditorInterface.get_edited_scene_root() != root or root.scene_file_path != target:
					return _error("Could not verify the saved scene", "ENGINE_ERROR")
				if dirty and written == before:
					return _error("Pending changes produced identical bytes. Check the disk copy before retrying", "ENGINE_ERROR")
				if EditorInterface.has_method("get_unsaved_scenes") and EditorInterface.call("get_unsaved_scenes").has(target):
					return _error("The scene still has unsaved edits", "ENGINE_ERROR")
				return {"saved": target, "preview": false}
			var err := EditorInterface.save_scene()
			return {"saved": root.scene_file_path} if err == OK else _error(error_string(err), "ENGINE_ERROR")
		"editor.play":
			if _protected:
				return _error("This project is protected from auto-save. Use runtime launch.")
			# Godot may automatically save edited scenes if play is requested.
			if not _unsaved_scenes().is_empty():
				return _error("Save or undo pending scene edits before play")
			if p.has("scene"):
				if not ResourceLoader.exists(p.scene, "PackedScene"):
					return _error("Scene not found: " + p.scene)
				EditorInterface.play_custom_scene(p.scene)
			else:
				EditorInterface.play_main_scene()
			await get_tree().process_frame
			return _status()
		"editor.stop":
			EditorInterface.stop_playing_scene()
			return _status()
		"editor.quit":
			if not _unsaved_scenes().is_empty():
				return _error("Unsaved scenes exist. Save or undo pending scene edits before quit.")
			if EditorInterface.is_playing_scene():
				EditorInterface.stop_playing_scene()
			get_tree().create_timer(0.15, true, false, true).timeout.connect(get_tree().quit)
			return {"quitting": true, "pid": OS.get_process_id()}
		"editor.camera":
			return _camera(p)
		"editor.compare":
			return await preload("image_diff.gd").compare(self,p)
		"editor.capture":
			return await _capture(p)
		"editor.logs":
			return server.logs(int(p.get("limit", 100)))
		"editor.eval":
			return await server.evaluate(p.code, {"tree": get_tree(), "root": get_tree().root,
				"scene": root, "bridge": self, "editor": EditorInterface, "ticket":p._gp})
		"editor.run_script":
			return await _run_script(p)
		"resource.list":
			return _resources(p)
	if not root:
		return _error("No edited scene. Use editor open_scene first.")
	match method:
		"editor.undo", "editor.redo":
			return _history(root, method == "editor.undo")
		"scene.tree":
			return {"tree": server.describe_tree(root, int(p.get("max_depth", 6)), p.get("include_transforms", false))}
		"node.create":
			return _create(root, p)
		"signal.connect", "signal.disconnect":
			return _connection(root, p, method == "signal.connect")
		"node.get", "node.delete", "node.reparent", "node.set_prop", "signal.list":
			var target := _lookup(root, p.path)
			if not target:
				return _error("Node not found in the edited scene: " + p.path)
			match method:
				"node.get":
					return _describe(target)
				"node.set_prop":
					return _set_prop(root, target, p)
				"node.delete":
					return _delete(root, target)
				"node.reparent":
					return _reparent(root, target, p.new_parent)
				"signal.list":
					return _signals(target)
	return _error("Unknown editor method: " + method)

func _camera(p: Dictionary) -> Dictionary:
	var viewport := EditorInterface.get_editor_viewport_3d(0)
	var camera := viewport.get_camera_3d() if viewport else null
	if not camera:
		return _error("The 3D editor viewport has no camera")
	if p.action == "set":
		var transform3d := camera.global_transform
		if p.has("pos"):
			transform3d.origin = Vector3(p.pos[0], p.pos[1], p.pos[2])
		if p.has("look_at"):
			var target := Vector3(p.look_at[0], p.look_at[1], p.look_at[2])
			var dir := target - transform3d.origin
			if dir.is_zero_approx():
				return _error("Camera position and look-at point must differ")
			var up := Vector3.BACK if absf(dir.normalized().y) > 0.9999 else Vector3.UP
			transform3d = transform3d.looking_at(target, up)
		elif p.has("rot"):
			transform3d.basis = Basis.from_euler(Vector3(p.rot[0], p.rot[1], p.rot[2]) * PI / 180.0)
		camera.global_transform = transform3d
		camera.force_update_transform()
	return {"position": camera.global_position, "rotation_degrees": camera.global_rotation_degrees, "fov": camera.fov}

func _capture(p: Dictionary) -> Dictionary:
	if _capturing:
		return _error("Another editor capture is in progress")
	var is_3d: bool = p.get("view", "3d") == "3d"
	var vp := EditorInterface.get_editor_viewport_3d(0) if is_3d else EditorInterface.get_editor_viewport_2d()
	if not vp:
		return _error("Requested editor viewport is unavailable")
	# Switching main screens and the 3D navigation controller can both
	# recompute the camera between process and draw. Keep the requested pose
	# for this short capture, then return control to the editor.
	var camera: Camera3D = vp.get_camera_3d() if is_3d else null
	var pose := camera.global_transform if camera else Transform3D.IDENTITY
	_capturing = true
	EditorInterface.set_main_screen_editor("3D" if is_3d else "2D")
	var previous := vp.render_target_update_mode
	var was_low_power := OS.low_processor_usage_mode
	OS.low_processor_usage_mode = false
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	var result := _error("Requested editor viewport or camera was removed")
	var drawn := 0
	for i in 5:
		if Server.aborted(p._gp) or not is_instance_valid(vp):
			break
		EditorInterface.get_base_control().queue_redraw()
		await RenderingServer.frame_pre_draw
		if is_3d:
			if not is_instance_valid(camera) or not camera.is_inside_tree() or camera != vp.get_camera_3d():
				break
			camera.global_transform = pose
			camera.force_update_transform()
			RenderingServer.camera_set_transform(camera.get_camera_rid(),camera.get_camera_transform())
		await RenderingServer.frame_post_draw
		drawn += 1
	if Server.aborted(p._gp):
		result = Server.abort_result(p._gp)
	elif drawn == 5 and is_instance_valid(vp):
		result = server.capture(vp, p.output_path, int(p.get("max_resolution", 1024)))
		result["drawn_frames"] = drawn
		if is_3d:
			result["camera_position"] = pose.origin
	if is_instance_valid(vp):
		vp.render_target_update_mode = previous
	OS.low_processor_usage_mode = was_low_power
	_capturing = false
	return result

func _run_script(p: Dictionary) -> Dictionary:
	var file := FileAccess.open(p.file, FileAccess.READ)
	if not file:
		return _error("Cannot read script: " + p.file)
	var bytes := file.get_buffer(file.get_length())
	file.close()
	if p.has("expected"):
		if _protected:
			return _error("Extension execution is disabled in a protected editor")
		var digest := HashingContext.new()
		digest.start(HashingContext.HASH_SHA256)
		digest.update(bytes)
		if digest.finish().hex_encode()!=str(p.expected):
			return _error("Extension source changed","CONFLICT")
	var source := bytes.get_string_from_utf8().trim_prefix("\uFEFF")
	var script := GDScript.new()
	# A unique in-memory path preserves relative preload() resolution without
	# replacing an open script in the editor's ResourceLoader cache.
	var folder := ProjectSettings.localize_path(p.file).get_base_dir()
	script.resource_path = folder.path_join("__gp_run_%s.gd" % script.get_instance_id())
	var tool_re := RegEx.create_from_string("(?m)^\\s*@tool\\b")
	script.source_code = source if tool_re.search(source) else "@tool\n" + source
	var before: int = server.logger.error_count
	if script.reload() != OK or not script.can_instantiate():
		return {"errorCode": "COMPILATION_ERROR", "message": "Could not compile " + p.file,
			"details": server.logger.errors_after(before)}
	var entry: StringName = p.get("entry", "run")
	var args: Array = p.get("args", [])
	var methods := script.get_script_method_list()
	var is_static := false
	var found := false
	for info in methods:
		if info.name == entry:
			found = true
			if args.size() < info.args.size() - info.default_args.size() or args.size() > info.args.size():
				return _error("Argument count mismatch for " + str(entry))
			is_static = (info.flags & METHOD_FLAG_STATIC) != 0
	if not found:
		return _error("Missing script entry: " + str(entry))
	var instance: Object = script if is_static else script.new()
	if not instance:
		return _error("Could not instantiate script: " + p.file)
	var result: Variant = await instance.callv(entry, args)
	if is_instance_valid(instance) and not instance is RefCounted and not (instance is Node and instance.is_inside_tree()):
		instance.free()
	if server.logger.error_count > before:
		return {"errorCode": "RUNTIME_EXCEPTION", "message": "Script execution failed: " + p.file,
			"details": server.logger.errors_after(before)}
	return {"value": result}

func _lookup(root: Node, path: String) -> Node:
	# An absolute path handed back by scene.tree can include the editor's own
	# viewport ancestors. Never accept one of those ancestors as an edit target.
	var node: Node = server.find_node(root, path)
	if node == root or (node and root.is_ancestor_of(node)):
		return node
	return null

func _history(root: Node, undo: bool) -> Dictionary:
	var manager := get_undo_redo()
	var history_id := manager.get_object_history_id(root)
	var history := manager.get_history_undo_redo(history_id)
	if not history or (not history.has_undo() if undo else not history.has_redo()):
		return _error("No action to undo" if undo else "No action to redo")
	var action := history.get_action_name(history.get_current_action() + (0 if undo else 1))
	var applied := history.undo() if undo else history.redo()
	if not applied:
		return _error("History operation failed")
	return {"action": action, "history_id": history_id, "version": history.get_version()}

func _describe(node: Node) -> Dictionary:
	var props := {}
	for info in node.get_property_list():
		if info.usage & PROPERTY_USAGE_EDITOR:
			props[str(info.name)] = node.get(info.name)
	return {"name": str(node.name), "class": node.get_class(), "path": str(node.get_path()), "properties": props}

func _check_property(node: Node, key: String, value: Variant) -> String:
	for info in node.get_property_list():
		if info.name != key:
			continue
		if info.usage & (PROPERTY_USAGE_CATEGORY | PROPERTY_USAGE_GROUP | PROPERTY_USAGE_SUBGROUP | PROPERTY_USAGE_READ_ONLY):
			return "Not a writable property: " + key
		if info.type == TYPE_NIL or info.type == typeof(value):
			return ""
		if info.type in [TYPE_FLOAT, TYPE_INT] and typeof(value) in [TYPE_FLOAT, TYPE_INT]:
			return ""
		if info.type in [TYPE_STRING_NAME, TYPE_NODE_PATH] and value is String:
			return ""
		if info.type == TYPE_OBJECT and value == null:
			return ""
		return "Expected %s for %s, received %s" % [type_string(info.type), key, type_string(typeof(value))]
	return "Unknown property: " + key

func _create(root: Node, p: Dictionary) -> Dictionary:
	var parent := _lookup(root, p.parent)
	if not parent:
		return _error("Parent not found: " + p.parent)
	if p.name.is_empty() or p.name != p.name.validate_node_name() or p.name.begins_with("@"):
		return _error("Invalid node name: " + p.name)
	if parent.has_node(NodePath(p.name)):
		return _error("A sibling already has this name: " + p.name)
	if not ClassDB.can_instantiate(p.type) or not ClassDB.is_parent_class(p.type, "Node"):
		return _error("Cannot instantiate Node type: " + p.type)
	var node: Node = ClassDB.instantiate(p.type)
	node.name = p.name
	var props: Dictionary = p.get("props", {})
	for key in props:
		var message := _check_property(node, key, props[key])
		if not message.is_empty() or key in ["owner", "name"]:
			node.free()
			return _error(message if not message.is_empty() else "Reserved property: " + key)
	var manager := get_undo_redo()
	manager.create_action("Create " + p.name, UndoRedo.MERGE_DISABLE, root)
	manager.add_do_method(parent, "add_child", node)
	manager.add_do_method(node, "set_owner", root)
	for key in props:
		manager.add_do_property(node, key, props[key])
	manager.add_do_reference(node)
	manager.add_undo_method(parent, "remove_child", node)
	manager.commit_action()
	return _describe(node)

func _set_prop(root: Node, node: Node, p: Dictionary) -> Dictionary:
	var message := _check_property(node, p.prop, p.value)
	if not message.is_empty():
		return _error(message)
	var manager := get_undo_redo()
	manager.create_action("Set " + p.prop, UndoRedo.MERGE_DISABLE, root)
	manager.add_do_property(node, p.prop, p.value)
	manager.add_undo_property(node, p.prop, node.get(p.prop))
	manager.commit_action()
	return {"path": str(node.get_path()), "prop": p.prop, "value": node.get(p.prop)}

func _delete(root: Node, node: Node) -> Dictionary:
	if node == root:
		return _error("Cannot delete the edited scene root")
	var parent := node.get_parent()
	var path := str(node.get_path())
	var manager := get_undo_redo()
	manager.create_action("Delete " + str(node.name), UndoRedo.MERGE_DISABLE, root)
	manager.add_do_method(parent, "remove_child", node)
	manager.add_undo_method(parent, "add_child", node)
	manager.add_undo_method(parent, "move_child", node, node.get_index())
	# Removing a subtree clears external owners, including those of descendants.
	# Preserve these links or undo can appear to work yet drop nodes on save.
	var subtree := [node]
	subtree.append_array(node.find_children("*", "", true, false))
	for child in subtree:
		if child.owner:
			manager.add_undo_method(child, "set_owner", child.owner)
	manager.add_undo_reference(node)
	manager.commit_action()
	return {"deleted": path}

func _reparent(root: Node, node: Node, destination: String) -> Dictionary:
	var target := _lookup(root, destination)
	if not target or target == node or node == root or node.is_ancestor_of(target):
		return _error("Invalid new parent: " + destination)
	if target.has_node(NodePath(node.name)):
		return _error("Destination already has a child named " + str(node.name))
	var current := node.get_parent()
	var manager := get_undo_redo()
	manager.create_action("Reparent " + str(node.name), UndoRedo.MERGE_DISABLE, root)
	manager.add_do_method(node, "reparent", target, true)
	manager.add_undo_method(node, "reparent", current, true)
	manager.add_undo_method(current, "move_child", node, node.get_index())
	manager.commit_action()
	return {"path": str(node.get_path())}

func _signals(node: Node) -> Dictionary:
	var signals := []
	for info in node.get_signal_list():
		var connections := []
		for link in node.get_signal_connection_list(info.name):
			var target: Object = link.callable.get_object()
			connections.append({"target": str(target.get_path()) if target is Node and target.is_inside_tree() else str(target),
				"method": str(link.callable.get_method()), "flags": link.flags})
		signals.append({"name": str(info.name), "args": info.args, "connections": connections})
	return {"signals": signals}

func _connection(root: Node, p: Dictionary, connecting: bool) -> Dictionary:
	var source := _lookup(root, p.source)
	var target := _lookup(root, p.target)
	if not source or not target or not source.has_signal(p.signal):
		return _error("Unknown source, target, or signal")
	var fn := Callable(target, p.method)
	if connecting and not fn.is_valid() and not (target.get_script() and target.get_script().has_script_method(p.method)):
		return _error("Unknown target method: " + p.method)
	if source.is_connected(p.signal, fn) == connecting:
		return _error("Signal already connected" if connecting else "Connection not found")
	var flags := CONNECT_PERSIST
	if not connecting:
		for link in source.get_signal_connection_list(p.signal):
			if link.callable == fn:
				flags = link.flags
	var manager := get_undo_redo()
	manager.create_action(("Connect " if connecting else "Disconnect ") + p.signal, UndoRedo.MERGE_DISABLE, root)
	if connecting:
		manager.add_do_method(source, "connect", p.signal, fn, flags)
		manager.add_undo_method(source, "disconnect", p.signal, fn)
	else:
		manager.add_do_method(source, "disconnect", p.signal, fn)
		manager.add_undo_method(source, "connect", p.signal, fn, flags)
	manager.commit_action()
	return {"connected": source.is_connected(p.signal, fn)}

func _resources(p: Dictionary) -> Dictionary:
	var folder: String = p.get("dir", "res://")
	var directory := EditorInterface.get_resource_filesystem().get_filesystem_path(folder)
	if not directory:
		return _error("Not an indexed project resource directory: " + folder)
	var extensions: PackedStringArray = str(p.get("ext", "")).to_lower().replace(".", "").replace(" ", "").split(",", false)
	var pending := [directory]
	var files := []
	while not pending.is_empty():
		var entry: EditorFileSystemDirectory = pending.pop_back()
		for i in entry.get_file_count():
			var path := entry.get_file_path(i)
			if extensions.is_empty() or extensions.has(path.get_extension().to_lower()):
				files.append(path)
		for i in entry.get_subdir_count():
			pending.append(entry.get_subdir(i))
	files.sort()
	return {"files": files, "count": files.size()}
