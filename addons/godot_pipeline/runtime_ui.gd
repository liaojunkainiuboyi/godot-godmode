extends RefCounted

# Structural checks and input confined to the game's own viewport. This module
# never uses desktop coordinates, moves the OS cursor or edits a text property.
const Server=preload("http_bridge.gd")
const Keys={"Tab":KEY_TAB,"Enter":KEY_ENTER,"Space":KEY_SPACE,"Up":KEY_UP,"Down":KEY_DOWN,
	"Left":KEY_LEFT,"Right":KEY_RIGHT,"Escape":KEY_ESCAPE,"Home":KEY_HOME,"End":KEY_END,
	"Backspace":KEY_BACKSPACE,"Delete":KEY_DELETE}
var host:Node

func _init(node:Node) -> void:
	host=node

func _path(n:Node) -> String:
	return str(n.get_path()) if is_instance_valid(n) and n.is_inside_tree() else ""

func _secret(c:Control) -> bool:
	return c is LineEdit and c.secret

func _text(c:Control) -> String:
	if _secret(c):return ""
	if c is Label or c is RichTextLabel or c is Button or c is TextEdit or c is LineEdit:
		return str(c.text).left(1024)
	return ""

func _label(c:Control) -> String:
	var label:=str(c.get("accessibility_name")) if "accessibility_name" in c else ""
	if label.is_empty() and (c is LineEdit or c is TextEdit):label=c.placeholder_text
	if label.is_empty() and not (c is LineEdit or c is TextEdit):label=_text(c)
	if label.is_empty():label=c.tooltip_text
	return label.left(512)

func _disabled(c:Control) -> bool:
	if c is BaseButton:return c.disabled
	if c is TextEdit or c is LineEdit or c is Slider:return not c.editable
	return false

func _rect(c:Control) -> Rect2:
	return c.get_global_transform_with_canvas()*Rect2(Vector2.ZERO,c.size)

func _clipped(c:Control) -> Rect2:
	var r:=_rect(c).intersection(c.get_viewport().get_visible_rect())
	var parent:=c.get_parent()
	while parent and not parent is Viewport:
		if parent is Control and parent.clip_contents:r=r.intersection(_rect(parent))
		parent=parent.get_parent()
	return r

func _box(r:Rect2) -> Array:
	return [r.position.x,r.position.y,r.size.x,r.size.y]

func _describe(c:Control) -> Dictionary:
	var row:={"path":_path(c),"class":c.get_class(),"name":str(c.name),"text":_text(c),"label":_label(c),
		"secret":_secret(c),"visible":c.is_visible_in_tree(),"focused":c.has_focus(),"disabled":_disabled(c),"exists":true,
		"bounds":_box(_rect(c)),"clipped":_box(_clipped(c)),"focus_mode":int(c.focus_mode),"viewport":_path(c.get_viewport())}
	if c is BaseButton:row["pressed"]=c.button_pressed
	if c is Range:row["value"]=c.value
	if c is LineEdit or c is TextEdit or c is Slider:row["editable"]=c.editable
	return row

func _controls(root:Node) -> Array:
	var result:Array=[]
	if root is Control:result.append(root)
	result.append_array(root.find_children("*","Control",true,false))
	return result

func _focus_link(c:Control,forward:bool) -> String:
	var link:NodePath=c.focus_next if forward else c.focus_previous
	if not link.is_empty() and not c.get_node_or_null(link) is Control:return ""
	return _path(c.find_next_valid_focus() if forward else c.find_prev_valid_focus())

