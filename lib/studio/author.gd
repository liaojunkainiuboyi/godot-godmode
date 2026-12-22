extends SceneTree

var factory
var codec
var out: String
var rows := []
var why := ""

func finish(ok: bool) -> void:
	var result := FileAccess.open(out,FileAccess.WRITE)
	result.store_string(JSON.stringify({"passed":ok,"rows":rows,"reason":why}))
	result.close()
	quit(0 if ok else 1)

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	out = args[1]
	factory = load(args[2]).new()
	codec = load(args[3])
	var batch = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	for row in batch:
		if not (edit_inputs(row) if row.kind=="input" else author(row)):
			finish(false)
			return
	for row in batch:
		if row.kind=="input":
			continue
		var saved = ResourceLoader.load(row.path,"",ResourceLoader.CACHE_MODE_IGNORE)
		if not saved or (row.kind=="scene" and not saved is PackedScene):
			why = "Cannot reload "+row.path
			finish(false)
			return
		rows[batch.find(row)].merge(describe(saved))
		if saved is PackedScene:
			var instance: Node = saved.instantiate()
			if not instance:
				why = "Cannot instantiate "+row.path
				finish(false)
				return
			var count := instance.find_children("*","",true,false).size()+1
			if count != rows[batch.find(row)].nodes:
				why = "Node count changed on reload"
				instance.free()
				finish(false)
				return
			instance.free()
	finish(true)

func invalid(s: String) -> bool:
	why = s
	return false

func assign(subject: Object,k: String,v: Variant) -> bool:
	if k in ["name","owner","script","resource_path","scene_file_path"] or k.begins_with("_"):
		return invalid("Reserved field "+k)
	var value = v
	if v is Dictionary and v.has("resource"):
		if not str(v.resource).begins_with("res://") or not ResourceLoader.exists(v.resource):
			return invalid("Missing linked resource")
		value = load(v.resource)
	elif v is Dictionary and v.has("type") and v.has("args"):
		value = codec.decode(v)
	for prop in subject.get_property_list():
		if prop.name!=k or (not (prop.usage & PROPERTY_USAGE_STORAGE) and not (subject is Node3D and k in ["position","rotation","rotation_degrees","scale","quaternion"])) or (prop.usage & PROPERTY_USAGE_READ_ONLY):
			continue
		if prop.type in [TYPE_FLOAT,TYPE_INT] and typeof(value) in [TYPE_INT,TYPE_FLOAT]:
			value = type_convert(value,prop.type)
		elif prop.type in [TYPE_STRING_NAME,TYPE_NODE_PATH] and typeof(value)==TYPE_STRING:
			value = type_convert(value,prop.type)
		elif prop.type!=TYPE_NIL and typeof(value)!=prop.type:
			return invalid("Type mismatch on "+k+" expected "+type_string(prop.type))
		subject.set(k,value)
		return true
	return invalid("Not a storable property "+k)

func valid_class(kind: String,parent: String) -> bool:
	return ClassDB.can_instantiate(kind) and (kind==parent or ClassDB.is_parent_class(kind,parent)) and not kind.begins_with("Editor") and not ClassDB.is_parent_class(kind,"Script")

func add_clip(subject: Node,a: Dictionary) -> bool:
	if not subject is AnimationPlayer or not a.get("keys") is Array:
		return invalid("Expected AnimationPlayer and keys")
	var player: AnimationPlayer = subject
	if not player.has_animation_library(""):
		player.add_animation_library("",AnimationLibrary.new())
	var lib := player.get_animation_library("")
	if lib.has_animation(a.name):
		return invalid("Clip already exists")
	var clip := Animation.new()
	clip.length = float(a.get("length",1))
	var idx := clip.add_track(Animation.TYPE_VALUE)
	clip.track_set_path(idx,NodePath(str(a.track)))
	for key in a.keys:
		if float(key.time)<0 or float(key.time)>clip.length:
			return invalid("Key lies outside the clip")
		clip.track_insert_key(idx,float(key.time),codec.decode(key.value))
	return lib.add_animation(a.name,clip)==OK

