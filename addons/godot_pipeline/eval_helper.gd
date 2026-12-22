@tool
extends RefCounted

# Compiled per request, to support multiline GDScript and native coroutines.
const HEADER := """@tool
extends RefCounted
var _tree: SceneTree
var _ticket: Dictionary
func is_cancelled() -> bool:
	return _ticket.get("cancelled",false) or Time.get_ticks_msec() >= int(_ticket.get("until",9223372036854775807))
func wait_frames(count: int = 1):
	for i in range(count):
		if is_cancelled():
			return false
		await _tree.process_frame
	return not is_cancelled()
func run(ctx: Dictionary):
	_tree = ctx.tree
	_ticket = ctx.get("ticket",{})
	var tree: SceneTree = ctx.tree
	var root = ctx.get("root")
	var scene = ctx.get("scene")
	var bridge = ctx.get("bridge")
	var editor = ctx.get("editor")
"""

static func execute(code: String, ctx: Dictionary, logger) -> Dictionary:
	var script := GDScript.new()
	var body := code.replace("\r","").dedent().strip_edges()
	if body.is_empty():
		return {"errorCode":"COMPILATION_ERROR","message":"Empty GDScript body"}
	# Use one indentation style for the whole wrapper. GDScript rejects a
	# tab-prefixed body with nested two-space blocks. Leave spaces within
	# lines (including quoted text) unchanged.
	var lines := body.split("\n")
	var tabs := false
	for line in lines:
		if line.begins_with("\t"):
			tabs = true
			break
	if tabs:
		for i in lines.size():
			var line := lines[i]
			var width := line.length()-line.lstrip(" \t").length()
			lines[i] = line.left(width).replace("    ","\t") + line.substr(width)
		script.source_code = HEADER + "\n".join(lines).indent("\t") + "\n"
	else:
		script.source_code = HEADER.replace("\t","    ") + body.indent("    ") + "\n"
	var before: int = logger.error_count
	var err := script.reload()
	if err != OK:
		return {"errorCode":"COMPILATION_ERROR","message":error_string(err), "details":logger.errors_after(before),"line_offset":HEADER.count("\n"),"source":body.left(2048)}
	var instance = script.new()
	var value = await instance.run(ctx)
	if logger.error_count > before:
		return {"errorCode":"RUNTIME_EXCEPTION","message":"GDScript execution failed","details":logger.errors_after(before)}
	return {"value":value}
