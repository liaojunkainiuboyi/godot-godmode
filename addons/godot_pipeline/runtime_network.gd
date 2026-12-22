extends RefCounted

# Never expose endpoint addresses, packets or credentials. Clients only hold
# a direct ENet connection to their server in the normal relay topology.
func peers(host:Node,o:Dictionary) -> Dictionary:
	var scene:=host.get_tree().current_scene
	var node:Node=host.state._node(o.get("path","."))
	if not scene or not node or (scene!=node and not scene.is_ancestor_of(node)):
		return {"errorCode":"NOT_FOUND","message":"Select a node inside the current scene"}
	var api:=node.multiplayer
	var peer:MultiplayerPeer=api.multiplayer_peer if api else null
	var transport:=peer.get_class() if peer else "None"
	var status:=peer.get_connection_status() if peer else MultiplayerPeer.CONNECTION_DISCONNECTED
	var online:=status==MultiplayerPeer.CONNECTION_CONNECTED and not peer is OfflineMultiplayerPeer
	var server:=online and api.is_server()
	var ids:Array=Array(api.get_peers()) if online else []
	if ids.size()>4096:
		return {"errorCode":"LIMIT","message":"Peer list exceeds the inspection budget"}
	ids.sort()
	var stats:Array=[]
	if online and peer is ENetMultiplayerPeer:
		for id in ids:
			if not server and id!=1:
				continue
			var direct:ENetPacketPeer=peer.get_peer(id)
			if direct and direct.is_active():
				stats.append({"peer_id":id,"mean_rtt_ms":direct.get_statistic(ENetPacketPeer.PEER_ROUND_TRIP_TIME),
					"last_rtt_ms":direct.get_statistic(ENetPacketPeer.PEER_LAST_ROUND_TRIP_TIME),
					"packet_loss_ratio":direct.get_statistic(ENetPacketPeer.PEER_PACKET_LOSS)/ENetPacketPeer.PACKET_LOSS_SCALE})
	var result:={"pid":OS.get_process_id(),"scene":scene.scene_file_path,"path":str(scene.get_path_to(node)),
		"transport":transport,"connected":online,"status":"offline" if peer is OfflineMultiplayerPeer else ["disconnected","connecting","connected"][status],
		"server":server,"peer_id":api.get_unique_id() if online else null,"peers":ids,"authority":node.get_multiplayer_authority(),
		"local_authority":node.is_multiplayer_authority() if online else null,"direct":stats}
	if o.has("targets"):
		var row:Dictionary=host.observer.observe({"targets":o.targets,"remember":false})
		if row.has("errorCode"):return row
		result["state"]=row
	return result
