extends Node

const PhysicsQueries = preload("physics_queries.gd")
const Server = preload("http_bridge.gd")
var server = Server.new()
var state = preload("runtime_state.gd").new(self)
var events = preload("runtime_events.gd").new(self)
var frame_profile = preload("frame_profile.gd").new(self)
var observer = preload("runtime_observer.gd").new(self)
var tape = preload("input_tape.gd").new(self)
var _frame := 0
var _read_window_frame := -1
var _last_property_read := 0
var _followup_armed := false
var _step_reply_at := 0
var _handled_property_read := 0
var _burst_served := 0
var _previous_poll_at := 0
var _observed_gap := 0
var _burst_at := 0
var _followup_polls := 0
var _followup_served := 0
var _chain_polls:=0
var _chain_served:=0
var _followup_enabled := OS.get_environment("GP_PAUSED_FOLLOWUP") != "0"
var _physics := 0
var _step_job: Dictionary = {}
var _last_seed: Variant = null
var _capturing := false
var _input_busy := false
var _render_probe := false
var _instance := ""
var _memory_epoch:=str(OS.get_process_id())+"-"+str(int(Time.get_unix_time_from_system()*1000000.0))
signal step_finished

func _detect_instance() -> String:
	var args := OS.get_cmdline_user_args()
	for i in args.size():
		if args[i].begins_with("--gp-instance="):
			return args[i].trim_prefix("--gp-instance=").strip_edges()
		elif args[i] == "--gp-instance" and i + 1 < args.size():
			return args[i + 1].strip_edges()
	return OS.get_environment("GODOT_PIPELINE_INSTANCE").strip_edges()

func _ready() -> void:
	add_to_group(&"_godot_pipeline_runtime")
	if not OS.is_debug_build():
		set_process(false)
		return
	process_mode = Node.PROCESS_MODE_ALWAYS
	# Poll after normal scene nodes so step boundaries never split a game frame.
	process_priority = 2147483647
	# physics_frame fires before ordinary nodes AND before the physics server.
	# Pause on the next boundary so the last requested tick is fully simulated.
	get_tree().physics_frame.connect(_physics_boundary)
	if OS.get_environment("GODOT_PIPELINE_PAUSE") == "1":
		get_tree().paused = true
	if OS.get_environment("GODOT_PIPELINE_SEED").is_valid_int():
		_last_seed = int(OS.get_environment("GODOT_PIPELINE_SEED"))
		seed(_last_seed)
	_instance = _detect_instance()
	if not server.start(self, "runtime", _dispatch, _instance):
		set_process(false)
		push_error("godot-pipeline runtime unavailable")

func _exit_tree() -> void:
	events.clear()
	if OS.is_debug_build():
		server.close()

func _input(event: InputEvent) -> void:
	tape.record(event)

func _process(_delta: float) -> void:
	if not get_tree().paused:
		_frame += 1
	if not _step_job.is_empty():
		if Server.aborted(_step_job.ticket):
			_finish_step(Server.abort_result(_step_job.ticket))
		elif _step_job.started and get_tree().paused:
			_finish_step(_fail("Game paused itself during step"))
		elif _step_job.kind == "process":
			_complete_tick(_frame)
	frame_profile.sample()
	var poll_at := Time.get_ticks_usec()
	_observed_gap = poll_at-_previous_poll_at if _previous_poll_at else 0
	_previous_poll_at = poll_at
	# Remember replies from the physics boundary as well as the normal poll.
	server.poll()
	if _followup_armed:
		_followup_armed = false
		_step_reply_at = Time.get_ticks_usec()
	if _step_reply_at != 0:
		_poll_after_step()
	elif _followup_enabled and _last_property_read!=_handled_property_read:
		_poll_after_read()
	_handled_property_read = _last_property_read

