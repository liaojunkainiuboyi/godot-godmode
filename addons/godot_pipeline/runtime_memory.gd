extends RefCounted
# Guarded, bounded, read-only observation. No ownership changes or GC calls.
func snapshot(host:Node,o:Dictionary) -> Dictionary:
	var available:=OS.is_debug_build() and ClassDB.class_has_method(&"Node",&"get_orphan_node_ids")
	var limit:=clampi(int(o.get("limit",128)),1,512)
	var detail:bool=o.get("detail",true) and available
	var orphans:Array=[]
	var total:=int(Performance.get_monitor(Performance.OBJECT_ORPHAN_NODE_COUNT))
	if detail:
		var ids:Array=ClassDB.class_call_static(&"Node",&"get_orphan_node_ids")
		total=ids.size()
		for id in ids:
			if orphans.size()>=limit:break
			var n=instance_from_id(id)
			if not is_instance_valid(n) or not n is Node:continue
			var script:Script=n.get_script()
			var path:=script.resource_path if script else ""
			orphans.append({"id":str(id),"class":n.get_class(),"name":str(n.name).left(160),"queued":n.is_queued_for_deletion(),
				"parented":n.get_parent()!=null,"script":path.left(512) if path.begins_with("res://") else ""})
	var scene:=host.get_tree().current_scene
	return {"epoch":host._memory_epoch,"pid":OS.get_process_id(),"instance":host._instance,"tick_ms":Time.get_ticks_msec(),
		"scene":scene.scene_file_path if scene else "","physics":host._physics,"debug":OS.is_debug_build(),"ids_supported":available,"details":detail,
		"truncated":detail and total!=orphans.size(),"orphans":orphans,
		"counts":{"objects":int(Performance.get_monitor(Performance.OBJECT_COUNT)),"resources":int(Performance.get_monitor(Performance.OBJECT_RESOURCE_COUNT)),
			"nodes":int(Performance.get_monitor(Performance.OBJECT_NODE_COUNT)),"orphans":total,"active_nodes":host.get_tree().get_node_count(),
			"static_bytes":OS.get_static_memory_usage(),"peak_static_bytes":OS.get_static_memory_peak_usage(),
			"video_bytes":int(Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED)),"texture_bytes":int(Performance.get_monitor(Performance.RENDER_TEXTURE_MEM_USED)),
			"buffer_bytes":int(Performance.get_monitor(Performance.RENDER_BUFFER_MEM_USED))}}
