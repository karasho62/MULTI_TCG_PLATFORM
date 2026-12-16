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
signal ws_error(code: int, message: String)
signal match_changed(match_id: String, spectate: bool, hotseat: bool)
signal hotseat_switch_pending(target_seat: int)
signal hotseat_seat_confirmed(seat_index: int)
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

var profile_path: String = "user://profile.cfg"
var refresh_token: String = ""
var auth_expires_at_unix: int = 0
var is_spectating: bool = false
var pending_hotseat_seat: int = -1
var http_timeout_sec: float = 15.0
var auto_reconnect: bool = true
var max_reconnect_attempts: int = 5

var _auth_attempt_id: int = 0
var _reconnect_attempts: int = 0
var _reconnect_countdown: float = 0.0
var _reconnect_scheduled: bool = false
var _intentional_close: bool = false
var _ws_connecting := false
var _ws := WebSocketPeer.new()
var _ws_connected := false
var _cid_counter := 1
var _req_counter := 1

func _ready() -> void:
	if device_id == "":
		device_id = _load_or_create_device_id()

func _load_or_create_device_id() -> String:
	var cfg := ConfigFile.new()
	if cfg.load(profile_path) == OK:
		var saved := TcgUtils.as_nonempty_string(cfg.get_value("auth", "device_id", ""))
		if saved != "":
			return saved
	var rng := RandomNumberGenerator.new()
	rng.randomize()
	var fresh := "desktop-%08x-%08x" % [rng.randi(), Time.get_unix_time_from_system()]
	cfg.set_value("auth", "device_id", fresh)
	var err := cfg.save(profile_path)
	if err != OK:
		push_warning("Failed to save profile to %s (err=%d)" % [profile_path, err])
	return fresh

