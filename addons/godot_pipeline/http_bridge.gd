@tool
extends RefCounted

const Codec = preload("variant_codec.gd")
const Eval = preload("eval_helper.gd")
const MAX_BODY := 16777216

# Logger and ScriptBacktrace were added after Godot 4.4. Keep the
# callback in a separate compilation unit so old projects can still parse.
const LOGGER_SOURCE := """@tool
extends Logger
var lock := Mutex.new()
var entries: Array = []
var errors: Array = []
var error_count := 0
func _record(text:String, kind:String) -> void:
	lock.lock()
	var record := {"at":Time.get_datetime_string_from_system(true),"kind":kind,"text":text.left(4096)}
	entries.append(record)
	if entries.size()>1000:
		entries.pop_front()
	if kind == "error":
		error_count += 1
		errors.append(record)
		if errors.size()>40:
			errors.pop_front()
	lock.unlock()
func _log_message(message:String, error:bool) -> void:
	if not message.strip_edges().is_empty():
		_record(message.strip_edges(), "stderr" if error else "info")
func _log_error(function:String, file:String, line:int, code:String, rationale:String, _notify:bool, kind:int, _traces:Array[ScriptBacktrace]) -> void:
	_record("%s:%d %s %s %s" % [file,line,function,code,rationale], "warning" if kind==1 else "error")
func errors_after(n:int) -> Array:
	lock.lock()
	var snapshot := errors.slice(maxi(0,errors.size()-(error_count-n)))
	lock.unlock()
	return snapshot
"""
class LogTail extends RefCounted:
	var lock := Mutex.new()
	var entries: Array = []
	var errors: Array = []
	var offset := 0
	var total := 0
	var file := OS.get_environment("GODOT_PIPELINE_LOG")
	var error_count: int:
		get:
			refresh()
			return total
	func refresh() -> void:
		if not file or not FileAccess.file_exists(file):
			return
		var stream := FileAccess.open(file,FileAccess.READ)
		if not stream:
			return
		var size := stream.get_length()
		if size < offset:
			offset = 0
		if size == offset:
			return
		stream.seek(maxi(offset,size-1048576))
		while stream.get_position() < size:
			var line := stream.get_line().strip_edges()
			if not line:
				continue
			var failure := line.begins_with("ERROR:") or line.begins_with("SCRIPT ERROR:")
			var row := {"at":Time.get_datetime_string_from_system(true),"text":line.left(4096),"kind":"error" if failure else "info"}
			entries.append(row)
			if entries.size()>1000:
				entries.pop_front()
			if failure:
				total += 1
				errors.append(row)
				if errors.size()>40:
					errors.pop_front()
		offset = stream.get_position()
	func errors_after(n:int) -> Array:
		refresh()
		return errors.slice(maxi(0,errors.size()-(total-n)))

func create_logger() -> Object:
	if OS.has_method("add_logger") and ClassDB.class_exists("Logger"):
		var script := GDScript.new()
		script.source_code = LOGGER_SOURCE
		if script.reload() == OK:
			return script.new()
	return LogTail.new()

# Process-scoped replay receipts survive MCP/CLI reconnects. Never persist credentials.
const MAX_RECEIPTS := 256
const RECEIPT_BYTES := 16777216
var receipts: Dictionary = {}
var receipts_bytes := 0
var pending: Dictionary = {}

static func aborted(ticket: Dictionary) -> bool:
	return ticket.get("cancelled", false) or Time.get_ticks_msec() >= int(ticket.get("until", 9223372036854775807))

static func abort_result(ticket: Dictionary) -> Dictionary:
	return {"errorCode": "CANCELLED" if ticket.get("cancelled", false) else "TIMEOUT",
		"message": "Bridge operation interrupted; inspect state before retrying."}