func mesh_item(lib: MeshLibrary,a: Dictionary) -> bool:
	var id := int(a.get("id",lib.get_last_unused_item_id()))
	if lib.get_item_list().has(id) and not a.get("replace",false):
		return invalid("Item already exists")
	var src := load(str(a.file))
	var mesh: Mesh
	if src is Mesh:
		mesh = src
	elif src is PackedScene:
		var top: Node = src.instantiate()
		var start := top.get_node_or_null(NodePath(a.get("node",".")))
		if not start:
			top.free()
			return invalid("Missing mesh root")
		var meshes := start.find_children("*","MeshInstance3D",true,false)
		if start is MeshInstance3D:
			meshes.push_front(start)
		if meshes.size()>1 and not a.get("merge",false):
			top.free()
			return invalid("Choose one MeshInstance3D or explicitly merge all surfaces")
		var joined := ArrayMesh.new()
		for mi in meshes:
			if not mi.mesh or mi.skin or (mi.mesh is ArrayMesh and mi.mesh.get_blend_shape_count()>0) or mi.skeleton and mi.get_node_or_null(mi.skeleton) is Skeleton3D:
				top.free()
				return invalid("MeshLibrary accepts static mesh data only")
			var xf := Transform3D.IDENTITY
			var cursor: Node = mi
			while cursor and cursor!=start:
				if cursor is Node3D:
					xf = cursor.transform*xf
				cursor = cursor.get_parent()
			for i in mi.mesh.get_surface_count():
				if joined.get_surface_count()>=256:
					top.free()
					return invalid("Too many material surfaces")
				var surface := SurfaceTool.new()
				surface.append_from(mi.mesh,i,xf)
				surface.set_material(mi.material_override if mi.material_override else mi.get_active_material(i))
				if not surface.commit(joined):
					top.free()
					return invalid("Cannot import surface")
		top.free()
		mesh = joined
	if not mesh or not mesh.get_surface_count() or (mesh is ArrayMesh and mesh.get_blend_shape_count()>0):
		return invalid("No static surfaces to export")
	if not lib.get_item_list().has(id):
		lib.create_item(id)
	lib.set_item_name(id,a.name)
	lib.set_item_mesh(id,mesh)
	lib.set_item_mesh_transform(id,Transform3D.IDENTITY)
	var kind := str(a.get("collision","none"))
	if kind!="none":
		var shape: Shape3D = mesh.create_convex_shape() if kind=="convex" else mesh.create_trimesh_shape()
		if not shape:
			return invalid("Failed to generate collision")
		lib.set_item_shapes(id,[shape,Transform3D.IDENTITY])
	else:
		lib.set_item_shapes(id,[])
	return true

func visual_step(shader: VisualShader,a: Dictionary) -> bool:
	if a.op=="visual_mode":
		var mode := ["spatial","canvas_item","particles","sky","fog"].find(a.mode)
		if mode<0:
			return invalid("Invalid shader mode")
		shader.set_mode(mode)
		return true
	var stage := ["vertex","fragment","light","start","process","collide","start_custom","process_custom","sky","fog"].find(a.get("stage","fragment"))
	if stage<0 or stage>=VisualShader.TYPE_MAX:
		return invalid("Invalid graph stage")
	var ids := shader.get_node_list(stage)
	var id := int(a.get("id",-1))
	var pos = a.get("pos",[0,0])
	var point := Vector2(pos[0],pos[1])
	if a.op=="visual_link" or a.op=="visual_unlink":
		var src := int(a.from)
		var dest := int(a.to)
		var output := int(a.from_port)
		var input := int(a.to_port)
		if src==dest or not ids.has(src) or not ids.has(dest):
			return invalid("Invalid shader link")
		if a.op=="visual_unlink":
			if not shader.is_node_connection(stage,src,output,dest,input):
				return invalid("Connection missing")
			shader.disconnect_nodes(stage,src,output,dest,input)
			return true
		if not shader.can_connect_nodes(stage,src,output,dest,input) or shader.connect_nodes(stage,src,output,dest,input)!=OK:
			return invalid("Incompatible ports or cycle")
		return true
	if id<2:
		return invalid("Use a non-reserved graph ID >=2")
	if a.op=="visual_node" or a.op=="visual_group":
		var kind: String = "VisualShaderNodeFrame" if a.op=="visual_group" else str(a.get("type",""))
		if ids.has(id) or not valid_class(kind,"VisualShaderNode") or kind in ["VisualShaderNodeOutput","VisualShaderNodeCustom"]:
			return invalid("Invalid or existing visual shader node")
		var add: VisualShaderNode = ClassDB.instantiate(kind)
		for k in a.get("props",{}):
			if not assign(add,k,a.props[k]):
				return false
		shader.add_node(stage,add,point,id)
		if not shader.get_node_list(stage).has(id):
			return invalid("Node creation rejected by the engine")
		if a.op=="visual_group":
			if not shader.has_method("attach_node_to_frame"):
				return invalid("Grouping unavailable on this engine")
			add.set("title",a.get("title","Group"))
			for member in a.members:
				if not ids.has(int(member)):
					return invalid("Unknown frame member")
				shader.call("attach_node_to_frame",stage,int(member),id)
		return true
	if not ids.has(id):
		return invalid("Expected existing visual node")
	match a.op:
		"visual_move":
			shader.set_node_position(stage,id,point)
		"visual_remove":
			shader.remove_node(stage,id)
		"visual_set":
			return assign(shader.get_node(stage,id),a.key,a.value)
		_:
			return invalid("Unknown shader edit")
	return true

