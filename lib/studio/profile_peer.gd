extends SceneTree

# Native Godot debugger protocol. Runs as a private loopback peer, never as
# the project's main scene. The only outgoing messages toggle profilers.
var listener := TCPServer.new()
var tcp: StreamPeerTCP
var peer := PacketPeerStream.new()
var started := 0
var stopped := 0
var duration := 1000
var visual := false
var native := false
var main_thread := 1
var frames := []
var visual_frames := []
var total := []
var functions := {}
# Retain compact per-signature sums from the exact frames saved below.
# The debugger's separate accumulated packet can disagree with this window.
var sampled := {}
var sampled_frames := 0
var schema_errors := 0
var time_mismatches := 0
var at_limit := 0
var hardware := []
var deadline := 0
var packets := {}
var diagnostics := []
var ready_file := ""

func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	duration = int(args[0])
	visual = args[1] == "1"
	native = args[2] == "1"
	deadline = Time.get_ticks_msec()+int(args[3])
	ready_file = args[4]
	if listener.listen(0,"127.0.0.1") != OK:
		printerr("Unable to bind local debugger")
		quit(1)
		return
	peer.input_buffer_max_size = 16777216
	print("GP_PORT ",listener.get_local_port())

func toggle(enable: bool) -> void:
	var args := [true,[512,native]] if enable else [false]
	peer.put_var(["profiler:servers",main_thread,args])
	if visual:
		peer.put_var(["profiler:visual",main_thread,[enable]])

func collect_frame(data:Array) -> bool:
	if data.size()<8 or not data[6] is int or data[6]<0 or data[6]>data.size()/2:
		return false
	var j := 7
	for _server in data[6]:
		if j+1>=data.size() or not data[j+1] is int or data[j+1]<0 or data[j+1]%2:
			return false
		j += 2+int(data[j+1])
	if j>=data.size() or not data[j] is int:
		return false
	var width := int(data[j])
	j += 1
	if width<0 or width%5 or j+width!=data.size():
		return false
	if width>=512*5:
		at_limit += 1
	var self_sum := 0.0
	while j<data.size():
		if not data[j] is int or not data[j+1] is int or not data[j+2] is float or not data[j+3] is float or not data[j+4] is float:
			return false
		var key := str(data[j])
		if not sampled.has(key):
			sampled[key] = [0,0.0,0.0,0.0,0,0.0]
		var value: Array = sampled[key]
		value[0] += data[j+1]
		value[1] += data[j+2]
		value[2] += data[j+3]
		value[3] += data[j+4]
		value[4] += 1
		value[5] = maxf(value[5],data[j+2])
		self_sum += float(data[j+2])
		j += 5
	if absf(self_sum-float(data[5]))>maxf(0.000002,absf(self_sum)*0.00005):
		time_mismatches += 1
	sampled_frames += 1
	return true

func finish() -> bool:
	if tcp:
		tcp.disconnect_from_host()
	var result := {"signatures":functions,"total":total,"frames":frames,"hardware":hardware,"visual":visual_frames,"messages":packets,
		"sampled":sampled,"sampled_frames":sampled_frames,"schema_errors":schema_errors,
		"time_mismatches":time_mismatches,"at_limit":at_limit,
		"duration_ms":stopped-started if stopped else 0,"main_thread":main_thread,"native":native,"diagnostics":diagnostics}
	var output := FileAccess.open("res://result.json",FileAccess.WRITE)
	output.store_string(JSON.stringify(result))
	output.close()
	return true

func _process(_delta: float) -> bool:
	var now := Time.get_ticks_msec()
	if now>deadline or (stopped and now-stopped>3500):
		return finish()
	if not tcp:
		if listener.is_connection_available():
			tcp = listener.take_connection()
			tcp.set_no_delay(true)
			listener.stop()
			peer.stream_peer = tcp
		return false
	tcp.poll()
	if tcp.get_status() != StreamPeerTCP.STATUS_CONNECTED:
		return finish()
	var budget := 1500
	while peer.get_available_packet_count()>0 and budget>0:
		budget -= 1
		var msg = peer.get_var(false)
		if not msg is Array or msg.size() != 3 or not msg[2] is Array:
			continue
		var data: Array = msg[2]
		var title := str(msg[0])
		packets[title] = packets.get(title,0)+1
		match title:
			"error":
				if diagnostics.size()<40:
					diagnostics.append(data.slice(0,10))
			"servers:function_signature":
				if data.size()==2:
					functions[str(data[1])] = data[0]
			"servers:profile_frame":
				if frames.size()<3600:
					if collect_frame(data):
						frames.append(data.slice(0,6))
					else:
						schema_errors += 1
			"servers:profile_total":
				total = data
			"visual:profile_frame":
				if data.size()>2 and visual_frames.size()<360:
					visual_frames.append(data)
			"visual:hardware_info":
				hardware = data
	if not started and FileAccess.file_exists(ready_file):
		started = now
		toggle(true)
	if started and not stopped and now-started>=duration:
		stopped = now
		toggle(false)
	if stopped and total:
		return finish()
	return false
