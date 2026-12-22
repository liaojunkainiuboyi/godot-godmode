extends RefCounted
# Events are indexed by the number of unpaused physics ticks already consumed.
# Dispatch at the *start* of the next tick. The boundary at ticks is the tail
# (typically key-up) and does not advance the scene by one extra frame.
const MAX_EVENTS := 30000
const MAX_TICKS := 1000000
var host: Node
var recording := false
var playing := false
var synthetic := false
var injected_only := false
var data: Dictionary = {}
var start_tick := 0
var dropped := 0
var cursor := 0
var held := {}
var released := 0

func _init(node: Node) -> void:
	host = node

func _fail(message: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":message}

func start(p: Dictionary) -> Dictionary:
	if recording or playing or host._input_busy:
		return _fail("Input stream is busy")
	start_tick = host._physics
	recording = true
	dropped = 0
	injected_only = p.get("injected_only",false)
	var scene := host.get_tree().current_scene
	data = {"format":1,"scene":scene.scene_file_path if scene else "","hz":Engine.physics_ticks_per_second,
		"seed":host._last_seed,"events":[],"coordinates":"viewport"}
	return {"recording":true,"hz":data.hz,"injected_only":injected_only}

func status() -> Dictionary:
	return {"recording":recording,"playing":playing,"events":data.get("events",[]).size(),
		"ticks":host._physics-start_tick if recording else data.get("ticks",0),"dropped":dropped}

func stop() -> Dictionary:
	if not recording:
		return _fail("No recording in progress")
	recording = false
	data["ticks"] = host._physics-start_tick
	data["dropped"] = dropped
	var result := status()
	result["tape"] = data
	return result

func record(event: InputEvent, injected := false) -> void:
	if not recording or (not injected and (synthetic or injected_only)):
		return
	if data.events.size() >= MAX_EVENTS:
		dropped += 1
		return
	# OS and parse_input_event use window pixels. The root _input callback
	# already receives local viewport coordinates. Persist one space only.
	if injected and (event is InputEventMouse or event is InputEventScreenTouch or event is InputEventScreenDrag):
		event=event.xformed_by(host.get_tree().root.get_final_transform().affine_inverse())
	var item := {"tick":host._physics-start_tick,"device":event.device}
	if event is InputEventAction:
		item.merge({"kind":"action","action":str(event.action),"pressed":event.pressed,"strength":event.strength})
	elif event is InputEventKey:
		item.merge({"kind":"key","keycode":event.keycode,"physical":event.physical_keycode,
			"unicode":event.unicode,"pressed":event.pressed,"echo":event.echo})
	elif event is InputEventMouse:
		item.merge({"x":event.position.x,"y":event.position.y,"mask":event.button_mask})
		if event is InputEventMouseMotion:
			item.merge({"kind":"motion","dx":event.relative.x,"dy":event.relative.y,"screen_dx":event.screen_relative.x,"screen_dy":event.screen_relative.y})
		elif event is InputEventMouseButton:
			item.merge({"kind":"button","button":event.button_index,"pressed":event.pressed,
				"double_click":event.double_click,"factor":event.factor})
		else:
			return
	elif event is InputEventScreenTouch:
		item.merge({"kind":"touch","finger":event.index,"pressed":event.pressed,"x":event.position.x,"y":event.position.y,
			"double_tap":event.double_tap,"canceled":event.canceled})
	elif event is InputEventScreenDrag:
		item.merge({"kind":"drag","finger":event.index,"x":event.position.x,"y":event.position.y,
			"dx":event.relative.x,"dy":event.relative.y,"screen_dx":event.screen_relative.x,"screen_dy":event.screen_relative.y,
			"pressure":event.pressure})
	elif event is InputEventJoypadButton:
		item.merge({"kind":"joy_button","button":event.button_index,"pressed":event.pressed,"pressure":event.pressure})
	elif event is InputEventJoypadMotion:
		item.merge({"kind":"joy_axis","axis":event.axis,"value":event.axis_value})
	else:
		return
	if event is InputEventWithModifiers:
		item.merge({"alt":event.alt_pressed,"shift":event.shift_pressed,"ctrl":event.ctrl_pressed,"meta":event.meta_pressed})
	data.events.append(item)

func _valid_event(e: Dictionary) -> bool:
	match e.get("kind"):
		"action": return e.get("action") is String and InputMap.has_action(e.action) and e.get("pressed") is bool
		"key": return e.has("keycode") and e.get("pressed") is bool
		"motion": return e.has_all(["x","y","dx","dy"])
		"button": return e.has_all(["x","y","button"]) and e.get("pressed") is bool
		"touch": return e.has_all(["finger","x","y"]) and e.get("pressed") is bool
		"drag": return e.has_all(["finger","x","y","dx","dy"])
		"joy_button": return e.has("button") and e.get("pressed") is bool
		"joy_axis": return e.has_all(["axis","value"])
	return false

func begin_replay(p: Dictionary) -> Dictionary:
	if playing or recording or host._input_busy or not host._step_job.is_empty():
		return _fail("Input or step in progress")
	var tape: Dictionary = p.tape
	if tape.get("coordinates","window") not in ["viewport","window"]:
		return _fail("Choose viewport or window coordinates")
	if tape.get("format") != 1 or not tape.get("events") is Array or tape.events.size() > MAX_EVENTS:
		return _fail("Unsupported input tape")
	if tape.get("dropped",0) != 0 or tape.get("ticks",0) < 1 or tape.ticks > MAX_TICKS:
		return _fail("Empty, oversized or incomplete recording")
	if tape.get("hz") != Engine.physics_ticks_per_second:
		return _fail("Physics frequency differs from recording")
	var scene := host.get_tree().current_scene
	if not tape.get("scene","").is_empty() and (not scene or scene.scene_file_path != tape.scene):
		return _fail("Scene differs from recording")
	var previous := 0
	for e in tape.events:
		if not e is Dictionary or e.get("tick",-1) < previous or e.tick > tape.ticks or not _valid_event(e):
			return _fail("Invalid event or missing input action")
		previous = int(e.tick)
	data = tape
	playing = true
	cursor = 0
	start_tick = host._physics
	dropped = 0
	held.clear()
	released=0
	if p.get("reseed",false) and tape.get("seed") != null:
		host._last_seed = int(tape.seed)
		seed(host._last_seed)
	return {"playing":true}

func _play(e: Dictionary) -> void:
	var event: InputEvent
	var key := ""
	var pressed: bool = e.get("pressed",false)
	match e.kind:
		"action":
			key = "a:"+str(e.action)
			event = InputEventAction.new()
			event.action = e.action
			event.pressed = pressed
			event.strength = float(e.get("strength",1.0))
			if pressed:
				Input.action_press(e.action,event.strength)
			else:
				Input.action_release(e.action)
		"key":
			event = InputEventKey.new()
			event.keycode = int(e.keycode)
			event.physical_keycode = int(e.get("physical",e.keycode))
			event.unicode = int(e.get("unicode",0))
			event.pressed = pressed
			event.echo = e.get("echo",false)
			key = "k:%s:%s" % [event.keycode,event.physical_keycode]
		"motion":
			event = InputEventMouseMotion.new()
			event.relative = Vector2(e.dx,e.dy)
			event.screen_relative = Vector2(e.get("screen_dx",e.dx),e.get("screen_dy",e.dy))
		"button":
			event = InputEventMouseButton.new()
			event.button_index = int(e.button)
			event.pressed = pressed
			event.double_click = e.get("double_click",false)
			event.factor = e.get("factor",1.0)
			key = "m:"+str(event.button_index)
		"touch":
			event=InputEventScreenTouch.new()
			event.position=Vector2(e.x,e.y)
			event.index=int(e.finger)
			event.pressed=pressed
			event.canceled=e.get("canceled",false)
			event.double_tap=e.get("double_tap",false)
			key="t:%s:%s" % [e.get("device",0),event.index]
		"drag":
			event=InputEventScreenDrag.new()
			event.position=Vector2(e.x,e.y)
			event.index=int(e.finger)
			event.relative=Vector2(e.dx,e.dy)
			event.screen_relative=Vector2(e.get("screen_dx",e.dx),e.get("screen_dy",e.dy))
			event.pressure=e.get("pressure",0.0)
			var touch_id:="t:%s:%s" % [e.get("device",0),event.index]
			if held.has(touch_id):
				held[touch_id]=held[touch_id].duplicate()
				held[touch_id]["x"]=e.x
				held[touch_id]["y"]=e.y
		"joy_button":
			event = InputEventJoypadButton.new()
			event.button_index = int(e.button)
			event.pressure = e.get("pressure",0.0)
			event.pressed = pressed
			key = "j:%s:%s" % [e.get("device",0),event.button_index]
		"joy_axis":
			event = InputEventJoypadMotion.new()
			event.axis = int(e.axis)
			event.axis_value = float(e.value)
			pressed = not is_zero_approx(event.axis_value)
			key = "x:%s:%s" % [e.get("device",0),event.axis]
	if event is InputEventMouse:
		event.position = Vector2(e.x,e.y)
		event.global_position = event.position
		event.button_mask = int(e.get("mask",0))
	if event is InputEventWithModifiers:
		event.alt_pressed = e.get("alt",false)
		event.shift_pressed = e.get("shift",false)
		event.ctrl_pressed = e.get("ctrl",false)
		event.meta_pressed = e.get("meta",false)
	event.device = int(e.get("device",0))
	if not key.is_empty():
		if pressed:
			held[key] = e
		else:
			held.erase(key)
	if data.get("coordinates","window")=="viewport" and (event is InputEventMouse or event is InputEventScreenTouch or event is InputEventScreenDrag):
		event=event.xformed_by(host.get_tree().root.get_final_transform())
		if event is InputEventMouse:
			event.global_position=event.position
	host._send_input(event)

func advance() -> void:
	if not playing:
		return
	var elapsed: int = host._physics-start_tick
	while cursor < data.events.size() and data.events[cursor].tick <= elapsed:
		_play(data.events[cursor])
		cursor += 1

func release_held() -> void:
	released+=held.size()
	for item in held.values():
		var release: Dictionary = item.duplicate()
		release.pressed = false
		release.echo = false
		release.double_tap = false
		release.double_click = false
		release.pressure = 0
		release.strength = 0
		release.value = 0
		release.mask = 0
		_play(release)
	held.clear()

func finish() -> Dictionary:
	release_held()
	playing = false
	return {"events_played":cursor,"released":released}