func describe(resource: Resource) -> Dictionary:
	if resource is MeshLibrary:
		var items := []
		for id in resource.get_item_list():
			var mesh: Mesh = resource.get_item_mesh(id)
			items.append({"id":id,"name":resource.get_item_name(id),"surfaces":mesh.get_surface_count() if mesh else 0,
				"collision_shapes":int(resource.get_item_shapes(id).size()/2.0),"faces":int(mesh.get_faces().size()/3.0) if mesh else 0})
		return {"items":items}
	if resource is VisualShader:
		var graph := []
		for stage in VisualShader.TYPE_MAX:
			var nodes := []
			for id in resource.get_node_list(stage):
				var item: VisualShaderNode = resource.get_node(stage,id)
				if not item:
					continue
				var pos: Vector2 = resource.get_node_position(stage,id)
				var info := {"id":id,"type":item.get_class(),"pos":[pos.x,pos.y]}
				if "constant" in item:
					info["constant"] = codec.encode(item.get("constant"),false)
				if item.has_method("get_frame"):
					info["frame"] = item.call("get_frame")
				if item.has_method("get_attached_nodes"):
					info["members"] = Array(item.call("get_attached_nodes"))
					info["title"] = item.call("get_title")
				nodes.append(info)
			if nodes.size()>1:
				graph.append({"stage":stage,"nodes":nodes,"links":resource.get_node_connections(stage)})
		return {"graph":graph,"mode":resource.get_mode()}
	return {}

func act(top: Variant,a: Dictionary) -> bool:
	var obj = top
	if top is Node:
		obj = top.get_node_or_null(NodePath(a.get("node",".")))
		if not obj or (obj!=top and obj.owner!=top):
			return invalid("Not a locally owned node")
	if a.op=="mesh_item" and obj is MeshLibrary:
		return mesh_item(obj,a)
	if str(a.op).begins_with("visual_") and obj is VisualShader:
		return visual_step(obj,a)
	if a.op=="set":
		return assign(obj,a.key,a.value)
	if not obj is Node:
		return invalid("Expected a scene node")
	match a.op:
		"create","duplicate","instance":
			var parent: Node = top.get_node_or_null(NodePath(a.get("parent",".")))
			if not parent or (parent!=top and parent.owner!=top) or not a.get("name") or parent.has_node(NodePath(a.name)):
				return invalid("Missing parent or duplicate child")
			var n: Node
			if a.op=="create":
				if not valid_class(a.type,"Node"):
					return invalid("Invalid class "+str(a.type))
				n = ClassDB.instantiate(a.type)
			elif a.op=="instance":
				var ps = load(a.file)
				if not ps is PackedScene:
					return invalid("Missing PackedScene")
				n = ps.instantiate()
			else:
				if obj==top:
					return invalid("Can't duplicate root")
				n = obj.duplicate()
			if not n:
				return invalid("Cannot create node")
			n.name = a.name
			parent.add_child(n)
			n.owner = top
			if a.op=="duplicate":
				for child in n.find_children("*","",true,false):
					if not child.owner:
						child.owner = top
			for k in a.get("props",{}):
				if not assign(n,k,a.props[k]):
					return false
		"delete":
			if obj==top:
				return invalid("Can't delete root")
			obj.free()
		"rename":
			if not a.name or (obj!=top and obj.get_parent().has_node(NodePath(a.name))):
				return invalid("Name conflict")
			obj.name = a.name
		"reparent":
			var parent: Node = top.get_node_or_null(NodePath(a.parent))
			if not parent or (parent!=top and parent.owner!=top) or obj==top or obj==parent or obj.is_ancestor_of(parent) or parent.has_node(NodePath(obj.name)):
				return invalid("Invalid destination")
			var owned := [obj]
			for n in obj.find_children("*","",true,false):
				if n.owner==top:
					owned.append(n)
			obj.reparent(parent,false)
			for n in owned:
				n.owner = top
		"script":
			var script = load(a.file)
			if not script is Script or not obj.is_class(script.get_instance_base_type()):
				return invalid("Incompatible script")
			obj.set_script(script)
		"connect","disconnect":
			var dst: Node = top.get_node_or_null(NodePath(a.target))
			if not dst or not obj.has_signal(a.signal) or not dst.has_method(a.method):
				return invalid("Missing signal or method")
			var cb := Callable(dst,a.method)
			if a.op=="connect":
				if obj.is_connected(a.signal,cb) or obj.connect(a.signal,cb,CONNECT_PERSIST)!=OK:
					return invalid("Duplicate or failed signal")
			else:
				if not obj.is_connected(a.signal,cb):
					return invalid("No connection")
				obj.disconnect(a.signal,cb)
		"group":
			if a.get("remove",false):
				obj.remove_from_group(a.name)
			else:
				obj.add_to_group(a.name,true)
		"animation":
			return add_clip(obj,a)
		"tile":
			if not obj is TileMapLayer or not obj.tile_set or not a.get("cells") is Array:
				return invalid("TileMapLayer with TileSet required")
			for c in a.cells:
				var xy := Vector2i(int(c.pos[0]),int(c.pos[1]))
				if c.get("erase",false):
					obj.erase_cell(xy)
				else:
					if not obj.tile_set.has_source(c.source):
						return invalid("Missing tile source")
					obj.set_cell(xy,int(c.source),Vector2i(c.atlas[0],c.atlas[1]),int(c.get("alternative",0)))
		_:
			return invalid("Unknown operation")
	return true

