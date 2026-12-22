extends RefCounted

const Server=preload("http_bridge.gd")

func _buses() -> Array:
	var result:Array=[]
	for i in AudioServer.bus_count:
		var effects:Array=[]
		for n in AudioServer.get_bus_effect_count(i):
			var fx:=AudioServer.get_bus_effect(i,n)
			effects.append({"type":fx.get_class(),"enabled":AudioServer.is_bus_effect_enabled(i,n)})
		result.append({"name":str(AudioServer.get_bus_name(i)),"send":str(AudioServer.get_bus_send(i)),
			"volume_db":AudioServer.get_bus_volume_db(i),"mute":AudioServer.is_bus_mute(i),"solo":AudioServer.is_bus_solo(i),
			"bypass":AudioServer.is_bus_bypassing_effects(i),"effects":effects,"channels":AudioServer.get_bus_channels(i)})
	return result

func _route(bus:String,buses:Array) -> Dictionary:
	var route:Array=[]
	var muted:Array=[]
	var name:=bus
	var gain:=0.0
	var solo:=false
	while not name.is_empty():
		if name in route:return {"error":"CYCLE","route":route}
		var i:=AudioServer.get_bus_index(name)
		if i<0 or i>=buses.size():return {"error":"NO_BUS","route":route}
		var row:Dictionary=buses[i]
		route.append(name)
		gain+=row.volume_db
		if row.mute:muted.append(name)
		if row.solo:solo=true
		if i==0:break
		name=row.send
	return {"buses":route,"muted":muted,"bus_gain_db":gain,"solo_in_route":solo}

func run(host:Node,o:Dictionary,ticket:Dictionary) -> Dictionary:
	var scene:=host.get_tree().current_scene
	if not scene:return {"errorCode":"NOT_READY","message":"Start a scene first"}
	var buses:=_buses()
	var peaks:Array=[]
	for bus in buses:peaks.append([-200.0,-200.0])
	var start:=Time.get_ticks_msec()
	var samples:=0
	while true:
		if Server.aborted(ticket):return Server.abort_result(ticket)
		if AudioServer.bus_count!=buses.size() or host.get_tree().current_scene!=scene:
			return {"errorCode":"CONFLICT","message":"Audio routing or scene changed"}
		for i in buses.size():
			if str(AudioServer.get_bus_name(i))!=buses[i].name:
				return {"errorCode":"CONFLICT","message":"Audio bus order changed"}
			for channel in AudioServer.get_bus_channels(i):
				peaks[i][0]=maxf(peaks[i][0],AudioServer.get_bus_peak_volume_left_db(i,channel))
				peaks[i][1]=maxf(peaks[i][1],AudioServer.get_bus_peak_volume_right_db(i,channel))
		samples+=1
		if Time.get_ticks_msec()-start>=o.get("sample_ms",0):break
		await host.get_tree().process_frame
	if buses!=_buses():return {"errorCode":"CONFLICT","message":"Audio configuration changed while sampling"}
	for i in buses.size():buses[i]["observed_peak_db"]=peaks[i]
	var players:Array=[]
	var warnings:Array=[]
	var nodes:Array=[scene]
	var active:=0
	var matched:=0
	for kind in ["AudioStreamPlayer","AudioStreamPlayer2D","AudioStreamPlayer3D"]:
		nodes.append_array(scene.find_children("*",kind,true,false))
	for player in nodes:
		if not (player is AudioStreamPlayer or player is AudioStreamPlayer2D or player is AudioStreamPlayer3D):continue
		if player.playing:active+=1
		elif not o.get("include_stopped",true):continue
		matched+=1
		if players.size()>=o.get("limit",128):continue
		var stream:AudioStream=player.stream
		var route:=_route(player.bus,buses)
		var rel:=str(scene.get_path_to(player))
		var flags:Array=[]
		if route.has("error"):flags.append(route.error)
		elif not route.muted.is_empty():flags.append("MUTED_ROUTE")
		if not stream:flags.append("NO_STREAM")
		if player.stream_paused:flags.append("PAUSED")
		if not flags.is_empty():warnings.append({"path":rel,"flags":flags})
		players.append({"path":rel,"class":player.get_class(),"bus":str(player.bus),"route":route,"playing":player.playing,
			"volume_db":player.volume_db,"pitch_scale":player.pitch_scale,"stream_paused":player.stream_paused,
			"position_seconds":player.get_playback_position() if player.playing else null,
			"stream":stream.get_class() if stream else null,"file":stream.resource_path if stream and stream.resource_path.begins_with("res://") else null,
			"length_seconds":stream.get_length() if stream else null,"flags":flags})
	return {"buses":buses,"players":players,"total":matched,"truncated":players.size()<matched,"playing":active,"warnings":warnings,
		"mix_rate":AudioServer.get_mix_rate(),"samples":samples,"elapsed_ms":Time.get_ticks_msec()-start,
		"scope":"Frame-sampled bus levels and routing. Silent or dummy output is not proof of a missing stream."}
