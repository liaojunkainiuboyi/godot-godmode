extends Node

const Bridge = preload("runtime_bridge.gd")

func _ready() -> void:
	# The root is busy adding its children during _ready.
	_start.call_deferred()

func _start() -> void:
	launch(get_tree())

static func launch(tree: SceneTree) -> void:
	var target: String = ProjectSettings.get_setting("application/run/main_scene", "")
	var args := OS.get_cmdline_user_args()
	for i in args.size():
		if args[i].begins_with("--gp-scene="):
			target = args[i].trim_prefix("--gp-scene=")
		elif args[i] == "--gp-scene" and i + 1 < args.size():
			target = args[i + 1]
	if not tree.has_group(&"_godot_pipeline_runtime"):
		var bridge := Bridge.new()
		bridge.name = "RuntimeBridge"
		tree.root.add_child(bridge)
	if target.is_empty() or target == "res://addons/godot_pipeline/runtime_launcher.tscn":
		push_error("godot-pipeline: specify a non-launcher main scene with --gp-scene")
		tree.quit(6)
		return
	var err := tree.change_scene_to_file(target)
	if err != OK:
		push_error("godot-pipeline: cannot open %s (%s)" % [target, error_string(err)])
		tree.quit(6)
