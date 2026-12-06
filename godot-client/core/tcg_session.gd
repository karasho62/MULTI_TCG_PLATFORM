class_name TcgSession
extends Node

## Unified Nakama 3.34 HTTP + WebSocket transport adapter for Multi-TCG Platform.
## Handles device auth, dynamic pack discovery, private rooms, multi-table 2on2/3on3
## team series, Deck Lab persistence, Replay retrieval, spectator & hotseat switching,
## and live match WebSocket synchronization.

signal authenticated(user_id: String, username: String)
signal auth_failed(reason: String)
signal socket_connected
signal socket_disconnected
signal projection_received(projection: Dictionary)
signal clocks_received(clocks: Dictionary)
signal receipt_received(receipt: Dictionary)
signal replay_saved(info: Dictionary)
signal rpc_error(rpc_id: String, message: String)

const OP_INTENT := 1
const OP_RECEIPT := 2
const OP_PROJECTION := 3
const OP_CLOCKS := 4
const OP_SYNC := 5
const OP_REPLAY_READY := 6
const PROTOCOL_VERSION := "tcg-platform-v1"

var base_http_url: String = "http://127.0.0.1:7350"
var server_key: String = "defaultkey"
var device_id: String = ""
var auth_token: String = ""
var user_id: String = ""
var username: String = ""
var active_match_id: String = ""
var active_room_code: String = ""
var is_hotseat_mode: bool = false
var hotseat_view_seat: int = 0

var _ws := WebSocketPeer.new()
var _ws_connected := false
var _cid_counter := 1
var _req_counter := 1

func _ready() -> void:
	if device_id == "":
		device_id = _load_or_create_device_id()

func _load_or_create_device_id() -> String:
	var cfg := ConfigFile.new()
	if cfg.load("user://profile.cfg") == OK:
		var saved := str(cfg.get_value("auth", "device_id", ""))
		if saved != "":
			return saved
	var rng := RandomNumberGenerator.new()
	rng.randomize()
	var fresh := "desktop-%08x-%08x" % [rng.randi(), Time.get_unix_time_from_system()]
	cfg.set_value("auth", "device_id", fresh)
	cfg.save("user://profile.cfg")
	return fresh

