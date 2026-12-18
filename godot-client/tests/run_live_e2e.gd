extends SceneTree

## Live Godot 4.3 Full-Chain E2E Verification Suite.
## Connects real AppShell + TcgSession to live Nakama 3.34 (defaultkey) and exercises:
## - Dynamic pack discovery via tcg_list_packs / tcg_get_pack (100% IP-free)
## - PackAssetLoader.get_card_texture() width > 0 across ALL catalog cards for packs with local art
## - DeckLabScene live RPCs (tcg_deck_save, tcg_deck_list, tcg_deck_delete)
## - TabletopScene live WebSocket gameplay: 1v1 Bot, Hotseat P1..P4 switching,
##   2v2 teammate hand strip, 3P FFA CCW badge, PromptOverlay candidateMeta labels,
##   CardTableSurface _action_bar multi-action/targeted flow, zero [Rejected] on prompt clicks
## - 3on3 Team Series RPCs (tcg_series_create, tcg_series_status)
## - ReplayPlayerScene live frame playback
## - Live EN -> JA -> ZH localization switching

var _failures: PackedStringArray = []
var _passed: int = 0
var _started: bool = false
var _timeout_scale: float = 1.0
var _tmp_settings_path: String = ""
var _tmp_profile_path: String = ""
var _tmp_bookmarks_path: String = ""

func _scaled_timeout(base_sec: float) -> float:
	return base_sec * _timeout_scale

func _assert(cond: bool, msg: String) -> void:
	if cond:
		_passed += 1
		print("[PASS] ", msg)
	else:
		_failures.append(msg)
		printerr("[FAIL] ", msg)

func _process(_delta: float) -> bool:
	if _started:
		return false
	_started = true
	_run_suite()
	return false

func _wait_until(pred: Callable, timeout_sec: float = 10.0) -> bool:
	var deadline := Time.get_ticks_msec() + int(_scaled_timeout(timeout_sec) * 1000.0)
	while not pred.call():
		if Time.get_ticks_msec() >= deadline:
			return false
		await process_frame
	return true

func _rpc_await(session: TcgSession, rpc_id: String, payload: Dictionary, timeout_sec: float = 10.0) -> Dictionary:
	var state := {"done": false, "ok": false, "value": null, "error": ""}
	var err_cb := func(err_rpc: String, msg: String) -> void:
		if err_rpc == rpc_id and not state["done"]:
			state["done"] = true
			state["ok"] = false
			state["error"] = msg
	session.rpc_error.connect(err_cb)
	session.call_rpc(rpc_id, payload, func(val: Variant) -> void:
		if not state["done"]:
			state["done"] = true
			state["ok"] = true
			state["value"] = val
	)
	var completed := await _wait_until(func() -> bool: return bool(state["done"]), timeout_sec)
	if session.rpc_error.is_connected(err_cb):
		session.rpc_error.disconnect(err_cb)
	if not completed:
		return {"ok": false, "value": null, "error": "RPC %s timed out" % rpc_id}
	return state

func _resolve_active_prompts(shell: AppShell, max_steps: int = 6) -> void:
	var tabletop := shell.tabletop_scene
	var overlay := tabletop._prompt_overlay
	var insp := tabletop._inspector
	for _i in range(max_steps):
		if not overlay.visible:
			break
		var prev_rev := int(tabletop._last_projection.get("revision", 0))
		var prompt: Dictionary = overlay._prompt
		var kind := str(prompt.get("kind", ""))
		if kind == "choose_option":
			var clicked_btn := false
			for child in overlay._options_box.get_children():
				if child is Button:
					(child as Button).pressed.emit()
					clicked_btn = true
					break
			if not clicked_btn:
				break
		elif kind == "select_entities" or kind == "pay_cost":
			var min_n := int(prompt.get("amount", 1)) if kind == "pay_cost" else int(prompt.get("min", 0))
			if overlay.get_selected_refs().size() < min_n:
				var cands: Array = prompt.get("poolRefs", []) if kind == "pay_cost" else prompt.get("candidateRefs", [])
				for c in cands:
					if overlay.get_selected_refs().size() >= min_n:
						break
					if c is Dictionary:
						overlay.toggle_board_candidate(c)
			overlay._submit_btn.pressed.emit()
		else:
			break
		await _wait_until(func() -> bool:
			return int(tabletop._last_projection.get("revision", 0)) > prev_rev or not overlay.visible
		, 6.0)
	var log_txt := insp._log_box.get_parsed_text()
	_assert(log_txt.find("[Rejected]") == -1, "No [Rejected] log entry during prompt resolution")

