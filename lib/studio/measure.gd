extends SceneTree
func _initialize() -> void:
	var arg := OS.get_cmdline_user_args()
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	var code := doc.append_from_file(arg[0],state)
	if code != OK:
		printerr(error_string(code))
		quit(1)
		return
	var root := doc.generate_scene(state)
	var geometry = load(arg[1])
	var items := []
	if root:
		geometry.walk(root,Transform3D.IDENTITY,items)
	if items:
		print("PIPELINE_BOUNDS ",JSON.stringify(geometry.pack(geometry.merged(items))))
	if root:
		root.free()
	quit(0 if items else 1)
