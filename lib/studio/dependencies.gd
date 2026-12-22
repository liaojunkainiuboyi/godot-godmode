extends SceneTree

# Resolve binary and importer dependencies using Godot's own formats. Do
# not instantiate any scene, run the game's main scene or save resources.
func _initialize() -> void:
	var inputs := OS.get_cmdline_user_args()
	var names = JSON.parse_string(FileAccess.get_file_as_string(inputs[0]))
	var table := []
	for item in names:
		var file := str(item)
		var id := ResourceLoader.get_resource_uid(file)
		var refs := []
		for raw in ResourceLoader.get_dependencies(file):
			var parts := raw.split("::")
			var uid := parts[0] if parts[0].begins_with("uid://") else ""
			var fallback := parts[0] if not uid else (parts[-1] if parts.size()>1 else "")
			var actual := ""
			if uid:
				var ref := ResourceUID.text_to_id(uid)
				if ref!=ResourceUID.INVALID_ID and ResourceUID.has_id(ref):
					actual = ResourceUID.get_id_path(ref)
			refs.append({"uid":uid,"path":actual if actual else fallback,"fallback":fallback,"raw":raw})
		table.append({"path":file,"uid":ResourceUID.id_to_text(id) if id!=ResourceUID.INVALID_ID else "","refs":refs})
	var dest := FileAccess.open(inputs[1],FileAccess.WRITE)
	if not dest:
		quit(1)
		return
	dest.store_string(JSON.stringify({"engine":Engine.get_version_info().string,"table":table}))
	dest.close()
	quit(0)
