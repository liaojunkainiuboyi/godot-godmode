@tool
extends RefCounted

# An editor owns exactly one preview. The process handle, launch secret and
# connection never come from tools/call. Dropping the channel ends the child.
const KEY := "GP_INTERNAL_PREVIEW_KEY"
const MAX_PACKET := 8 * 1024 * 1024
const PLAYER := "res://addons/godot_pipeline/editor_player.gd"
var listener := TCPServer.new()
var peer: StreamPeerTCP
var stream: PacketPeerStream
var credential := ""
var instance := ""
var pid := 0
var started := 0
var connected := 0
var stopping := false
var authorized := false
var serial := 0
var pending := 0
var reply := {}

func error(code: String, message: String) -> Dictionary:
	return {"errorCode":code,"message":message}

func _disconnect() -> void:
	if peer:
		peer.disconnect_from_host()
	peer = null
	stream = null
	authorized = false

func close() -> void:
	stopping = true
	credential = ""
	if listener.is_listening():
		listener.stop()
	_disconnect()

func poll() -> void:
	if pid<1:
		return
	if not OS.is_process_running(pid):
		close()
		pid = 0
		instance = ""
		return
	if stopping:
		return
	var now := Time.get_ticks_msec()
	if not authorized and now-started>60000:
		close()
		return
	if not peer and listener.is_connection_available():
		peer = listener.take_connection()
		connected = now
		peer.set_no_delay(true)
		stream = PacketPeerStream.new()
		stream.input_buffer_max_size = MAX_PACKET
		stream.output_buffer_max_size = 65536
		stream.stream_peer = peer
	if not peer:
		return
	peer.poll()
	if peer.get_status()!=StreamPeerTCP.STATUS_CONNECTED or (not authorized and now-connected>2500):
		if authorized:
			close()
		else:
			_disconnect()
		return
	if stream.get_available_packet_count()<1:
		return
	var data = JSON.parse_string(stream.get_packet().get_string_from_utf8())
	if not authorized:
		if not data is Dictionary or data.get("pid")!=pid or data.get("instance")!=instance or not data.get("key") is String:
			_disconnect()
			return
		var proof: PackedByteArray = data.key.to_utf8_buffer()
		if proof.size()!=credential.length() or not Crypto.new().constant_time_compare(proof,credential.to_utf8_buffer()):
			_disconnect()
			return
		credential = ""
		listener.stop()
		authorized = true
		if stream.put_packet('{"accepted":true}'.to_utf8_buffer())!=OK:
			close()
		return
	if not data is Dictionary or not data.get("result") is Dictionary:
		close()
	elif pending>0 and data.get("id")==pending:
		reply = data.result

func _start() -> Dictionary:
	if pid or pending:
		return error("BUSY","Stop this connection's previous game first")
	if str(ProjectSettings.get_setting("application/run/main_scene","")).is_empty():
		return error("INVALID_ARGUMENT","Configure a main scene first")
	if listener.listen(0,"127.0.0.1")!=OK:
		return error("UNAVAILABLE","No loopback port")
	instance = "direct"+Crypto.new().generate_random_bytes(10).hex_encode()
	credential = Crypto.new().generate_random_bytes(32).hex_encode()
	stopping = false
	started = Time.get_ticks_msec()
	var args := PackedStringArray(["--path",ProjectSettings.globalize_path("res://"),
		"--windowed","--resolution","960x540","--max-fps","60","--script",PLAYER,"--",
		"--gp-instance="+instance,"--gp-preview-port="+str(listener.get_local_port())])
	var previous := OS.get_environment(KEY)
	var restore := OS.has_environment(KEY)
	OS.set_environment(KEY,credential)
	pid = OS.create_process(OS.get_executable_path(),args,false)
	if restore:
		OS.set_environment(KEY,previous)
	else:
		OS.unset_environment(KEY)
	if pid<1:
		close()
		pid = 0
		instance = ""
		return error("UNAVAILABLE","Could not launch the project's saved main scene")
	return {"state":"starting","instance":instance,"pid":pid,"ready":false}

func request(op: String, args: Dictionary, plugin: EditorPlugin) -> Dictionary:
	poll()
	if op=="start":
		if args.get("confirm")!=true:
			return error("INVALID_ARGUMENT","Starting the saved game executes project code. Pass confirm=true for a trusted game.")
		return _start()
	if op=="status" and not pid:
		return {"state":"stopped","ready":false}
	if not pid or (op!="status" and args.get("instance")!=instance):
		return error("CONFLICT","Use the current instance from game_status")
	if op=="stop":
		close()
		return {"state":"stopping","instance":instance,"pid":pid,"ready":false}
	if not authorized:
		if op=="status":
			return {"state":"stopping" if stopping else "starting","pid":pid,"instance":instance,"ready":false}
		return error("BUSY","Wait for game_status.ready")
	if pending:
		return error("BUSY","Wait for the in-flight game operation")
	serial += 1
	pending = serial
	reply = {}
	var request_id := pending
	var started_at := Time.get_ticks_msec()
	var packet := JSON.stringify({"id":request_id,"op":op,"args":args}).to_utf8_buffer()
	if stream.put_packet(packet)!=OK:
		pending = 0
		close()
		return error("UNCERTAIN","Channel closed during dispatch. Check the game state before retrying.")
	var tree := plugin.get_tree()
	while reply.is_empty() and authorized and Time.get_ticks_msec()-started_at<7000:
		await tree.process_frame
	pending = 0
	if reply.is_empty():
		return error("UNCERTAIN","No reply from the game. Do not repeat an input without checking the game state.")
	var result := reply
	reply = {}
	result["instance"] = instance
	if op=="status":
		result["state"] = "running"
	return result
