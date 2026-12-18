class_name TcgSession
extends Node

## Unified Nakama 3.34 HTTP + WebSocket transport adapter for Multi-TCG Platform.
## Handles device auth, dynamic pack discovery, private rooms, multi-table 2on2/3on3
## team series, Deck Lab persistence, Replay retrieval, spectator & hotseat switching,
## and live match WebSocket synchronization.

signal authenticated(user_id: String, username: String)
signal session_refreshed(user_id: String, username: String)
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
var ws_connect_timeout_sec: float = 12.0
var auto_proactive_refresh: bool = true
var proactive_refresh_skew_sec: int = 30
var last_projection: Dictionary = {}
var last_clocks: Dictionary = {}
var last_projection_revision: int = -1
var has_received_human_prompt: bool = false
var awaiting_opening_opponent: bool = false

var _auth_attempt_id: int = 0
var _refresh_in_flight: bool = false
var _proactive_refresh_cooldown_until: int = 0
var _force_refresh_before_ws: bool = false
var _pending_rpcs: Array = []
var _human_prompt_seats: Dictionary = {}
var _cached_match_topology: Dictionary = {}
var _topology_cache_negotiated: bool = false
var _cold_topology_resync_sent: bool = false
var _pending_ws_connect: bool = false
var _request_executor: Callable = Callable()
var last_error_req_id: int = 0
var _next_rpc_req_id: int = 0
var _pending_rpc_req_id: int = 0
var _reconnect_attempts: int = 0
var _reconnect_countdown: float = 0.0
var _reconnect_scheduled: bool = false
var _reconnect_exhausted_emitted: bool = false
var _intentional_close: bool = false
var _ws_connecting := false
var _ws_connect_elapsed: float = 0.0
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

