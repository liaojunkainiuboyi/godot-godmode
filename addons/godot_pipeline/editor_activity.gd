@tool
extends VBoxContainer

# Only recognized operation names can enter this in-memory buffer. Do not
# retain request IDs, arbitrary method strings, arguments, errors or tokens.
const CAPACITY := 512
const RPC := [
	"editor.status","editor.set_auto_tick","editor.reload_fs","editor.open_scene","editor.save_scene",
	"editor.play","editor.stop","editor.quit","editor.camera","editor.compare","editor.capture",
	"editor.logs","editor.eval","editor.run_script","editor.undo","editor.redo","scene.tree",
	"node.create","node.get","node.delete","node.reparent","node.set_prop","resource.list",
	"signal.connect","signal.disconnect","signal.list","bridge.cancel","workshop.state","workshop.paint",
	"workshop.animation","workshop.batch","workshop.dialogs","workshop.respond","workshop.settings",
	"workshop.shortcuts","workshop.plugin","workshop.select","workshop.invoke","workshop.script",
	"workshop.code","workshop.recipe","workshop.instance","workshop.install_asset"
]
const DIRECT := ["ping","initialize","notifications/initialized","tools/list","tools/call","resources/list","prompts/list"]
const TOOLS := ["godot_state","godot_scene","godot_node","godot_resources","godot_api","godot_view","godot_batch","godot_history"]

var _rows := []
var _serial := 0
var _dirty := true
var _elapsed := 0.0
var _summary := {}
var _endpoint := ""
var _info := Label.new()
var _query := LineEdit.new()
var _filter := OptionButton.new()
var _freeze := Button.new()
var _table := Tree.new()
var mode := ""

func attach(plugin:EditorPlugin,port:int,protected:bool,embedded:bool) -> void:
	name = "GodotPipelineActivity"
	_endpoint = "127.0.0.1:%d  ·  %s  ·  %s" % [port,"保护模式" if protected else "编辑器","直连已开启" if embedded else "直连已关闭"]
	var scale := EditorInterface.get_editor_scale()
	custom_minimum_size.y = 155.0 * scale
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	var tools := HBoxContainer.new()
	add_child(tools)
	_info.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_info.clip_text = true
	_info.tooltip_text = _endpoint
	tools.add_child(_info)
	_query.placeholder_text = "查找操作"
	_query.custom_minimum_size.x = 142.0*scale
	_query.clear_button_enabled = true
	_query.text_changed.connect(func(_text): _dirty = true)
	tools.add_child(_query)
	for label in ["全部请求","失败","耗时 ≥ 100 ms","编辑器直连"]:
		_filter.add_item(label)
	_filter.item_selected.connect(func(_id): _dirty = true)
	tools.add_child(_filter)
	_freeze.text = "暂停刷新"
	_freeze.toggle_mode = true
	_freeze.toggled.connect(func(on):
		_freeze.text = "继续刷新" if on else "暂停刷新"
		_dirty = true)
	tools.add_child(_freeze)
	var reset := Button.new()
	reset.text = "清除"
	reset.tooltip_text = "仅清除本编辑器内存中的记录"
	reset.pressed.connect(clear_rows)
	tools.add_child(reset)
	_table.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_table.columns = 5
	_table.hide_root = true
	_table.column_titles_visible = true
	_table.select_mode = Tree.SELECT_ROW
	var names := ["完成时间","入口","操作","结果","处理时间 (ms)"]
	for i in names.size():
		_table.set_column_title(i,names[i])
		_table.set_column_expand(i,i==2)
		_table.set_column_custom_minimum_width(i,int([102,75,110,80,122][i]*scale))
		_table.set_column_clip_content(i,true)
	add_child(_table)
	if plugin.has_method("add_dock") and ClassDB.class_exists("EditorDock"):
		var dock:Control = ClassDB.instantiate("EditorDock")
		dock.name = "GodotPipelineDock"
		dock.set("title","MCP")
		dock.set("layout_key","GodotPipelineActivity")
		dock.set("default_slot",ClassDB.class_get_integer_constant("EditorDock","DOCK_SLOT_BOTTOM"))
		dock.set("available_layouts",ClassDB.class_get_integer_constant("EditorDock","DOCK_LAYOUT_HORIZONTAL") | ClassDB.class_get_integer_constant("EditorDock","DOCK_LAYOUT_FLOATING"))
		dock.add_child(self)
		plugin.call("add_dock",dock)
		mode = "dock"
	else:
		plugin.call("add_control_to_bottom_panel",self,"MCP")
		mode = "bottom_panel"