# A paused game can answer a short series of getters without making the
# client wait a new rendered frame per field. No spinning or cached values.
func _poll_after_read() -> void:
	var cap:=Engine.max_fps
	if cap<=0 or cap>120 or not get_tree().paused or _step_job or _capturing or _render_probe or _input_busy or tape.playing or tape.recording:
		return
	var now:=Time.get_ticks_usec()
	var budget:=mini(12500,floori(400000.0/cap))
	var end:=now+budget
	# A missed follow-up can arrive on the next poll on a slow transport.
	# During a burst, share the same bounded frame budget with that client.
	var adjacent:=_handled_property_read>0 and now-_handled_property_read<maxi(50000,2*_observed_gap)
	var window:=budget if adjacent else 2500
	var until:=mini(end,now+window)
	var last:=_last_property_read
	for i in 14:
		if Time.get_ticks_usec()+700>until or not server.port or not server.pending.is_empty():break
		for c in server.clients:
			if c.has("deferred"):return
		OS.delay_usec(700)
		_chain_polls+=1
		server.poll(true)
		if not get_tree().paused or _step_job:break
		if last!=_last_property_read:
			last=_last_property_read
			_chain_served+=1
			until=mini(end,Time.get_ticks_usec()+maxi(2800,window))

# Servers can finish their physics steps on different render frames. Keep
# a short opportunity for the first observer, then a smaller one for reads
# queued behind it. Never change the frame limit or borrow time from play.
func _poll_after_step() -> void:
	var now := Time.get_ticks_usec()
	var since := now - _step_reply_at
	var cap := Engine.max_fps
	# A second renderer can finish much later under load. A known burst
	# gets an extended low-duty follow-up, never an enlarged frame budget.
	var recurring := _burst_at>0 and now-_burst_at<5000000
	if not get_tree().paused or since >= (1200000 if recurring else 250000) or cap <= 0 or cap > 120:
		_step_reply_at = 0
		return
	if _step_job or _capturing or _input_busy or _render_probe or tape.playing or tape.recording:
		_step_reply_at = 0
		return
	if not server.port or not server.pending.is_empty():
		return
	var seen := _last_property_read != _handled_property_read
	if not seen and (_last_property_read >= _step_reply_at or (since >= 130000 and not recurring)):
		return
	var budget := mini(12000, floori(360000.0/cap))
	if recurring:
		budget = mini(24000, maxi(budget, floori(_observed_gap*0.36)))
		if since>=130000:
			budget = mini(budget,5000 if seen else 8000)
	var deadline := now + budget
	var until := mini(deadline,now+5000) if seen else deadline
	var previous := _last_property_read
	# A client is free to serialize getters. Allow a chain of fresh reads
	# but keep the same hard budget per frame, even with continuous traffic.
	for _i in 24:
		if Time.get_ticks_usec()+1000 > until:
			break
		OS.delay_usec(1000)
		_followup_polls += 1
		server.poll(true)
		if _last_property_read != previous:
			_followup_served += 1
			if seen:
				_burst_served += 1
				_burst_at = _last_property_read
			seen = true
			previous = _last_property_read
			until = mini(deadline,Time.get_ticks_usec()+5000)
		if not server.pending.is_empty() or not get_tree().paused or _step_job:
			break
		for client in server.clients:
			if client.has("deferred"):
				_step_reply_at = 0
				return
	if seen:
		_step_reply_at = 0

func _physics_boundary() -> void:
	var tree := get_tree()
	# Paused games can serve inexpensive inspections on two main-thread
	# boundaries without changing the project's FPS, tick rate or time scale.
	if tree.paused and _step_job.is_empty() and not _capturing and not _input_busy and not _render_probe and server.port:
		var cycle := Engine.get_process_frames()
		if cycle!=_read_window_frame:
			_read_window_frame = cycle
			server.poll(true)
	if not _step_job.is_empty() and _step_job.kind == "physics":
		if Server.aborted(_step_job.ticket):
			_finish_step(Server.abort_result(_step_job.ticket))
			return
		if _step_job.started:
			if tree.paused:
				_finish_step(_fail("Game paused itself during physics step"))
				return
			if observer.active:
				var observation: Dictionary = observer.sample()
				if observation.has("errorCode"):
					_finish_step(observation)
					return
			tape.advance()
			_complete_tick(_physics)
			if _step_job.is_empty():
				return
		else:
			_step_job.started = true
			tree.paused = false
			tape.advance()
	if not tree.paused:
		_physics += 1

func _complete_tick(counter: int) -> void:
	if _step_job.has("condition"):
		var row: Dictionary = state.probe(_step_job.condition)
		if row.has("errorCode") or row.matched:
			_finish_step(row)
			return
		if counter >= _step_job.end:
			row["errorCode"] = "CONDITION_NOT_MET"
			row["message"] = "Step budget exhausted"
			_finish_step(row)
			return
	if counter >= _step_job.end:
		_finish_step({})

