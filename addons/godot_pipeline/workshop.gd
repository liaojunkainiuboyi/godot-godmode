@tool
extends RefCounted

const Geo = preload("geometry.gd")
var host: EditorPlugin
var root: Node

func err(message: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":message}

# Small, read-only startup context for both the editor plugin and stdio.
# Return the configured value even when the UID cache has not finished loading.
func _project_context() -> Dictionary:
	var entry := str(ProjectSettings.get_setting("application/run/main_scene", ""))
	var scene_path := entry if entry.begins_with("res://") else ""
	if entry.begins_with("uid://"):
		var id := ResourceUID.text_to_id(entry)
		if id >= 0 and ResourceUID.has_id(id):
			scene_path = ResourceUID.get_id_path(id)
	return {
		"title":str(ProjectSettings.get_setting("application/config/name", "")),
		"main":entry, "main_path":scene_path,
		"engine":Engine.get_version_info().string,
		"features":Array(ProjectSettings.get_setting("application/config/features", PackedStringArray())),
		"renderer":str(ProjectSettings.get_setting("rendering/renderer/rendering_method", "")),
		"viewport":[ProjectSettings.get_setting("display/window/size/viewport_width", 0), ProjectSettings.get_setting("display/window/size/viewport_height", 0)]
	}

func run(plugin: EditorPlugin,edited: Node,op: String,o: Dictionary,protected: bool) -> Dictionary:
	host = plugin
	root = edited
	if op == "state":
		var state: Dictionary = host._status()
		var selected := []
		for n in EditorInterface.get_selection().get_selected_nodes():
			selected.append(str(n.get_path()))
		state.merge({"project_info":_project_context(),"open_scenes":Array(EditorInterface.get_open_scenes()),"selected":selected,
			"plugins":Array(ProjectSettings.get_setting("editor_plugins/enabled",[])),
			"scale":EditorInterface.get_editor_scale(),"screens":DisplayServer.get_screen_count()})
		return state
	if o.get("apply",false) and protected:
		return err("Editor writes are disabled")
	match op:
		"dialogs","respond":
			return dialogs(op,o)
		"settings","shortcuts":
			return config(op,o)
		"plugin":
			var id := str(o.get("name",""))
			var act := str(o.get("action",""))
			if id in ["godot_pipeline","","..","."] or id != id.get_file() or "\\" in id or not FileAccess.file_exists("res://addons/"+id+"/plugin.cfg") or act not in ["enable","disable","reload"]:
				return err("Expected an installed plugin other than this bridge")
			var before := EditorInterface.is_plugin_enabled(id)
			if o.get("apply",false):
				if act == "reload" and before:
					EditorInterface.set_plugin_enabled(id,false)
				EditorInterface.set_plugin_enabled(id,act != "disable")
			return {"plugin":id,"before":before,"enabled":EditorInterface.is_plugin_enabled(id),"applied":o.get("apply",false)}
		"code":
			return code_buffer(o)
		"script":
			var file := str(o.get("path",""))
			if not resource_ok(file,"Script"):
				return err("Missing project script")
			EditorInterface.edit_script(load(file),maxi(0,int(o.get("line",1))-1),0,true)
			EditorInterface.set_main_screen_editor("Script")
			return {"opened":file}
	if not root:
		return err("Open an editable scene first")
	match op:
		"select":
			var selected := []
			if not o.get("paths") is Array:
				return err("Expected paths")
			for p in o.paths:
				var node: Node = host._lookup(root,str(p))
				if not node:
					return err("Node not found: "+str(p))
				selected.append(node)
			var sel := EditorInterface.get_selection()
			sel.clear()
			for n in selected:
				sel.add_node(n)
			if selected and o.get("focus",false):
				EditorInterface.inspect_object(selected[0])
				if selected[0] is Node3D:
					var cam := EditorInterface.get_editor_viewport_3d(0).get_camera_3d()
					if cam:
						cam.look_at(selected[0].global_position)
			return {"count":selected.size()}
		"paint","animation":
			var subject: Node = host._lookup(root,str(o.get("path",".")))
			if not subject or (subject!=root and subject.owner!=root):
				return err("Expected a local scene node")
			if op=="paint" and subject is TileMapLayer:
				return preload("editor_media.gd").paint(host,root,subject,o)
			if op=="animation" and subject is AnimationPlayer:
				return preload("editor_media.gd").animation(host,root,subject,o)
			return err("Expected TileMapLayer for painting or AnimationPlayer for keyframes")
		"batch":
			return batch(o)
		"recipe","instance":
			return insert_scene(op,o)
		"install_asset":
			return install(o)
		"export_asset":
			return export_asset(o)
	return err("Unknown workshop operation")

func code_buffer(o: Dictionary) -> Dictionary:
	var editor := EditorInterface.get_script_editor()
	var opened := []
	for item in editor.get_open_scripts():
		opened.append(item.resource_path)
	var script := editor.get_current_script()
	var current := editor.get_current_editor()
	if not script or not current or not current.get_base_editor() is TextEdit:
		if o.get("action","state") == "state":
			return {"scripts":opened,"active":false}
		return err("No active code editor")
	var edit: TextEdit = current.get_base_editor()
	var file := script.resource_path
	var selected := edit.get_selected_text()
	var before := edit.text.sha256_text()
	var row := {"scripts":opened,"active":true,"path":file,"line":edit.get_caret_line()+1,"column":edit.get_caret_column()+1,
		"selection":selected.left(32768),"selection_hash":selected.sha256_text(),"selected_chars":selected.length(),"carets":edit.get_caret_count(),"hash":before}
	var action := str(o.get("action","state"))
	if action == "state":
		return row
	if action not in ["insert","replace_selection"] or not o.get("text") is String or o.text.length()>1048576:
		return err("Expected insert or replace_selection and up to 1 MiB of text")
	if not edit.editable or not file.begins_with("res://") or str(o.get("path","")) != file or edit.get_caret_count()!=1:
		return err("Expected exact path of the active editable project script and one caret")
	if action=="replace_selection" and not edit.has_selection():
		return err("Select text to replace")
	if action=="insert" and edit.has_selection():
		return err("Clear the selection before inserting")
	row["applied"] = false
	if not o.get("apply",false):
		return row
	if o.get("expected")!=before or int(o.get("line",-1))!=row.line or int(o.get("column",-1))!=row.column or (action=="replace_selection" and str(o.get("selection_hash",""))!=selected.sha256_text()):
		return err("Buffer, caret or selection changed")
	edit.begin_complex_operation()
	edit.insert_text_at_caret(o.text)
	edit.end_complex_operation()
	row.merge({"applied":true,"new_hash":edit.text.sha256_text(),"undoable":true,"save_requested":false},true)
	return row

func insert_scene(op: String,o: Dictionary) -> Dictionary:
	var parent: Node = host._lookup(root,str(o.get("parent",".")))
	if not parent or (parent!=root and parent.owner!=root):
		return err("Choose a local parent in the edited scene")
	var node: Node
	var owned := []
	if op=="recipe":
		var factory = preload("recipe_factory.gd").new()
		var item = factory.make(str(o.get("name","")),o.get("params",{}))
		if not item is Node:
			return err("Not a scene recipe")
		node = item
		owned = nodes_in(node)
	else:
		var file := str(o.get("file",""))
		if not resource_ok(file,"PackedScene") or root.scene_file_path==file:
			return err("Pick another imported PackedScene")
		var packed := load(file) as PackedScene
		if not packed or not packed.can_instantiate():
			return err("Scene not ready")
		node = packed.instantiate(PackedScene.GEN_EDIT_STATE_INSTANCE)
		if not node:
			return err("Failed to instantiate")
		for child in nodes_in(node):
			if root.scene_file_path and child.scene_file_path==root.scene_file_path:
				node.free()
				return err("Circular scene dependency")
		owned = [node]
	var label := str(o.get("node_name",node.name))
	if not label or label.validate_node_name()!=label or label.begins_with("@") or parent.has_node(NodePath(label)):
		node.free()
		return err("Invalid or conflicting child name")
	node.name = label
	if o.has("pos"):
		if node is Node3D and o.pos.size()==3:
			node.position = Geo.v(o.pos)
		elif node is Node2D and o.pos.size()==2:
			node.position = Vector2(o.pos[0],o.pos[1])
		else:
			node.free()
			return err("Position does not match the root dimension")
	var result := {"applied":false,"owned":owned.size(),"nodes":nodes_in(node).size(),"name":label,"linked":op=="instance","save_requested":false}
	if not o.get("apply",false):
		node.free()
		return result
	result.merge(transact([{"op":"create","parent":parent,"node":node,"owned":owned}],"Pipeline "+op+" "+label),true)
	result["path"] = str(root.get_path_to(node))
	return result

func resource_ok(file: String,kind: String) -> bool:
	return file.begins_with("res://") and not ".." in file.split("/") and ResourceLoader.exists(file,kind)

func dialogs(op: String,o: Dictionary) -> Dictionary:
	var found := []
	for win in EditorInterface.get_base_control().get_tree().root.find_children("*","Window",true,false):
		if not win.visible or not (win is AcceptDialog or win.exclusive):
			continue
		var id := str(win.get_instance_id())
		var item := {"title":win.title,"id":id,"class":win.get_class(),"exclusive":win.exclusive,"can_confirm":win is AcceptDialog and not win.get_ok_button().disabled}
		if op == "respond" and id == str(o.get("id","")):
			if o.get("apply") != true:
				return err("Explicit apply required for dialog")
			match o.get("action"):
				"confirm":
					if not item.can_confirm:
						return err("Confirmation unavailable")
					win.get_ok_button().pressed.emit()
				"cancel":
					win.close_requested.emit()
				_:
					return err("Expected confirm or cancel")
			return {"dialog":item,"action":o.action}
		found.append(item)
	if op == "respond":
		return err("No matching visible dialog")
	return {"dialogs":found}

func config(op: String,o: Dictionary) -> Dictionary:
	var ed := EditorInterface.get_editor_settings()
	var shortcut := op == "shortcuts"
	var key := str(o.get("key",""))
	var query := str(o.get("query","")).to_lower()
	var keys := []
	if shortcut:
		if not ed.has_method("get_shortcut_list"):
			return err("Shortcut enumeration is unavailable on this engine")
		keys = Array(ed.call("get_shortcut_list"))
	else:
		for info in ed.get_property_list():
			if info.type in [TYPE_BOOL,TYPE_STRING,TYPE_FLOAT,TYPE_INT,TYPE_COLOR] and info.usage & PROPERTY_USAGE_EDITOR:
				keys.append(str(info.name))
	var blocked := RegEx.new()
	blocked.compile("(?i)pass(word|phrase)?|auth|credential|secret|token|keystore|proxy|username|api.?key|certificate|private|executable|command|external|signing|custom_tool|script_templates|ssh|account|store_path")
	var rows := []
	for k in keys:
		if (key and key != k) or (query and not query in str(k).to_lower()) or blocked.search(k):
			continue
		var sc: Shortcut = ed.call("get_shortcut",k) if shortcut else null
		if shortcut and not sc:
			continue
		var value = sc.get_as_text() if shortcut else ed.get_setting(k)
		if o.get("apply",false):
			if not key:
				return err("Name an explicit key")
			if shortcut:
				if not o.get("events") is Array:
					return err("Supply keyboard events")
				var events: Array[InputEvent] = []
				for data in o.events:
					if not data is Dictionary or int(data.get("keycode",0)) <= 0:
						return err("Expected keycode and optional ctrl, shift, alt and meta")
					var e := InputEventKey.new()
					e.keycode = int(data.keycode)
					e.ctrl_pressed = data.get("ctrl",false)
					e.shift_pressed = data.get("shift",false)
					e.alt_pressed = data.get("alt",false)
					e.meta_pressed = data.get("meta",false)
					events.append(e)
				sc.events = events
			else:
				if not o.has("value") or (typeof(o.value) != typeof(value) and not (typeof(value) in [TYPE_FLOAT,TYPE_INT] and typeof(o.value) in [TYPE_FLOAT,TYPE_INT])):
					return err("Setting type mismatch")
				ed.set_setting(k,type_convert(o.value,typeof(value)))
			return {"key":k,"before":value,"after":sc.get_as_text() if shortcut else ed.get_setting(k)}
		rows.append({"key":k,"value":value})
		if rows.size() >= int(o.get("limit",50)):
			break
	if o.get("apply",false):
		return err("Setting unavailable")
	return {"items":rows}

func nodes_in(n: Node) -> Array:
	var result := [n]
	result.append_array(n.find_children("*","",true,false))
	return result

func remove_op(n: Node) -> Dictionary:
	var owners := {}
	for child in nodes_in(n):
		if child.owner:
			owners[child] = child.owner
	return {"op":"delete","node":n,"parent":n.get_parent(),"index":n.get_index(),"owners":owners,"editable":root.is_editable_instance(n)}

# Seeded, linked PackedScene placements in local XY (2D) or XZ (3D).
# The plan owns unparented instances until the complete batch validates.
func numeric(v: Variant, bound: float = 1000000.0) -> bool:
	return typeof(v) in [TYPE_INT,TYPE_FLOAT] and is_finite(v) and absf(v)<=bound

func coords(v: Variant,length: int) -> bool:
	if not v is Array or v.size()!=length:
		return false
	for k in v:
		if not numeric(k):
			return false
	return true

func scatter(step: Dictionary,parent: Node,key: String,shadow: Dictionary,plan: Array,created: Array) -> String:
	for field in step:
		if field not in ["op","parent","file","prefix","count","seed","origin","size","spacing","exclude","turn"]:
			return "Unknown scatter field "+str(field)
	var file := str(step.get("file",""))
	var prefix := str(step.get("prefix","Item"))
	if not resource_ok(file,"PackedScene") or root.scene_file_path==file:
		return "Pick another imported PackedScene"
	if not prefix or prefix!=prefix.validate_node_name() or prefix.begins_with("@") or prefix.length()>120:
		return "Invalid prefix"
	var count = step.get("count",1)
	var seed_value = step.get("seed",0)
	var spacing = step.get("spacing",0.0)
	var turn = step.get("turn",0.0)
	if not numeric(count,256) or count<1 or floori(count)!=count or created.size()+count>500:
		return "Choose 1..256 items and no more than 500 new nodes per batch"
	if not numeric(seed_value,2147483647) or floori(seed_value)!=seed_value or not numeric(spacing) or spacing<0 or not numeric(turn,180) or turn<0:
		return "Expected a signed integer seed, non-negative spacing and turn within 0..180 degrees"
	var center = step.get("origin")
	var zone = step.get("size")
	if not (coords(center,2) or coords(center,3)) or not coords(zone,2) or zone[0]<=0 or zone[1]<=0:
		return "Expected origin [x,y] or [x,y,z] and positive [width,depth]"
	var exclusions = step.get("exclude",[])
	if not exclusions is Array or exclusions.size()>64:
		return "Supply up to 64 exclusion rectangles"
	var rects: Array[Rect2] = []
	for rect in exclusions:
		if not coords(rect,4) or rect[2]<=0 or rect[3]<=0:
			return "Use exclusion [left,top,width,depth]"
		rects.append(Rect2(rect[0],rect[1],rect[2],rect[3]))
	var packed := load(file) as PackedScene
	if not packed or not packed.can_instantiate() or packed.get_state().get_node_count()*count>50000:
		return "Scene unavailable or too large"
	var rng := RandomNumberGenerator.new()
	rng.seed = int(seed_value)
	var points: Array[Vector2] = []
	var is_3d: bool = center.size()==3
	var dim := Vector2(zone[0],zone[1])
	var lo := Vector2(center[0],center[-1])-dim*0.5
	var minimum := float(spacing)*float(spacing)
	var tries := 0
	while points.size()<int(count):
		tries+=1
		if tries>int(count)*100:
			return "Insufficient space within bounded attempts. Change spacing, zone or seed"
		var pos := lo+Vector2(rng.randf(),rng.randf())*dim
		var rejected := false
		for rect in rects:
			if rect.has_point(pos):
				rejected = true
				break
		if rejected:
			continue
		for p in points:
			if p.distance_squared_to(pos)<minimum:
				rejected = true
				break
		if not rejected:
			points.append(pos)
	var children := 0
	for entry in plan:
		children+=int(entry.get("instance_nodes",0))
	for idx in points.size():
		var label := prefix+"_%03d" % (idx+1)
		var child_path := label if key=="." else key+"/"+label
		if shadow.has(child_path) or parent.has_node(NodePath(label)):
			return "Conflicting child "+child_path
		var node: Node = packed.instantiate(PackedScene.GEN_EDIT_STATE_INSTANCE)
		if not node:
			return "Could not instantiate scene"
		created.append(node)
		var members := nodes_in(node)
		children+=members.size()
		if children>50000:
			return "Too many nested instances"
		for child in members:
			if root.scene_file_path and root.scene_file_path==child.scene_file_path:
				return "Circular scene dependency"
		var angle := rng.randf_range(-float(turn),float(turn))
		var p := points[idx]
		var location: Array
		if node is Node3D and is_3d:
			node.position = Vector3(p.x,center[1],p.y)
			if angle:
				node.rotate_y(deg_to_rad(angle))
			location = [p.x,center[1],p.y]
		elif node is Node2D and not is_3d:
			node.position = p
			if angle:
				node.rotation_degrees+=angle
			location = [p.x,p.y]
		else:
			return "Origin and instance dimensions disagree"
		node.name = label
		shadow[child_path] = node
		plan.append({"op":"create","parent":parent,"node":node,"owned":[node],
			"instance_nodes":members.size(),"sample":{"path":child_path,"location":location,"angle_delta":angle}})
	return ""

func color_text(v: Variant) -> bool:
	return v is String and Color.html_is_valid(v)

func layout(step: Dictionary,n: Node,plan: Array) -> String:
	if not n is Control:
		return "Layout needs a Control"
	for k in step:
		if k not in ["op","path","anchors","offsets","colors","font_sizes","styles"]:
			return "Unknown layout key "+str(k)
	var length := plan.size()
	if step.has("anchors") or step.has("offsets"):
		var parent := n.get_parent()
		for item in plan:
			if item.op=="create" and item.node==n:
				parent = item.parent
		if parent is Container:
			return "A Container manages this child's geometry"
		var a = step.get("anchors")
		var d = step.get("offsets")
		if not coords(a,4) or not coords(d,4) or a[0]>a[2] or a[1]>a[3] or minf(a[0],a[1])<0 or maxf(a[2],a[3])>1:
			return "Expected [left,top,right,bottom] anchors within 0..1 and offsets"
		var before := {"anchors":[],"offsets":[],"mode":n.get("layout_mode")}
		for side in range(4):
			before.anchors.append(n.get_anchor(side))
			before.offsets.append(n.get_offset(side))
		plan.append({"op":"rect","node":n,"before":before,"after":{"anchors":a,"offsets":d,"mode":1}})
	var names := {}
	for prop in n.get_property_list():
		names[str(prop.name)]=true
	for group in ["colors","font_sizes","styles"]:
		var changes = step.get(group,{})
		if not changes is Dictionary or changes.size()>40:
			return "Theme properties must be dictionaries with at most 40 items"
		for k in changes:
			var prop: String = "theme_override_"+group+"/"+str(k)
			if not names.has(prop):
				return "Not a theme property on this control: "+str(k)
			var value = changes[k]
			if value!=null:
				if group=="colors":
					if not color_text(value):
						return "Supply an HTML color"
					value = Color.html(value)
				elif group=="font_sizes":
					if not numeric(value,512) or value<1 or value!=floori(value):
						return "Supply a font size from 1 to 512"
					value = int(value)
				else:
					if not value is Dictionary or not color_text(value.get("color")) or not color_text(value.get("border_color","00000000")):
						return "Flat styles need valid color and optional border_color"
					for field in value:
						if field not in ["color","border_color","border","radius"]:
							return "Unsupported StyleBoxFlat key"
					var border = value.get("border",0)
					var radius = value.get("radius",0)
					if not numeric(border,512) or not numeric(radius,512) or border<0 or radius<0 or floori(border)!=border or floori(radius)!=radius:
						return "Use integer border and radius within 0..512"
					var box := StyleBoxFlat.new()
					box.bg_color = Color.html(value.color)
					box.border_color = Color.html(value.get("border_color","00000000"))
					box.set_border_width_all(int(border))
					box.set_corner_radius_all(int(radius))
					value = box
			var kind: String = {"colors":"color","font_sizes":"font_size","styles":"stylebox"}[group]
			var old = n.call("get_theme_"+kind,k) if n.call("has_theme_"+kind+"_override",k) else null
			plan.append({"op":"theme","node":n,"before":old,"after":value,"key":k,"kind":kind})
	return "" if length<plan.size() else "Empty layout change"

func apply_layout(undo: EditorUndoRedoManager,entry: Dictionary,revert: bool) -> void:
	var verb := "add_undo_method" if revert else "add_do_method"
	var value = entry.before if revert else entry.after
	if entry.op=="theme":
		var target := "theme_"+str(entry.kind)+"_override"
		if value==null:
			undo.call(verb,entry.node,"remove_"+target,entry.key)
		else:
			undo.call(verb,entry.node,"add_"+target,entry.key,value)
	else:
		# Switching to position mode resets the size. Restore offsets last.
		undo.call(verb,entry.node,"set","layout_mode",value.mode if value.mode!=null else 1)
		for side in range(4):
			undo.call(verb,entry.node,"set_anchor",side,float(value.anchors[side]),false,false)
		for side in range(4):
			undo.call(verb,entry.node,"set_offset",side,float(value.offsets[side]))

func transact(plan: Array,label: String) -> Dictionary:
	var undo := host.get_undo_redo()
	undo.create_action(label,UndoRedo.MERGE_DISABLE,root)
	for a in plan:
		match a.op:
			"create":
				undo.add_do_method(a.parent,"add_child",a.node)
				for n in a.owned:
					undo.add_do_method(n,"set_owner",root)
				if a.has("editable"):
					undo.add_do_method(root,"set_editable_instance",a.editable,true)
				undo.add_do_reference(a.node)
			"theme","rect":
				apply_layout(undo,a,false)
			"set":
				undo.add_do_property(a.node,a.key,a.value)
			"delete":
				if a.editable:
					undo.add_do_method(root,"set_editable_instance",a.node,false)
				undo.add_do_method(a.parent,"remove_child",a.node)
				undo.add_undo_reference(a.node)
	var backwards := plan.duplicate()
	backwards.reverse()
	for a in backwards:
		match a.op:
			"create":
				if a.has("editable"):
					undo.add_undo_method(root,"set_editable_instance",a.editable,false)
				undo.add_undo_method(a.parent,"remove_child",a.node)
			"theme","rect":
				apply_layout(undo,a,true)
			"set":
				undo.add_undo_property(a.node,a.key,a.node.get(a.key))
			"delete":
				undo.add_undo_method(a.parent,"add_child",a.node)
				undo.add_undo_method(a.parent,"move_child",a.node,a.index)
				for n in a.owners:
					undo.add_undo_method(n,"set_owner",a.owners[n])
				if a.editable:
					undo.add_undo_method(root,"set_editable_instance",a.node,true)
	undo.commit_action()
	return {"applied":true,"operations":plan.size(),"action":label,"undoable":true,"save_requested":false}

func batch(o: Dictionary) -> Dictionary:
	if not o.get("steps") is Array or not o.steps or o.steps.size() > 500:
		return err("1..500 steps required")
	var shadow := {}
	for n in nodes_in(root):
		if n == root or n.owner == root:
			shadow[str(root.get_path_to(n))] = n
	var plan := []
	var created := []
	var reason := validate_steps(o.steps,shadow,plan,created)
	var placements := []
	for item in plan:
		if item.has("sample"):
			placements.append(item.sample)
	if reason or not o.get("apply",false):
		for n in created:
			n.free()
		if reason:
			return err(reason)
		return {"valid":true,"applied":false,"operations":plan.size(),"placements":placements}
	var result := transact(plan,"Pipeline batch (%d)" % plan.size())
	if placements:
		result["placements"] = placements
	return result

func validate_steps(steps: Array,shadow: Dictionary,plan: Array,created: Array) -> String:
	for step in steps:
		if not step is Dictionary:
			return "Invalid step"
		var key := str(step.get("parent",step.get("path","."))).trim_prefix("./")
		var n: Node = shadow.get(key)
		if not n:
			return "Expected a local node path: "+key
		match step.get("op"):
			"scatter":
				var problem := scatter(step,n,key,shadow,plan,created)
				if problem:
					return problem
			"layout":
				var problem := layout(step,n,plan)
				if problem:
					return problem
			"create":
				if created.size()>=500:
					return "Maximum 500 new nodes per batch"
				var label := str(step.get("name",""))
				var kind := str(step.get("type","Node3D"))
				var child_path := label if key == "." else key+"/"+label
				if not label or label != label.validate_node_name() or label.begins_with("@") or shadow.has(child_path) or n.has_node(NodePath(label)):
					return "Invalid or conflicting child "+child_path
				if not ClassDB.can_instantiate(kind) or not ClassDB.is_parent_class(kind,"Node") or kind.begins_with("Editor"):
					return "Invalid node class "+kind
				var new_node: Node = ClassDB.instantiate(kind)
				new_node.name = label
				created.append(new_node)
				shadow[child_path] = new_node
				plan.append({"op":"create","parent":n,"node":new_node,"owned":[new_node]})
				var props = step.get("props",{})
				if not props is Dictionary:
					return "Invalid props"
				for k in props:
					var msg := validate_set(new_node,k,props[k],plan)
					if msg:
						return msg
			"delete":
				if n == root or created.has(n):
					return "Cannot remove root or a node created in this batch"
				for a in plan:
					if (a.op == "create" and (a.parent == n or n.is_ancestor_of(a.parent))) or (a.op == "delete" and n.is_ancestor_of(a.node)):
						return "Cannot delete subtree with structural changes"
				plan.append(remove_op(n))
				for k in shadow.keys():
					if k == key or k.begins_with(key+"/"):
						shadow.erase(k)
			"set":
				var msg := validate_set(n,str(step.get("prop","")),step.get("value"),plan)
				if msg:
					return msg
			_:
				return "Expected create, set, delete, scatter or layout"
	return ""

func validate_set(n: Node,k: String,value: Variant,plan: Array) -> String:
	if k in ["owner","name","script","scene_file_path","unique_name_in_owner"] or k.begins_with("_"):
		return "Reserved property "+k
	if n is Node3D and k in ["position","rotation","rotation_degrees","scale"] and value is Array and value.size() == 3:
		value = Geo.v(value)
	var msg: String = host._check_property(n,k,value)
	if not msg:
		plan.append({"op":"set","node":n,"key":k,"value":value})
	return msg

func install(o: Dictionary) -> Dictionary:
	var file := str(o.get("file",""))
	var label := str(o.get("node_name",""))
	var parent: Node = host._lookup(root,str(o.get("parent",".")))
	if not parent or not parent is Node3D or (parent != root and parent.owner != root) or not label or label.validate_node_name() != label or label.begins_with("@"):
		return err("Need a local Node3D parent and valid node_name")
	var prev := parent.get_node_or_null(NodePath(label))
	if prev and (not o.get("replace",false) or prev.owner != root or not prev.has_meta("pipeline_asset")):
		return err("Replacement requires a pipeline-owned asset and replace=true")
	if not resource_ok(file,"PackedScene") or file.get_extension().to_lower() != "glb":
		return err("Expected an imported project GLB")
	var scene: PackedScene = load(file) as PackedScene
	if not scene:
		return err("Failed to load GLB")
	var mode := str(o.get("collision","box"))
	if mode not in ["box","convex","trimesh","none"]:
		return err("Invalid collision")
	var mat: Material
	if o.get("material"):
		if resource_ok(o.material,"Material"):
			mat = load(o.material) as Material
		if not mat:
			return err("Material resource not found")
	var script: Script
	if o.get("script"):
		if resource_ok(o.script,"Script"):
			script = load(o.script) as Script
		if not script or script.is_tool() or (script.get_instance_base_type() != &"Node3D" and not ClassDB.is_parent_class("Node3D",script.get_instance_base_type())):
			return err("Expected a compatible non-tool Node3D script")
	for key in ["pos","rot","scale"]:
		if key in o and not o[key] is Vector3 and (not o[key] is Array or o[key].size() != 3):
			return err("Expected xyz "+key)
	var lod := float(o.get("lod_bias",1.0))
	if lod <= 0 or lod > 128:
		return err("Invalid lod_bias")
	var holder := Node3D.new()
	holder.name = label
	holder.set_meta("pipeline_asset",file)
	if prev and prev is Node3D:
		holder.transform = prev.transform
	if "pos" in o:
		holder.position = Geo.v(o.pos)
	if "rot" in o:
		holder.rotation_degrees = Geo.v(o.rot)
	if "scale" in o:
		holder.scale = Geo.v(o.scale)
	if absf(holder.transform.basis.determinant()) < 0.00000001:
		holder.free()
		return err("Degenerate scale")
	var model := scene.instantiate(PackedScene.GEN_EDIT_STATE_INSTANCE)
	if not model is Node3D:
		if model:
			model.free()
		holder.free()
		return err("Missing Node3D root")
	model.name = "Visual"
	holder.add_child(model)
	var owned := [holder,model]
	var items := []
	Geo.walk(model,Transform3D.IDENTITY,items)
	if items.is_empty():
		holder.free()
		return err("GLB contains no meshes")
	var bounds := Geo.merged(items)
	var stats := []
	for item in items:
		var m: MeshInstance3D = item.mesh
		if mat:
			m.material_override = mat
		if "lod_bias" in o:
			m.lod_bias = lod
		stats.append(Geo.stats(m.mesh))
	var shapes := 0
	if mode != "none":
		var body := StaticBody3D.new()
		body.name = "Body"
		holder.add_child(body)
		owned.append(body)
		for item in (items if mode != "box" else [items[0]]):
			var col := CollisionShape3D.new()
			if mode == "box":
				var box := BoxShape3D.new()
				box.size = bounds.size.max(Vector3.ONE*0.001)
				col.shape = box
				col.position = bounds.get_center()
			else:
				col.shape = item.mesh.mesh.create_convex_shape() if mode == "convex" else item.mesh.mesh.create_trimesh_shape()
				col.transform = item.xf
			if not col.shape:
				col.free()
				holder.free()
				return err("Mesh collision could not be generated")
			col.name = "Shape%d" % shapes
			body.add_child(col)
			owned.append(col)
			shapes += 1
	if script:
		holder.set_script(script)
	var result := {"file":file,"node":label,"bounds":Geo.pack(bounds),"collision":mode,"shapes":shapes,"meshes":stats,"replacing":prev != null,"applied":false}
	if not o.get("apply",false):
		holder.free()
		return result
	var plan := []
	if prev:
		plan.append(remove_op(prev))
	var add := {"op":"create","parent":parent,"node":holder,"owned":owned}
	if mat or "lod_bias" in o:
		add["editable"] = model
	plan.append(add)
	result.merge(transact(plan,"Install "+label),true)
	result["path"] = str(root.get_path_to(holder))
	return result

func same_visual(a: Node,b: Node) -> bool:
	if a.get_class()!=b.get_class() or a.get_child_count()!=b.get_child_count():
		return false
	if a is Node3D and (not a.transform.is_equal_approx(b.transform) or a.visible != b.visible):
		return false
	if a is MeshInstance3D:
		if a.mesh!=b.mesh or a.material_override or a.material_overlay:
			return false
		for i in a.get_surface_override_material_count():
			if a.get_surface_override_material(i):
				return false
		for i in a.get_blend_shape_count():
			if not is_equal_approx(a.get_blend_shape_value(i),b.get_blend_shape_value(i)):
				return false
	for i in a.get_child_count():
		if not same_visual(a.get_child(i),b.get_child(i)):
			return false
	return true

func export_asset(o: Dictionary) -> Dictionary:
	var target := str(o.get("output",""))
	var node: Node = host._lookup(root,str(o.get("path","")))
	if not node is Node3D or not target.is_absolute_path() or target.get_extension().to_lower() != "glb" or FileAccess.file_exists(target):
		return err("Need a Node3D and a new GLB path")
	var original := ""
	var equivalent := false
	if node.has_meta("pipeline_asset") and node.has_node("Visual") and not o.get("include_wrapper",false):
		original = str(node.get_meta("pipeline_asset"))
		node = node.get_node("Visual")
		if not o.get("keep_transform",false) and node.scene_file_path == original and resource_ok(original,"PackedScene") and host._unsaved_scenes().is_empty():
			var pristine: Node = load(original).instantiate()
			equivalent = same_visual(node,pristine)
			pristine.free()
	var duplicate: Node = node.duplicate(Node.DUPLICATE_GROUPS)
	if not duplicate is Node3D:
		if duplicate:
			duplicate.free()
		return err("Cannot duplicate the selected node")
	# Editor GLTFDocument skips descendants without owners. Duplicate onto
	# a detached root and assign only those private nodes to that root.
	var mesh_count := int(duplicate is MeshInstance3D)
	for child in duplicate.find_children("*","",true,false):
		child.owner = duplicate
		if child is MeshInstance3D and child.mesh:
			mesh_count += 1
	if not mesh_count:
		duplicate.free()
		return err("No exportable meshes under this node")
	if not o.get("keep_transform",false):
		duplicate.transform = Transform3D.IDENTITY
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var code := doc.append_from_scene(duplicate,state)
	if code == OK and state.get_meshes().is_empty():
		code = ERR_INVALID_DATA
	if code == OK:
		code = doc.write_to_filesystem(state,target)
	duplicate.free()
	if code != OK:
		return err("GLB export failed: "+error_string(code))
	return {"path":target,"node":str(root.get_path_to(node)),"source":original,"matches_import":equivalent,"mesh_nodes":mesh_count}