func detach(plugin:EditorPlugin) -> void:
	if mode=="dock":
		var dock := get_parent()
		plugin.call("remove_dock",dock)
		dock.queue_free()
	else:
		plugin.call("remove_control_from_bottom_panel",self)
		queue_free()

func label_for(request:Dictionary,direct:bool) -> String:
	var method := str(request.get("method",""))
	if not direct:
		return method if method in RPC else "other"
	if method=="tools/call":
		var tool := str(request.get("params",{}).get("name",""))
		return tool if tool in TOOLS else "tools/call"
	return method if method in DIRECT else "other"

func record(label:String,direct:bool,failed:bool,elapsed_us:int) -> void:
	_serial += 1
	if _rows.size()>=CAPACITY:
		_rows.pop_front()
	var known := (label in TOOLS or label in DIRECT) if direct else label in RPC
	_rows.append({"sequence":_serial,"time":Time.get_time_string_from_system(),"channel":"MCP" if direct else "RPC",
		"op":label if known else "other","ok":not failed,"elapsed_ms":maxi(0,elapsed_us)/1000.0})
	_dirty = true
	_summary = {}

func clear_rows() -> void:
	_rows.clear()
	_summary = {}
	_table.clear()
	_dirty = true
	_freeze.button_pressed = false

func snapshot(limit:int=0) -> Dictionary:
	if not _summary:
		var samples := []
		var errors := 0
		for row in _rows:
			samples.append(row.elapsed_ms)
			if not row.ok:
				errors += 1
		samples.sort()
		_summary = {"enabled":true,"mode":mode,"capacity":CAPACITY,"count":samples.size(),"errors":errors,
			"p95_ms":samples[ceili(samples.size()*0.95)-1] if samples else 0.0}
	var view := _summary.duplicate()
	if limit>0:
		var recent := _rows.slice(maxi(0,_rows.size()-mini(limit,CAPACITY)))
		recent.reverse()
		view["records"] = recent.duplicate(true)
	return view

func _process(delta:float) -> void:
	if not _dirty or _freeze.button_pressed or not is_visible_in_tree():
		return
	_elapsed += delta
	if _elapsed < 0.2:
		return
	_elapsed = 0.0
	refresh()

func refresh() -> void:
	_dirty = false
	var stats := snapshot()
	_info.text = "%s  ·  %d 条  ·  失败 %d  ·  P95 %.2f ms" % [_endpoint,stats.count,stats.errors,stats.p95_ms]
	_info.tooltip_text = _info.text
	_table.clear()
	var root := _table.create_item()
	var filter_text := _query.text.strip_edges().to_lower()
	for i in range(_rows.size()-1,-1,-1):
		var row:Dictionary = _rows[i]
		if (filter_text and not row.op.to_lower().contains(filter_text)) or (_filter.selected==1 and row.ok) or (_filter.selected==2 and row.elapsed_ms<100) or (_filter.selected==3 and row.channel!="MCP"):
			continue
		var item := _table.create_item(root)
		item.set_text(0,row.time)
		item.set_text(1,row.channel)
		item.set_text(2,row.op)
		item.set_text(3,"完成" if row.ok else "失败")
		item.set_text(4,"%.2f" % row.elapsed_ms)
		item.set_text_alignment(4,HORIZONTAL_ALIGNMENT_RIGHT)
		if not row.ok:
			item.set_custom_color(3,get_theme_color("error_color","Editor"))
		elif row.elapsed_ms>=100:
			item.set_custom_color(4,get_theme_color("warning_color","Editor"))