func _remember(key: String, signature: String, payload: Dictionary) -> void:
	var size := JSON.stringify(payload).to_utf8_buffer().size()
	var saved := payload
	if size > 2097152:
		saved = {"error":{"code":-32000,"message":"Already executed; result was larger than the receipt limit",
			"data":{"errorCode":"RESULT_NOT_CACHED"}}}
		size = 256
	receipts[key] = {"signature":signature,"saved":saved,"bytes":size}
	receipts_bytes += size
	while receipts.size() > MAX_RECEIPTS or receipts_bytes > RECEIPT_BYTES:
		var first: String = receipts.keys()[0]
		receipts_bytes -= int(receipts[first].bytes)
		receipts.erase(first)

var logger = create_logger()
var listener := TCPServer.new()
var clients: Array = []
var endpoint := ""
var token := ""
var port := 0
var instance_name := ""
var dispatch: Callable
var host: Node
var embedded: RefCounted
var mcp_only := false
var activity: Control

func start(node:Node, role:String, fn:Callable, instance:String = "") -> bool:
	if mcp_only and (role != "editor" or embedded == null or instance.is_empty()):
		return false
	host = node
	dispatch = fn
	instance_name = instance
	var first := 7850 if role=="editor" else 7950
	var suffix := "" if instance.is_empty() else "_" + instance
	for candidate in range(first, first+50):
		if listener.listen(candidate,"127.0.0.1") != OK:
			continue
		port = candidate
		token = Crypto.new().generate_random_bytes(32).hex_encode()
		DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("res://.godot"))
		endpoint = "res://.godot/godot_pipeline_"+role+suffix+".json"
		var file := FileAccess.open(endpoint,FileAccess.WRITE)
		if file == null:
			listener.stop()
			port = 0
			return false
		var info := {"protocol":2,"keep_alive":true,"port":port,"pid":OS.get_process_id(),"role":role,
			"instance":instance,"godot_version":Engine.get_version_info().string,"embedded_mcp":embedded!=null,
			"project_path":ProjectSettings.globalize_path("res://"),
			"started_at":Time.get_datetime_string_from_system(true)+"Z"}
		if mcp_only:
			info["mcp_only"] = true
		else:
			info["token"] = token
		file.store_string(JSON.stringify(info))
		file.close()
		if not logger is LogTail:
			OS.call("add_logger",logger)
		return true
	push_error("godot-pipeline could not bind a loopback port")
	return false

func close() -> void:
	if listener.is_listening():
		if not logger is LogTail:
			OS.call("remove_logger",logger)
		listener.stop()
	port = 0
	embedded = null
	activity = null
	for ticket in pending.values():
		ticket.cancelled = true
	for c in clients:
		c.tcp.disconnect_from_host()
	clients.clear()
	if not endpoint.is_empty() and FileAccess.file_exists(endpoint):
		var info = JSON.parse_string(FileAccess.get_file_as_string(endpoint))
		if info is Dictionary and ((not mcp_only and info.get("token")==token) or (mcp_only and info.get("pid")==OS.get_process_id() and info.get("instance")==instance_name)):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(endpoint))

func logs(limit:int) -> Dictionary:
	if logger is LogTail:
		logger.refresh()
	logger.lock.lock()
	var result: Array = logger.entries.slice(maxi(0,logger.entries.size()-limit))
	logger.lock.unlock()
	return {"logs":result,"source":"file" if logger is LogTail else "logger"}

func evaluate(code:String,ctx:Dictionary) -> Dictionary:
	ctx.merge({"tree":host.get_tree(),"root":host.get_tree().root,"scene":host.get_tree().current_scene,"bridge":host})
	return await Eval.execute(code,ctx,logger)

func _request(tcp: StreamPeerTCP) -> Dictionary:
	return {"tcp":tcp,"buf":PackedByteArray(),"len":-1,"out":PackedByteArray(),"written":0,
		"started":Time.get_ticks_msec(),"pending":false,"id":null,"reuse":false}

# The editor can synchronously pump a nested frame during import or save.
# Only one stack may mutate the HTTP client array. Asynchronous operations
# still yield and are resumed normally by the next outer frame.
var _polling := false