func audit(o:Dictionary) -> Dictionary:
	var scene:=host.get_tree().current_scene
	var root:Node=host.state._node(o.get("root","."))
	if not root or not scene or (root!=scene and not scene.is_ancestor_of(root)):
		return {"errorCode":"NOT_FOUND","message":"Choose a UI subtree in the active scene"}
	var threshold:float=o.get("min_target",24.0)
	var controls:Array=[]
	var issues:Array=[]
	var counts:Dictionary={}
	var total:=0
	for c:Control in _controls(root):
		var visible:=c.is_visible_in_tree()
		if not visible and not o.get("include_hidden",false):continue
		total+=1
		if controls.size()>=int(o.get("limit",256)):continue
		var row:=_describe(c)
		var problems:Array=[]
		var interactive:=c is BaseButton or c is LineEdit or c is TextEdit or c is Slider or c is ItemList or c is Tree
		row["interactive"]=interactive
		if visible and c.focus_mode==Control.FOCUS_ALL:
			row["next"]=_focus_link(c,true)
			row["previous"]=_focus_link(c,false)
			if not c.focus_next.is_empty() and not c.get_node_or_null(c.focus_next) is Control:problems.append("BROKEN_NEXT")
			if not c.focus_previous.is_empty() and not c.get_node_or_null(c.focus_previous) is Control:problems.append("BROKEN_PREVIOUS")
		if visible and interactive and not row.disabled:
			var box:=_clipped(c)
			if not box.has_area():problems.append("OUTSIDE")
			elif box.size.x<threshold or box.size.y<threshold:problems.append("SMALL")
			elif not box.is_equal_approx(_rect(c)):problems.append("CLIPPED")
			if row.label.strip_edges().is_empty():problems.append("NO_LABEL")
			if c.focus_mode!=Control.FOCUS_ALL:problems.append("NO_TAB")
			if c.mouse_filter==Control.MOUSE_FILTER_IGNORE:problems.append("POINTER_IGNORED")
		for key in problems:
			counts[key]=int(counts.get(key,0))+1
			issues.append({"path":row.path,"code":key})
		row["issues"]=problems
		controls.append(row)
	return {"controls":controls,"total":total,"truncated":total>controls.size(),"issues":issues,"issue_counts":counts,
		"min_target":threshold,"root":_path(root),"scope":"Viewport bounds and focus heuristics. Use qa.ui for actual event delivery."}

func _resolve(selector:Variant) -> Array:
	var scene:=host.get_tree().current_scene
	if not scene:return []
	if selector is String:selector={"path":selector}
	var candidates:Array=[]
	if selector.has("path"):
		var item:Node=host.state._node(selector.path)
		if item is Control and (item==scene or scene.is_ancestor_of(item)):candidates.append(item)
	else:
		candidates=_controls(scene)
	var matches:Array=[]
	for c:Control in candidates:
		if selector.has("name") and str(c.name)!=selector.name:continue
		if selector.has("class") and not c.is_class(selector["class"]):continue
		if selector.has("text") and (_secret(c) or _text(c)!=selector.text):continue
		if selector.has("label") and _label(c)!=selector.label:continue
		matches.append(c)
		if matches.size()==2:break
	return matches

func _expect(step:Dictionary,ticket:Dictionary) -> Dictionary:
	var start:=Time.get_ticks_msec()
	var last:Dictionary={}
	while true:
		if Server.aborted(ticket):return Server.abort_result(ticket)
		var matches:=_resolve(step.target)
		if matches.size()>1:return {"passed":false,"reason":"AMBIGUOUS"}
		last=_describe(matches[0]) if matches else {"exists":false}
		var different:Array=[]
		for key in step["is"]:
			if key=="text" and last.get("secret",false):return {"passed":false,"reason":"SECRET"}
			if not last.has(key) or last[key]!=step["is"][key]:different.append(key)
		var elapsed:=Time.get_ticks_msec()-start
		if different.is_empty():return {"passed":true,"observed":last,"waited_ms":elapsed}
		if elapsed>=step.get("wait_ms",0):return {"passed":false,"reason":"MISMATCH","fields":different,"observed":last,"waited_ms":elapsed}
		await host.get_tree().process_frame
	return {}

func _key(v:Viewport,code:int,unicode_value:int=0,shift:bool=false) -> void:
	for down in [true,false]:
		if not is_instance_valid(v):return
		var e:=InputEventKey.new()
		e.keycode=code
		e.unicode=unicode_value if down else 0
		e.shift_pressed=shift
		e.pressed=down
		v.push_input(e,true)

func _position(c:Control,at:Array) -> Vector2:
	return c.get_global_transform_with_canvas()*(Vector2(at[0],at[1])*c.size)

func _motion(v:Viewport,point:Vector2,change:Vector2,held:bool) -> void:
	var event:=InputEventMouseMotion.new()
	event.position=point
	event.global_position=point
	event.relative=change
	event.screen_relative=change
	event.button_mask=MOUSE_BUTTON_MASK_LEFT if held else 0
	v.push_input(event,true)

func _button(v:Viewport,point:Vector2,down:bool) -> void:
	var event:=InputEventMouseButton.new()
	event.position=point
	event.global_position=point
	event.button_index=MOUSE_BUTTON_LEFT
	event.button_mask=MOUSE_BUTTON_MASK_LEFT if down else 0
	event.pressed=down
	v.push_input(event,true)

