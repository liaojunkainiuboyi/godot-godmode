extends Node
# Loopback test game for qa.multiplayer and qa.session. Attach to the scene root.
# Pass --listen=PORT or --join=PORT as game arguments (after Godot's --).
var score:=0
var request_points:=0
var setup_error:=0
var label:=""
var last_sender:=0
var status:="offline"

func _ready() -> void:
	var peer:=ENetMultiplayerPeer.new()
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--label="):
			label=arg.trim_prefix("--label=")
		if arg.begins_with("--listen="):
			peer.set_bind_ip("127.0.0.1")
			setup_error=peer.create_server(int(arg.trim_prefix("--listen=")),7)
			status="host"
		if arg.begins_with("--join="):
			setup_error=peer.create_client("127.0.0.1",int(arg.trim_prefix("--join=")))
			status="guest"
	if setup_error==OK and status!="offline":
		multiplayer.multiplayer_peer=peer

func _physics_process(_delta:float) -> void:
	if request_points>0 and status=="guest" and multiplayer.multiplayer_peer.get_connection_status()==MultiplayerPeer.CONNECTION_CONNECTED:
		claim.rpc_id(1,request_points)
		request_points=0

@rpc("any_peer","call_remote","reliable")
func claim(value:int) -> void:
	if not multiplayer.is_server() or value<1 or value>100:
		return
	last_sender=multiplayer.get_remote_sender_id()
	score+=value
	announce.rpc(score,last_sender)

@rpc("authority","call_remote","reliable")
func announce(value:int,sender:int) -> void:
	score=value
	last_sender=sender