func _finish_step(result: Dictionary) -> void:
	# Send final key-up and touch-up while default PROCESS_MODE_PAUSABLE
	# nodes still receive input. No extra physics update is requested.
	if tape.playing:
		tape.release_held()
	get_tree().paused = true
	var job := _step_job
	_step_job = {}
	job.result = result
	_step_reply_at = 0
	_followup_armed = _followup_enabled and job.kind == "physics" and not result.has("errorCode") \
		and _last_property_read>0 and Time.get_ticks_usec()-_last_property_read<30000000
	step_finished.emit()

func _fail(message: String) -> Dictionary:
	return {"errorCode": "RUNTIME_EXCEPTION", "message": message}

func _dispatch(method: String, p: Dictionary) -> Variant:
	var tree := get_tree()
	if method=="world.peers":
		return preload("runtime_network.gd").new().peers(self,p.options)
	if method=="world.observe":
		_last_property_read=Time.get_ticks_usec()
		return observer.observe(p.options)
	if method=="qa.trace":
		return await observer.run(p.options,p._gp)
	if observer.active and method not in ["runtime.status","runtime.perf","runtime.logs","runtime.get_prop","runtime.tree","runtime.ui_tree","runtime.events","runtime.stop"]:
		return {"errorCode":"BUSY","message":"Finish or cancel the active physics trace first"}
	if method in ["world.route2d","world.nearby","world.screen"]:
		return await preload("runtime_spatial.gd").new().run(self,method.get_slice(".",1),p.options,p._gp)
	if method=="world.ui_audit":
		return preload("runtime_ui.gd").new(self).audit(p.options)
	if method=="qa.ui":
		if _input_busy or tape.playing or tape.recording or _step_job or _capturing:
			return _fail("Input or capture already in progress")
		_input_busy=true
		var response:Dictionary=await preload("runtime_ui.gd").new(self).run(p.options,p._gp)
		_input_busy=false
		return response
	if method=="review.memory":
		return preload("runtime_memory.gd").new().snapshot(self,p.options)
	if method=="review.audio":
		return await preload("runtime_audio.gd").new().run(self,p.options,p._gp)
	if method == "review.clip":
		if _render_probe or _capturing or _input_busy or tape.playing or _step_job or tape.recording:
			return _fail("Finish the current capture, input, step or profile first")
		_capturing = true
		var clip = await preload("live_clip.gd").new().record(self,p.options,p._gp)
		_capturing = false
		return clip
	if method == "review.render":
		if _render_probe:
			return _fail("Render profiler already running")
		_render_probe = true
		var result = await preload("render_probe.gd").new().run(self,p.options,p._gp)
		_render_probe = false
		return result
	if method.begins_with("world.") or method == "review.materials":
		return await preload("world.gd").new().run(self,method.get_slice(".",1),p.get("options",{}),p._gp)
	match method:
		"runtime.status":
			var scene := tree.current_scene
			return {
				"ready": scene != null and scene.is_node_ready() and scene.scene_file_path != "res://addons/godot_pipeline/runtime_launcher.tscn",
				"scene": scene.scene_file_path if scene != null else "",
				"role": "runtime", "instance": _instance, "port": server.port, "pid": OS.get_process_id(),
				"frame": _frame, "engine_frame": Engine.get_process_frames(),
				"physics_frame": Engine.get_physics_frames(), "physics_ticks": _physics, "seed": _last_seed, "protocol": 2, "paused": tree.paused,
				"timescale": Engine.time_scale,
				"followup": {"enabled":_followup_enabled,"polls":_followup_polls,"reads":_followup_served,"burst_reads":_burst_served,"chain_polls":_chain_polls,"chain_reads":_chain_served},
				"renderer": RenderingServer.get_current_rendering_method(),
			}
		"runtime.tree":
			var node: Node = server.find_node(tree.root, p.get("root", "/root"))
			if node == null:
				return _fail("Tree root not found")
			return {"tree": server.describe_tree(node, p.get("max_depth", 6), p.get("include_transforms", false))}
		"runtime.contacts":
			return PhysicsQueries.contacts(self,p)
		"runtime.raycast":
			return await PhysicsQueries.raycast(self,p)
		"runtime.get_prop", "runtime.set_prop", "runtime.call":
			if method == "runtime.get_prop":
				_last_property_read = Time.get_ticks_usec()
			return await _inspect(method, p)
		"runtime.eval":
			return await server.evaluate(p.code, {"tree": tree, "root": tree.root, "scene": tree.current_scene, "bridge": self, "ticket":p._gp})
		"runtime.reload_script":
			return _reload_script(p)
		"runtime.seed", "runtime.snapshot", "runtime.snapshots", "runtime.restore", "runtime.drop_snapshot", "runtime.assert":
			if method in ["runtime.seed","runtime.restore"] and (not _step_job.is_empty() or _input_busy or tape.recording):
				return _fail("Cannot reset state during active input, recording or step")
			return state.run(method,p)
		"runtime.wait":
			return await state.wait_for(p)
		"runtime.record_start": return tape.start(p)
		"runtime.record_stop": return tape.stop()
		"runtime.record_status": return tape.status()
		"runtime.replay":
			var started: Dictionary = tape.begin_replay(p)
			if started.has("errorCode"):
				return started
			var replay := await _step({"frames":int(p.tape.ticks),"kind":"physics","_gp":p._gp})
			replay.merge(tape.finish())
			if p.get("resume",false) and not replay.has("errorCode"):
				tree.paused = false
				replay.paused = false
			return replay
		"runtime.input":
			if _input_busy or tape.playing:
				return _fail("An input sequence is already running")
			_input_busy = true
			var result := await _input_sequence(p.get("sequence", [p]), p._gp)
			_input_busy = false
			return result
		"runtime.ui_tree", "runtime.ui_click":
			return _ui(method, p)
		"runtime.pause":
			if not _step_job.is_empty():
				return _fail("Step in progress")
			tree.paused = p.enabled
			return {"paused": tree.paused, "frame": _frame}
		"runtime.step", "runtime.step_until":
			return await _step(p)
		"runtime.timescale":
			if p.scale < 0:
				return _fail("Negative time scale")
			Engine.time_scale = float(p.scale)
			return {"timescale": Engine.time_scale}
		"runtime.compare":
			return await preload("image_diff.gd").compare(self,p)
		"runtime.capture":
			if _capturing:
				return _fail("Camera in use by another capture")
			_capturing = true
			var result := await _capture(p)
			_capturing = false
			return result
		"runtime.logs":
			return server.logs(p.get("limit", 100))
		"runtime.profile", "runtime.profile_start", "runtime.profile_stop", "runtime.profile_status", "runtime.profile_mark":
			return await frame_profile.run(method,p)
		"runtime.watch_signal", "runtime.unwatch_signal", "runtime.events":
			return events.run(method,p)
		"runtime.perf":
			return _perf()
		"runtime.quit":
			tree.create_timer(0.2, true, false, true).timeout.connect(tree.quit)
			return {"quitting": true, "pid": OS.get_process_id()}
	return _fail("Unknown method %s" % method)

