extends RefCounted
# Non-owning subscriptions: never retain object arguments in the buffer.
var host: Node
var subscriptions := {}
var sequence := 0
var buffer: Array = []

func _init(node: Node) -> void:
	host = node

func _fail(message: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":message}

# The final bound argument is the non-null subscription ID. The explicit
# parameters also work on engines before GDScript varargs (4.5).
func _on_signal(a0=null,a1=null,a2=null,a3=null,a4=null,a5=null,a6=null,a7=null,a8=null,a9=null,a10=null,a11=null,a12=null,a13=null,a14=null,a15=null,a16=null,a17=null,a18=null,a19=null,a20=null,a21=null,a22=null,a23=null,a24=null,a25=null,a26=null,a27=null,a28=null,a29=null,a30=null,a31=null) -> void:
	var args := [a0,a1,a2,a3,a4,a5,a6,a7,a8,a9,a10,a11,a12,a13,a14,a15,a16,a17,a18,a19,a20,a21,a22,a23,a24,a25,a26,a27,a28,a29,a30,a31]
	while not args.is_empty() and args.back()==null:
		args.pop_back()
	if args.is_empty():
		return
	var id: String = args.pop_back()
	if not subscriptions.has(id):
		return
	var info: Dictionary = subscriptions[id]
	var values := []
	for arg in args:
		match typeof(arg):
			TYPE_NIL,TYPE_BOOL,TYPE_INT,TYPE_FLOAT,TYPE_VECTOR2,TYPE_VECTOR3,TYPE_VECTOR4,TYPE_COLOR:
				values.append(arg)
			TYPE_STRING,TYPE_STRING_NAME,TYPE_NODE_PATH:
				values.append(str(arg).left(512))
			TYPE_OBJECT:
				if not is_instance_valid(arg):
					values.append(null)
				elif arg is Node and arg.is_inside_tree():
					values.append({"node":str(arg.get_path())})
				else:
					values.append({"class":arg.get_class(),"id":str(arg.get_instance_id())})
			_:
				values.append({"type_name":type_string(typeof(arg)),"preview":str(arg).left(256)})
	sequence += 1
	buffer.append({"seq":sequence,"name":id,"path":info.path,"signal":info.signal_name,
		"frame":host._frame,"physics_tick":host._physics,"at_ms":Time.get_ticks_msec(),"arguments":values})
	if buffer.size() > 512:
		buffer.pop_front()

func _drop(id: String) -> bool:
	if not subscriptions.has(id):
		return false
	var info: Dictionary = subscriptions[id]
	var source := instance_from_id(info.object_id)
	if is_instance_valid(source) and source.is_connected(info.signal_name,info.callback):
		source.disconnect(info.signal_name,info.callback)
	return subscriptions.erase(id)

func clear() -> void:
	for id in subscriptions.keys():
		_drop(id)

func run(method: String,p: Dictionary) -> Dictionary:
	if method == "runtime.watch_signal":
		if subscriptions.has(p.name) or subscriptions.size() >= 64:
			return _fail("Duplicate or too many subscriptions")
		var source: Node = host.state._node(p.path)
		if source == null or not source.has_signal(p.signal):
			return _fail("Node or signal not found")
		for sig in source.get_signal_list():
			if sig.name == p.signal and sig.args.size()>31:
				return _fail("Too many signal arguments")
		var cb := _on_signal.bind(str(p.name))
		var err := source.connect(p.signal,cb)
		if err != OK:
			return _fail(error_string(err))
		subscriptions[p.name] = {"path":str(source.get_path()),"object_id":source.get_instance_id(),
			"signal_name":str(p.signal),"callback":cb}
		return {"name":p.name,"connected":true,"after":sequence}
	if method == "runtime.unwatch_signal":
		return {"name":p.name,"disconnected":_drop(p.name)}
	var after := int(p.get("after",0))
	var limit := mini(int(p.get("limit",100)),512)
	var rows := []
	for entry in buffer:
		if entry.seq > after and (not p.has("name") or p.name == entry.name):
			rows.append(entry)
			if rows.size() >= limit:
				break
	var active := []
	for id in subscriptions.keys():
		var s: Dictionary = subscriptions[id]
		if not is_instance_id_valid(s.object_id):
			subscriptions.erase(id)
		else:
			active.append({"name":id,"path":s.path,"signal":s.signal_name})
	return {"latest":sequence,"next_after":rows[-1].seq if rows else after,"events":rows,"subscriptions":active,
		"lost":maxi(0,sequence-buffer.size()-after)}
