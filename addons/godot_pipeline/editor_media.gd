@tool
extends RefCounted

const Codec = preload("variant_codec.gd")

static func error(message: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":message}

static func pair(a: Variant) -> bool:
	if not a is Array or a.size()!=2:
		return false
	for x in a:
		if not typeof(x) in [TYPE_FLOAT,TYPE_INT] or x<-32768 or x>32767 or x!=int(x):
			return false
	return true

static func inspect_cell(layer: TileMapLayer,xy: Vector2i) -> Dictionary:
	var ac := layer.get_cell_atlas_coords(xy)
	return {"pos":[xy.x,xy.y],"source":layer.get_cell_source_id(xy),"atlas":[ac.x,ac.y],"alternative":layer.get_cell_alternative_tile(xy)}

static func paint(plugin: EditorPlugin,root: Node,layer: TileMapLayer,o: Dictionary) -> Dictionary:
	if not layer.tile_set or not o.get("cells") is Array or not o.cells or o.cells.size()>10000:
		return error("Expected a TileSet and 1..10000 cells")
	var before := layer.get_tile_map_data_as_array()
	var scratch := TileMapLayer.new()
	scratch.tile_set = layer.tile_set
	scratch.set_tile_map_data_from_array(before)
	var updates := []
	var seen := {}
	var reason := ""
	for c in o.cells:
		if not c is Dictionary or not pair(c.get("pos")):
			reason = "Cell must have a signed 16-bit integer coordinate pair"
			break
		var xy := Vector2i(c.pos[0],c.pos[1])
		if seen.has(xy):
			reason = "Duplicate cell"
			break
		seen[xy] = true
		if c.get("erase",false)==true:
			scratch.erase_cell(xy)
		else:
			if not pair(c.get("atlas")) or not typeof(c.get("source")) in [TYPE_FLOAT,TYPE_INT] or not typeof(c.get("alternative",0)) in [TYPE_FLOAT,TYPE_INT]:
				reason = "Expected tile source and atlas coordinate pair"
				break
			var id := int(c.source)
			var alt := int(c.get("alternative",0))
			if c.source!=id or c.get("alternative",0)!=alt or not layer.tile_set.has_source(id):
				reason = "Unknown tile source or invalid alternative"
				break
			var ac := Vector2i(c.atlas[0],c.atlas[1])
			var src := layer.tile_set.get_source(id)
			if not src.has_tile(ac) or not src.has_alternative_tile(ac,alt):
				reason = "Tile or alternative unavailable"
				break
			scratch.set_cell(xy,id,ac,alt)
		var left := inspect_cell(layer,xy)
		var right := inspect_cell(scratch,xy)
		if left!=right:
			updates.append({"before":left,"after":right})
	var after := scratch.get_tile_map_data_as_array()
	scratch.free()
	if reason:
		return error(reason)
	var result := {"applied":false,"changed":updates.size(),"preview":updates.slice(0,mini(100,o.get("limit",32))),"save_requested":false}
	if not o.get("apply",false) or not updates:
		return result
	var undo := plugin.get_undo_redo()
	undo.create_action("Pipeline paint %d cells" % updates.size(),UndoRedo.MERGE_DISABLE,root)
	undo.add_do_property(layer,"tile_map_data",after)
	undo.add_undo_property(layer,"tile_map_data",before)
	undo.commit_action()
	result["applied"] = true
	result["undoable"] = true
	for item in updates:
		var xy := Vector2i(item.after.pos[0],item.after.pos[1])
		if inspect_cell(layer,xy)!=item.after:
			return {"errorCode":"READBACK","message":"Cell mismatch after commit. Undo the last action.","details":item}
	return result

static func animation(plugin: EditorPlugin,root: Node,player: AnimationPlayer,o: Dictionary) -> Dictionary:
	var lib_name := str(o.get("library",""))
	var clip_name := str(o.get("name",""))
	if not clip_name or not clip_name.is_valid_filename() or (lib_name and not lib_name.is_valid_filename()) or not o.get("tracks") is Array or not o.tracks or o.tracks.size()>256:
		return error("Expected a clip name and 1..256 value tracks")
	var prior := player.get_animation_library(lib_name) if player.has_animation_library(lib_name) else null
	var replacing := prior!=null and prior.has_animation(clip_name)
	if replacing and o.get("replace",false)!=true:
		return error("Clip exists. Choose another name or pass replace")
	var duration := float(o.get("length",1.0))
	if duration<0.001 or duration>86400.0:
		return error("Expected positive clip length below one day")
	var clip := Animation.new()
	clip.length = duration
	clip.loop_mode = Animation.LOOP_LINEAR if o.get("loop",false) else Animation.LOOP_NONE
	var anchor := player.get_node_or_null(player.root_node)
	if not anchor:
		return error("Animation root not found")
	var count := 0
	var seen := {}
	for row in o.tracks:
		if not row is Dictionary or not row.get("path") is String or not row.get("keys") is Array or not row.keys:
			return error("Expected path and keys on each track")
		var label := str(row.path)
		var key := NodePath(label)
		if key.is_absolute() or key.get_subname_count()==0 or seen.has(label):
			return error("Supply distinct local paths with a target property")
		var target := anchor.get_node_or_null(NodePath(key.get_concatenated_names()))
		if not target or (target!=root and not root.is_ancestor_of(target)):
			return error("Track target must exist in this scene")
		var property := NodePath(":"+key.get_concatenated_subnames())
		var value: Variant = target.get_indexed(property)
		if value==null:
			return error("Unknown or null track property: "+label)
		seen[label] = true
		var track := clip.add_track(Animation.TYPE_VALUE)
		clip.track_set_path(track,key)
		if row.get("discrete",false):
			clip.value_track_set_update_mode(track,Animation.UPDATE_DISCRETE)
		var previous := -1.0
		for item in row.keys:
			if not item is Dictionary or not item.has("value") or not typeof(item.get("time")) in [TYPE_INT,TYPE_FLOAT]:
				return error("Provide timestamp and value")
			var at := float(item.time)
			if at<0 or at>duration or at<=previous or is_equal_approx(previous,at):
				return error("Use strictly increasing timestamps within the clip")
			previous = at
			var v: Variant = Codec.decode(item.value)
			if typeof(v)!=typeof(value):
				if not (typeof(v) in [TYPE_FLOAT,TYPE_INT] and typeof(value) in [TYPE_FLOAT,TYPE_INT]):
					return error("Wrong key type for "+label)
				v = type_convert(v,typeof(value))
			if clip.track_insert_key(track,at,v,float(item.get("transition",1.0)))<0:
				return error("Key insertion failed")
			count += 1
			if count>20000:
				return error("Too many keys")
		if clip.track_get_key_count(track)!=row.keys.size():
			return error("Duplicate key after engine quantization")
	var lib := AnimationLibrary.new()
	if prior:
		for id in prior.get_animation_list():
			if id!=clip_name:
				lib.add_animation(id,prior.get_animation(id))
	if lib.add_animation(clip_name,clip)!=OK:
		return error("Cannot add clip")
	var result := {"applied":false,"name":clip_name,"keys":count,"tracks":o.tracks.size(),"replacing":replacing,"save_requested":false}
	if not o.get("apply",false):
		return result
	var undo := plugin.get_undo_redo()
	undo.create_action("Pipeline clip "+clip_name,UndoRedo.MERGE_DISABLE,root)
	if prior:
		undo.add_do_method(player,"remove_animation_library",lib_name)
	undo.add_do_method(player,"add_animation_library",lib_name,lib)
	undo.add_undo_method(player,"remove_animation_library",lib_name)
	if prior:
		undo.add_undo_method(player,"add_animation_library",lib_name,prior)
	undo.commit_action()
	result["applied"] = player.has_animation_library(lib_name) and player.get_animation_library(lib_name)==lib
	result["undoable"] = true
	return result