func _step(p: Dictionary) -> Dictionary:
	var frames := int(p.frames)
	var kind: String = p.get("kind", "process")
	if not _step_job.is_empty() or frames < 1 or frames > 1000000 or kind not in ["process","physics"]:
		return _fail("Step in progress or invalid frame count/kind")
	var before := _physics if kind == "physics" else _frame
	var engine_before := Engine.get_process_frames()
	var start_physics := _physics
	var start_process := _frame
	var job := {"kind":kind, "end":before+frames, "ticket":p._gp,
		"started":kind == "process", "result":{}, "start":before}
	if p.has("condition"):
		var observed: Dictionary = state.probe(p.condition)
		if observed.has("errorCode"):
			return observed
		if observed.matched:
			get_tree().paused = true
			observed.merge({"frames":0,"kind":kind,"paused":true,"frame_before":before,"frame_after":before})
			return observed
		job.condition = p.condition
	_step_job = job
	get_tree().paused = kind == "physics"
	await step_finished
	var after := _physics if kind == "physics" else _frame
	var result: Dictionary = job.result
	result.merge({
		"kind":kind, "frames":after-before, "frame_before":before, "frame_after":after, "frame":_frame,
		"physics_ticks": _physics-start_physics, "process_ticks":_frame-start_process,
		"engine_before":engine_before, "engine_after":Engine.get_process_frames(),
		"paused":get_tree().paused,
	})
	return result

