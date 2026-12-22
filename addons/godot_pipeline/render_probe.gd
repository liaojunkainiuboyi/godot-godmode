extends RefCounted
const Http = preload("http_bridge.gd")

func sample(host: Node,viewport: Viewport,frames: int,settle: int,ticket: Dictionary) -> Dictionary:
	var rid := viewport.get_viewport_rid()
	var rows := []
	var last := Time.get_ticks_usec()
	for i in range(settle+frames):
		await RenderingServer.frame_post_draw
		if Http.aborted(ticket):
			return Http.abort_result(ticket)
		if not is_instance_valid(host) or not is_instance_valid(viewport):
			return {"errorCode":"RENDER_LOST","message":"Viewport closed"}
		var now := Time.get_ticks_usec()
		if i>=settle:
			var cpu := RenderingServer.viewport_get_measured_render_time_cpu(rid)
			var gpu := RenderingServer.viewport_get_measured_render_time_gpu(rid)
			rows.append({"frame":Engine.get_frames_drawn(),"wall_ms":float(now-last)*0.001,"cpu_ms":cpu,"gpu_ms":gpu,
				"draws":RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME),
				"primitives":RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME),
				"vram_bytes":RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_VIDEO_MEM_USED),
				"texture_bytes":RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TEXTURE_MEM_USED)})
		last = now
	var result := {"rows":rows,"summary":{}}
	for k in ["wall_ms","cpu_ms","gpu_ms","draws","primitives","vram_bytes","texture_bytes"]:
		var values := []
		var sum := 0.0
		for row in rows:
			values.append(row[k])
			sum += row[k]
		values.sort()
		var missing: bool = k in ["gpu_ms","cpu_ms"] and values[-1]<=0
		result.summary[k] = null if missing else {"mean":sum/frames,"median":values[floori(frames/2.0)],"p95":values[ceili(frames*0.95)-1],"max":values[-1]}
	return result

func run(host: Node,o: Dictionary,ticket: Dictionary) -> Dictionary:
	if DisplayServer.get_name()=="headless" or not RenderingServer.is_render_loop_enabled():
		return {"errorCode":"NO_RENDERER","message":"Launch a visible rendered runtime"}
	var frames := clampi(int(o.get("frames",60)),1,2400)
	var settle := clampi(int(o.get("settle",8)),1,360)
	var objects := []
	for key in o.get("hide_paths",[]):
		var n: Node = host.state._node(key)
		if not (n is Node3D or n is CanvasItem):
			return {"errorCode":"INVALID_ARGUMENT","message":"Expected a visible node: "+str(key)}
		if not objects.has(n):
			objects.append(n)
	var viewport := host.get_viewport()
	var rid := viewport.get_viewport_rid()
	RenderingServer.viewport_set_measure_render_time(rid,true)
	var base := await sample(host,viewport,frames,settle,ticket)
	var result := {"adapter":RenderingServer.get_video_adapter_name(),"api":RenderingServer.get_video_adapter_api_version(),
		"renderer":RenderingServer.get_current_rendering_method(),"resolution":[viewport.size.x,viewport.size.y],
		"frames":frames,"base":base,"restored":true}
	if not base.has("errorCode") and objects:
		var before := {}
		for n in objects:
			if is_instance_valid(n):
				before[n] = n.visible
				n.visible = false
		var hidden := await sample(host,viewport,frames,settle,ticket)
		for n in before:
			if is_instance_valid(n):
				n.visible = before[n]
			else:
				result.restored = false
		result["hidden"] = hidden
		result["hide_paths"] = o.hide_paths
		if before.size()!=objects.size():
			result.restored = false
	if is_instance_valid(viewport):
		RenderingServer.viewport_set_measure_render_time(rid,false)
	if base.has("errorCode"):
		return base
	if result.get("hidden",{}).has("errorCode"):
		return result.hidden
	if o.get("overdraw",false):
		var pair := await _overdraw(viewport,clampi(int(o.get("max_resolution",1280)),128,1600),ticket)
		if pair.has("errorCode"):
			return pair
		result["overdraw"] = pair
	return result

