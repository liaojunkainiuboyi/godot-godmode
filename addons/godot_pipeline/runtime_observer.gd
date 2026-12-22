extends RefCounted

# Tables contain immutable JSON scalars/tuples only. No scene object, arbitrary
# Resource, handle or custom method is retained across observation requests.
const MAX_FIELDS := 128
const TABLE_BYTES := 524288
const TRACE_BYTES := 8388608
const CACHE_LIMIT := 16
var host: Node
var known := {}
var trace: Dictionary = {}
var active := false

func _init(node:Node) -> void:
	host=node

func _error(code:String,message:String) -> Dictionary:
	return {"errorCode":code,"message":message}

func _tuple(v:Variant) -> Variant:
	match typeof(v):
		TYPE_NIL,TYPE_BOOL,TYPE_INT,TYPE_FLOAT,TYPE_STRING:
			return v
		TYPE_STRING_NAME,TYPE_NODE_PATH:
			return str(v)
		TYPE_VECTOR2,TYPE_VECTOR2I:
			return [v.x,v.y]
		TYPE_VECTOR3,TYPE_VECTOR3I:
			return [v.x,v.y,v.z]
		TYPE_VECTOR4,TYPE_VECTOR4I,TYPE_QUATERNION:
			return [v.x,v.y,v.z,v.w]
		TYPE_COLOR:
			return [v.r,v.g,v.b,v.a]
		TYPE_RECT2,TYPE_RECT2I:
			return [v.position.x,v.position.y,v.size.x,v.size.y]
		TYPE_TRANSFORM2D:
			return [v.x.x,v.x.y,v.y.x,v.y.y,v.origin.x,v.origin.y]
		TYPE_TRANSFORM3D:
			var b:Basis=v.basis
			return [b.x.x,b.x.y,b.x.z,b.y.x,b.y.y,b.y.z,b.z.x,b.z.y,b.z.z,v.origin.x,v.origin.y,v.origin.z]
		_:
			return {"unsupported":true}

func _valid(v:Variant) -> bool:
	if v is String:
		return v.length()<=4096
	if v is float:
		return is_finite(v)
	if v is int:
		return v>=-9007199254740991 and v<=9007199254740991
	if v is Array:
		for item in v:
			if not _valid(item):
				return false
	return not v is Dictionary

func _bind(o:Dictionary) -> Dictionary:
	var scene:=host.get_tree().current_scene
	if not scene or not scene.is_node_ready():
		return _error("NOT_READY","A ready scene is required")
	var fields: Array=[]
	var refs: Array=[]
	var used: Dictionary={}
	var targets=o.get("targets",[])
	if not targets is Array or targets.is_empty() or targets.size()>MAX_FIELDS:
		return _error("INVALID_ARGUMENT","Select 1..128 fields")
	for target in targets:
		if not target is Dictionary or not target.get("path") is String or not target.get("props") is Array or target.props.is_empty():
			return _error("INVALID_ARGUMENT","Expected path and props")
		var node: Node=host.state._node(target.path)
		if not node or (node!=scene and not scene.is_ancestor_of(node)):
			return _error("NOT_FOUND","Expected a node in the current scene: "+target.path)
		var names: Dictionary={}
		for field in node.get_property_list():
			if not (field.usage & (PROPERTY_USAGE_CATEGORY|PROPERTY_USAGE_GROUP|PROPERTY_USAGE_SUBGROUP)):
				names[str(field.name)]=true
		var rel:=str(scene.get_path_to(node))
		for prop in target.props:
			if not prop is String or not names.has(prop) or prop=="script":
				return _error("NOT_FOUND","Unknown or unsupported property on "+rel+": "+str(prop))
			var key:=JSON.stringify([rel,prop])
			if used.has(key) or fields.size()>=MAX_FIELDS:
				return _error("INVALID_ARGUMENT","Choose unique fields (128 maximum)")
			used[key]=true
			refs.append(node)
			fields.append({"path":rel,"prop":prop})
	return {"scene":scene.scene_file_path,"scene_id":scene.get_instance_id(),"fields":fields,"refs":refs}

func _read(table:Dictionary) -> Dictionary:
	var scene:=host.get_tree().current_scene
	if not scene or scene.get_instance_id()!=table.scene_id:
		return _error("CONFLICT","Scene changed during observation")
	var values: Array=[]
	var before: int=host.server.logger.error_count
	for i in table.fields.size():
		var f: Dictionary=table.fields[i]
		if not is_instance_valid(table.refs[i]):
			return _error("CONFLICT","Node was freed: "+f.path)
		var node:Node=table.refs[i]
		if not node.is_inside_tree() or (node!=scene and not scene.is_ancestor_of(node)) or str(scene.get_path_to(node))!=f.path:
			return _error("CONFLICT","Target moved or left the scene: "+f.path)
		var raw:Variant=node.get(f.prop)
		var kind:=type_string(typeof(raw))
		if f.has("type") and f.type!=kind:
			return _error("CONFLICT","Property type changed: "+f.prop)
		f["type"]=kind
		var value:Variant=_tuple(raw)
		if not _valid(value):
			return _error("UNSUPPORTED","Choose a finite scalar, text, vector, color, rectangle, quaternion or transform: "+f.path+"."+f.prop)
		values.append(value)
	if host.server.logger.error_count>before:
		return _error("RUNTIME_EXCEPTION","Error while reading observed properties")
	return {"values":values}