func _inspect(method: String, p: Dictionary) -> Dictionary:
	var node: Node = server.find_node(get_tree().root, p.path)
	if node == null:
		return _fail("Node not found: " + p.path)
	if method == "runtime.call":
		if not node.has_method(p.method):
			return _fail("Method not found: " + p.method)
		var args: Array = p.get("args", [])
		for m in node.get_method_list():
			if m.name == p.method and not (m.flags & METHOD_FLAG_VARARG):
				if args.size() > m.args.size() or args.size() < m.args.size() - m.default_args.size():
					return _fail("Argument count mismatch: " + p.method)
				break
		var before: int = server.logger.error_count
		var value: Variant = await node.callv(p.method, args)
		if server.logger.error_count > before:
			return {"errorCode": "RUNTIME_EXCEPTION", "message": "Call failed: " + p.method, "details": server.logger.errors_after(before)}
		return {"path": p.path, "method": p.method, "value": value}
	for field in node.get_property_list():
		if field.name == p.prop:
			if method == "runtime.set_prop":
				if field.usage & PROPERTY_USAGE_READ_ONLY:
					return _fail("Read-only property: " + p.prop)
				if not _accepts(field.type, p.value):
					return _fail("Invalid type for %s, expected %s" % [p.prop, type_string(field.type)])
				node.set(p.prop, p.value)
			return {"path": p.path, "prop": p.prop, "value": node.get(p.prop)}
	return _fail("Property not found: " + p.prop)

func _reload_script(p: Dictionary) -> Dictionary:
	var file_path: String = str(p.file)
	var file := FileAccess.open(file_path, FileAccess.READ)
	if file == null:
		return _fail("Cannot read script: " + file_path)
	var new_source := file.get_as_text()
	file.close()
	if new_source.begins_with("\ufeff"):
		new_source = new_source.substr(1)
	var res_path := ProjectSettings.localize_path(file_path)
	var script: GDScript = null
	if ResourceLoader.has_cached(res_path):
		script = ResourceLoader.load(res_path) as GDScript
	var nodes: Array = [get_tree().root]
	nodes.append_array(get_tree().root.find_children("*", "", true, false))
	if script == null:
		for n in nodes:
			var s = n.get_script()
			if s is GDScript and (s.resource_path == res_path or ProjectSettings.globalize_path(s.resource_path).to_lower() == file_path.replace("\\", "/").to_lower()):
				script = s
				break
	if script == null and res_path.begins_with("res://") and ResourceLoader.exists(res_path):
		script = ResourceLoader.load(res_path) as GDScript
	if script == null:
		return _fail("GDScript not loaded in running game: " + res_path)
	var keep_state: bool = p.get("keep_state", true)
	var old_source: String = script.source_code
	var before: int = server.logger.error_count
	script.source_code = new_source
	var err := script.reload(keep_state)
	if err != OK:
		script.source_code = old_source
		script.reload(true)
		return {"errorCode": "COMPILATION_ERROR", "message": "Script reload failed: %s (%s)" % [res_path, error_string(err)],
			"details": server.logger.errors_after(before), "rolled_back": true}
	var affected_nodes: Array = []
	var affected_count := 0
	for n in nodes:
		if is_instance_valid(n) and n.get_script() == script:
			affected_count += 1
			if affected_nodes.size() < 32:
				affected_nodes.append(str(n.get_path()))
	return {"file": res_path, "keep_state": keep_state, "reloaded": true,
		"affected_count": affected_count, "affected_nodes": affected_nodes}

func _accepts(kind: int, value: Variant) -> bool:
	if kind == TYPE_NIL or typeof(value) == kind:
		return true
	match kind:
		TYPE_INT, TYPE_FLOAT:
			return value is int or value is float
		TYPE_STRING_NAME, TYPE_NODE_PATH:
			return value is String
		TYPE_OBJECT:
			return value == null
	return false

func _perf() -> Dictionary:
	return {
		"fps": Performance.get_monitor(Performance.TIME_FPS),
		"process_ms": Performance.get_monitor(Performance.TIME_PROCESS) * 1000.0,
		"physics_ms": Performance.get_monitor(Performance.TIME_PHYSICS_PROCESS) * 1000.0,
		"draw_calls": Performance.get_monitor(Performance.RENDER_TOTAL_DRAW_CALLS_IN_FRAME),
		"primitives": Performance.get_monitor(Performance.RENDER_TOTAL_PRIMITIVES_IN_FRAME),
		"objects": Performance.get_monitor(Performance.RENDER_TOTAL_OBJECTS_IN_FRAME),
		"vram_bytes": Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED),
		"static_mem_bytes": Performance.get_monitor(Performance.MEMORY_STATIC),
		"node_count": Performance.get_monitor(Performance.OBJECT_NODE_COUNT),
		"orphan_node_count": Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT),
	}