func authenticate_device(endpoint: String, key: String, custom_device: String = "") -> void:
	base_http_url = endpoint.strip_edges().trim_suffix("/")
	server_key = key.strip_edges()
	if custom_device.strip_edges() != "":
		device_id = custom_device.strip_edges()
	var url := "%s/v2/account/authenticate/device?create=true" % base_http_url
	var basic := Marshalls.utf8_to_base64("%s:" % server_key)
	var headers := PackedStringArray([
		"Authorization: Basic %s" % basic,
		"Content-Type: application/json",
	])
	var body := JSON.stringify({"id": device_id})
	var http := HTTPRequest.new()
	add_child(http)
	http.request_completed.connect(func(_res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		http.queue_free()
		var text := raw.get_string_from_utf8()
		if code != 200:
			auth_failed.emit("HTTP %d: %s" % [code, text])
			return
		var parsed: Variant = JSON.parse_string(text)
		if not (parsed is Dictionary) or not parsed.has("token"):
			auth_failed.emit("Invalid auth response")
			return
		auth_token = str(parsed["token"])
		_decode_jwt_identity(auth_token)
		authenticated.emit(user_id, username)
		connect_socket()
	)
	var err := http.request(url, headers, HTTPClient.METHOD_POST, body)
	if err != OK:
		http.queue_free()
		auth_failed.emit("Request failed: %d" % err)

func _decode_jwt_identity(token: String) -> void:
	var parts := token.split(".")
	if parts.size() < 2:
		return
	var b64 := parts[1].replace("-", "+").replace("_", "/")
	while b64.length() % 4 != 0:
		b64 += "="
	var decoded := Marshalls.base64_to_utf8(b64)
	var claims: Variant = JSON.parse_string(decoded)
	if claims is Dictionary:
		user_id = str(claims.get("uid", ""))
		username = str(claims.get("usn", "Player"))

func call_rpc(rpc_id: String, payload: Dictionary, callback: Callable) -> void:
	if auth_token == "":
		rpc_error.emit(rpc_id, "Not authenticated")
		return
	var url := "%s/v2/rpc/%s" % [base_http_url, rpc_id]
	var headers := PackedStringArray([
		"Authorization: Bearer %s" % auth_token,
		"Content-Type: application/json",
	])
	var body := JSON.stringify(JSON.stringify(payload))
	var http := HTTPRequest.new()
	add_child(http)
	http.request_completed.connect(func(_res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		http.queue_free()
		var text := raw.get_string_from_utf8()
		if code != 200:
			rpc_error.emit(rpc_id, "HTTP %d: %s" % [code, text])
			return
		var outer: Variant = JSON.parse_string(text)
		if not (outer is Dictionary) or not outer.has("payload"):
			rpc_error.emit(rpc_id, "Malformed RPC envelope")
			return
		var inner: Variant = JSON.parse_string(str(outer["payload"]))
		if inner is Dictionary and inner.get("ok", false) == true:
			callback.call(inner.get("value"))
		else:
			var err_msg := str(inner.get("error", "Unknown RPC error")) if inner is Dictionary else str(outer["payload"])
			rpc_error.emit(rpc_id, err_msg)
	)
	var err := http.request(url, headers, HTTPClient.METHOD_POST, body)
	if err != OK:
		http.queue_free()
		rpc_error.emit(rpc_id, "HTTP start error %d" % err)

func connect_socket() -> void:
	if auth_token == "":
		return
	var ws_base := base_http_url.replace("https://", "wss://").replace("http://", "ws://")
	var ws_url := "%s/ws?lang=en&status=false&token=%s" % [ws_base, auth_token.uri_encode()]
	_ws = WebSocketPeer.new()
	_ws.inbound_buffer_size = 524288
	_ws.outbound_buffer_size = 524288
	_ws_connected = false
	_ws.connect_to_url(ws_url)

func join_match(match_id: String, spectate: bool = false, hotseat: bool = false) -> void:
	active_match_id = match_id
	is_hotseat_mode = hotseat
	hotseat_view_seat = 0
	var join_req: Dictionary = {"match_id": match_id}
	if spectate:
		join_req["metadata"] = {"spectator": "true"}
	_send_ws({"cid": str(_cid_counter), "match_join": join_req})
	_cid_counter += 1

func leave_match() -> void:
	if active_match_id == "":
		return
	_send_ws({"cid": str(_cid_counter), "match_leave": {"match_id": active_match_id}})
	_cid_counter += 1
	active_match_id = ""
	is_hotseat_mode = false

func send_intent(expected_revision: int, intent: Dictionary, concede: bool = false) -> String:
	var req_id := "req-%d-%d" % [Time.get_ticks_msec(), _req_counter]
	_req_counter += 1
	var envelope: Dictionary = {
		"protocolVersion": PROTOCOL_VERSION,
		"matchId": active_match_id,
		"requestId": req_id,
		"expectedRevision": expected_revision,
	}
	if is_hotseat_mode:
		envelope["actingSeat"] = hotseat_view_seat
	if concede:
		envelope["concede"] = true
	else:
		envelope["intent"] = intent
	_send_match_data(OP_INTENT, envelope)
	return req_id

func request_sync(switch_hotseat_seat: int = -1) -> void:
	var payload: Dictionary = {}
	if switch_hotseat_seat >= 0 and is_hotseat_mode:
		hotseat_view_seat = switch_hotseat_seat
		payload["hotseatViewSeat"] = hotseat_view_seat
	_send_match_data(OP_SYNC, payload)

func _send_match_data(opcode: int, payload: Dictionary) -> void:
	if active_match_id == "":
		return
	var b64 := Marshalls.utf8_to_base64(JSON.stringify(payload))
	_send_ws({
		"match_data_send": {
			"match_id": active_match_id,
			"op_code": opcode,
			"data": b64,
		}
	})

func _send_ws(msg: Dictionary) -> void:
	if _ws.get_ready_state() == WebSocketPeer.STATE_OPEN:
		_ws.send_text(JSON.stringify(msg))

func _process(_delta: float) -> void:
	var state := _ws.get_ready_state()
	if state == WebSocketPeer.STATE_CLOSED:
		if _ws_connected:
			_ws_connected = false
			socket_disconnected.emit()
		return
	_ws.poll()
	state = _ws.get_ready_state()
	if state == WebSocketPeer.STATE_OPEN:
		if not _ws_connected:
			_ws_connected = true
			socket_connected.emit()
			if active_match_id != "":
				join_match(active_match_id, false, is_hotseat_mode)
		while _ws.get_available_packet_count() > 0:
			var raw := _ws.get_packet().get_string_from_utf8()
			_handle_ws_frame(raw)

func _handle_ws_frame(raw: String) -> void:
	var parsed: Variant = JSON.parse_string(raw)
	if not (parsed is Dictionary):
		return
	if parsed.has("match_data"):
		var md: Dictionary = parsed["match_data"]
		var opcode := int(md.get("op_code", 0))
		var data_str := Marshalls.base64_to_utf8(str(md.get("data", "")))
		var body: Variant = JSON.parse_string(data_str)
		if not (body is Dictionary):
			return
		match opcode:
			OP_RECEIPT:
				receipt_received.emit(body)
			OP_PROJECTION:
				projection_received.emit(body)
			OP_CLOCKS:
				clocks_received.emit(body)
			OP_REPLAY_READY:
				replay_saved.emit(body)
