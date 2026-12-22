extends RefCounted
# Record real wall intervals. Godot's performance monitors may be smoothed.
const Server = preload("http_bridge.gd")
var host: Node
var rows: Array = []
var watches: Array = []
var active := false
var collecting := false
var goal := 0
var threshold := 0.0
var begin := 0
var previous := 0
var start_scene := ""
var marker := ""

func _init(node: Node) -> void:
	host = node

func _error(message: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":message}

func start(p: Dictionary) -> Dictionary:
	if active or collecting:
		return _error("Profiler already active")
	goal = int(p.get("frames",600))
	threshold = float(p.get("hitch_ms",33.33))
	if goal < 1 or goal > 36000 or threshold <= 0.0:
		return _error("Profile expects 1-36000 frames and positive hitch_ms")
	watches = p.get("watch",[])
	rows.clear()
	marker = ""
	var scene := host.get_tree().current_scene
	start_scene = scene.scene_file_path if scene else ""
	begin = Time.get_ticks_usec()
	previous = begin
	active = true
	return {"active":true,"frames":goal,"hitch_ms":threshold,"scene":start_scene}

func sample() -> void:
	if not active:
		return
	var now := Time.get_ticks_usec()
	var tree := host.get_tree()
	var scene := tree.current_scene
	var row: Dictionary = host._perf()
	row.merge({"index":rows.size(),"frame_ms":float(now-previous)/1000.0,
		"elapsed_ms":float(now-begin)/1000.0,"engine_frame":Engine.get_process_frames(),
		"game_frame":host._frame,"physics_tick":host._physics,"paused":tree.paused,
		"scene":scene.scene_file_path if scene else "","marker":marker})
	marker = ""
	if not watches.is_empty():
		var values := []
		for item in watches:
			var node: Node = host.state._node(item.path)
			var value: Variant = null
			if node and item.prop in node:
				value = node.get(item.prop)
				if typeof(value) not in [TYPE_NIL,TYPE_INT,TYPE_FLOAT,TYPE_BOOL,TYPE_VECTOR2,TYPE_VECTOR3,TYPE_VECTOR4,TYPE_STRING]:
					value = "<"+type_string(typeof(value))+">"
				elif value is String:
					value = value.left(128)
			values.append(value)
		row["watch"] = values
	rows.append(row)
	previous = now
	if rows.size() >= goal:
		active = false

func _stats(field: String) -> Dictionary:
	var values := []
	var total := 0.0
	for row in rows:
		values.append(row[field])
		total += row[field]
	values.sort()
	var n := values.size()
	return {"min":values[0],"mean":total/n,"p50":values[ceili(n*0.50)-1],
		"p95":values[ceili(n*0.95)-1],"p99":values[ceili(n*0.99)-1],"max":values[-1]}

func summary(p: Dictionary) -> Dictionary:
	if rows.is_empty():
		return _error("No frames sampled")
	var stats := {}
	for k in ["frame_ms","process_ms","physics_ms","fps","draw_calls","primitives","vram_bytes","node_count","orphan_node_count","static_mem_bytes"]:
		stats[k] = _stats(k)
	var worst := rows.duplicate()
	worst.sort_custom(func(a,b):return a.frame_ms > b.frame_ms)
	var hitches := 0
	var paused := 0
	for row in rows:
		hitches += int(row.frame_ms >= threshold)
		paused += int(row.paused)
	var result := {"active":active,"scene":start_scene,"watch":watches,"frames":rows.size(),
		"paused_frames":paused,"elapsed_ms":rows[-1].elapsed_ms,"hitch_ms":threshold,
		"hitches":hitches,"stats":stats,"worst":worst.slice(0,mini(100,int(p.get("limit",10))))}
	if p.get("samples",false):
		result["samples"] = rows.duplicate()
	return result

func run(method: String,p: Dictionary) -> Dictionary:
	match method:
		"runtime.profile_start": return start(p)
		"runtime.profile_mark":
			if not active:
				return _error("Start a profile first")
			marker = str(p.name).left(128)
			return {"marker":marker,"next_index":rows.size()}
		"runtime.profile_stop":
			if collecting:
				return _error("A bounded profile is running")
			active = false
			return summary(p)
		"runtime.profile_status":
			return {"active":active,"sampled":rows.size(),"limit":goal,"scene":start_scene}
		"runtime.profile":
			var started := start(p)
			if started.has("errorCode"):
				return started
			collecting = true
			while active:
				await host.get_tree().process_frame
				if Server.aborted(p._gp):
					active = false
					collecting = false
					return Server.abort_result(p._gp)
			collecting = false
			return summary(p)
	return _error("Unknown profile command")