func poll(read_window := false) -> void:
	if _polling:
		return
	_polling = true
	_poll_clients(read_window)
	_polling = false

func _poll_clients(read_window: bool) -> void:
	while listener.is_connection_available() and clients.size()<32:
		var tcp := listener.take_connection()
		tcp.set_no_delay(true)
		clients.append(_request(tcp))
	for i in range(clients.size()-1,-1,-1):
		if i>=clients.size():
			continue
		var c: Dictionary = clients[i]
		var tcp: StreamPeerTCP = c.tcp
		tcp.poll()
		if tcp.get_status()!=StreamPeerTCP.STATUS_CONNECTED or Time.get_ticks_msec()-c.started > (300000 if c.pending else 30000):
			if c.has("ticket"):
				c.ticket.cancelled = true
			clients.remove_at(i)
			tcp.disconnect_from_host()
			continue
		# A paused world's early read window must never start a step, mutate
		# the scene, or split a physics frame. FIFO on each socket is unchanged.
		if c.has("deferred") and not read_window:
			var queued: Dictionary = c.deferred
			c.erase("deferred")
			_dispatch_message(c,queued)
		if not c.pending and c.out.is_empty():
			var avail := mini(tcp.get_available_bytes(), 262144)
			if avail>0:
				var data := tcp.get_partial_data(avail)
				if data[0]==OK:
					# On a reused socket the previous response can predate the next
					# request by many seconds. Only the first byte starts its budget.
					if c.len<0 and c.buf.is_empty() and data[1].size()>0:
						c.started = Time.get_ticks_msec()
					c.buf.append_array(data[1])
					_read(c,read_window)
		# A shutdown in the request itself may also have cleared the list.
		if i>=clients.size() or not is_same(clients[i],c):
			continue
		if not c.out.is_empty():
			var sent := tcp.put_partial_data(c.out.slice(c.written,c.written+262144))
			c.written += sent[1]
			if sent[0]!=OK or c.written>=c.out.size():
				if sent[0]==OK and c.reuse:
					clients[i] = _request(tcp)
				else:
					clients.remove_at(i)
					tcp.disconnect_from_host()

func _read(c:Dictionary,read_window:bool) -> void:
	if c.len<0:
		var header: String = c.buf.slice(0,16384).get_string_from_ascii()
		var boundary := header.find("\r\n\r\n")
		if boundary < 0:
			if c.buf.size()>=16384:
				_error(c,400,"Header too large")
			return
		var lines := header.left(boundary).split("\r\n")
		var request_line := lines[0].split(" ")
		if request_line.size()!=3:
			_error(c,400,"Expected HTTP request")
			return
		var headers := {}
		for line in lines.slice(1):
			var key := line.get_slice(":",0).strip_edges().to_lower()
			if not line.contains(":") or not key or headers.has(key):
				_error(c,400,"Duplicate or invalid header")
				return
			headers[key] = line.substr(line.find(":")+1).strip_edges()
		if request_line[1]=="/mcp" and embedded:
			var code: int = embedded.gate(headers,port,request_line[0])
			if code!=200:
				_error(c,code,"Direct MCP request rejected")
				return
			c["direct"] = true
			c["mirrors"] = {}
			for field in ["mcp-protocol-version","mcp-method","mcp-name"]:
				if headers.has(field):
					c.mirrors[field]=headers[field]
		elif mcp_only or request_line[1]!="/rpc":
			_error(c,404,"Unknown endpoint")
			return
		elif request_line[0]!="POST":
			_error(c,405,"POST required")
			return
		elif headers.get("authorization","")!="Bearer "+token:
			_error(c,401,"Unauthorized")
			return
		var length: String = headers.get("content-length","")
		if not length.is_valid_int() or int(length)<0 or int(length)>(2097152 if c.get("direct",false) else MAX_BODY) or headers.has("transfer-encoding"):
			_error(c,400,"Invalid Content-Length")
			return
		c.reuse = headers.get("connection","").to_lower()=="keep-alive"
		c.len=int(length)
		c.buf=c.buf.slice(boundary+4)
	if c.buf.size()<c.len:
		return
	if c.buf.size()!=c.len:
		_error(c,400,"HTTP pipelining is not supported")
		return
	c.pending=true
	var request = JSON.parse_string(c.buf.slice(0,c.len).get_string_from_utf8())
	c.buf=PackedByteArray()
	if not request is Dictionary or request.get("jsonrpc")!="2.0" or not request.get("method") is String or not request.get("params",{}) is Dictionary:
		_error(c,400,"Invalid JSON-RPC")
		return
	if read_window and (c.get("direct",false) or request.method not in ["runtime.get_prop","world.observe","runtime.status","runtime.perf","runtime.profile_status","runtime.record_status"]):
		c["deferred"] = request
		return
	_dispatch_message(c,request)

