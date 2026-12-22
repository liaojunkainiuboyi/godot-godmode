@tool
extends RefCounted
# RGBA8 per-channel absolute error. Never rescale a baseline implicitly.
const MAX_PIXELS := 16777216

static func invalid(message: String) -> Dictionary:
	return {"errorCode":"INVALID_ARGUMENT","message":message}

static func compare(host: Node, p: Dictionary, visible_only := false) -> Dictionary:
	var ref := Image.new()
	var actual := Image.new()
	if ref.load(p.reference) != OK or actual.load(p.actual) != OK or ref.is_empty() or actual.is_empty():
		return invalid("Cannot read both PNG files")
	if ref.get_size() != actual.get_size():
		return {"errorCode":"SIZE_MISMATCH","message":"PNG dimensions differ",
			"reference_size":ref.get_size(),"actual_size":actual.get_size()}
	var width := ref.get_width()
	var height := ref.get_height()
	if width * height > MAX_PIXELS:
		return invalid("Image exceeds 16 MP")
	ref.convert(Image.FORMAT_RGBA8)
	actual.convert(Image.FORMAT_RGBA8)
	var ignore := PackedByteArray()
	ignore.resize(width * height)
	for rect in p.get("ignore_rects",[]):
		var r := Rect2i(rect[0],rect[1],rect[2],rect[3])
		if not r.has_area() or not Rect2i(0,0,width,height).encloses(r):
			return invalid("Ignore rectangle outside image")
		for y in range(r.position.y,r.end.y):
			for x in range(r.position.x,r.end.x):
				ignore[y*width+x] = 1
	var tolerance := int(p.get("tolerance",0))
	var threshold := float(p.get("max_diff_ratio",0))
	var left := ref.get_data()
	var right := actual.get_data()
	var diff := PackedByteArray()
	var save := p.has("diff_path")
	if save:
		diff.resize(left.size())
	var total := 0
	var changed := 0
	var peak := 0
	var accumulated := 0
	var min_x := width
	var min_y := height
	var max_x := -1
	var max_y := -1
	var last_yield := Time.get_ticks_msec()
	for y in height:
		if Time.get_ticks_msec()-last_yield > 12:
			await host.get_tree().process_frame
			if p.has("_gp") and host.server.aborted(p._gp):
				return host.server.abort_result(p._gp)
			last_yield = Time.get_ticks_msec()
		for x in width:
			var i := y*width+x
			if ignore[i]:
				continue
			var k := i*4
			if visible_only and left[k+3] == 0 and right[k+3] == 0:
				continue
			total += 1
			var d := maxi(maxi(absi(left[k]-right[k]),absi(left[k+1]-right[k+1])),
				maxi(absi(left[k+2]-right[k+2]),absi(left[k+3]-right[k+3])))
			accumulated += d
			peak = maxi(peak,d)
			if d > tolerance:
				changed += 1
				min_x = mini(min_x,x)
				min_y = mini(min_y,y)
				max_x = maxi(max_x,x)
				max_y = maxi(max_y,y)
			if save:
				diff[k] = 255 if d > tolerance else right[k] >> 2
				diff[k+1] = 32 if d > tolerance else right[k+1] >> 2
				diff[k+2] = 80 if d > tolerance else right[k+2] >> 2
				diff[k+3] = 255
	if total == 0:
		return invalid("All pixels were masked")
	var ratio := float(changed)/total
	var result := {"passed":ratio <= threshold,"width":width,"height":height,"pixels":total,
		"ignored":width*height-total,"changed":changed,"diff_ratio":ratio,
		"max_channel_delta":peak,"mean_max_delta":float(accumulated)/total,"tolerance":tolerance,
		"max_diff_ratio":threshold,"actual":p.actual,"reference":p.reference,
		"bounds":[min_x,min_y,max_x-min_x+1,max_y-min_y+1] if changed else []}
	if save:
		DirAccess.make_dir_recursive_absolute(str(p.diff_path).get_base_dir())
		var image := Image.create_from_data(width,height,false,Image.FORMAT_RGBA8,diff)
		if image.save_png(p.diff_path) != OK:
			return invalid("Unable to save difference image")
		result["diff_path"] = p.diff_path
	if not result.passed:
		result["errorCode"] = "IMAGE_MISMATCH"
		result["message"] = "Changed pixel ratio exceeds maximum"
	return result