func _pointer(c:Control,s:Dictionary,ticket:Dictionary) -> Dictionary:
	var v:=c.get_viewport()
	var start:=_position(c,s.get("from",s.get("at",[0.5,0.5])))
	var finish:=_position(c,s.to) if s.op=="drag" else start
	if not _clipped(c).has_point(start):return {"passed":false,"reason":"CLIPPED"}
	_motion(v,start,Vector2.ZERO,false)
	if not is_instance_valid(v) or not is_instance_valid(c):return {"passed":false,"reason":"REMOVED"}
	var hover:=v.gui_get_hovered_control()
	if hover!=c:
		return {"passed":false,"reason":"BLOCKED","hovered":_path(hover)}
	var seen:={"down":false,"up":false,"motions":0}
	var watch:=func(e:InputEvent):
		if e is InputEventMouseButton:seen["down" if e.pressed else "up"]=true
		if e is InputEventMouseMotion:seen["motions"]+=1
	c.gui_input.connect(watch)
	_button(v,start,true)
	var point:=start
	if s.op=="drag":
		var count:=int(s.get("segments",8))
		for i in count:
			if Server.aborted(ticket) or not is_instance_valid(v) or not is_instance_valid(c):break
			var next:=start.lerp(finish,float(i+1)/count)
			_motion(v,next,next-point,true)
			point=next
			await host.get_tree().process_frame
	if is_instance_valid(v):_button(v,point,false)
	if is_instance_valid(c) and c.gui_input.is_connected(watch):c.gui_input.disconnect(watch)
	if Server.aborted(ticket):return Server.abort_result(ticket)
	var ok:bool=seen.down and seen.up and (s.op!="drag" or seen.motions>0)
	return {"passed":ok,"reason":"DELIVERED" if ok else "NO_DELIVERY","observed":seen}

func _act(s:Dictionary,ticket:Dictionary) -> Dictionary:
	if s.op=="expect":return await _expect(s,ticket)
	var matches:=_resolve(s.target)
	if matches.size()!=1:return {"passed":false,"reason":"AMBIGUOUS" if matches else "NOT_FOUND"}
	var c:Control=matches[0]
	if not c.is_visible_in_tree() or _disabled(c) or not c.can_process():return {"passed":false,"reason":"UNAVAILABLE"}
	if s.op=="click" or s.op=="drag":return await _pointer(c,s,ticket)
	var v:=c.get_viewport()
	if s.op=="focus":
		if c.focus_mode==Control.FOCUS_NONE:return {"passed":false,"reason":"NO_FOCUS"}
		c.grab_focus()
		await host.get_tree().process_frame
		return {"passed":is_instance_valid(c) and c.has_focus(),"focused":_path(v.gui_get_focus_owner()) if is_instance_valid(v) else ""}
	if not c.has_focus():return {"passed":false,"reason":"FOCUS_REQUIRED"}
	if s.op=="key":
		_key(v,Keys[s.key],32 if s.key=="Space" else 0,s.get("shift",false))
		await host.get_tree().process_frame
		return {"passed":true,"focused":_path(v.gui_get_focus_owner()) if is_instance_valid(v) else ""}
	if s.op=="type" and (c is LineEdit or c is TextEdit):
		if _secret(c):return {"passed":false,"reason":"SECRET"}
		if s.get("replace",false):
			c.select_all()
			if c.has_selection():_key(v,KEY_BACKSPACE)
		for i in s.text.length():
			if Server.aborted(ticket):return Server.abort_result(ticket)
			if not is_instance_valid(c) or not c.has_focus():return {"passed":false,"reason":"FOCUS_LOST","sent":i}
			_key(v,KEY_NONE,s.text.unicode_at(i))
		await host.get_tree().process_frame
		if not is_instance_valid(c) or _secret(c):return {"passed":false,"reason":"REMOVED_OR_PRIVATE"}
		var accepted:bool=not s.get("replace",false) or c.text==s.text
		return {"passed":accepted,"sent":s.text.length(),"actual_length":c.text.length(),"reason":"SENT" if accepted else "REJECTED_TEXT"}
	return {"passed":false,"reason":"WRONG_CONTROL"}

func run(o:Dictionary,ticket:Dictionary) -> Dictionary:
	var rows:Array=[]
	for s in o.steps:
		if Server.aborted(ticket):return Server.abort_result(ticket)
		var row:=await _act(s,ticket)
		if row.has("errorCode"):return row
		row["op"]=s.op
		row["index"]=rows.size()
		rows.append(row)
		if not row.passed:return {"passed":false,"failed_index":row.index,"steps":rows}
	return {"passed":true,"steps":rows}
