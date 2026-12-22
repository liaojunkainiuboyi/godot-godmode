extends RefCounted
# Record rendered frames, keyed by actual unpaused physics ticks.
const Http = preload("http_bridge.gd")
var host: Node
var ticket: Dictionary
var folder: String
var quality: float
var longest: int
var fps: int
var hz: int
var started: int
var samples := []
var last := -1
var bytes := 0
var error := ""
var size := Vector2i.ZERO

func grab(force := false) -> void:
	if error or Http.aborted(ticket) or not is_instance_valid(host):
		return
	var tick: int = host._physics-started
	if tick<=last or (not force and last>=0 and floori(float(last)*fps/hz)==floori(float(tick)*fps/hz)):
		return
	if samples.size()>=1802 or bytes>=251658240:
		error = "Recording exceeds frame or byte budget"
		return
	var image := host.get_viewport().get_texture().get_image()
	if not image or image.is_empty():
		error = "Empty viewport image"
		return
	image.convert(Image.FORMAT_RGB8)
	if size==Vector2i.ZERO:
		var ratio := minf(1.0,float(longest)/maxi(image.get_width(),image.get_height()))
		size = Vector2i(maxi(2,roundi(image.get_width()*ratio*0.5)*2),maxi(2,roundi(image.get_height()*ratio*0.5)*2))
	if image.get_size()!=size:
		image.resize(size.x,size.y,Image.INTERPOLATE_BILINEAR)
	var data := image.save_webp_to_buffer(true,quality)
	if data.size()<24:
		error = "No WebP encoder available"
		return
	var file := "frame_%05d.webp" % samples.size()
	var target := folder.path_join(file)
	if FileAccess.file_exists(target):
		error = "Frame path already exists"
		return
	var out := FileAccess.open(target,FileAccess.WRITE)
	if not out:
		error = "Cannot create clip frame"
		return
	out.store_buffer(data)
	out.close()
	last = tick
	bytes += data.size()
	samples.append({"file":file,"tick":tick,"process_frame":Engine.get_process_frames(),"bytes":data.size()})

func record(h: Node,o: Dictionary,req: Dictionary) -> Dictionary:
	if DisplayServer.get_name()=="headless" or RenderingServer.get_current_rendering_method()=="dummy":
		return {"errorCode":"NO_VIEWPORT","message":"Launch a rendered game to record a clip"}
	host = h
	ticket = req
	folder = o.dir
	fps = int(o.fps)
	longest = int(o.max_resolution)
	quality = float(o.quality)
	hz = Engine.physics_ticks_per_second
	if not DirAccess.dir_exists_absolute(folder):
		return {"errorCode":"INVALID_ARGUMENT","message":"Recording directory missing"}
	var tree := h.get_tree()
	var paused := tree.paused
	if not o.has("tape"):
		o.tape = {"format":1,"hz":hz,"ticks":int(o.ticks),"events":[]}
	tree.paused = true
	var step_limit := Engine.max_physics_steps_per_frame
	var lockstep := bool(o.get("lockstep",true))
	started = h._physics
	await RenderingServer.frame_post_draw
	grab(true)
	var replay := {}
	if not error and not Http.aborted(ticket):
		if lockstep:
			Engine.max_physics_steps_per_frame = 1
		RenderingServer.frame_post_draw.connect(grab)
		replay = await h._dispatch("runtime.replay",{"tape":o.tape,"_gp":ticket})
		if lockstep:
			Engine.max_physics_steps_per_frame = step_limit
		if RenderingServer.frame_post_draw.is_connected(grab):
			RenderingServer.frame_post_draw.disconnect(grab)
		await RenderingServer.frame_post_draw
		grab(true)
	tree.paused = paused
	if Http.aborted(ticket):
		return Http.abort_result(ticket)
	if replay.has("errorCode"):
		return replay
	if error or samples.size()<2:
		return {"errorCode":"CAPTURE_FAILED","message":error if error else "Not enough frames"}
	return {"lockstep":lockstep,"step_limit_restored":Engine.max_physics_steps_per_frame==step_limit,"ticks":last,"hz":hz,"width":size.x,"height":size.y,"samples":samples,"bytes":bytes,"replay":replay,"pause_restored":tree.paused==paused,"start_tick":started}
