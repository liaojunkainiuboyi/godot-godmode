# Minimal runner for standalone RefCounted GDScript tests.
extends SceneTree

var results: Array = []

func _initialize() -> void:
	_start.call_deferred()

func _start() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 1:
		quit(2)
		return
	var config = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	for source in config.suites:
		var script = load(source)
		if not script is GDScript or not script.can_instantiate() or not script.get_instance_base_type() == &"RefCounted":
			results.append({"file": source, "name": "load", "passed": false, "message": "Expected a valid RefCounted test script"})
			continue
		var found := false
		for method in script.get_script_method_list():
			var key := str(method.name)
			if not key.begins_with("test_") or not method.args.is_empty():
				continue
			found = true
			var suite = script.new()
			var start := Time.get_ticks_usec()
			var answer = await suite.call(key)
			var ok: bool = (answer is bool and answer) or (answer is Dictionary and answer.get("passed", null) is bool and answer.passed)
			results.append({"file": source, "name": key, "passed": ok, "message": str(answer.get("message", "")) if answer is Dictionary else str(answer), "duration_ms": (Time.get_ticks_usec()-start)/1000.0})
			suite = null
		if not found:
			results.append({"file": source, "name": "discover", "passed": false, "message": "No test_ methods without arguments"})
	var output := FileAccess.open(config.result, FileAccess.WRITE)
	if not output:
		quit(2)
		return
	output.store_string(JSON.stringify(results))
	output.close()
	quit(0 if not results.is_empty() and results.all(func(r): return r.passed) else 1)