func _dispatch_message(c:Dictionary,request:Dictionary) -> void:
	c.id = request.get("id")
	if activity:
		c.activity_name = activity.label_for(request,c.get("direct",false))
		c.activity_start = Time.get_ticks_usec()
	if c.get("direct",false):
		if not request.has("id"):
			_reply(c,202,{})
			return
		if not c.id is String and (typeof(c.id) not in [TYPE_INT,TYPE_FLOAT] or not is_finite(c.id) or absf(c.id)>9007199254740991.0 or floor(c.id)!=c.id):
			_error(c,400,"Invalid request id")
			return
		var direct_response: Dictionary = await embedded.transport(request,c.mirrors,dispatch,host)
		var status_code := int(direct_response.get("status",200))
		direct_response.erase("status")
		_reply(c,status_code,direct_response)
		return
	var params: Dictionary = request.get("params", {})
	if request.method == "bridge.cancel":
		var cancel_id: Variant = params.get("id")
		var found := pending.has(cancel_id)
		if found:
			pending[cancel_id].cancelled = true
		_reply(c,200,{"result":{"cancelled":found}})
		return
	var key := str(request.get("idempotency_key",""))
	var signature := ""
	if not key.is_empty():
		if key.length() > 128:
			_error(c,400,"Invalid idempotency key")
			return
		signature = JSON.stringify([request.method,params],"",true,true).sha256_text()
		if receipts.has(key):
			var record: Dictionary = receipts[key]
			if record.signature != signature:
				_reply(c,200,{"error":{"code":-32000,"message":"Key already used for different parameters","data":{"errorCode":"KEY_CONFLICT"}}})
			else:
				var cached: Dictionary = record.saved.duplicate()
				cached.cached = true
				_reply(c,200,cached)
			return
		for ticket in pending.values():
			if ticket.key == key:
				_reply(c,200,{"error":{"code":-32000,"message":"Request is still running","data":{"errorCode":"IN_PROGRESS"}}})
				return
	if pending.has(c.id):
		_error(c,400,"Duplicate request ID")
		return
	var budget := clampi(int(request.get("deadline_ms",300000)),1,3600000)
	var ticket := {"key":key,"cancelled":false,"until":int(c.started)+budget}
	c.ticket = ticket
	pending[c.id] = ticket
	for k in ["args","props","value"]:
		if params.has(k):
			params[k] = Codec.decode(params[k])
	params._gp = ticket
	var before: int = logger.error_count
	var response: Variant = null
	if aborted(ticket):
		response = abort_result(ticket)
	else:
		response = await dispatch.call(request.method,params)
	pending.erase(c.id)
	var payload: Dictionary
	if response is Dictionary and response.has("errorCode"):
		payload = {"error":{"code":-32000,"message":str(response.get("message",response.errorCode)),"data":response}}
	elif response == null or (response is Dictionary and response.is_empty() and logger.error_count > before):
		payload = {"error":{"code":-32001,"message":"GDScript exception","data":{"errorCode":"RUNTIME_EXCEPTION","details":logger.errors_after(before)}}}
	else:
		payload = {"result":Codec.encode(response,false)}
	if not key.is_empty():
		_remember(key, signature, payload)
	_reply(c,200,payload.duplicate())