func observe(o:Dictionary) -> Dictionary:
	var table:=_bind(o)
	if table.has("errorCode"):return table
	var row:=_read(table)
	if row.has("errorCode"):return row
	var serialized:=JSON.stringify([table.scene,table.fields,row.values],"",true,true)
	if serialized.to_utf8_buffer().size()>TABLE_BYTES:
		return _error("TOO_LARGE","Reduce observed data to 512 KiB")
	var revision:=serialized.sha256_text()
	var result:={"scene":table.scene,"pid":OS.get_process_id(),"revision":revision,"count":table.fields.size(),
		"physics_ticks":host._physics,"frame":host._frame,"paused":host.get_tree().paused,"hz":Engine.physics_ticks_per_second}
	var since:String=o.get("since","")
	if not since.is_empty():
		if not known.has(since) or known[since].scene_id!=table.scene_id:
			return _error("STALE_OBSERVATION","Revision evicted or scene changed. Read without since.")
		var previous:Dictionary=known[since]
		if previous.fields!=table.fields:
			return _error("CONFLICT","Use the same paths, property types and order for a delta")
		result["changes"]=[]
		if since!=revision:
			for i in table.fields.size():
				if JSON.stringify(row.values[i],"",true,true)!=JSON.stringify(previous.values[i],"",true,true):
					result.changes.append({"index":i,"path":table.fields[i].path,"prop":table.fields[i].prop,"before":previous.values[i],"value":row.values[i]})
		result["changed"]=result.changes.size()
	else:
		result["fields"]=table.fields
		result["values"]=row.values
	if o.get("remember",true):
		known.erase(revision)
		known[revision]={"scene_id":table.scene_id,"fields":table.fields,"values":row.values}
		while known.size()>CACHE_LIMIT:known.erase(known.keys()[0])
	return result

# Called before input for the next physics tick is injected. A trace of N
# ticks contains the initial state and exactly N post-simulation records.
func sample() -> Dictionary:
	var data:=_read(trace.table)
	if data.has("errorCode"):return data
	var encoded:=JSON.stringify(data.values,"",false,true)
	trace.bytes+=encoded.to_utf8_buffer().size()+1
	if trace.bytes>TRACE_BYTES:
		return _error("TOO_LARGE","Trace exceeded 8 MiB. Reduce duration or fields.")
	trace.rows.append(data.values)
	return {}

func run(o:Dictionary,ticket:Dictionary) -> Dictionary:
	if active or not host.get_tree().paused or host._step_job or host.tape.playing or host.tape.recording or host._input_busy or host._capturing or host._render_probe:
		return _error("BUSY","Pause a ready runtime with no active step, recording, capture or input")
	var table:=_bind(o)
	if table.has("errorCode"):return table
	var frames:=int(o.get("frames",0))
	if frames<1 or frames>3600 or (frames+1)*table.fields.size()>120000:
		return _error("INVALID_ARGUMENT","Select 1..3600 ticks and at most 120,000 field samples")
	if o.has("tape") and (not o.tape is Dictionary or o.tape.get("ticks")!=frames):
		return _error("INVALID_ARGUMENT","Trace length must match tape")
	trace={"table":table,"rows":[],"bytes":0}
	var initial:=sample()
	if initial.has("errorCode"):
		trace={}
		return initial
	var digest:=JSON.stringify([table.scene,table.fields,trace.rows[0]],"",true,true).sha256_text()
	if o.get("expected_tick")!=host._physics or o.get("expected_revision")!=digest:
		trace={}
		return _error("CONFLICT","World changed during trace preflight")
	var hz:=Engine.physics_ticks_per_second
	if o.has("tape"):
		var start:Dictionary=host.tape.begin_replay(o)
		if start.has("errorCode"):
			trace={}
			return start
	active=true
	var result:Dictionary=await host._step({"kind":"physics","frames":frames,"_gp":ticket})
	active=false
	if o.has("tape"):result.merge(host.tape.finish())
	var rows:Array=trace.rows
	trace={}
	if result.has("errorCode"):
		result["advanced"]=rows.size()-1
		return result
	if rows.size()!=frames+1 or result.physics_ticks!=frames or Engine.physics_ticks_per_second!=hz:
		return _error("INCOMPLETE","Unexpected physics tick count or changed physics rate")
	result["trace"]={"format":"gp-physics-1","scene":table.scene,"hz":hz,"ticks":frames,"fields":table.fields,"rows":rows}
	result["pid"]=OS.get_process_id()
	return result