func _input_sequence(sequence: Array, ticket: Dictionary) -> Dictionary:
	var held := {}
	var result := await _send_sequence(sequence, ticket, held)
	if result.has("errorCode"):
		for item in held.values():
			_press(item, false)
	return result

func _send_sequence(sequence: Array, ticket: Dictionary, held: Dictionary) -> Dictionary:
	var completed := 0
	for item in sequence:
		if Server.aborted(ticket):
			return Server.abort_result(ticket)
		if not item is Dictionary:
			return _fail("Expected input object at index %d" % completed)
		if item.has("wait_ms"):
			await _wait_ms(int(item.wait_ms), ticket)
		elif item.has("mouse"):
			if item.mouse not in ["move", "click", "wheel"]:
				return _fail("Unknown mouse event")
			var pos := Vector2(item.x, item.y)
			if item.mouse == "move":
				var motion := InputEventMouseMotion.new()
				motion.position = pos
				motion.global_position = pos
				motion.relative = pos - get_viewport().get_final_transform() * get_viewport().get_mouse_position()
				motion.screen_relative = motion.relative
				_send_input(motion)
			else:
				var buttons := {"left": MOUSE_BUTTON_LEFT, "right": MOUSE_BUTTON_RIGHT, "middle": MOUSE_BUTTON_MIDDLE}
				var button: int = buttons.get(item.get("button", "left"), 0)
				if item.mouse == "wheel":
					button = MOUSE_BUTTON_WHEEL_DOWN if item.get("direction", "up") == "down" else MOUSE_BUTTON_WHEEL_UP
				if button == 0:
					return _fail("Invalid button")
				_click(pos, button)
		elif item.has("action") or item.has("key"):
			var action: bool = item.has("action")
			var mode: String = item.get("mode", "")
			if mode not in ["press", "release", "hold" if action else "tap"]:
				return _fail("Invalid input mode")
			if action and not InputMap.has_action(item.action):
				return _fail("Unknown input action: " + item.action)
			if not action and OS.find_keycode_from_string(item.key) == KEY_NONE:
				return _fail("Unknown key: " + item.key)
			var pressed_id := "a:"+str(item.action) if action else "k:"+str(item.key)
			if mode == "press":
				held[pressed_id] = item
			else:
				held.erase(pressed_id)
			_press(item, mode != "release")
			if mode in ["hold", "tap"]:
				await _wait_ms(int(item.get("duration_ms", 500 if action else 100)), ticket)
				_press(item, false)
		else:
			return _fail("Expected action, key, mouse or wait_ms")
		if Server.aborted(ticket):
			return Server.abort_result(ticket)
		completed += 1
	return {"completed": completed, "frame": _frame}

func _wait_ms(ms: int, ticket: Dictionary) -> void:
	# Wall time, including while paused or at a non-default time scale.
	var until := Time.get_ticks_msec() + ms
	while Time.get_ticks_msec() < until and not Server.aborted(ticket):
		await get_tree().process_frame

func _send_input(event: InputEvent) -> void:
	tape.record(event,true)
	tape.synthetic = true
	Input.parse_input_event(event)
	Input.flush_buffered_events()
	tape.synthetic = false

func _press(item: Dictionary, pressed: bool) -> void:
	if item.has("action"):
		var event := InputEventAction.new()
		event.action = item.action
		event.pressed = pressed
		if pressed:
			Input.action_press(item.action)
		else:
			Input.action_release(item.action)
		_send_input(event)
	else:
		var event := InputEventKey.new()
		event.keycode = OS.find_keycode_from_string(item.key)
		event.physical_keycode = event.keycode
		event.pressed = pressed
		_send_input(event)

func _click(pos: Vector2, button: int, viewport: Viewport = null) -> void:
	for pressed in [true, false]:
		var event := InputEventMouseButton.new()
		event.position = pos
		event.global_position = pos
		event.button_index = button
		event.button_mask = (1 << (button - 1)) if pressed else 0
		event.pressed = pressed
		if viewport == null:
			_send_input(event)
		elif is_instance_valid(viewport):
			viewport.push_input(event, true)

