extends SceneTree
# Only a private GLB scene is loaded. No project play, input or changes to a live AnimationPlayer.
func _initialize() -> void:
	call_deferred("_check")
func _check() -> void:
	var args := OS.get_cmdline_user_args()
	var request = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var results := []
	var ok := true
	for data in request.sources:
		var result := _sample(data,request)
		results.append(result)
		if result.has("error"):
			ok=false
			break
	var file := FileAccess.open(args[1],FileAccess.WRITE)
	if file == null:
		quit(2)
		return
	file.store_string(JSON.stringify({"ok":ok,"engine":Engine.get_version_info().string,"results":results},"",false,true))
	file.close()
	quit(0 if ok else 1)

func _sample(data: Dictionary, request: Dictionary) -> Dictionary:
	var scene:Node
	if data.imported:
		var packed=ResourceLoader.load(data.file,"PackedScene",ResourceLoader.CACHE_MODE_IGNORE)
		if not packed is PackedScene:
			return {"error":"Cannot load imported scene"}
		scene=packed.instantiate()
	else:
		var doc := GLTFDocument.new()
		var state := GLTFState.new()
		var code := doc.append_from_file(data.file,state)
		if code!=OK:
			return {"error":error_string(code)}
		scene=doc.generate_scene(state)
	if not is_instance_valid(scene):
		return {"error":"Failed to instantiate GLB"}
	var result := _evaluate(scene,request,str(data.file).get_file().get_basename())
	scene.free()
	return result

func _evaluate(scene: Node, request: Dictionary, filename: String) -> Dictionary:
	var nodes: Array[Node]=[scene]
	var indices := {}
	var probes := []
	var clips := []
	var players := []
	for n in nodes:
		if n.get_script()!=null:
			return {"error":"Scripted nodes are unsupported for asset pose checks"}
		if nodes.size()>10000:
			return {"error":"GLB node budget exceeded"}
		for child in n.get_children():
			nodes.append(child)
		if n is AnimationPlayer:
			n.autoplay=""
			n.callback_mode_process=AnimationMixer.ANIMATION_CALLBACK_MODE_PROCESS_MANUAL
			for clip in n.get_animation_list():
				if clip!="RESET" or request.clip=="RESET":
					clips.append(clip)
					players.append(n)
			continue
		if n is MeshInstance3D and n.mesh:
			# Track skinned geometry using the skeleton as well as the mesh object.
			var label:String=n.mesh.resource_name if n.mesh.resource_name!="" else n.name
			# Godot prefixes generated mesh resource names with the imported root.
			var scene_prefix:=str(scene.name)+"_"
			if label.begins_with(scene_prefix):
				label=label.trim_prefix(scene_prefix)
			else:
				label=label.trim_prefix(filename+"_")
			_add(probes,indices,n,"mesh",label,"",-1)
			for j in n.get_blend_shape_count():
				var shape:String=n.mesh.get_blend_shape_name(j)
				_add(probes,indices,n,"morph",label,shape,j)
		elif n is Skeleton3D:
			for j in n.get_bone_count():
				_add(probes,indices,n,"bone",str(n.name),str(n.get_bone_name(j)),j)
	if clips.is_empty() or (not request.clip and clips.size()!=1):
		return {"error":"Select one animation clip","clips":clips}
	var clip_name:String=request.clip if request.clip else clips[0]
	if not clips.has(clip_name):
		# GLTFDocument applies node validation followed by AnimationLibrary's
		# name filtering. Never select an arbitrary clip by substring or index.
		clip_name=clip_name.validate_node_name().replace(",","_").replace("[","_")
	if clips.count(clip_name)!=1:
		return {"error":"Clip absent or ambiguous","clips":clips}
	var player:AnimationPlayer=players[clips.find(clip_name)]
	var anim:=player.get_animation(clip_name)
	if anim==null or anim.length<=0.0 or anim.get_track_count()==0:
		return {"error":"Empty clip"}
	var report={"clip":clip_name,"length":anim.length,"clips":clips,"tracks":[],"channels":[],"samples":[]}
	for i in anim.get_track_count():
		var kind:=anim.track_get_type(i)
		if kind not in [Animation.TYPE_POSITION_3D,Animation.TYPE_ROTATION_3D,Animation.TYPE_SCALE_3D,Animation.TYPE_BLEND_SHAPE]:
			return {"error":"Only transform and blend shape tracks are permitted","index":i,"kind":kind}
		report.tracks.append({"type":kind,"path":str(anim.track_get_path(i)),"keys":anim.track_get_key_count(i),"enabled":anim.track_is_enabled(i)})
	if probes.is_empty() or probes.size()*request.samples>80000 or probes.size()>2048:
		return {"error":"No probes, or sample budget exceeded"}
	root.add_child(scene)
	for probe in probes:
		report.channels.append({"type":probe.type,"name":probe.label,"target":probe.target,"path":str(scene.get_path_to(probe.node)),"occurrence":probe.occurrence})
	player.play(clip_name,0.0)
	for i in int(request.samples):
		var t:=float(i)*anim.length/(int(request.samples)-1)
		# update_only excludes audio, method callbacks and nested playback.
		player.seek(t,true,true)
		var sample:=[]
		for probe in probes:
			match probe.type:
				"morph":
					var value:float=probe.node.get_blend_shape_value(probe.index)
					if not is_finite(value):return {"error":"Non-finite blend weight"}
					sample.append([value])
				"bone":
					var skeleton:Skeleton3D=probe.node
					var tform:=skeleton.global_transform*skeleton.get_bone_global_pose(probe.index)
					if not tform.is_finite():return {"error":"Non-finite bone transform"}
					sample.append(_pack(tform))
				"mesh":
					var tform:Transform3D=probe.node.global_transform
					if not tform.is_finite():return {"error":"Non-finite mesh transform"}
					sample.append(_pack(tform))
		report.samples.append(sample)
	player.stop()
	return report

func _add(probes:Array,counts:Dictionary,node:Node,kind:String,label:String,target:String,index:int) -> void:
	var key:=JSON.stringify([kind,label,target])
	counts[key]=counts.get(key,0)+1
	probes.append({"node":node,"type":kind,"label":label,"target":target,"occurrence":counts[key],"index":index})
func _pack(t:Transform3D)->Array:
	return [t.origin.x,t.origin.y,t.origin.z,t.basis.x.x,t.basis.x.y,t.basis.x.z,t.basis.y.x,t.basis.y.y,t.basis.y.z,t.basis.z.x,t.basis.z.y,t.basis.z.z]
