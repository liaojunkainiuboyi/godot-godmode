extends SceneTree
const Validator = preload("res://studio_files.gd")
func _initialize() -> void:
	var test := Validator.new()
	var cold := "res://src/cold.gd"
	var initial := ResourceLoader.has_cached(cold)
	var first := test.validate(cold,FileAccess.get_file_as_string(cold).replace("= 42","= 88"))
	var disk := ResourceLoader.load(cold) as GDScript
	if first.get("valid")!=true or not disk or disk.new().movement!=42:
		printerr(["cold load",first,disk.source_code if disk else ""])
		quit(9)
		return
	var file := "res://src/actor.gd"
	var original := ResourceLoader.load(file) as GDScript
	var source := FileAccess.get_file_as_string(file)
	var digest := FileAccess.get_sha256(file)
	var draft := source.replace("= 42","= 101")
	var result := test.validate(file,draft)
	if result.get("valid")!=true or result.get("saved")!=false or result.hash!=draft.sha256_text():
		printerr(result)
		quit(5)
		return
	var invalid := test.validate(file,draft+"\nfunc invalid(:\n\tpass\n")
	if invalid.get("errorCode")!="COMPILATION_ERROR":
		printerr(invalid)
		quit(6)
		return
	var after := ResourceLoader.load(file) as GDScript
	if not after or after!=original or after.source_code!=source or after.new().movement!=42 or FileAccess.get_sha256(file)!=digest:
		printerr("source changed")
		quit(7)
		return
	var again := test.validate(file,draft)
	if not again.get("valid") or not ResourceLoader.has_cached(file):
		quit(8)
		return
	print("CACHE_PROOF ",JSON.stringify({"ok":true,"cold_pre_cached":initial,"cold_actual":disk.new().movement,"draft":101,"cached_value":after.new().movement,"global_class":after.get_global_name(),"same_resource":after==original,"unchanged_source":FileAccess.get_sha256(file)==digest,"invalid_rejected":true,"relative_preload":true,"version":Engine.get_version_info().string}))
	quit()