# The viewport diagnostic is visual. Brightness can include post-processing
# and CanvasItems. It cannot be interpreted as a hardware fragment count.
func _frame(viewport: Viewport, maximum: int) -> Image:
	if not is_instance_valid(viewport) or not viewport.get_texture():
		return null
	var frame := viewport.get_texture().get_image()
	if not frame or frame.is_empty():
		return null
	if frame.get_format() not in [Image.FORMAT_RGB8,Image.FORMAT_RGBA8]:
		frame.convert(Image.FORMAT_RGBA8)
		frame.linear_to_srgb()
	var scale := float(maximum)/maxi(frame.get_width(),frame.get_height())
	if scale<1.0:
		frame.resize(maxi(1,roundi(frame.get_width()*scale)),maxi(1,roundi(frame.get_height()*scale)),Image.INTERPOLATE_LANCZOS)
	return frame

func _brightness(frame: Image) -> Dictionary:
	var w := frame.get_width()
	var h := frame.get_height()
	var bins := PackedInt32Array()
	bins.resize(16)
	var samples := 0
	var regions := []
	for row in 6:
		for col in 8:
			var from_x := floori(col*w/8.0)
			var from_y := floori(row*h/6.0)
			var to_x := floori((col+1)*w/8.0)
			var to_y := floori((row+1)*h/6.0)
			var total := 0.0
			var count := 0
			for y in range(from_y,to_y,maxi(1,ceili((to_y-from_y)/30.0))):
				for x in range(from_x,to_x,maxi(1,ceili((to_x-from_x)/40.0))):
					var luma := frame.get_pixel(x,y).get_luminance()
					total += luma
					count += 1
					bins[clampi(int(luma*16),0,15)] += 1
			samples += count
			regions.append({"rect":[from_x,from_y,to_x-from_x,to_y-from_y],"luma":total/maxi(1,count)})
	regions.sort_custom(func(x,y): return x.luma>y.luma)
	return {"samples":samples,"histogram":Array(bins),"brightest_regions":regions.slice(0,5)}

func _overdraw(viewport: Viewport, maximum: int, ticket: Dictionary) -> Dictionary:
	if not is_instance_valid(viewport) or not viewport.get_camera_3d():
		return {"errorCode":"NO_CAMERA","message":"A rendered 3D camera is required for the overdraw view"}
	var previous := viewport.debug_draw
	if previous==Viewport.DEBUG_DRAW_OVERDRAW:
		return {"errorCode":"BUSY","message":"Leave the existing overdraw view before starting a pair"}
	# Allow restored visibility and resource changes to settle.
	for i in 3:
		await RenderingServer.frame_post_draw
		if Http.aborted(ticket):
			return Http.abort_result(ticket)
	var normal := _frame(viewport,maximum)
	if not normal:
		return {"errorCode":"NO_IMAGE","message":"No reference frame"}
	viewport.debug_draw = Viewport.DEBUG_DRAW_OVERDRAW
	# Never return or save a file while the diagnostic mode is installed.
	for i in 3:
		await RenderingServer.frame_post_draw
		if Http.aborted(ticket):
			break
	if not is_instance_valid(viewport):
		return {"errorCode":"RENDER_LOST","message":"Viewport closed during diagnostic"}
	if viewport.debug_draw!=Viewport.DEBUG_DRAW_OVERDRAW:
		return {"errorCode":"CONFLICT","message":"Another operation changed the viewport mode"}
	viewport.debug_draw = previous
	# At frame_post_draw the texture still holds the completed diagnostic.
	var diagnostic := _frame(viewport,maximum)
	await RenderingServer.frame_post_draw
	if Http.aborted(ticket):
		return Http.abort_result(ticket)
	if not is_instance_valid(viewport) or viewport.debug_draw!=previous:
		return {"errorCode":"CONFLICT","message":"Viewport mode could not be verified"}
	if not diagnostic or normal.get_size()!=diagnostic.get_size():
		return {"errorCode":"NO_IMAGE","message":"Viewport disappeared or was resized"}
	var base := normal.save_png_to_buffer()
	var heat := diagnostic.save_png_to_buffer()
	if base.is_empty() or heat.is_empty() or base==heat:
		return {"errorCode":"NO_DIAGNOSTIC","message":"No distinct overdraw image. Check the renderer and camera."}
	var result := {"mode":"DEBUG_DRAW_OVERDRAW","previous":previous,"restored":true,
		"width":diagnostic.get_width(),"height":diagnostic.get_height(),"paused":viewport.get_tree().paused,
		"reference_png":Marshalls.raw_to_base64(base),"diagnostic_png":Marshalls.raw_to_base64(heat),
		"scope":"Relative brightness of the additive debug view. HUD and effects can contribute. No absolute layer count."}
	result.merge(_brightness(diagnostic))
	return result