func make_binding(d: Dictionary) -> InputEvent:
	var event: InputEvent
	if d.has("keycode") or d.has("physical_keycode"):
		var physical := d.has("physical_keycode")
		var value = d.get("physical_keycode",d.get("keycode"))
		var key := int(OS.find_keycode_from_string(value)) if value is String else int(value)
		if key<=0 or key>0x1ffffff or OS.get_keycode_string(key)=="":
			return null
		var press := InputEventKey.new()
		if physical:
			press.physical_keycode = key
		else:
			press.keycode = key
		event = press
	elif d.has("mouse_button"):
		var mouse := InputEventMouseButton.new()
		mouse.button_index = int(d.mouse_button)
		event = mouse
	elif d.has("joy_button"):
		var joy := InputEventJoypadButton.new()
		joy.button_index = int(d.joy_button)
		event = joy
	else:
		var axis := InputEventJoypadMotion.new()
		axis.axis = int(d.joy_axis)
		axis.axis_value = float(d.direction)
		event = axis
	event.device = int(d.get("device",-1))
	if event is InputEventWithModifiers:
		event.shift_pressed = d.get("shift",false)
		event.ctrl_pressed = d.get("ctrl",false)
		event.meta_pressed = d.get("meta",false)
		event.alt_pressed = d.get("alt",false)
	return event

func event_key(event: InputEvent) -> Array:
	var key := [event.get_class(),event.device]
	if event is InputEventWithModifiers:
		key.append_array([event.shift_pressed,event.ctrl_pressed,event.meta_pressed,event.alt_pressed,event.command_or_control_autoremap])
	if event is InputEventKey:
		# Match from the existing action's point of view. Older project files
		# sometimes store both codes and Unicode for one logical binding.
		if event.keycode:
			key.append_array(["logical",int(event.keycode)])
		elif event.physical_keycode:
			key.append_array(["physical",int(event.physical_keycode),int(event.location)])
		else:
			key.append_array(["unicode",int(event.unicode),int(event.key_label)])
	elif event is InputEventMouseButton:
		key.append(int(event.button_index))
	elif event is InputEventJoypadButton:
		key.append(int(event.button_index))
	elif event is InputEventJoypadMotion:
		key.append_array([int(event.axis),float(event.axis_value)])
	else:
		key.append(var_to_str(event))
	return key