func authenticate_device(endpoint: String, key: String, custom_device: String = "") -> void:
	_auth_attempt_id += 1
	var attempt_id := _auth_attempt_id
	var target_url := endpoint.strip_edges().trim_suffix("/")
	var target_key := key.strip_edges()
	var target_device := custom_device.strip_edges() if custom_device.strip_edges() != "" else device_id
	auth_token = ""
	refresh_token = ""
	auth_expires_at_unix = 0
	user_id = ""
	username = ""
	_close_socket(true)
	active_room_code = ""
	_reset_match()
	if target_url.to_lower().begins_with("http://") and not TcgUtils.is_loopback_url(target_url):
		push_warning("Device authentication over non-loopback HTTP is unencrypted")
	var url := "%s/v2/account/authenticate/device?create=true" % target_url
	var basic := Marshalls.utf8_to_base64("%s:" % target_key)
	var headers := PackedStringArray([
		"Authorization: Basic %s" % basic,
		"Content-Type: application/json",
	])
	var body := JSON.stringify({"id": target_device})
	var http := HTTPRequest.new()
	http.timeout = http_timeout_sec
	http.max_redirects = 0
	add_child(http)
	http.request_completed.connect(func(res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		http.queue_free()
		if attempt_id != _auth_attempt_id:
			return
		if res != HTTPRequest.RESULT_SUCCESS:
			auth_failed.emit("Network error %d" % res)
			return
		var text := raw.get_string_from_utf8()
		if code != 200:
			auth_failed.emit("HTTP %d: %s" % [code, text])
			return
		var parsed := TcgUtils.as_dict(JSON.parse_string(text))
		var token := TcgUtils.as_nonempty_string(parsed.get("token"))
		if token == "":
			auth_failed.emit("Invalid auth response")
			return
		base_http_url = target_url
		server_key = target_key
		device_id = target_device
		auth_token = token
		refresh_token = TcgUtils.as_nonempty_string(parsed.get("refresh_token"))
		_decode_jwt_identity(auth_token)
		authenticated.emit(user_id, username)
		connect_socket()
	)
	var err := http.request(url, headers, HTTPClient.METHOD_POST, body)
	if err != OK:
		http.queue_free()
		auth_failed.emit("Request failed: %d" % err)

func _decode_jwt_identity(token: String) -> void:
	auth_expires_at_unix = 0
	var parts := token.split(".")
	if parts.size() < 2:
		return
	var b64 := parts[1].replace("-", "+").replace("_", "/")
	while b64.length() % 4 != 0:
		b64 += "="
	var decoded := Marshalls.base64_to_utf8(b64)
	var claims: Variant = JSON.parse_string(decoded)
	if claims is Dictionary:
		user_id = TcgUtils.as_string(claims.get("uid"))
		username = TcgUtils.as_string(claims.get("usn"), "Player")
		auth_expires_at_unix = TcgUtils.as_int(claims.get("exp"))

func call_rpc(rpc_id: String, payload: Dictionary, callback: Callable) -> void:
	if auth_token == "":
		rpc_error.emit(rpc_id, "Not authenticated")
		return
	if auth_expires_at_unix > 0 and int(Time.get_unix_time_from_system()) >= auth_expires_at_unix:
		auth_token = ""
		rpc_error.emit(rpc_id, "Session token expired")
		return
	var attempt_id := _auth_attempt_id
	var target_url := base_http_url
	var token := auth_token
	var url := "%s/v2/rpc/%s" % [target_url, rpc_id]
	var headers := PackedStringArray([
		"Authorization: Bearer %s" % token,
		"Content-Type: application/json",
	])
	var body := JSON.stringify(JSON.stringify(payload))
	var http := HTTPRequest.new()
	http.timeout = http_timeout_sec
	http.max_redirects = 0
	add_child(http)
	http.request_completed.connect(func(res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		http.queue_free()
		if attempt_id != _auth_attempt_id or token != auth_token:
			return
		if res != HTTPRequest.RESULT_SUCCESS:
			rpc_error.emit(rpc_id, "Network/timeout error %d" % res)
			return
		if code == 401:
			auth_token = ""
		var text := raw.get_string_from_utf8()
		if code != 200:
			rpc_error.emit(rpc_id, "HTTP %d: %s" % [code, text])
			return
		var outer := TcgUtils.as_dict(JSON.parse_string(text))
		var encoded := TcgUtils.as_nonempty_string(outer.get("payload"))
		if encoded == "":
			rpc_error.emit(rpc_id, "Malformed RPC envelope")
			return
		var inner := TcgUtils.as_dict(JSON.parse_string(encoded))
		if not TcgUtils.as_bool(inner.get("ok")):
			rpc_error.emit(rpc_id, TcgUtils.as_string(inner.get("error"), "Unknown RPC error"))
		elif callback.is_valid():
			callback.call(inner.get("value"))
	)
	var err := http.request(url, headers, HTTPClient.METHOD_POST, body)
	if err != OK:
		http.queue_free()
		rpc_error.emit(rpc_id, "HTTP start error %d" % err)

func send_intent(expected_revision: int, intent: Dictionary, concede: bool = false) -> String:
	if active_match_id == "" or (is_hotseat_mode and pending_hotseat_seat >= 0):
		return ""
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
	return req_id if _send_match_data(OP_INTENT, envelope) else ""

func request_sync(switch_hotseat_seat: int = -1) -> void:
	if active_match_id == "":
		return
	var payload: Dictionary = {}
	if switch_hotseat_seat >= 0 and is_hotseat_mode:
		pending_hotseat_seat = switch_hotseat_seat
		payload["hotseatViewSeat"] = switch_hotseat_seat
		hotseat_switch_pending.emit(switch_hotseat_seat)
	_send_match_data(OP_SYNC, payload)

func _send_match_data(opcode: int, payload: Dictionary) -> bool:
	if active_match_id == "":
		return false
	var b64 := Marshalls.utf8_to_base64(JSON.stringify(payload))
	return _send_ws({
		"match_data_send": {
			"match_id": active_match_id,
			"op_code": opcode,
			"data": b64,
		}
	})

func _close_socket(intentional: bool) -> void:
	_intentional_close = intentional
	_ws_connected = false
	_ws_connecting = false
	if _ws.get_ready_state() != WebSocketPeer.STATE_CLOSED:
		_ws.close()
	_reconnect_scheduled = false
	_reconnect_countdown = 0.0
	if intentional:
		_reconnect_attempts = 0

func _can_reconnect() -> bool:
	return (auto_reconnect and not _intentional_close and auth_token != ""
		and _reconnect_attempts < max_reconnect_attempts)

func _schedule_reconnect() -> void:
	if _can_reconnect():
		_reconnect_scheduled = true
		_reconnect_countdown = minf(30.0, pow(2.0, _reconnect_attempts))

func connect_socket() -> void:
	if auth_token == "":
		return
	_close_socket(false)
	var ws_base: String
	if base_http_url.begins_with("https://"):
		ws_base = "wss://" + base_http_url.trim_prefix("https://")
	elif base_http_url.begins_with("http://"):
		ws_base = "ws://" + base_http_url.trim_prefix("http://")
	else:
		ws_error.emit(ERR_INVALID_PARAMETER, "Invalid WebSocket endpoint")
		return
	var ws_url := "%s/ws?lang=en&status=false&token=%s" % [ws_base, auth_token.uri_encode()]
	_ws = WebSocketPeer.new()
	_ws.inbound_buffer_size = 524288
	_ws.outbound_buffer_size = 524288
	var err := _ws.connect_to_url(ws_url)
	if err != OK:
		_schedule_reconnect()
		ws_error.emit(err, "WebSocket connect failed")
		return
	_ws_connecting = true

func join_match(match_id: String, spectate: bool = false, hotseat: bool = false) -> void:
	if match_id.strip_edges() in ["", "<null>"]:
		ws_error.emit(-1, "Invalid match ID")
		return
	if active_match_id != "" and active_match_id != match_id:
		leave_match()
	active_match_id = match_id
	is_spectating = spectate
	is_hotseat_mode = hotseat
	hotseat_view_seat = 0
	pending_hotseat_seat = -1
	match_changed.emit(active_match_id, is_spectating, is_hotseat_mode)
	if _ws.get_ready_state() == WebSocketPeer.STATE_OPEN:
		_send_join()

func _send_join() -> void:
	var join_req := {"match_id": active_match_id}
	if is_spectating:
		join_req["metadata"] = {"spectator": "true"}
	_send_ws({"cid": str(_cid_counter), "match_join": join_req})
	_cid_counter += 1

func leave_match() -> void:
	if active_match_id == "":
		return
	if _ws.get_ready_state() == WebSocketPeer.STATE_OPEN:
		_send_ws({"cid": str(_cid_counter), "match_leave": {"match_id": active_match_id}})
		_cid_counter += 1
	_reset_match()

func _reset_match() -> void:
	var had_match := active_match_id != ""
	active_match_id = ""
	is_spectating = false
	is_hotseat_mode = false
	hotseat_view_seat = 0
	pending_hotseat_seat = -1
	if had_match:
		match_changed.emit("", false, false)

func _send_ws(msg: Dictionary) -> bool:
	if _ws.get_ready_state() != WebSocketPeer.STATE_OPEN:
		ws_error.emit(-1, "WebSocket not connected")
		return false
	var err := _ws.send_text(JSON.stringify(msg))
	if err != OK:
		ws_error.emit(err, "WebSocket send failed")
		return false
	return true

func _process(delta: float) -> void:
	if _reconnect_scheduled:
		_reconnect_countdown -= delta
		if not _can_reconnect():
			_reconnect_scheduled = false
		elif _reconnect_countdown <= 0.0:
			_reconnect_attempts += 1
			connect_socket()
	if _ws.get_ready_state() != WebSocketPeer.STATE_CLOSED:
		_ws.poll()
	var state := _ws.get_ready_state()
	if state == WebSocketPeer.STATE_CLOSED:
		if _ws_connected or _ws_connecting:
			var was_connected := _ws_connected
			_ws_connected = false
			_ws_connecting = false
			_schedule_reconnect()
			if was_connected:
				socket_disconnected.emit()
			else:
				ws_error.emit(_ws.get_close_code(), "WebSocket connect failed")
		return
	if state != WebSocketPeer.STATE_OPEN:
		return
	if not _ws_connected:
		_ws_connected = true
		_ws_connecting = false
		_reconnect_attempts = 0
		_reconnect_scheduled = false
		var previous_cid := _cid_counter
		socket_connected.emit()
		# A listener may already have joined a match on this socket.
		if active_match_id != "" and previous_cid == _cid_counter:
			_send_join()
			if is_hotseat_mode:
				if pending_hotseat_seat >= 0:
					_send_match_data(OP_SYNC, {"hotseatViewSeat": pending_hotseat_seat})
				elif hotseat_view_seat > 0:
					request_sync(hotseat_view_seat)
	while _ws_connected and _ws.get_available_packet_count() > 0:
		_handle_ws_frame(_ws.get_packet().get_string_from_utf8())

func _handle_ws_frame(raw: String) -> void:
	var parsed := TcgUtils.as_dict(JSON.parse_string(raw))
	if parsed.get("error") is Dictionary:
		var err_d: Dictionary = parsed["error"]
		ws_error.emit(TcgUtils.as_int(err_d.get("code"), -1),
			TcgUtils.as_string(err_d.get("message"), "WebSocket error"))
		return
	if active_match_id == "" or not parsed.get("match_data") is Dictionary:
		return
	var md: Dictionary = parsed["match_data"]
	var md_match_id := TcgUtils.as_nonempty_string(md.get("match_id"))
	if md_match_id != "" and md_match_id != active_match_id:
		return
	var encoded := TcgUtils.as_nonempty_string(md.get("data"))
	if encoded == "":
		return
	var body: Variant = JSON.parse_string(Marshalls.base64_to_utf8(encoded))
	if not body is Dictionary:
		return
	var body_match_id := TcgUtils.as_nonempty_string(body.get("matchId"))
	if body_match_id != "" and body_match_id != active_match_id:
		return
	match TcgUtils.as_int(md.get("op_code")):
		OP_RECEIPT:
			receipt_received.emit(body)
		OP_PROJECTION:
			if is_hotseat_mode:
				_update_hotseat(TcgUtils.as_dict(body.get("viewer")))
			projection_received.emit(body)
		OP_CLOCKS:
			clocks_received.emit(body)
		OP_REPLAY_READY:
			replay_saved.emit(body)

func _update_hotseat(viewer: Dictionary) -> void:
	if TcgUtils.as_string(viewer.get("kind")) != "seat":
		return
	var confirmed := TcgUtils.as_int(viewer.get("seatIndex"), -1)
	if confirmed < 0:
		return
	if pending_hotseat_seat < 0:
		hotseat_view_seat = confirmed
	elif confirmed == pending_hotseat_seat:
		hotseat_view_seat = confirmed
		pending_hotseat_seat = -1
		hotseat_seat_confirmed.emit(confirmed)