func _run_suite() -> void:
	print("=== Multi-TCG Godot 4.3 Live Full-Chain E2E Suite ===")
	var raw_scale := OS.get_environment("E2E_TIMEOUT_SCALE")
	if raw_scale != "" and raw_scale.is_valid_float():
		_timeout_scale = clampf(raw_scale.to_float(), 0.25, 10.0)
	var http_url := OS.get_environment("NAKAMA_HTTP_URL")
	if http_url == "":
		http_url = "http://127.0.0.1:7350"
	var server_key := OS.get_environment("NAKAMA_SERVER_KEY")
	if server_key == "":
		server_key = "defaultkey"

	var nonce := "%d_%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	_tmp_settings_path = "user://e2e_settings_%s.cfg" % nonce
	_tmp_profile_path = "user://e2e_profile_%s.cfg" % nonce
	_tmp_bookmarks_path = "user://e2e_bookmarks_%s.cfg" % nonce

	var packed: PackedScene = load("res://scenes/app_shell.tscn")
	_assert(packed != null, "Load res://scenes/app_shell.tscn")
	var shell := packed.instantiate() as AppShell
	shell.settings_path_override = _tmp_settings_path
	shell.profile_path_override = _tmp_profile_path
	root.add_child(shell)
	await process_frame

	var session := shell.session
	var replay_events: Array = []
	session.replay_saved.connect(func(info: Dictionary) -> void: replay_events.append(info))

	# 1. Authenticate & connect WebSocket via LobbyScene preset / key-toggle flow
	var auth_err := {"msg": ""}
	session.auth_failed.connect(func(reason: String) -> void: auth_err["msg"] = reason)
	session.ws_error.connect(func(code: int, message: String) -> void:
		if auth_err["msg"] == "":
			auth_err["msg"] = "WS %d: %s" % [code, message]
	)
	var lobby := shell.lobby_scene
	var preset_id := "localhost" if TcgUtils.is_loopback_url(http_url) else "remote"
	lobby._select_preset_id(preset_id)
	lobby._endpoint_edit.text = http_url
	lobby._key_edit.text = server_key
	_assert(lobby._key_edit.secret, "LobbyScene defaults Server Key masked in live E2E")
	lobby._toggle_key_btn.button_pressed = true
	_assert(not lobby._key_edit.secret, "LobbyScene reveals Server Key when toggle enabled")
	lobby._toggle_key_btn.button_pressed = false
	var dev_id := "godot-live-e2e-%d" % Time.get_unix_time_from_system()
	session.device_id = dev_id
	lobby._on_connect()
	var authed := await _wait_until(func() -> bool:
		return (session.auth_token != "" and session._ws_connected) or auth_err["msg"] != ""
	, 10.0)
	_assert(authed and auth_err["msg"] == "" and session.user_id != "", "TcgSession authenticated & WebSocket connected (%s)" % auth_err["msg"])
	if not authed or auth_err["msg"] != "":
		_finish(shell)
		return

	# 2. Dynamic Pack Discovery & Asset Loading Verification
	var list_res := await _rpc_await(session, "tcg_list_packs", {})
	_assert(bool(list_res["ok"]), "tcg_list_packs succeeded")
	var packs: Array = (list_res["value"] as Dictionary).get("packs", []) if list_res["value"] is Dictionary else []
	_assert(packs.size() >= 1, "Discovered at least 1 mounted pack (count=%d)" % packs.size())

	var packs_by_id: Dictionary = {}
	var summaries_by_id: Dictionary = {}
	for p in packs:
		if not (p is Dictionary):
			continue
		var pid := str(p.get("packId", ""))
		var gp_res := await _rpc_await(session, "tcg_get_pack", {"packId": pid})
		_assert(bool(gp_res["ok"]) and gp_res["value"] is Dictionary, "tcg_get_pack succeeded for '%s'" % pid)
		if not bool(gp_res["ok"]) or not (gp_res["value"] is Dictionary):
			continue
		var client_pack: Dictionary = gp_res["value"]
		_assert(shell.assets.register_client_pack(client_pack), "Registered client pack '%s'" % pid)
		packs_by_id[pid] = client_pack
		summaries_by_id[pid] = p

		var cards: Dictionary = client_pack.get("catalog", {}).get("cards", {})
		_assert(cards.size() > 0, "Pack '%s' exposes non-empty catalog (%d cards)" % [pid, cards.size()])

		var manifest: Dictionary = client_pack.get("manifest", {})
		var ns := str(manifest.get("assetNamespace", pid))
		var asset_dir := ProjectSettings.globalize_path("%s/%s" % [shell.assets.asset_root, ns])
		if DirAccess.dir_exists_absolute(asset_dir):
			var preload_ids: Array = []
			for cid in cards.keys():
				preload_ids.append(str(cid))
			var sample_preload := preload_ids.slice(0, mini(64, preload_ids.size()))
			shell.assets.clear_texture_cache()
			shell.assets.queue_pack_art_preload(pid, sample_preload, 8)
			await _wait_until(func() -> bool: return shell.assets.get_preload_queue_size() == 0, 6.0)
			var art_ok := true
			var missing_ids: PackedStringArray = []
			for cid in cards.keys():
				var tex := shell.assets.get_card_texture(pid, str(cid))
				if tex == null or tex.get_width() <= 0:
					art_ok = false
					missing_ids.append(str(cid))
			_assert(art_ok and shell.assets.get_texture_cache_bytes() <= shell.assets.max_texture_cache_bytes,
				"PackAssetLoader loaded ALL %d textures (width > 0, cache <= max_bytes) for '%s' (missing: %s)" % [cards.size(), pid, ", ".join(missing_ids)])

	# 3. Live DeckLabScene RPCs (save draft, save legal, list, delete)
	var primary_pid := str((packs[0] as Dictionary).get("packId", ""))
	var primary_pack: Dictionary = packs_by_id.get(primary_pid, {})
	var primary_manifest: Dictionary = primary_pack.get("manifest", {})
	var primary_formats: Array = primary_manifest.get("formats", [])
	var primary_presets: Array = primary_manifest.get("presets", [])
	_assert(primary_formats.size() > 0 and primary_presets.size() > 0, "Primary pack '%s' has formats & presets" % primary_pid)

	var solo_format_id := str((primary_formats[0] as Dictionary).get("formatId", ""))
	for f in primary_formats:
		if f is Dictionary and int(f.get("seatCount", 0)) == 2 and str(f.get("roomKind", "")) == "single_table":
			solo_format_id = str(f.get("formatId", ""))
			break

	shell._switch_page("deck_lab")
	shell.deck_lab_scene.load_pack(primary_pid)
	await process_frame
	_assert(shell.deck_lab_scene._catalog_grid.get_child_count() > 0, "DeckLabScene rendered catalog grid for '%s'" % primary_pid)

	var preset0: Dictionary = primary_presets[0]
	var preset0_id := str(preset0.get("id", ""))
	var preset0_deck: Dictionary = preset0.get("deck", {})
	var deck_json := JSON.stringify({
		"packId": primary_pid,
		"formatId": solo_format_id,
		"name": "Live E2E Test Deck",
		"sections": preset0_deck.get("sections", {}),
	})
	_assert(shell.deck_lab_scene.import_deck_json(deck_json), "DeckLabScene imported preset deck JSON")
	shell.deck_lab_scene.save_current_deck()
	var saved_ok := await _wait_until(func() -> bool:
		return shell.deck_lab_scene._deck_id != "" and shell.deck_lab_scene._status_label.text.find("LEGAL") >= 0
	, 8.0)
	var saved_deck_id := shell.deck_lab_scene._deck_id
	_assert(saved_ok, "DeckLabScene saved legal deck via tcg_deck_save (%s)" % shell.deck_lab_scene._status_label.text)

	var deck_list_res := await _rpc_await(session, "tcg_deck_list", {"packId": primary_pid})
	_assert(bool(deck_list_res["ok"]), "tcg_deck_list succeeded")
	var found_saved := false
	if deck_list_res["value"] is Dictionary:
		for d in (deck_list_res["value"] as Dictionary).get("decks", []):
			if d is Dictionary and str(d.get("deckId", "")) == saved_deck_id:
				found_saved = true
				break
	_assert(found_saved, "Saved deck appears in tcg_deck_list")

	# Verify live tcg_deck_delete on a secondary temporary deck cleanly
	var temp_json := JSON.stringify({
		"packId": primary_pid,
		"formatId": solo_format_id,
		"name": "Live E2E Delete Me",
		"sections": preset0_deck.get("sections", {}),
	})
	_assert(shell.deck_lab_scene.import_deck_json(temp_json), "Imported temporary deck for live deletion check")
	shell.deck_lab_scene.save_current_deck()
	var temp_saved := await _wait_until(func() -> bool:
		return shell.deck_lab_scene._deck_id != "" and shell.deck_lab_scene._deck_id != saved_deck_id
	, 8.0)
	var temp_deck_id := shell.deck_lab_scene._deck_id
	_assert(temp_saved, "Saved temporary deck (%s) prior to tcg_deck_delete" % temp_deck_id)
	shell.deck_lab_scene.delete_current_deck()
	var deleted_ok := await _wait_until(func() -> bool:
		return shell.deck_lab_scene._deck_id == ""
	, 8.0)
	_assert(deleted_ok, "DeckLabScene deleted temporary deck via tcg_deck_delete")

	# 4. Live 1v1 Bot Match + PromptOverlay + _action_bar + End Turn + Bot Turn + Concede + Replay Saved
	shell._switch_page("tabletop")
	var tabletop := shell.tabletop_scene
	var replay_saved_ok := false
	for pid in packs_by_id.keys():
		var cpack: Dictionary = packs_by_id[pid]
		var fmts: Array = cpack.get("manifest", {}).get("formats", [])
		var presets: Array = cpack.get("manifest", {}).get("presets", [])
		var solo_fid := ""
		for f in fmts:
			if f is Dictionary and int(f.get("seatCount", 0)) == 2 and str(f.get("roomKind", "")) == "single_table":
				solo_fid = str(f.get("formatId", ""))
				break
		if solo_fid == "" or presets.is_empty():
			continue
		var bot_req := {
			"packId": pid,
			"formatId": solo_fid,
			"roomMode": "bot",
		}
		if pid == primary_pid:
			bot_req["deckId"] = saved_deck_id
		else:
			bot_req["presetId"] = str((presets[0] as Dictionary).get("id", ""))
		var bot_room_res := await _rpc_await(session, "tcg_room_create", bot_req)
		_assert(bool(bot_room_res["ok"]) and bot_room_res["value"] is Dictionary, "Created live 1v1 Bot room for '%s'" % pid)
		if not bool(bot_room_res["ok"]) or not (bot_room_res["value"] is Dictionary):
			continue
		var bot_match_id := str((bot_room_res["value"] as Dictionary).get("matchId", ""))
		_assert(bot_match_id != "", "Bot room '%s' launched matchId=%s" % [pid, bot_match_id])

		tabletop.reset_for_match()
		session.join_match(bot_match_id, false, false)
		var got_bot_proj := await _wait_until(func() -> bool:
			return not tabletop._last_projection.is_empty() and str(tabletop._last_projection.get("matchId", "")) == bot_match_id
		, 10.0)
		_assert(got_bot_proj, "TabletopScene received live 1v1 Bot projection for '%s'" % pid)

		var got_human_ready := await _wait_until(func() -> bool:
			var proj := tabletop._last_projection
			if proj.is_empty():
				return false
			if proj.get("gameOver") is Dictionary:
				return true
			var legal: Variant = proj.get("legalActions")
			if legal is Dictionary:
				if legal.get("prompt") is Dictionary:
					return true
				var acts: Variant = legal.get("actions")
				if acts is Array and not (acts as Array).is_empty():
					return true
			return false
		, 12.0)
		_assert(got_human_ready, "Human received prompt/actions or terminal state in 1v1 Bot match for '%s'" % pid)

		# Test Bug 2 guard on live prompt if present, then resolve setup prompts
		if tabletop._prompt_overlay.visible:
			_assert(tabletop._surface._prompt_active == true, "Surface tracks _prompt_active=true when live prompt is visible ('%s')" % pid)
			var before_rev := int(tabletop._last_projection.get("revision", 0))
			tabletop._surface._on_hand_card_clicked({"ref": {"entityId": "nonexistent-hand"}, "cardId": ""}, {})
			await process_frame
			_assert(int(tabletop._last_projection.get("revision", 0)) == before_rev, "Hand click during live prompt does not dispatch intent ('%s')" % pid)
			await _resolve_active_prompts(shell, 8)

		# Advance turn so Practice Bot acts (unless already terminal)
		if not (tabletop._last_projection.get("gameOver") is Dictionary):
			var pre_turn_rev := int(tabletop._last_projection.get("revision", 0))
			var pre_turn_num := int(tabletop._last_projection.get("turnNumber", 1))
			tabletop._on_end_phase()
			var end_acted := await _wait_until(func() -> bool:
				return int(tabletop._last_projection.get("revision", 0)) > pre_turn_rev or int(tabletop._last_projection.get("turnNumber", 1)) > pre_turn_num
			, 8.0)
			if not end_acted:
				tabletop._submit_intent({"kind": "end_turn"})
				end_acted = await _wait_until(func() -> bool:
					return int(tabletop._last_projection.get("revision", 0)) > pre_turn_rev or int(tabletop._last_projection.get("turnNumber", 1)) > pre_turn_num
				, 8.0)
			_assert(end_acted, "End turn / Bot response advanced match state for '%s' (turn=%d, rev=%d)" % [pid, int(tabletop._last_projection.get("turnNumber", 1)), int(tabletop._last_projection.get("revision", 0))])

		if not replay_saved_ok:
			var bot_room_code := str((bot_room_res["value"] as Dictionary).get("roomCode", ""))
			if bot_room_code != "":
				session.active_room_code = bot_room_code
			var pre_replay_count := replay_events.size()
			tabletop._on_concede()
			var got_replay := await _wait_until(func() -> bool:
				return replay_events.size() > pre_replay_count
			, 8.0)
			_assert(got_replay, "Concede persisted live match replay for '%s'" % pid)
			replay_saved_ok = got_replay
			if bot_room_code != "" and tabletop._inspector._rematch_btn.visible and not tabletop._inspector._rematch_btn.disabled:
				tabletop._inspector._rematch_btn.pressed.emit()
				var rematched := await _wait_until(func() -> bool:
					return session.active_match_id != "" and session.active_match_id != bot_match_id
				, 10.0)
				_assert(rematched, "InspectorPanel Rematch launched new live match (%s -> %s)" % [bot_match_id, session.active_match_id])
		session.leave_match()

	# Verify candidateMeta label formatting & _action_bar multi-action/targeted flow on TabletopScene using real discovered catalog card
	var first_card_id := str((primary_pack.get("catalog", {}).get("cards", {}) as Dictionary).keys()[0])
	var first_card_name := shell.i18n.resolve_text(shell.assets.get_card_meta(primary_pid, first_card_id).get("name", first_card_id))
	var test_overlay := PromptOverlay.new()
	root.add_child(test_overlay)
	test_overlay.show_prompt({
		"promptId": "live-meta-check",
		"kind": "select_entities",
		"label": {"en": "Select live card"},
		"min": 0,
		"max": 1,
		"ordered": true,
		"candidateRefs": [{"entityId": "cand-live-1"}],
		"candidateMeta": {
			"cand-live-1": {
				"cardId": first_card_id,
				"zoneId": "deck",
				"ownerSeat": 0,
				"orientation": "active",
				"stats": {"ap": 3, "hp": 4},
			},
		},
	}, shell.i18n, [], {"packId": primary_pid, "zones": []}, shell.assets)
	var meta_cb_text := ""
	for child in test_overlay._options_box.get_children():
		if child is CheckBox:
			meta_cb_text = (child as CheckBox).text
			break
	_assert(meta_cb_text.find(first_card_name) >= 0 and meta_cb_text.begins_with("#1"), "PromptOverlay resolves live pack card name + #1 ordered prefix (got '%s')" % meta_cb_text)
	test_overlay.queue_free()

	# Exercise live TabletopScene CardTableSurface _action_bar multi-action & targeted flow
	var bar_intents: Array = []
	var bar_cb := func(intent: Dictionary) -> void: bar_intents.append(intent)
	tabletop._surface.action_triggered.connect(bar_cb)
	tabletop._surface.render_projection({
		"packId": primary_pid,
		"turnNumber": 1,
		"phase": "main",
		"revision": 99,
		"viewer": {"kind": "seat", "seatIndex": 0},
		"topology": {"layoutMode": "1v1", "seatCount": 2},
		"turn": {"turnDirection": "clockwise", "activeSeats": [0]},
		"seats": [{"seatIndex": 0, "teamId": "seat-0"}, {"seatIndex": 1, "teamId": "seat-1"}],
		"teams": [{"teamId": "seat-0", "seats": [0]}, {"teamId": "seat-1", "seats": [1]}],
		"zones": [
			{"zoneId": "battle", "teamId": "seat-0", "count": 1, "entities": [{"ref": {"entityId": "live-u1"}, "cardId": first_card_id, "ownerSeat": 0, "orientation": "active", "stats": {"ap": 3, "hp": 3}, "counters": {}, "attachments": []}]},
			{"zoneId": "battle", "teamId": "seat-1", "count": 0, "entities": []},
			{"zoneId": "hand", "ownerSeat": 0, "count": 1, "entities": [{"ref": {"entityId": "live-h1"}, "cardId": first_card_id, "hidden": false}]},
		],
		"legalActions": {
			"actions": [
				{"intentKind": "cast_command", "sourceRef": {"entityId": "live-h1"}, "label": {"en": "Cast"}},
				{"intentKind": "pair_pilot", "sourceRef": {"entityId": "live-h1"}, "validTargetRefs": [{"entityId": "live-u1"}], "label": {"en": "Pair"}},
			],
		},
	}, shell.i18n, shell.assets, shell.cosmetics, [], {}, false)
	tabletop._surface._on_hand_card_clicked({"ref": {"entityId": "live-h1"}, "cardId": first_card_id}, {})
	_assert(tabletop._surface._action_bar.visible and tabletop._surface._action_bar.get_child_count() >= 2, "Live TabletopScene _action_bar renders multi-action choice buttons")
	var pair_btn := tabletop._surface._action_bar.get_child(1) as Button
	pair_btn.pressed.emit()
	_assert(not tabletop._surface._pending_targeted_action.is_empty(), "Live TabletopScene _action_bar enters targeted selection")
	tabletop._surface._on_board_card_clicked({"ref": {"entityId": "live-u1"}, "cardId": first_card_id}, {})
	_assert(bar_intents.size() == 1 and str(bar_intents[0].get("targetRef", {}).get("entityId", "")) == "live-u1", "Live TabletopScene target click completes targeted action")
	tabletop._surface.action_triggered.disconnect(bar_cb)

	# Clean up saved deck via tcg_deck_delete
	var del_res := await _rpc_await(session, "tcg_deck_delete", {"packId": primary_pid, "deckId": saved_deck_id})
	_assert(bool(del_res["ok"]), "tcg_deck_delete cleaned up test deck")

	# 5. Live 2v2 Team Battle Hotseat (P1..P4 switcher + Teammate Hand Strip) & 3P FFA CCW across all mounted packs
	var tested_ffa := false
	for pid in packs_by_id.keys():
		var cpack: Dictionary = packs_by_id[pid]
		var fmts: Array = cpack.get("manifest", {}).get("formats", [])
		for fmt in fmts:
			if not (fmt is Dictionary):
				continue
			var fid := str(fmt.get("formatId", ""))
			var sched := str(fmt.get("turnSchedule", ""))
			var seats_n := int(fmt.get("seatCount", 2))
			var min_seats_n := int(fmt.get("minSeats", seats_n))
			var room_kind := str(fmt.get("roomKind", "single_table"))

			if room_kind == "single_table" and (sched == "simultaneous_team" or str(fmt.get("layoutMode", "")) == "team_2v2" or (seats_n == 4 and fmt.has("teams"))):
				var hs2v2 := await _rpc_await(session, "tcg_room_create", {
					"packId": pid,
					"formatId": fid,
					"roomMode": "hotseat",
				})
				_assert(bool(hs2v2["ok"]), "Created 2v2 Hotseat room for '%s' (%s)" % [pid, fid])
				if bool(hs2v2["ok"]) and hs2v2["value"] is Dictionary:
					var mid2 := str((hs2v2["value"] as Dictionary).get("matchId", ""))
					tabletop.reset_for_match()
					session.join_match(mid2, false, true)
					var ok2 := await _wait_until(func() -> bool:
						return not tabletop._last_projection.is_empty() and str(tabletop._last_projection.get("matchId", "")) == mid2
					, 10.0)
					_assert(ok2, "Joined 2v2 Hotseat match '%s' (%s)" % [mid2, pid])
					if ok2:
						_assert(tabletop._inspector._hotseat_box.visible and tabletop._inspector._hotseat_box.get_child_count() == 4, "2v2 Hotseat shows P1..P4 seat switcher buttons (%s)" % pid)
						for seat_i in range(4):
							var s_btn := tabletop._inspector._hotseat_box.get_child(seat_i) as Button
							s_btn.pressed.emit()
							await _wait_until(func() -> bool:
								return int(tabletop._last_projection.get("viewer", {}).get("seatIndex", -1)) == seat_i
							, 6.0)
							if tabletop._prompt_overlay.visible:
								await _resolve_active_prompts(shell, 4)
						# Switch to P2 via hotseat button
						var p2_btn := tabletop._inspector._hotseat_box.get_child(1) as Button
						p2_btn.pressed.emit()
						var switched_p2 := await _wait_until(func() -> bool:
							return int(tabletop._last_projection.get("viewer", {}).get("seatIndex", -1)) == 1
						, 6.0)
						_assert(switched_p2, "Hotseat P2 switcher updated viewer.seatIndex to 1 (%s)" % pid)
						# Switch to P4 via hotseat button
						var p4_btn := tabletop._inspector._hotseat_box.get_child(3) as Button
						p4_btn.pressed.emit()
						var switched_p4 := await _wait_until(func() -> bool:
							return int(tabletop._last_projection.get("viewer", {}).get("seatIndex", -1)) == 3
						, 6.0)
						_assert(switched_p4, "Hotseat P4 switcher updated viewer.seatIndex to 3 (%s)" % pid)
						_assert(tabletop._inspector._end_btn.tooltip_text != "", "2v2 Hotseat inspector controls expose non-empty tooltips (%s)" % pid)
						tabletop.size = Vector2(780, 620)
						tabletop._sync_responsive_layout()
						_assert(tabletop._main_split.vertical and tabletop._inspector_toggle_btn.visible,
							"2v2 Hotseat switches cleanly to vertical <= 800px compact drawer layout (%s)" % pid)
						tabletop.size = Vector2(1280, 760)
						tabletop._sync_responsive_layout()
						# Check teammate hand strip when teammate hand has visible cards
						var has_visible_mate := false
						var v_seat := int(tabletop._last_projection.get("viewer", {}).get("seatIndex", 0))
						for z in tabletop._last_projection.get("zones", []):
							if z is Dictionary and str(z.get("zoneId", "")) == "hand" and int(z.get("ownerSeat", -1)) != v_seat:
								var ents: Array = z.get("entities", [])
								if ents.size() > 0 and not bool(ents[0].get("hidden", true)):
									has_visible_mate = true
									break
						if has_visible_mate:
							_assert(tabletop._surface._teammate_hand_panel.visible == true, "2v2 Teammate Hand Strip visible for live teammate hand (%s)" % pid)
					session.leave_match()

			if not tested_ffa and room_kind == "single_table" and seats_n >= 3 and (not fmt.has("teams") or (fmt.get("teams") is Array and (fmt.get("teams") as Array).is_empty())):
				tested_ffa = true
				var ffa_seats := 4 if seats_n >= 4 else (3 if min_seats_n <= 3 else seats_n)
				var hs_ffa := await _rpc_await(session, "tcg_room_create", {
					"packId": pid,
					"formatId": fid,
					"roomMode": "hotseat",
					"seatCount": ffa_seats,
					"allowSpectators": true,
				})
				_assert(bool(hs_ffa["ok"]), "Created %dP FFA Hotseat room for '%s' (%s)" % [ffa_seats, pid, fid])
				if bool(hs_ffa["ok"]) and hs_ffa["value"] is Dictionary:
					var mid_ffa := str((hs_ffa["value"] as Dictionary).get("matchId", ""))
					tabletop.reset_for_match()
					session.join_match(mid_ffa, false, true)
					var ok_ffa := await _wait_until(func() -> bool:
						return not tabletop._last_projection.is_empty() and str(tabletop._last_projection.get("matchId", "")) == mid_ffa
					, 10.0)
					_assert(ok_ffa, "Joined %dP FFA Hotseat match '%s'" % [ffa_seats, mid_ffa])
					if ok_ffa:
						_assert(tabletop._surface._opponents_box.get_child_count() == ffa_seats - 1, "%dP FFA renders %d opponent panels" % [ffa_seats, ffa_seats - 1])
						# If a direction prompt exists, pick CCW option to verify CCW badge live
						if tabletop._prompt_overlay.visible and str(tabletop._prompt_overlay._prompt.get("kind", "")) == "choose_option":
							for child in tabletop._prompt_overlay._options_box.get_children():
								if child is Button and ((child as Button).text.to_lower().find("counter") >= 0 or (child as Button).text.to_lower().find("ccw") >= 0):
									var prev_rev := int(tabletop._last_projection.get("revision", 0))
									(child as Button).pressed.emit()
									await _wait_until(func() -> bool: return int(tabletop._last_projection.get("revision", 0)) > prev_rev, 6.0)
									break
						var badge_txt := tabletop._surface._direction_badge.text
						_assert(badge_txt.find("CW") >= 0 or badge_txt.find("CCW") >= 0, "FFA Ring direction badge active ('%s')" % badge_txt)

						# Separate live spectator session + perspective rotation opacity verification
						var spec_sess := TcgSession.new()
						spec_sess.profile_path = "user://live-spec-%d.cfg" % Time.get_ticks_usec()
						root.add_child(spec_sess)
						spec_sess.authenticate_device(http_url, server_key, "e2e-spec-%d" % Time.get_ticks_usec())
						var spec_authed := await _wait_until(func() -> bool: return spec_sess.auth_token != "" and spec_sess._ws_connected, 10.0)
						if spec_authed:
							spec_sess.join_match(mid_ffa, true, false)
							var got_spec_proj := await _wait_until(func() -> bool:
								return not spec_sess.last_projection.is_empty() and str(spec_sess.last_projection.get("matchId", "")) == mid_ffa
							, 10.0)
							_assert(got_spec_proj, "Separate spectator session received live projection for '%s'" % mid_ffa)
							if got_spec_proj:
								var sv := TcgUtils.as_dict(spec_sess.last_projection.get("viewer"))
								var s_legal := TcgUtils.as_dict(spec_sess.last_projection.get("legalActions"))
								_assert(TcgUtils.as_string(sv.get("kind")) == "spectator" and TcgUtils.as_array(s_legal.get("actions")).is_empty() and TcgUtils.as_dict(s_legal.get("prompt")).is_empty(),
									"Live spectator projection exposes zero legal actions or prompts")
								var spec_surf := CardTableSurface.new()
								root.add_child(spec_surf)
								spec_surf.render_projection(spec_sess.last_projection, shell.i18n, shell.assets, shell.cosmetics, [], {})
								_assert(not spec_surf._hand_panel.visible, "Spectator CardTableSurface hides hand panel")
								spec_surf.set_spectator_focus_seat(ffa_seats - 1)
								_assert(not spec_surf._hand_panel.visible and spec_surf._opponents_box.get_child_count() == ffa_seats - 1,
									"Spectator seat rotation preserves hidden hands and opponent ring count")
								tabletop.apply_projection(spec_sess.last_projection)
								tabletop._on_spectator_seat_selected(0)
								_assert(tabletop.cycle_spectator_seat(1) and tabletop._surface.spectator_focus_seat == 1 and "Viewing Seat P2" in tabletop._inspector._log_box.get_parsed_text(),
									"Live FFA TabletopScene spectator cycling rotates seat 0 -> 1 with Viewing Seat feedback")
								tabletop.reset_for_match()
								root.remove_child(spec_surf)
								spec_surf.queue_free()
							spec_sess.leave_match()
						root.remove_child(spec_sess)
						spec_sess.queue_free()
						if FileAccess.file_exists(spec_sess.profile_path):
							DirAccess.remove_absolute(ProjectSettings.globalize_path(spec_sess.profile_path))
					session.leave_match()

	# 6. Live 3on3 Team Series RPCs (tcg_series_create + tcg_series_status)
	var series_fmt_id := solo_format_id
	for f in primary_formats:
		if f is Dictionary and str(f.get("roomKind", "")) == "team_series":
			series_fmt_id = str(f.get("formatId", ""))
			break
	var series_res := await _rpc_await(session, "tcg_series_create", {
		"packId": primary_pid,
		"formatId": series_fmt_id,
		"boardCount": 3,
		"presetId": preset0_id,
	})
	_assert(bool(series_res["ok"]) and series_res["value"] is Dictionary, "tcg_series_create succeeded")
	if bool(series_res["ok"]) and series_res["value"] is Dictionary:
		var s_val: Dictionary = series_res["value"]
		var s_code := str(s_val.get("seriesCode", ""))
		_assert(s_code != "" and (s_val.get("boards", []) as Array).size() == 3, "3on3 Team Series created with 3 boards (%s)" % s_code)
		var status_res := await _rpc_await(session, "tcg_series_status", {"seriesCode": s_code})
		_assert(bool(status_res["ok"]) and str((status_res["value"] as Dictionary).get("seriesCode", "")) == s_code, "tcg_series_status returned live series state")
		var bad_rec := await _rpc_await(session, "tcg_series_recover", {"seriesCode": "ZZZZZZ"})
		_assert(not bool(bad_rec["ok"]), "tcg_series_recover rejects unknown seriesCode")
		var ok_rec := await _rpc_await(session, "tcg_series_recover", {"seriesCode": s_code})
		_assert(bool(ok_rec["ok"]) and str((ok_rec["value"] as Dictionary).get("seriesCode", "")) == s_code, "tcg_series_recover returns live series state for member")

	# 7. Live ReplayPlayerScene frame playback + outcome filter + batch delete
	shell._switch_page("replays")
	var rp := shell.replay_scene
	rp.bookmarks_path = _tmp_bookmarks_path
	rp._replays.clear()
	rp._frames.clear()
	rp.refresh_replays()
	var got_replays := await _wait_until(func() -> bool: return rp._replays.size() > 0, 8.0)
	_assert(got_replays, "ReplayPlayerScene fetched live replay list (%d replays)" % rp._replays.size())
	if got_replays:
		var target_del_id := ""
		var pick_idx := 0
		for ri in range(rp._filtered_replays.size()):
			var entry := TcgUtils.as_dict(rp._filtered_replays[ri])
			if TcgUtils.as_int(entry.get("actionCount", 0)) >= 2:
				pick_idx = ri
				target_del_id = str(entry.get("replayId", ""))
				break
		rp._on_replay_selected(pick_idx)
		var got_frames := await _wait_until(func() -> bool: return rp._frames.size() >= 2, 8.0)
		_assert(got_frames, "ReplayPlayerScene loaded %d live replay frames" % rp._frames.size())
		if got_frames:
			_assert(rp._current_index == 0, "ReplayPlayerScene starts at frame 0")
			rp.step_forward()
			_assert(rp._current_index == 1, "ReplayPlayerScene steps forward to frame 1")
			rp.step_back()
			_assert(rp._current_index == 0, "ReplayPlayerScene steps back to frame 0")
			rp.toggle_bookmark_step()
			_assert(rp._bookmark_steps.size() >= 1, "ReplayPlayerScene isolated live bookmark toggle persisted")
			if rp._viewer_opt.item_count > 1:
				var pre_rc := rp._render_count
				rp._viewer_opt.select(1)
				rp._viewer_opt.item_selected.emit(1)
				var got_p1_view := await _wait_until(func() -> bool: return rp._render_count > pre_rc and not rp._frames.is_empty(), 8.0)
				_assert(got_p1_view and rp._surface._hand_panel.visible, "ReplayPlayerScene Seat P1 switch reveals P1 hand panel")
				var pre_rc2 := rp._render_count
				rp._viewer_opt.select(0)
				rp._viewer_opt.item_selected.emit(0)
				var got_spec_view := await _wait_until(func() -> bool: return rp._render_count > pre_rc2 and not rp._frames.is_empty(), 8.0)
				_assert(got_spec_view and not rp._surface._hand_panel.visible, "ReplayPlayerScene Spectator switch hides hand panel")
		var out_loss_res := await _rpc_await(session, "tcg_replay_list", {"outcome": "loss"})
		_assert(bool(out_loss_res["ok"]) and (out_loss_res["value"] as Dictionary).get("replays") is Array,
			"tcg_replay_list supports live outcome filter ('loss')")
		if target_del_id != "":
			var delta_res := await _rpc_await(session, "tcg_replay_frames", {
				"replayId": target_del_id, "viewerKind": "spectator", "viewerSeat": -1,
				"startStep": 0, "maxFrames": 50, "deltaEncode": true, "compactTopology": true,
			})
			var full_res := await _rpc_await(session, "tcg_replay_frames", {
				"replayId": target_del_id, "viewerKind": "spectator", "viewerSeat": -1,
				"startStep": 0, "maxFrames": 50, "deltaEncode": false, "compactTopology": true,
			})
			if bool(delta_res["ok"]) and bool(full_res["ok"]):
				var d_expanded: Array = TcgUtils.expand_replay_chunk(TcgUtils.as_dict(delta_res["value"]))
				var f_expanded: Array = TcgUtils.expand_replay_chunk(TcgUtils.as_dict(full_res["value"]))
				_assert(d_expanded.size() == f_expanded.size() and d_expanded.size() >= 2,
					"tcg_replay_frames({ deltaEncode: true }) expands 1:1 with full frames (%d)" % d_expanded.size())
			var cont_steps: Array[int] = []
			var cont_cursor := 0
			var guard := 0
			while guard < 10:
				guard += 1
				var page_res := await _rpc_await(session, "tcg_replay_frames", {
					"replayId": target_del_id, "viewerKind": "spectator", "viewerSeat": -1,
					"startStep": cont_cursor, "maxFrames": 50, "maxResponseBytes": 2048, "deltaEncode": true,
				})
				_assert(bool(page_res["ok"]), "maxResponseBytes: 2048 chunk page %d succeeded" % guard)
				if not bool(page_res["ok"]):
					break
				var pv := TcgUtils.as_dict(page_res["value"])
				for pf in TcgUtils.expand_replay_chunk(pv):
					cont_steps.append(TcgUtils.as_int((pf as Dictionary).get("stepIndex"), -1))
				if not TcgUtils.as_bool(pv.get("truncated"), false):
					break
				var n_next := TcgUtils.as_int(pv.get("nextStartStep"), -1)
				if n_next <= cont_cursor:
					break
				cont_cursor = n_next
			var contiguous := not cont_steps.is_empty()
			for si in range(cont_steps.size()):
				if cont_steps[si] != si:
					contiguous = false
			_assert(contiguous, "maxResponseBytes: 2048 continuation delivers gapless contiguous stepIndex sequence")
			var bad_bytes_res := await _rpc_await(session, "tcg_replay_frames", {
				"replayId": target_del_id, "maxResponseBytes": 64,
			})
			_assert(not bool(bad_bytes_res["ok"]), "tcg_replay_frames rejects maxResponseBytes: 64 cleanly")
			# UI-driven outcome filter + SELECT_MULTI batch delete
			var loss_opt_idx := -1
			for oi in range(rp._outcome_filter_opt.item_count):
				if str(rp._outcome_filter_opt.get_item_metadata(oi)) == "loss":
					loss_opt_idx = oi
					break
			if loss_opt_idx >= 0:
				rp._outcome_filter_opt.select(loss_opt_idx)
				rp._outcome_filter_opt.item_selected.emit(loss_opt_idx)
				rp._outcome_filter_opt.select(0)
				rp._outcome_filter_opt.item_selected.emit(0)
			rp._replay_list.deselect_all()
			for li in range(rp._filtered_replays.size()):
				if str(TcgUtils.as_dict(rp._filtered_replays[li]).get("replayId")) == target_del_id:
					rp._replay_list.select(li, false)
					rp._prompt_delete_replay()
					_assert(rp._pending_delete_ids.has(target_del_id), "ReplayPlayerScene SELECT_MULTI stages batch delete ID")
					rp._on_delete_replay_confirmed()
					var gone := await _wait_until(func() -> bool:
						for r_item in rp._replays:
							if str(TcgUtils.as_dict(r_item).get("replayId")) == target_del_id:
								return false
						return true
					, 8.0)
					_assert(gone, "UI-driven batch delete removed live replay '%s'" % target_del_id)
					break

	# 8. Live EN -> JA -> ZH Locale Switching, CosmeticsScene Controls, 1.3x/High-Contrast/Reset & Reconnect Exhaustion Banner
	shell._switch_page("cosmetics")
	var cs := shell.cosmetics_scene
	cs._asset_root_edit.text = "user://unapplied-live"
	cs._volume_slider.value = 35.0
	cs._ui_scale_opt.select(3)
	cs._ui_scale_opt.item_selected.emit(3)
	cs._high_contrast_check.button_pressed = true
	await process_frame
	_assert(is_equal_approx(TcgThemeFactory.ui_scale, 1.3) and TcgThemeFactory.high_contrast
		and shell._title_lbl.get_theme_font_size("font_size") == TcgThemeFactory.scaled_font(14),
		"AppShell & CosmeticsScene live controls enabled 1.3x top-bar scaling and high_contrast")
	cs._reset_btn.pressed.emit()
	await process_frame
	_assert(cs._asset_root_edit.text == "user://asset-packs"
		and is_equal_approx(TcgThemeFactory.ui_scale, 1.0)
		and not TcgThemeFactory.high_contrast
		and shell.cosmetics.sfx_volume_pct == 100,
		"CosmeticsScene Reset Defaults restored default theme, volume, and un-applied asset path")
	tabletop._socket_banner_state = "exhausted"
	tabletop._update_waiting_banner()
	_assert(tabletop._wait_banner.visible and tabletop._wait_label.text.begins_with("⚠"),
		"TabletopScene displays localized reconnect exhaustion banner")
	tabletop.reset_for_match()
	shell.set_language("ja")
	_assert(shell.i18n.current_locale == "ja" and (shell._nav_buttons["deck_lab"] as Button).text == "デッキラボ", "AppShell live-switched to JA")
	shell.set_language("zh")
	_assert(shell.i18n.current_locale == "zh" and (shell._nav_buttons["deck_lab"] as Button).text == "组牌实验室", "AppShell live-switched to ZH")
	shell.set_language("en")
	_assert(shell.i18n.current_locale == "en" and (shell._nav_buttons["deck_lab"] as Button).text == "Deck Lab", "AppShell live-switched back to EN")

	_finish(shell)

func _finish(shell: AppShell) -> void:
	if shell != null:
		shell.queue_free()
	for tmp_path in [_tmp_settings_path, _tmp_profile_path, _tmp_bookmarks_path]:
		if tmp_path != "" and FileAccess.file_exists(tmp_path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(tmp_path))
	print("Live E2E Passed assertions: %d, Failed: %d" % [_passed, _failures.size()])
	if _failures.size() > 0:
		for f in _failures:
			printerr("  - ", f)
		quit(1)
	else:
		print("=== ALL LIVE GODOT E2E TESTS PASSED ===")
		quit(0)