func edit_inputs(row: Dictionary) -> bool:
	var changes := []
	var patches := []
	for step in row.steps:
		var name: String = step.name
		var old := ConfigFile.new()
		if step.item:
			if old.parse("[input]\n"+str(step.item)+"\n")!=OK or not old.has_section_key("input",name):
				return invalid("Bad input action "+name)
		var action = old.get_value("input",name,{"deadzone":0.5,"events":[]})
		if not action is Dictionary or not action.get("events") is Array or typeof(action.get("deadzone")) not in [TYPE_FLOAT,TYPE_INT]:
			return invalid("Expected an input action dictionary")
		var events: Array = action.events.duplicate()
		var before := []
		for event in events:
			if not event is InputEvent:
				return invalid("Invalid existing event")
			before.append(event_key(event))
		if step.mode in ["delete","replace"]:
			events.clear()
		var keys: Array = [] if events.is_empty() else before.duplicate()
		for spec in step.events:
			var binding := make_binding(spec)
			if not binding:
				return invalid("Unknown keyboard key in "+name)
			var key := event_key(binding)
			if step.mode=="remove":
				var index := keys.find(key)
				while index>=0:
					keys.remove_at(index)
					events.remove_at(index)
					index = keys.find(key)
			elif not keys.has(key):
				events.append(binding)
				keys.append(key)
		var dz := float(step.get("deadzone",action.deadzone))
		var text: String = step.item
		if step.mode=="delete":
			text = ""
		elif not step.item or before!=keys or not is_equal_approx(dz,float(action.deadzone)):
			var fresh := ConfigFile.new()
			action["events"] = events
			action["deadzone"] = dz
			fresh.set_value("input",name,action)
			var encoded := fresh.encode_to_text()
			var test := ConfigFile.new()
			if test.parse(encoded)!=OK or not test.has_section_key("input",name):
				return invalid("Cannot reload input "+name)
			var saved: Dictionary = test.get_value("input",name)
			var readback := []
			for event in saved.events:
				readback.append(event_key(event))
			if readback!=keys or not is_equal_approx(saved.deadzone,dz):
				return invalid("Event changed on reload for "+name)
			text = encoded.strip_edges().trim_prefix("[input]").strip_edges()
			if not text.begins_with(name+"=") and not text.begins_with('"'+name+'"='):
				return invalid("Unexpected input field format")
		changes.append({"name":name,"mode":step.mode,"before":before.size(),"after":keys.size(),"deleted":step.mode=="delete","deadzone":dz,"changed":text!=step.item})
		patches.append({"name":name,"text":text})
	rows.append({"path":row.path,"operations":row.steps.size(),"changes":changes,"patches":patches,"class":"InputMap","reloaded":true})
	return true

func author(row: Dictionary) -> bool:
	var obj
	if row.get("recipe"):
		obj = factory.make(row.recipe,row.params)
	elif FileAccess.file_exists(row.path):
		obj = ResourceLoader.load(row.path,"",ResourceLoader.CACHE_MODE_IGNORE)
		if obj is PackedScene:
			obj = obj.instantiate()
	elif row.get("root_type") and valid_class(row.root_type,"Node" if row.kind=="scene" else "Resource"):
		obj = ClassDB.instantiate(row.root_type)
		if obj is Node:
			obj.name = row.params.get("name",row.root_type)
	if obj and row.get("root_type") in ["VisualShader","MeshLibrary"] and not obj.is_class(row.root_type):
		return invalid("Existing resource has a different type")
	if not obj:
		return invalid("Invalid input "+str(row.path)+" "+factory.reason)
	for step in row.steps:
		if not act(obj,step):
			if obj is Node:
				obj.free()
			return false
	var res: Resource
	var count := 0
	var class_id: String = obj.get_class()
	if obj is Node:
		count = obj.find_children("*","",true,false).size()+1
		res = PackedScene.new()
		var code = res.pack(obj)
		obj.free()
		if code!=OK:
			return invalid("Packing failed")
	else:
		res = obj
	var inspect_only: bool = row.steps.is_empty() and not row.get("recipe") and FileAccess.file_exists(row.path) and (res is VisualShader or res is MeshLibrary)
	var saved := OK if inspect_only else ResourceSaver.save(res,row.path)
	if saved!=OK:
		return invalid("ResourceSaver: "+error_string(saved))
	rows.append({"path":row.path,"class":class_id,"nodes":count,"operations":row.steps.size(),"reloaded":true})
	return true