func _error(c:Dictionary,status:int,message:String) -> void:
	_reply(c,status,{"error":{"code":-32600,"message":message}})

func _reply(c:Dictionary,status:int,payload:Dictionary) -> void:
	if activity and c.has("activity_start"):
		var result = payload.get("result")
		var failed:bool = status>=400 or payload.has("error") or (result is Dictionary and result.get("isError",false)==true)
		activity.record(c.activity_name,c.get("direct",false),failed,Time.get_ticks_usec()-c.activity_start)
		c.erase("activity_start")
	c.reuse = c.reuse and status==200
	payload.jsonrpc="2.0"
	payload.id=c.id
	if status==202:
		c.out="HTTP/1.1 202 Accepted\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".to_ascii_buffer()
		return
	var bytes:=JSON.stringify(payload,"",false,true).to_utf8_buffer()
	c.out=("HTTP/1.1 %d %s\r\nContent-Type: application/json; charset=utf-8\r\nConnection: %s\r\nContent-Length: %d\r\n\r\n" % [status,"OK" if status==200 else "Error","keep-alive" if c.reuse else "close",bytes.size()]).to_ascii_buffer()
	c.out.append_array(bytes)

func find_node(root:Node,path:String) -> Node:
	if not is_instance_valid(root):
		return null
	if path in ["",".","/",str(root.name),"/"+str(root.name),str(root.get_path())]:
		return root
	if path.begins_with("/root/"):
		return root.get_node_or_null(NodePath(path))
	var rel := path.trim_prefix("/").trim_prefix(str(root.name)+"/")
	return root.get_node_or_null(NodePath(rel))

func describe_tree(node:Node,max_depth:int,include_transforms:bool) -> Dictionary:
	var result := {"path":str(node.get_path()),"name":str(node.name),"class":node.get_class(),"children":[]}
	if node.get_script()!=null:
		result["script"] = node.get_script().resource_path
	if include_transforms and (node is Node3D or node is Node2D):
		result["transform"]=node.transform
		result["global_transform"]=node.global_transform
	if max_depth>0:
		for child in node.get_children():
			result.children.append(describe_tree(child,max_depth-1,include_transforms))
	return result

func capture(viewport:Viewport,output_path:String,max_resolution:int) -> Dictionary:
	var img := viewport.get_texture().get_image()
	if img==null or img.is_empty():
		return {"errorCode":"ENGINE_ERROR","message":"Viewport has no image"}
	if img.get_format() not in [Image.FORMAT_RGB8, Image.FORMAT_RGBA8]:
		img.convert(Image.FORMAT_RGBA8)
		img.linear_to_srgb()
	var ratio:float=float(max_resolution)/maxi(img.get_width(),img.get_height())
	if ratio<1:
		img.resize(maxi(1,roundi(img.get_width()*ratio)),maxi(1,roundi(img.get_height()*ratio)),Image.INTERPOLATE_LANCZOS)
	var luma:=0.0
	var lit:=0
	var samples:=0
	for y in range(0,img.get_height(),maxi(1,img.get_height()/120)):
		for x in range(0,img.get_width(),maxi(1,img.get_width()/160)):
			var value:=img.get_pixel(x,y).get_luminance()
			luma+=value
			lit+=int(value>0.0)
			samples+=1
	DirAccess.make_dir_recursive_absolute(output_path.get_base_dir())
	var err:=img.save_png(output_path)
	if err!=OK:
		return {"errorCode":"ENGINE_ERROR","message":"save_png: "+error_string(err)}
	return {"path":output_path,"width":img.get_width(),"height":img.get_height(),"mean_luma":luma/samples,"non_zero_ratio":float(lit)/samples}