func _execute_http_request(
	url: String,
	headers: PackedStringArray,
	method: HTTPClient.Method,
	body: String,
	on_complete: Callable
) -> void:
	if _request_executor.is_valid():
		_request_executor.call(url, headers, method, body, on_complete)
		return
	var http := HTTPRequest.new()
	http.timeout = http_timeout_sec
	http.max_redirects = 0
	add_child(http)
	http.request_completed.connect(func(res: int, code: int, hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		http.queue_free()
		if not is_instance_valid(self):
			return
		on_complete.call(res, code, hdrs, raw)
	)
	var err := http.request(url, headers, method, body)
	if err != OK:
		http.queue_free()
		on_complete.call(HTTPRequest.RESULT_REQUEST_FAILED, 0, PackedStringArray(), ("HTTP start error %d" % err).to_utf8_buffer())

func _has_renewal_credentials() -> bool:
	return refresh_token != "" or (device_id != "" and user_id != "")

func has_active_session() -> bool:
	return auth_token != "" or _has_renewal_credentials()

func is_token_expiring_soon(skew_sec: int = 15) -> bool:
	if auth_token == "":
		return true
	if auth_expires_at_unix <= 0:
		return false
	return int(Time.get_unix_time_from_system()) + maxi(0, skew_sec) >= auth_expires_at_unix

static func _normalize_http_endpoint(raw: String) -> String:
	var s := raw.strip_edges()
	while s.length() > 1 and s.ends_with("/") and not s.ends_with("://"):
		s = s.trim_suffix("/")
	var lower := s.to_lower()
	if lower.begins_with("https://"):
		s = "https://" + s.substr(8)
	elif lower.begins_with("http://"):
		s = "http://" + s.substr(7)
	else:
		return ""
	for ch in [" ", "\t", "\n", "\r", "?", "#"]:
		if ch in s:
			return ""
	var authority := s.get_slice("://", 1).get_slice("/", 0)
	if authority == "" or "@" in authority:
		return ""
	return s

static func _format_http_error(res: int) -> String:
	match res:
		HTTPRequest.RESULT_CANT_CONNECT:
			return "Connection refused or unreachable (error %d)" % res
		HTTPRequest.RESULT_CANT_RESOLVE:
			return "DNS resolution failed (error %d)" % res
		HTTPRequest.RESULT_CONNECTION_ERROR:
			return "Network connection error (error %d)" % res
		HTTPRequest.RESULT_TLS_HANDSHAKE_ERROR:
			return "TLS handshake failed (error %d)" % res
		HTTPRequest.RESULT_TIMEOUT:
			return "Request timed out (error %d)" % res
		HTTPRequest.RESULT_NO_RESPONSE:
			return "No response from server (error %d)" % res
		_:
			return "Network error %d" % res

func authenticate_device(endpoint: String, key: String, custom_device: String = "") -> void:
	_auth_attempt_id += 1
	var attempt_id := _auth_attempt_id
	_refresh_in_flight = false
	_proactive_refresh_cooldown_until = 0
	_force_refresh_before_ws = false
	_pending_ws_connect = false
	var stale_rpcs := _pending_rpcs.duplicate()
	_pending_rpcs.clear()
	for req in stale_rpcs:
		_emit_rpc_error(TcgUtils.as_string(req.get("rpc_id")), "Session replaced", TcgUtils.as_int(req.get("req_id")))
	var target_url := _normalize_http_endpoint(endpoint)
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
	if target_url == "":
		auth_failed.emit("Invalid server URL: must start with http:// or https://")
		return
	if target_url.to_lower().begins_with("http://") and not TcgUtils.is_loopback_url(target_url):
		push_warning("Device authentication over non-loopback HTTP is unencrypted")
	var url := "%s/v2/account/authenticate/device?create=true" % target_url
	var basic := Marshalls.utf8_to_base64("%s:" % target_key)
	var headers := PackedStringArray([
		"Authorization: Basic %s" % basic,
		"Content-Type: application/json",
	])
	var body := JSON.stringify({"id": target_device})
	_execute_http_request(url, headers, HTTPClient.METHOD_POST, body, func(res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		if attempt_id != _auth_attempt_id:
			return
		if res != HTTPRequest.RESULT_SUCCESS:
			auth_failed.emit(_format_http_error(res))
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

func refresh_session() -> void:
	if _refresh_in_flight:
		return
	var attempt_id := _auth_attempt_id
	if not _has_renewal_credentials():
		_fail_refresh("Session expired", false, attempt_id)
		return
	_refresh_in_flight = true
	if refresh_token != "":
		_refresh_via_token(attempt_id)
	else:
		_refresh_via_device(attempt_id)

func _refresh_via_token(attempt_id: int) -> void:
	var target_url := base_http_url.strip_edges().trim_suffix("/")
	var url := "%s/v2/account/session/refresh" % target_url
	var basic := Marshalls.utf8_to_base64("%s:" % server_key.strip_edges())
	var headers := PackedStringArray([
		"Authorization: Basic %s" % basic,
		"Content-Type: application/json",
	])
	var body := JSON.stringify({"token": refresh_token})
	_execute_http_request(url, headers, HTTPClient.METHOD_POST, body, func(res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		if attempt_id != _auth_attempt_id:
			return
		var err_reason := ""
		var transient := false
		if res != HTTPRequest.RESULT_SUCCESS:
			err_reason = _format_http_error(res)
			transient = true
		elif code >= 500 or code == 429:
			err_reason = "HTTP %d: %s" % [code, raw.get_string_from_utf8()]
			transient = true
		elif code != 200:
			err_reason = "HTTP %d: %s" % [code, raw.get_string_from_utf8()]
		else:
			var parsed := TcgUtils.as_dict(JSON.parse_string(raw.get_string_from_utf8()))
			var token := TcgUtils.as_nonempty_string(parsed.get("token"))
			if token != "":
				_complete_refresh(attempt_id, token, TcgUtils.as_nonempty_string(parsed.get("refresh_token")))
				return
			err_reason = "Invalid refresh response"
		if not transient:
			refresh_token = ""
		var skip_device_fallback := (code == 429 or res == HTTPRequest.RESULT_TIMEOUT)
		if not skip_device_fallback and device_id != "" and user_id != "":
			_refresh_via_device(attempt_id)
		else:
			_fail_refresh(err_reason, transient, attempt_id)
	)

func _refresh_via_device(attempt_id: int) -> void:
	if device_id == "" or user_id == "":
		_fail_refresh("Missing device credentials", false, attempt_id)
		return
	var target_url := base_http_url.strip_edges().trim_suffix("/")
	var url := "%s/v2/account/authenticate/device?create=true" % target_url
	var basic := Marshalls.utf8_to_base64("%s:" % server_key.strip_edges())
	var headers := PackedStringArray([
		"Authorization: Basic %s" % basic,
		"Content-Type: application/json",
	])
	var body := JSON.stringify({"id": device_id})
	_execute_http_request(url, headers, HTTPClient.METHOD_POST, body, func(res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		if attempt_id != _auth_attempt_id:
			return
		if res != HTTPRequest.RESULT_SUCCESS:
			_fail_refresh(_format_http_error(res), true, attempt_id)
			return
		var text := raw.get_string_from_utf8()
		if code != 200:
			_fail_refresh("HTTP %d: %s" % [code, text], code >= 500 or code == 429, attempt_id)
			return
		var parsed := TcgUtils.as_dict(JSON.parse_string(text))
		var token := TcgUtils.as_nonempty_string(parsed.get("token"))
		if token == "":
			_fail_refresh("Invalid auth response", false, attempt_id)
			return
		_complete_refresh(attempt_id, token, TcgUtils.as_nonempty_string(parsed.get("refresh_token")))
	)

func _complete_refresh(attempt_id: int, token: String, next_refresh: String) -> void:
	if attempt_id != _auth_attempt_id:
		return
	auth_token = token
	if next_refresh != "":
		refresh_token = next_refresh
	_decode_jwt_identity(auth_token)
	_refresh_in_flight = false
	_proactive_refresh_cooldown_until = 0
	_force_refresh_before_ws = false
	var queued := _pending_rpcs.duplicate()
	_pending_rpcs.clear()
	var want_ws := _pending_ws_connect
	_pending_ws_connect = false
	session_refreshed.emit(user_id, username)
	if attempt_id != _auth_attempt_id:
		return
	for req in queued:
		_dispatch_rpc(req["rpc_id"], req["payload"], req["callback"], TcgUtils.as_bool(req.get("retried")), TcgUtils.as_int(req.get("req_id")))
	if want_ws and not _ws_connected and not _ws_connecting:
		connect_socket()

func _fail_refresh(reason: String, transient: bool = false, attempt_id: int = -1) -> void:
	if attempt_id >= 0 and attempt_id != _auth_attempt_id:
		return
	_refresh_in_flight = false
	if not transient:
		auth_token = ""
	var queued := _pending_rpcs.duplicate()
	_pending_rpcs.clear()
	var want_ws := _pending_ws_connect
	_pending_ws_connect = false
	if not transient:
		auth_failed.emit(reason)
	if attempt_id >= 0 and attempt_id != _auth_attempt_id:
		return
	for req in queued:
		_emit_rpc_error(TcgUtils.as_string(req.get("rpc_id")), reason, TcgUtils.as_int(req.get("req_id")))
	if attempt_id >= 0 and attempt_id != _auth_attempt_id:
		return
	if want_ws:
		if transient and _can_reconnect():
			_schedule_reconnect()
		else:
			ws_error.emit(ERR_UNAUTHORIZED, reason)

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
		var next_uid := TcgUtils.as_nonempty_string(claims.get("uid"))
		if next_uid != "":
			user_id = next_uid
		var next_usn := TcgUtils.as_nonempty_string(claims.get("usn"))
		if next_usn != "":
			username = next_usn
		elif username == "":
			username = "Player"
		auth_expires_at_unix = TcgUtils.as_int(claims.get("exp"))

func _emit_rpc_error(rpc_id: String, msg: String, req_id: int = 0) -> void:
	last_error_req_id = req_id
	rpc_error.emit(rpc_id, msg)
	last_error_req_id = 0

func call_rpc_seq(rpc_id: String, payload: Dictionary, callback: Callable) -> int:
	_next_rpc_req_id += 1
	var req_id := _next_rpc_req_id
	_pending_rpc_req_id = req_id
	call_rpc(rpc_id, payload, callback)
	_pending_rpc_req_id = 0
	return req_id

func call_rpc(rpc_id: String, payload: Dictionary, callback: Callable) -> void:
	var req_id := _pending_rpc_req_id
	_pending_rpc_req_id = 0
	if _refresh_in_flight or ((auth_token == "" or is_token_expiring_soon()) and _has_renewal_credentials()):
		_pending_rpcs.append({"rpc_id": rpc_id, "payload": payload, "callback": callback, "retried": false, "req_id": req_id})
		if not _refresh_in_flight:
			refresh_session()
		return
	if auth_token == "":
		_emit_rpc_error(rpc_id, "Not authenticated", req_id)
		return
	if auth_expires_at_unix > 0 and int(Time.get_unix_time_from_system()) >= auth_expires_at_unix:
		auth_token = ""
		_emit_rpc_error(rpc_id, "Session token expired", req_id)
		return
	_dispatch_rpc(rpc_id, payload, callback, false, req_id)

func _dispatch_rpc(rpc_id: String, payload: Dictionary, callback: Callable, retried: bool, req_id: int = 0) -> void:
	var attempt_id := _auth_attempt_id
	var target_url := base_http_url.strip_edges().trim_suffix("/")
	var token := auth_token
	var url := "%s/v2/rpc/%s" % [target_url, rpc_id]
	var headers := PackedStringArray([
		"Authorization: Bearer %s" % token,
		"Content-Type: application/json",
	])
	var body := JSON.stringify(JSON.stringify(payload))
	_execute_http_request(url, headers, HTTPClient.METHOD_POST, body, func(res: int, code: int, _hdrs: PackedStringArray, raw: PackedByteArray) -> void:
		if attempt_id != _auth_attempt_id:
			return
		if res != HTTPRequest.RESULT_SUCCESS:
			_emit_rpc_error(rpc_id, _format_http_error(res), req_id)
			return
		if code == 401:
			if not retried and _has_renewal_credentials():
				if token != auth_token and auth_token != "" and not is_token_expiring_soon():
					_dispatch_rpc(rpc_id, payload, callback, true, req_id)
					return
				if auth_token == token:
					auth_token = ""
				_pending_rpcs.append({"rpc_id": rpc_id, "payload": payload, "callback": callback, "retried": true, "req_id": req_id})
				refresh_session()
				return
			if auth_token == token:
				auth_token = ""
		var text := raw.get_string_from_utf8()
		if code != 200:
			_emit_rpc_error(rpc_id, "HTTP %d: %s" % [code, text], req_id)
			return
		var outer := TcgUtils.as_dict(JSON.parse_string(text))
		var encoded := TcgUtils.as_nonempty_string(outer.get("payload"))
		if encoded == "":
			_emit_rpc_error(rpc_id, "Malformed RPC envelope", req_id)
			return
		var inner := TcgUtils.as_dict(JSON.parse_string(encoded))
		if not TcgUtils.as_bool(inner.get("ok")):
			_emit_rpc_error(rpc_id, TcgUtils.as_string(inner.get("error"), "Unknown RPC error"), req_id)
		elif callback.is_valid():
			callback.call(inner.get("value"))
	)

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
	var switching_hotseat := is_hotseat_mode and (switch_hotseat_seat >= 0 or pending_hotseat_seat >= 0)
	if switch_hotseat_seat >= 0 and is_hotseat_mode:
		pending_hotseat_seat = switch_hotseat_seat
		payload["hotseatViewSeat"] = switch_hotseat_seat
		hotseat_switch_pending.emit(switch_hotseat_seat)
	elif is_hotseat_mode and pending_hotseat_seat >= 0:
		payload["hotseatViewSeat"] = pending_hotseat_seat
	if not switching_hotseat and last_projection_revision >= 0:
		payload["sinceRevision"] = last_projection_revision
	if not _cached_match_topology.is_empty():
		payload["omitTopology"] = true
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
	_ws_connect_elapsed = 0.0
	if _ws.get_ready_state() != WebSocketPeer.STATE_CLOSED:
		_ws.close()
	_reconnect_scheduled = false
	_reconnect_countdown = 0.0
	if intentional:
		_pending_ws_connect = false
		_reconnect_attempts = 0
		_reconnect_exhausted_emitted = false

func _can_reconnect() -> bool:
	var has_creds := auth_token != "" or _has_renewal_credentials()
	return (auto_reconnect and not _intentional_close and has_creds
		and _reconnect_attempts < max_reconnect_attempts)

func _schedule_reconnect() -> void:
	if _reconnect_scheduled:
		return
	if _can_reconnect():
		_reconnect_scheduled = true
		var base := minf(30.0, pow(2.0, _reconnect_attempts))
		_reconnect_countdown = clampf(base * randf_range(0.85, 1.15), 0.2, 30.0)
	else:
		var has_creds := auth_token != "" or _has_renewal_credentials()
		if (auto_reconnect and not _intentional_close and has_creds
			and _reconnect_attempts >= max_reconnect_attempts and not _reconnect_exhausted_emitted):
			_reconnect_exhausted_emitted = true
			ws_error.emit(ERR_CANT_CONNECT, "Reconnect attempts exhausted")

func connect_socket() -> void:
	if _refresh_in_flight or _force_refresh_before_ws or auth_token == "" or is_token_expiring_soon():
		if _has_renewal_credentials():
			_pending_ws_connect = true
			_force_refresh_before_ws = false
			if not _refresh_in_flight:
				refresh_session()
		return
	_pending_ws_connect = false
	_close_socket(false)
	var ws_base: String
	var lower_http := base_http_url.to_lower()
	if lower_http.begins_with("https://"):
		ws_base = "wss://" + base_http_url.substr(8)
	elif lower_http.begins_with("http://"):
		ws_base = "ws://" + base_http_url.substr(7)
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
	_ws_connect_elapsed = 0.0

func join_match(match_id: String, spectate: bool = false, hotseat: bool = false) -> void:
	if match_id.strip_edges() in ["", "<null>"]:
		ws_error.emit(-1, "Invalid match ID")
		return
	if active_match_id != "" and active_match_id != match_id:
		leave_match()
	elif active_match_id == match_id:
		last_projection = {}
		last_clocks = {}
		last_projection_revision = -1
		has_received_human_prompt = false
		awaiting_opening_opponent = false
		_human_prompt_seats.clear()
		_cached_match_topology.clear()
		_topology_cache_negotiated = false
		_cold_topology_resync_sent = false
	active_match_id = match_id
	is_spectating = spectate
	is_hotseat_mode = hotseat
	hotseat_view_seat = 0
	pending_hotseat_seat = -1
	match_changed.emit(active_match_id, is_spectating, is_hotseat_mode)
	if _ws.get_ready_state() == WebSocketPeer.STATE_OPEN:
		_send_join()

func _send_join() -> void:
	var meta := {"cacheTopology": "true"}
	if is_spectating:
		meta["spectator"] = "true"
	var join_req := {"match_id": active_match_id, "metadata": meta}
	_topology_cache_negotiated = true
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
	last_projection = {}
	last_clocks = {}
	last_projection_revision = -1
	has_received_human_prompt = false
	awaiting_opening_opponent = false
	_human_prompt_seats.clear()
	_cached_match_topology.clear()
	_topology_cache_negotiated = false
	_cold_topology_resync_sent = false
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
	if (auto_proactive_refresh
			and auth_token != ""
			and auth_expires_at_unix > 0
			and not _refresh_in_flight
			and _has_renewal_credentials()
			and is_token_expiring_soon(proactive_refresh_skew_sec)):
		var now := int(Time.get_unix_time_from_system())
		if now >= _proactive_refresh_cooldown_until:
			_proactive_refresh_cooldown_until = now + 5
			refresh_session()
	if _reconnect_scheduled:
		_reconnect_countdown -= delta
		if not _can_reconnect():
			_reconnect_scheduled = false
		elif _reconnect_countdown <= 0.0:
			_reconnect_scheduled = false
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
			var close_code := _ws.get_close_code()
			if (not was_connected or close_code in [1008, 4001, 4401] or is_token_expiring_soon()) and _has_renewal_credentials():
				_force_refresh_before_ws = true
			_schedule_reconnect()
			if was_connected:
				socket_disconnected.emit()
			else:
				ws_error.emit(close_code, "WebSocket connect failed")
		return
	if state != WebSocketPeer.STATE_OPEN:
		if _ws_connecting and not _ws_connected and state == WebSocketPeer.STATE_CONNECTING:
			_ws_connect_elapsed += delta
			if ws_connect_timeout_sec > 0.0 and _ws_connect_elapsed >= ws_connect_timeout_sec:
				_close_socket(false)
				_schedule_reconnect()
				ws_error.emit(ERR_TIMEOUT, "WebSocket connect timed out")
		return
	if not _ws_connected:
		_ws_connected = true
		_ws_connecting = false
		_ws_connect_elapsed = 0.0
		_reconnect_attempts = 0
		_reconnect_scheduled = false
		_reconnect_exhausted_emitted = false
		var previous_cid := _cid_counter
		socket_connected.emit()
		# A listener may already have joined a match on this socket.
		if active_match_id != "" and previous_cid == _cid_counter:
			_send_join()
			if is_hotseat_mode:
				var sync_payload: Dictionary = {}
				if pending_hotseat_seat >= 0:
					sync_payload["hotseatViewSeat"] = pending_hotseat_seat
				elif hotseat_view_seat > 0:
					sync_payload["hotseatViewSeat"] = hotseat_view_seat
				if not sync_payload.is_empty():
					if not _cached_match_topology.is_empty():
						sync_payload["omitTopology"] = true
					_send_match_data(OP_SYNC, sync_payload)
	while _ws_connected and _ws.get_available_packet_count() > 0:
		_handle_ws_frame(_ws.get_packet().get_string_from_utf8())

func _handle_ws_frame(raw: String) -> void:
	if raw.strip_edges() == "":
		return
	var parsed := TcgUtils.as_dict(JSON.parse_string(raw))
	if parsed.get("error") is Dictionary:
		var err_d: Dictionary = parsed["error"]
		var err_code := TcgUtils.as_int(err_d.get("code"), -1)
		var err_msg := TcgUtils.as_string(err_d.get("message"), "WebSocket error")
		var lower_msg := err_msg.to_lower()
		var unrecoverable_match := active_match_id != "" and (
			"match not found" in lower_msg
			or "match_gone" in lower_msg
			or "match gone" in lower_msg
			or "match_closing" in lower_msg
			or (last_projection.is_empty() and ("not found" in lower_msg or err_code == 5))
		)
		if is_hotseat_mode and pending_hotseat_seat >= 0:
			pending_hotseat_seat = -1
			hotseat_seat_confirmed.emit(hotseat_view_seat)
		ws_error.emit(err_code, err_msg)
		if unrecoverable_match:
			_reset_match()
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
			if is_hotseat_mode and pending_hotseat_seat >= 0 and TcgUtils.as_string(body.get("result")) == "rejected":
				var code := TcgUtils.as_string(body.get("code"))
				if code in ["NOT_MEMBER", "INVALID_REQUEST", "MATCH_GONE", "MATCH_CLOSING"]:
					pending_hotseat_seat = -1
					hotseat_seat_confirmed.emit(hotseat_view_seat)
			receipt_received.emit(body)
		OP_PROJECTION:
			var body_dict: Dictionary = body
			var rev_val: Variant = body_dict.get("revision")
			var has_rev: bool = rev_val is int or rev_val is float
			var rev := TcgUtils.as_int(rev_val, -1)
			if has_rev and rev >= 0 and last_projection_revision >= 0 and rev < last_projection_revision:
				return
			if has_rev and rev >= 0:
				last_projection_revision = rev
			var topo: Variant = body_dict.get("topology")
			if topo is Dictionary and not (topo as Dictionary).is_empty():
				_cached_match_topology = (topo as Dictionary).duplicate(true)
				_cold_topology_resync_sent = false
			elif not _cached_match_topology.is_empty():
				body_dict["topology"] = _cached_match_topology
			elif _topology_cache_negotiated and not _cold_topology_resync_sent and active_match_id != "" and _ws_connected:
				_cold_topology_resync_sent = true
				var resync_payload: Dictionary = {"omitTopology": false}
				if is_hotseat_mode:
					if pending_hotseat_seat >= 0:
						resync_payload["hotseatViewSeat"] = pending_hotseat_seat
					elif hotseat_view_seat > 0:
						resync_payload["hotseatViewSeat"] = hotseat_view_seat
				_send_match_data(OP_SYNC, resync_payload)
			last_projection = body_dict
			var viewer := TcgUtils.as_dict(body_dict.get("viewer"))
			if is_hotseat_mode:
				_update_hotseat(viewer)
			if TcgUtils.as_string(viewer.get("kind")) == "seat":
				var legal := TcgUtils.as_dict(body_dict.get("legalActions"))
				var has_prompt := not TcgUtils.as_dict(legal.get("prompt")).is_empty()
				var has_actions := not TcgUtils.as_array(legal.get("actions")).is_empty()
				var v_seat := TcgUtils.as_int(viewer.get("seatIndex"), 0)
				if is_hotseat_mode:
					var seat_prompted := bool(_human_prompt_seats.get(v_seat, false))
					if has_prompt:
						_human_prompt_seats[v_seat] = true
						seat_prompted = true
					has_received_human_prompt = seat_prompted
					awaiting_opening_opponent = not has_prompt and not has_actions and not (body_dict.get("gameOver") is Dictionary) and not seat_prompted
				else:
					if has_prompt:
						has_received_human_prompt = true
						awaiting_opening_opponent = false
					elif has_actions or body_dict.get("gameOver") is Dictionary:
						awaiting_opening_opponent = false
					elif not has_received_human_prompt:
						awaiting_opening_opponent = true
					else:
						awaiting_opening_opponent = false
			else:
				awaiting_opening_opponent = false
			projection_received.emit(body_dict)
		OP_CLOCKS:
			last_clocks = body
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
