extends SceneTree

# Absolute -s entry point for projects without an installed addon.
const Launcher = preload("runtime_launcher.gd")

func _initialize() -> void:
	_start.call_deferred()

func _start() -> void:
	Launcher.launch(self)