func _ui(method: String, p: Dictionary) -> Dictionary:
	var matches: Array = []
	var click := method == "runtime.ui_click"
	for node in get_tree().root.find_children("*", "Control", true, false):
		var ctrl := node as Control
		var visible := ctrl.is_visible_in_tree()
		if not visible and (click or p.get("only_visible", false)):
			continue
		var path := str(ctrl.get_path())
		var text := str(ctrl.text) if "text" in ctrl and not (ctrl is LineEdit and ctrl.secret) else ""
		if click:
			if p.has("path") and path != p.path:
				continue
			if p.has("name") and ctrl.name != p.name:
				continue
			if p.has("text") and text.findn(p.text) == -1:
				continue
		# Transform to viewport coordinates, including CanvasLayer offsets.
		var rect := ctrl.get_global_transform_with_canvas() * Rect2(Vector2.ZERO, ctrl.size)
		matches.append({
			"path": path, "name": str(ctrl.name), "class": ctrl.get_class(), "text": text,
			"visible_in_tree": visible, "disabled": bool(ctrl.disabled) if "disabled" in ctrl else false,
			"global_rect": rect, "center": rect.get_center(),
		})
	if not click:
		return {"controls": matches, "count": matches.size()}
	if matches.size() != 1:
		return _fail("Expected one visible control, found %d" % matches.size())
	var target: Dictionary = matches[0]
	var control := get_node(target.path) as Control
	if _input_busy or tape.playing or target.disabled or not control.can_process() or not target.global_rect.has_area():
		return _fail("Control is not actionable or input in progress: " + target.path)
	# Godot's accessibility action also uses BaseButton.press(). This works even
	# in mouse-captured games and exercises toggle state and button groups.
	if control is BaseButton and control.has_method("press"):
		control.call("press")
		return {"clicked": target.path, "center": target.center, "via": "BaseButton.press"}
	if control.mouse_filter == Control.MOUSE_FILTER_IGNORE:
		return _fail("Control ignores mouse input: " + target.path)
	var observed := {"pressed": false}
	var recorder := func(event: InputEvent):
		if event is InputEventMouseButton and event.pressed:
			observed.pressed = true
	control.gui_input.connect(recorder)
	_click(target.center, MOUSE_BUTTON_LEFT, control.get_viewport())
	if is_instance_valid(control):
		control.gui_input.disconnect(recorder)
	if not observed.pressed:
		return _fail("Control did not receive the click: " + target.path)
	return {"clicked": target.path, "center": target.center, "via": "Viewport.push_input"}

func _capture(p: Dictionary) -> Dictionary:
	if DisplayServer.get_name() == "headless":
		return _fail("Capture requires a rendering display")
	var viewport := get_viewport()
	var selected: Camera3D
	var temporary := false
	if p.has("camera"):
		selected = server.find_node(get_tree().root, p.camera) as Camera3D
		if selected == null:
			return _fail("Camera3D not found: " + p.camera)
		viewport = selected.get_viewport()
	var previous := viewport.get_camera_3d()
	if p.has("pos"):
		var pos := Vector3(p.pos[0], p.pos[1], p.pos[2])
		var target := Vector3(p.look_at[0], p.look_at[1], p.look_at[2])
		if pos.is_equal_approx(target):
			return _fail("pos and look_at must differ")
		temporary = true
		selected = Camera3D.new()
		selected.fov = float(p.get("fov", 75))
		if previous:
			selected.environment = previous.environment
			selected.attributes = previous.attributes
			selected.cull_mask = previous.cull_mask
		add_child(selected)
		var up := Vector3.FORWARD if absf(pos.direction_to(target).dot(Vector3.UP)) > 0.9999 else Vector3.UP
		selected.look_at_from_position(pos, target, up)
	if selected:
		selected.make_current()
	for i in int(p.get("settle_frames", 3)):
		if Server.aborted(p._gp):
			break
		await get_tree().process_frame
	await RenderingServer.frame_post_draw
	var result := _fail("Camera or viewport removed during capture")
	if Server.aborted(p._gp):
		result = Server.abort_result(p._gp)
	elif is_instance_valid(viewport) and (not (temporary or p.has("camera")) or is_instance_valid(selected)):
		result = server.capture(viewport, p.output_path, p.get("max_resolution", 1280))
	if is_instance_valid(selected) and selected != previous:
		if is_instance_valid(previous) and previous.is_inside_tree():
			previous.make_current()
		elif selected.is_inside_tree():
			selected.clear_current(false)
		if temporary:
			selected.queue_free()
	return result
