extends SceneTree

## Automated Godot 4.3 headless verification suite for Multi-TCG Tabletop.
## Runs in CI and locally via `npm run test:godot`.

const SETTINGS := "user://test_tabletop_settings.cfg"
const PROFILE := "user://test_profile.cfg"

class TestSession extends TcgSession:
	var requests := []
	var sent := []
	var ws_sent := []

	func call_rpc(rpc_id: String, payload: Dictionary, callback: Callable) -> void:
		requests.append({"id": rpc_id, "payload": payload.duplicate(true), "callback": callback})

	func _send_match_data(opcode: int, payload: Dictionary) -> bool:
		sent.append({"opcode": opcode, "payload": payload})
		return true

	func _send_ws(msg: Dictionary) -> bool:
		ws_sent.append(msg.duplicate(true))
		return true

	func reply(index: int, data: Variant) -> void:
		requests[index].callback.call(data)

func _session() -> TestSession:
	var service := TestSession.new()
	service.profile_path = PROFILE
	root.add_child(service)
	return service

var _failures: PackedStringArray = []
var _passed: int = 0
var _ran: bool = false

func _assert(cond: bool, msg: String) -> void:
	if cond:
		_passed += 1
	else:
		_failures.append(msg)
		printerr("[FAIL] ", msg)

func _process(_delta: float) -> bool:
	if _ran:
		return false
	_ran = true
	print("=== Multi-TCG Godot 4.3 Headless Test Suite ===")
	_test_utils()
	_test_session()
	_test_session_renewal()
	_test_art_paths()
	_test_i18n()
	_test_cosmetics()
	var assets := _test_pack_asset_loader()
	_test_card_view(assets)
	_test_table_surface_topologies(assets)
	_test_prompt_overlay(assets)
	_test_table_surface_interactions(assets)
	_test_inspector_multi_target(assets)
	_test_table_prompts(assets)
	_test_lobby(assets)
	_test_deck_lab(assets)
	_test_replay_player(assets)
	_test_chunked_replay(assets)
	_test_tabletop_waiting_status(assets)
	_test_app_shell_boot()
	_test_presentations(assets)
	return false

func _test_presentations(assets: PackAssetLoader) -> void:
	await _test_field_rows(assets)
	_test_team_fields(assets)
	await _test_pr12_fixes(assets)
	await _test_multi_resolution_layouts(assets)
	await _test_large_deck_lab_catalog()
	await _test_wave2_hardening(assets)
	await _test_wave3_ux_and_stress(assets)
	await _test_wave4_a11y_and_sync(assets)
	_test_wave5_i18n_and_hotseat(assets)
	await _test_wave6_i18n_and_session(assets)
	await _test_wave7_ux_focus_and_lifecycle(assets)
	await _test_wave8_a11y_topology_and_motion(assets)
	await _test_wave9_remote_ux_and_a11y(assets)
	await _test_wave10_polish_and_resilience(assets)
	await _test_wave11_ops_replay_and_a11y(assets)
	await _test_wave12_series_batch_and_polish(assets)
	await _test_wave13_a11y_scale_and_resilience(assets)
	await _test_wave14_delta_offline_and_export(assets)
	await _test_wave15_cosmetics_card_prompt_and_shell(assets)
	var art_root := "user://art-test-%d-%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	await _test_local_art(art_root)

	var folder := ProjectSettings.globalize_path(art_root.path_join("sample"))
	for filename in ["face.png", "text.jpg", "absent.jpg"]:
		DirAccess.remove_absolute(folder.path_join(filename))
	DirAccess.remove_absolute(folder)
	DirAccess.remove_absolute(ProjectSettings.globalize_path(art_root))
	for path in [SETTINGS, PROFILE]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

	print("Passed assertions: %d, Failed: %d" % [_passed, _failures.size()])
	if _failures.size() > 0:
		for f in _failures:
			printerr("  - ", f)
		quit(1)
	else:
		print("=== ALL GODOT CLIENT TESTS PASSED ===")
		quit(0)

func _test_i18n() -> void:
	var expected_locales: Array = ["en", "ja", "zh"]
	expected_locales.sort()
	for key in TcgI18n.UI_STRINGS:
		var entry: Dictionary = TcgI18n.UI_STRINGS[key]
		var entry_locales := entry.keys()
		entry_locales.sort()
		_assert(entry_locales == expected_locales, "Exact en/ja/zh key parity for %s" % key)
		for locale in expected_locales:
			_assert(TcgUtils.as_nonempty_string(entry.get(locale)).strip_edges() != "", "%s translation for %s" % [locale, key])
	for scene_key in [
		"app.title", "nav.lobby", "nav.tabletop", "nav.deck_lab", "nav.replays", "nav.cosmetics",
		"lobby.connect", "lobby.create_room", "lobby.join_room", "lobby.leave_room", "lobby.join_series",
		"lobby.hotseat", "lobby.practice_bot", "lobby.spectate", "lobby.team_series",
		"table.end_phase", "table.pass", "table.concede", "table.cancel", "table.rematch",
		"table.auto_pay", "table.square_cards", "table.teammate_hand", "table.target_team",
		"table.attack_shield_base", "table.inspector", "table.waiting_opponent", "table.pass_device",
		"cosmetics.title", "cosmetics.playmat", "cosmetics.sleeve", "cosmetics.mute_sfx", "cosmetics.art_dir", "cosmetics.reload_art",
		"art.local", "art.enlarge", "art.text",
		"art.unavailable", "replay.play", "replay.pause", "replay.step_back", "replay.step_fwd",
		"deck.save", "deck.delete", "deck.export", "deck.import", "deck.test_bot",
		"lobby.series_reason_waiting_forfeit", "lobby.series_reason_clock_timeout", "lobby.retry_packs",
		"deck.save_failed", "deck.delete_failed",
		"table.banner_rejected", "table.banner_rpc_error", "table.banner_offline", "table.viewing_seat_fmt",
		"replay.bookmark_add", "replay.bookmark_remove", "replay.bookmark_prev", "replay.bookmark_next",
		"replay.tooltip_scrubber_step_fmt", "replay.export_json", "replay.import_json", "replay.json_title",
		"cosmetics.tooltip_playmat", "cosmetics.tooltip_sleeve", "cosmetics.tooltip_square", "cosmetics.tooltip_autopay",
		"cosmetics.tooltip_mute", "cosmetics.tooltip_ui_scale", "cosmetics.tooltip_high_contrast",
		"cosmetics.tooltip_reduced_motion", "cosmetics.tooltip_asset_root", "cosmetics.tooltip_reload_art",
		"cosmetics.tooltip_reset", "prompt.auto_suggested_tag", "prompt.clear_selection",
	]:
		_assert(TcgI18n.UI_STRINGS.has(scene_key), "UI_STRINGS contains referenced key %s" % scene_key)
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	for w13_key in [
		"lobby.tooltip_pack", "lobby.tooltip_format", "lobby.tooltip_room_code",
		"lobby.tooltip_spectate_match", "lobby.tooltip_series_code",
		"lobby.tooltip_series_board_count", "lobby.tooltip_series_team",
		"lobby.tooltip_series_board_idx", "lobby.reconnecting_attempt_fmt",
		"lobby.disconnected_exhausted", "cosmetics.sfx_volume_tooltip",
		"cosmetics.sfx_muted_suffix", "cosmetics.reset_defaults",
		"deck.tooltip_search", "deck.tooltip_color", "deck.tooltip_type",
		"deck.tooltip_section", "deck.tooltip_prev", "deck.tooltip_next",
		"deck.tooltip_format", "deck.tooltip_name", "deck.tooltip_save",
		"deck.tooltip_clear", "deck.tooltip_delete", "deck.tooltip_export",
		"deck.tooltip_import", "deck.tooltip_test_bot", "deck.tooltip_test_hotseat",
		"deck.tooltip_saved_list", "deck.tooltip_copy_json", "deck.tooltip_paste_json",
		"replay.tooltip_search", "replay.tooltip_pack_filter", "replay.tooltip_outcome_filter",
		"replay.tooltip_viewer", "replay.tooltip_delete", "replay.tooltip_step_back",
		"replay.tooltip_play", "replay.tooltip_step_fwd", "replay.tooltip_scrubber",
		"table.tooltip_end_phase", "table.tooltip_pass", "table.tooltip_concede",
		"table.tooltip_rematch", "table.tooltip_square_cards", "table.tooltip_mute_sfx",
		"table.tooltip_hotseat_seat_fmt", "table.tooltip_prompt_submit",
		"table.tooltip_prompt_cancel", "table.state_selected",
		"table.state_actionable", "table.state_attack", "table.active_turn_prefix",
	]:
		_assert(TcgI18n.UI_STRINGS.has(w13_key), "Wave 13 key present in UI_STRINGS: %s" % w13_key)
	var i18n := TcgI18n.new()
	_assert(i18n.current_locale == "en", "Default locale must be English (en)")
	_assert(i18n.tr_key("nav.deck_lab") == "Deck Lab", "EN nav.deck_lab text")
	i18n.set_locale("ja")
	_assert(i18n.tr_key("nav.deck_lab") == "デッキラボ", "JA nav.deck_lab text")
	i18n.set_locale("zh")
	_assert(i18n.tr_key("nav.deck_lab") == "组牌实验室", "ZH nav.deck_lab text")
	_assert(i18n.resolve_text({"en": "Fallback Only"}) == "Fallback Only", "ZH falls back to EN when missing")
	i18n.set_locale("en")

func _test_cosmetics() -> void:
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	cos.set_square_cards(true)
	cos.set_playmat("crimson_foundry")
	cos.set_sleeve("imperial_gold")
	_assert(cos.square_cards_mode == true, "Square cards enabled")
	_assert(cos.get_playmat()["name"] == "Crimson Foundry", "Playmat switched")
	_assert(cos.get_sleeve()["name"] == "Imperial Gold", "Sleeve switched")
	var reloaded := CosmeticsManager.new()
	reloaded.settings_path = SETTINGS
	reloaded.load_settings()
	_assert(reloaded.square_cards_mode == true, "Square cards persisted")
	_assert(reloaded.playmat_id == "crimson_foundry", "Playmat persisted")
	var cfg := ConfigFile.new()
	cfg.set_value("ui", "locale", "bad")
	cfg.set_value("ui", "square_cards_mode", "false")
	cfg.set_value("cosmetics", "playmat_id", "bad")
	cfg.set_value("cosmetics", "sleeve_id", "bad")
	_assert(cfg.save(SETTINGS) == OK, "Write malformed preferences in test settings")
	reloaded.load_settings()
	_assert(reloaded.locale == "en" and not reloaded.square_cards_mode, "Invalid locale and string false fall back")
	_assert(reloaded.playmat_id == "midnight_grid" and reloaded.sleeve_id == "obsidian_hex", "Unknown themes fall back")
	# Reset default
	cos.set_square_cards(false)
	cos.set_playmat("midnight_grid")
	cos.set_sleeve("obsidian_hex")

func _test_pack_asset_loader() -> PackAssetLoader:
	var loader := PackAssetLoader.new()
	var pack_path := ProjectSettings.globalize_path("res://../packs/demo-elements/dist/client-pack.json")
	var pack := loader.load_client_pack_file(pack_path)
	_assert(not pack.is_empty(), "Loaded demo-elements client-pack.json from " + pack_path)
	var cards := loader.list_cards("demo-elements")
	_assert(cards.size() >= 12, "Catalog contains demo-elements cards (got %d)" % cards.size())
	var first_card: Dictionary = cards[0]
	var fetched := loader.get_card_meta("demo-elements", str(first_card["cardId"]))
	_assert(not fetched.is_empty(), "get_card_meta resolves card by ID")
	return loader

func _test_card_view(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var cards := assets.list_cards("demo-elements")
	var cid := str(cards[0]["cardId"])
	var ent := {
		"ref": {"entityId": "ent-1"},
		"cardId": cid,
		"entityKind": "card",
		"ownerSeat": 1,
		"orientation": "rested",
		"stats": {"ap": 4, "hp": 5},
		"counters": {"damage": 2},
		"attachments": [{"cardId": cid}],
	}
	var cv := CardView.new()
	root.add_child(cv)
	cv.setup("demo-elements", ent, i18n, assets, cos, true, false, [], false, false, true)
	_assert(cv.custom_minimum_size == CardView.SIZE_STANDARD, "Standard card size applied")

	cos.square_cards_mode = true
	cv.setup("demo-elements", ent, i18n, assets, cos, true, true, [], false, false, true)
	_assert(cv.custom_minimum_size == CardView.SIZE_SQUARE, "Square-Cards mode shrinks card to SIZE_SQUARE")
	cos.square_cards_mode = false
	var clicks := []
	var hovers := []
	cv.card_clicked.connect(func(e, m): clicks.append([e, m]))
	cv.card_hovered.connect(func(e, _m): hovers.append(e))
	var mouse := InputEventMouseButton.new()
	mouse.button_index = MOUSE_BUTTON_LEFT
	mouse.position = Vector2.ONE
	mouse.pressed = true
	cv._gui_input(mouse)
	_assert(clicks.is_empty(), "Press alone does not click")
	mouse.pressed = false
	cv._gui_input(mouse)
	_assert(clicks.size() == 1, "Release clicks")
	mouse.pressed = true
	cv._gui_input(mouse)
	mouse.position = Vector2(30, 30)
	mouse.pressed = false
	cv._gui_input(mouse)
	_assert(clicks.size() == 1, "Drag distance suppresses click")
	ent.orientation = "face_down"
	cv.setup("demo-elements", ent, i18n, assets, cos)
	cv._on_hover_enter()
	_assert(hovers.is_empty(), "Face-down hover suppressed")
	mouse.pressed = true
	cv._gui_input(mouse)
	mouse.pressed = false
	cv._gui_input(mouse)
	_assert(clicks.size() == 2 and clicks.back()[0].ref == ent.ref and clicks.back()[0].hidden and not clicks.back()[0].has("cardId") and clicks.back()[1].is_empty(), "Blind click only exposes hidden ref")
	cv.queue_free()

func _make_sample_projection(layout_mode: String, pack_id: String, card_id: String) -> Dictionary:
	if layout_mode == "team_2v2":
		return {
			"packId": pack_id,
			"turnNumber": 3,
			"phase": "main",
			"revision": 7,
			"viewer": {"kind": "seat", "seatIndex": 0},
			"topology": {"layoutMode": "team_2v2", "seatCount": 4},
			"turn": {"turnDirection": "clockwise", "activeSeats": [0, 1]},
			"seats": [
				{"seatIndex": 0, "teamId": "team-a", "eliminated": false},
				{"seatIndex": 1, "teamId": "team-a", "eliminated": false},
				{"seatIndex": 2, "teamId": "team-b", "eliminated": false},
				{"seatIndex": 3, "teamId": "team-b", "eliminated": false},
			],
			"teams": [
				{"teamId": "team-a", "seats": [0, 1], "leaderSeat": 1},
				{"teamId": "team-b", "seats": [2, 3], "leaderSeat": 3},
			],
			"zones": [
				{"zoneId": "shields", "teamId": "team-a", "count": 8, "entities": []},
				{"zoneId": "shields", "teamId": "team-b", "count": 7, "entities": []},
				{"zoneId": "base", "teamId": "team-a", "count": 1, "entities": [{"ref": {"entityId": "b-a"}, "cardId": card_id, "stats": {"hp": 3}, "counters": {}}]},
				{"zoneId": "base", "teamId": "team-b", "count": 1, "entities": [{"ref": {"entityId": "b-b"}, "cardId": card_id, "stats": {"hp": 3}, "counters": {"damage": 1}}]},
				{"zoneId": "battle", "teamId": "team-a", "count": 1, "entities": [{"ref": {"entityId": "u-1"}, "cardId": card_id, "ownerSeat": 0, "orientation": "active", "stats": {"ap": 3, "hp": 3}, "counters": {}, "attachments": []}]},
				{"zoneId": "battle", "teamId": "team-b", "count": 0, "entities": []},
				{"zoneId": "hand", "ownerSeat": 0, "count": 1, "entities": [{"ref": {"entityId": "h-0"}, "cardId": card_id, "hidden": false, "ownerSeat": 0}]},
				{"zoneId": "hand", "ownerSeat": 1, "count": 1, "entities": [{"ref": {"entityId": "h-1"}, "cardId": card_id, "hidden": false, "ownerSeat": 1}]},
			],
			"legalActions": {"actions": [{"intentKind": "attack", "sourceRef": {"entityId": "u-1"}, "validTargetTeams": ["team-b"]}]},
		}
	elif layout_mode == "ffa_ring":
		return {
			"packId": pack_id,
			"turnNumber": 4,
			"phase": "main",
			"revision": 12,
			"viewer": {"kind": "seat", "seatIndex": 0},
			"topology": {"layoutMode": "ffa_ring", "seatCount": 3},
			"turn": {"turnDirection": "counterclockwise", "activeSeats": [0]},
			"seats": [
				{"seatIndex": 0, "teamId": "seat-0", "eliminated": false},
				{"seatIndex": 1, "teamId": "seat-1", "eliminated": false},
				{"seatIndex": 2, "teamId": "seat-2", "eliminated": true},
			],
			"teams": [
				{"teamId": "seat-0", "seats": [0], "leaderSeat": 0},
				{"teamId": "seat-1", "seats": [1], "leaderSeat": 1},
				{"teamId": "seat-2", "seats": [2], "leaderSeat": 2},
			],
			"zones": [
				{"zoneId": "shields", "teamId": "seat-0", "count": 4, "entities": []},
				{"zoneId": "shields", "teamId": "seat-1", "count": 3, "entities": []},
				{"zoneId": "shields", "teamId": "seat-2", "count": 0, "entities": []},
				{"zoneId": "battle", "teamId": "seat-0", "count": 0, "entities": []},
				{"zoneId": "battle", "teamId": "seat-1", "count": 0, "entities": []},
				{"zoneId": "battle", "teamId": "seat-2", "count": 0, "entities": []},
				{"zoneId": "hand", "ownerSeat": 0, "count": 0, "entities": []},
			],
			"legalActions": {"actions": []},
		}
	return {
		"packId": pack_id,
		"turnNumber": 1,
		"phase": "main",
		"revision": 1,
		"viewer": {"kind": "seat", "seatIndex": 0},
		"topology": {"layoutMode": "1v1", "seatCount": 2},
		"turn": {"turnDirection": "clockwise", "activeSeats": [0]},
		"seats": [
			{"seatIndex": 0, "teamId": "seat-0", "eliminated": false},
			{"seatIndex": 1, "teamId": "seat-1", "eliminated": false},
		],
		"teams": [
			{"teamId": "seat-0", "seats": [0], "leaderSeat": 0},
			{"teamId": "seat-1", "seats": [1], "leaderSeat": 1},
		],
		"zones": [
			{"zoneId": "shields", "teamId": "seat-0", "count": 5, "entities": []},
			{"zoneId": "shields", "teamId": "seat-1", "count": 5, "entities": []},
			{"zoneId": "battle", "teamId": "seat-0", "count": 0, "entities": []},
			{"zoneId": "battle", "teamId": "seat-1", "count": 0, "entities": []},
			{"zoneId": "hand", "ownerSeat": 0, "count": 1, "entities": [{"ref": {"entityId": "h-a"}, "cardId": card_id, "hidden": false}]},
		],
		"legalActions": {"actions": []},
	}

func _test_table_surface_topologies(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	var surface := CardTableSurface.new()
	root.add_child(surface)

	# 1v1
	surface.render_projection(_make_sample_projection("1v1", "demo-elements", cid), i18n, assets, cos, [], {})
	_assert(surface._opponents_box.get_child_count() == 1, "1v1 renders 1 opponent panel")
	_assert(surface._teammate_hand_panel.visible == false, "1v1 hides teammate hand strip")

	# 2v2 Team Battle
	surface.render_projection(_make_sample_projection("team_2v2", "demo-elements", cid), i18n, assets, cos, [], {})
	_assert(surface._opponents_box.get_child_count() == 1, "2v2 renders opposing team panel")
	_assert(surface._teammate_hand_panel.visible == true, "2v2 reveals teammate hand strip")

	# 3P FFA Ring (CCW + eliminated opponent)
	surface.render_projection(_make_sample_projection("ffa_ring", "demo-elements", cid), i18n, assets, cos, [], {})
	_assert(surface._opponents_box.get_child_count() == 2, "3P FFA Ring renders 2 opponent panels")
	_assert(surface._direction_badge.text.find("CCW") >= 0, "FFA Ring shows CCW turn direction badge")
	var solo := _make_sample_projection("1v1", "demo-elements", cid)
	solo.erase("teams")
	surface.render_projection(solo, i18n, assets, cos, [], {})
	_assert(surface._opponents_box.get_child_count() == 1 and surface._player_box.get_child_count() > 0, "Missing teams synthesize seat panels")
	var team := _make_sample_projection("team_2v2", "demo-elements", cid)
	team.zones.back().entities[0].erase("hidden")
	surface.render_projection(team, i18n, assets, cos, [], {})
	_assert(surface._teammate_hand_panel.visible, "Visible teammate hand without hidden flag")
	surface.begin_action_target_selection({"intentKind": "choose", "validTargetRefs": [{"entityId": "b-b"}]})
	var highlighted := false
	for node in surface.find_children("*", "", true, false):
		if node is CardView and node.entity.ref.entityId == "b-b":
			highlighted = node.is_actionable
	_assert(highlighted, "Targetable base highlighted")
	var named := _two_row_projection(cid)
	named.topology.cardZones[0].zoneId = "hand"
	named.topology.cardZones[1].zoneId = "base"
	named.zones = named.zones.filter(func(z): return z.zoneId != "hand")
	for zone in named.zones:
		zone.zoneId = "hand" if zone.zoneId == "near" else "base"
		zone.teamId = "seat-%d" % zone.ownerSeat
		for entity in zone.entities:
			entity.zoneId = zone.zoneId
	surface.render_projection(named, i18n, assets, cos, [], {})
	_assert(_visible_cards(surface).size() == 6 and surface._hand_row.get_child_count() == 0
		and not _visible_labels(surface).any(func(label): return "Hand:2" in label),
		"Declared fields named hand or base render once, without a second conventional card")
	surface.queue_free()

func _visible_cards(scene: Node) -> Array[CardView]:
	var views: Array[CardView] = []
	for node in scene.find_children("*", "", true, false):
		if node is CardView and node.is_visible_in_tree():
			views.append(node)
	return views

func _visible_labels(scene: Node) -> Array:
	return scene.find_children("*", "Label", true, false).filter(
		func(label): return label.is_visible_in_tree()
	).map(func(label): return label.text)

func _visible_images(scene: Node) -> Array:
	return scene.find_children("*", "TextureRect", true, false).filter(
		func(image): return image.is_visible_in_tree() and image.texture != null
	)

func _fully_in_view(control: Control) -> bool:
	var rect := control.get_global_rect()
	var parent := control.get_parent()
	while parent is Control:
		if parent.clip_contents and not parent.get_global_rect().encloses(rect):
			return false
		parent = parent.get_parent()
	return control.get_viewport_rect().encloses(rect)

func _inspector(scene: Node) -> InspectorPanel:
	for node in scene.find_children("*", "", true, false):
		if node is InspectorPanel:
			return node
	return null

func _card_by_id(scene: Node, entity_id: String) -> CardView:
	for card in _visible_cards(scene):
		if card.entity.ref.entityId == entity_id:
			return card
	return null

func _find_button(scene: Node, label: String) -> Button:
	for button in scene.find_children("*", "Button", true, false):
		if button.is_visible_in_tree() and (button.text == label or button.tooltip_text == label):
			return button
	return null

func _desktop(scene: Control) -> SubViewport:
	var desktop := SubViewport.new()
	desktop.size = Vector2i(1424, 824)
	desktop.gui_embed_subwindows = true
	root.add_child(desktop)
	desktop.add_child(scene)
	scene.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	return desktop

func _point_at(control: Control, click: bool = true) -> void:
	var viewport := control.get_viewport()
	var center := control.get_global_rect().get_center()
	var move := InputEventMouseMotion.new()
	move.position = center
	move.global_position = center
	viewport.push_input(move, true)
	if click:
		for down in [true, false]:
			var button := InputEventMouseButton.new()
			button.button_index = MOUSE_BUTTON_LEFT
			button.position = center
			button.global_position = center
			button.pressed = down
			viewport.push_input(button, true)

func _two_row_projection(cid: String) -> Dictionary:
	var projection := _make_sample_projection("1v1", "demo-elements", cid)
	projection.topology.cardZones = [
		{"zoneId": "near", "label": {"en": "Near", "zh": "前列"}, "owner": "seat", "visibility": "public", "kind": "row", "anchor": "front_row"},
		{"zoneId": "far", "label": {"en": "Far", "zh": "后列"}, "owner": "seat", "visibility": "public", "kind": "row", "anchor": "back_row"},
	]
	projection.zones = []
	for seat in [0, 1]:
		for zone_id in ["near", "far", "hand"]:
			var entities := []
			var count := 3 if zone_id == "hand" else (2 if zone_id == "near" else 1)
			for idx in count:
				var ref := {"entityId": "%s-%d-%d" % [zone_id, seat, idx], "generation": 4}
				entities.append({"ref": ref, "cardId": cid, "controllerSeat": seat, "ownerSeat": seat,
					"zoneId": zone_id, "hidden": zone_id == "hand" and seat == 1})
			projection.zones.append({"zoneId": zone_id, "ownerScope": "seat", "ownerSeat": seat,
				"visibility": "owner_only" if zone_id == "hand" else "public", "count": count, "entities": entities})
	return projection

func _test_field_rows(assets: PackAssetLoader) -> void:
	var service := _session()
	service.join_match("rows")
	var table := TabletopScene.new()
	var desktop := _desktop(table)
	var locale := TcgI18n.new()
	locale.set_locale("zh")
	var prefs := CosmeticsManager.new()
	prefs.settings_path = SETTINGS
	prefs.sfx_muted = true
	table.bind_services(service, locale, assets, prefs)
	var cards := assets.list_cards("demo-elements")
	var projection := _two_row_projection(cards[0].cardId)
	projection.zones[1].entities[0].cardId = cards[1].cardId
	projection.legalActions.actions = [
		{"intentKind": "select", "sourceRef": {"entityId": "near-0-0", "generation": 4},
			"validTargetRefs": [{"entityId": "far-1-0", "generation": 4}]},
		{"intentKind": "select", "sourceRef": {"entityId": "far-0-0", "generation": 4},
			"validTargetRefs": [{"entityId": "near-1-0", "generation": 4}]},
	]
	table.apply_projection(JSON.parse_string(JSON.stringify(projection)))
	await process_frame
	await process_frame
	var refs := _visible_cards(table).map(func(card): return card.entity.ref.entityId)
	refs.sort()
	_assert(refs == ["far-0-0", "far-1-0", "hand-0-0", "hand-0-1", "hand-0-2",
		"near-0-0", "near-0-1", "near-1-0", "near-1-1"],
		"Both public rows and only our hand render once each (got %s)" % [refs])
	var labels := _visible_labels(table)
	_assert(labels.count("前列") == 2 and labels.count("后列") == 2, "Each side labels its two rows in the selected language")
	_assert(not labels.any(func(label): return "Shields" in label or "No Base" in label),
		"Declared fields without shields or bases omit unrelated header details")
	if refs.size() == 9:
		for card in _visible_cards(table):
			_assert(_fully_in_view(card), "Desktop fits %s without clipping %s" % [card.entity.ref.entityId, card.get_global_rect()])
		for idx in [0, 1]:
			var action: Dictionary = projection.legalActions.actions[idx]
			var source := _card_by_id(table, action.sourceRef.entityId)
			_point_at(source, false)
			_assert(_visible_labels(_inspector(table)).has(locale.resolve_text(cards[idx].name)), "Hover inspects " + action.sourceRef.entityId)
			_point_at(source)
			await process_frame
			var target := _card_by_id(table, action.validTargetRefs[0].entityId)
			_assert(target.is_actionable and service.sent.size() == idx, "Click highlights the requested target before sending")
			_point_at(target)
			var intent: Dictionary = service.sent.back().payload.intent if service.sent.size() == idx + 1 else {}
			_assert(intent.get("kind") == "select" and TcgUtils.same_entity_ref(intent.get("sourceRef"), action.sourceRef)
				and TcgUtils.same_entity_ref(intent.get("targetRef"), action.validTargetRefs[0]),
				"Cross-row click sends the projected source and target with their generations")
		var candidates := [{"entityId": "far-0-0", "generation": 4}, {"entityId": "near-1-0", "generation": 4}]
		projection.legalActions.prompt = {"kind": "select_entities", "promptId": "order",
			"ordered": true, "min": 2, "max": 2, "candidateRefs": candidates}
		table.apply_projection(projection)
		for ref in candidates:
			await process_frame
			_point_at(_card_by_id(table, ref.entityId))
		_assert(_card_by_id(table, "far-0-0").is_selected and _card_by_id(table, "near-1-0").is_selected,
			"Ordered selection remains on both rows after redraw")
		var confirm := _find_button(table, locale.tr_key("prompt.confirm_count") % [2, 2, 2])
		if confirm != null:
			_point_at(confirm)
		_assert(service.sent.size() == 3 and service.sent.back().payload.intent.get("selectedRefs") == candidates,
			"Confirm sends only the chosen references in click order")
	desktop.queue_free()
	service.queue_free()

func _test_team_fields(assets: PackAssetLoader) -> void:
	var cid: String = assets.list_cards("demo-elements")[0].cardId
	var projection := _make_sample_projection("team_2v2", "demo-elements", cid)
	var replay := ReplayPlayerScene.new()
	root.add_child(replay)
	var replay_cos := CosmeticsManager.new()
	replay_cos.settings_path = SETTINGS
	replay.bind_services(null, TcgI18n.new(), assets, replay_cos)
	var legacy := projection.duplicate(true)
	projection.topology.cardZones = [
		{"zoneId": "battlefield", "owner": "team", "anchor": "front_row", "visibility": "public", "label": {"en": "Center"}},
		{"zoneId": "flank", "owner": "seat", "anchor": "back_row", "visibility": "public", "label": {"en": "Side"}},
		{"zoneId": "reserve", "owner": "seat", "anchor": "back_row", "visibility": "hidden", "label": {"en": "Reserve"}},
	]
	for zone in projection.zones:
		if zone.zoneId == "battle":
			zone.zoneId = "battlefield"
			zone.ownerScope = "team"
	for idx in 4:
		projection.zones.append({"zoneId": "flank", "ownerScope": "seat", "ownerSeat": idx,
			"entities": [{"ref": {"entityId": "side-%d" % idx}, "controllerSeat": idx, "cardId": cid}]})
	projection.zones.append({"zoneId": "mana", "ownerSeat": 0, "count": 3, "entities": [{"orientation": "active"}]})
	projection.zones.append({"zoneId": "reserve", "ownerSeat": 1, "entities": [{"ref": {"entityId": "private"}, "cardId": cid}]})
	projection.zones.append({"zoneId": "flank", "ownerSeat": 1, "visibility": "owner_only", "entities": [{"ref": {"entityId": "private"}, "cardId": cid}]})
	var spectator := projection.duplicate(true)
	spectator.viewer = {"kind": "spectator"}
	spectator.erase("teams")
	for seat in projection.seats:
		seat.erase("teamId")
	var restricted := projection.duplicate(true)
	restricted.zones[2].visibility = "hidden"
	restricted.zones[6].visibility = "team"
	restricted.zones[7].visibility = "owner_only"
	replay.load_frames([{"projection": legacy}, {"projection": projection}, {"projection": spectator}, {"projection": restricted}])
	_assert(_visible_cards(replay).size() == 5 and _card_by_id(replay, "u-1") != null, "Legacy replay shows team field, both bases and team hands")
	replay.step_forward()
	var refs := _visible_cards(replay).map(func(card): return card.entity.ref.entityId)
	refs.sort()
	_assert(refs == ["b-a", "b-b", "h-0", "h-1", "side-0", "side-1", "side-2", "side-3", "u-1"],
		"Team fields, seat fields, bases and team hands are distinct, with private rows excluded")
	var labels := _visible_labels(replay)
	_assert(labels.has("P2 · Side") and labels.any(func(label): return "1/3 (EX:0)" in label)
		and labels.any(func(label): return "Shields: 7" in label and "Base 2/3" in label), "Team layout preserves owner labels, resources, shields and base stats")
	replay.step_forward()
	refs = _visible_cards(replay).map(func(card): return card.entity.ref.entityId)
	refs.sort()
	_assert(refs == ["b-a", "b-b", "side-0", "side-1", "side-2", "side-3", "u-1"],
		"Spectator replay renders each public card once when seats supply team ids (got %s)" % [refs])
	replay.step_forward()
	_assert(_card_by_id(replay, "h-0") != null and _card_by_id(replay, "h-1") == null
		and _card_by_id(replay, "b-a") == null and _card_by_id(replay, "b-b") != null,
		"Replay respects hidden bases and owner-only teammate hands even without an entity flag")
	replay.queue_free()

func _test_local_art(art_root: String) -> void:
	var assets := PackAssetLoader.new()
	assets.asset_root = art_root
	var folder := ProjectSettings.globalize_path(assets.asset_root.path_join("sample"))
	_assert(DirAccess.make_dir_recursive_absolute(folder) == OK, "Create isolated artwork folder")
	var picture := Image.create(60, 90, false, Image.FORMAT_RGB8)
	picture.fill(Color.CORNFLOWER_BLUE)
	_assert(picture.save_png(folder.path_join("face.png")) == OK, "Write test image")
	var jpeg := picture.save_jpg_to_buffer()
	var comment := "MultiTCG.local-render.v1:example\n".to_utf8_buffer()
	var file := FileAccess.open(folder.path_join("text.jpg"), FileAccess.WRITE)
	file.store_buffer(jpeg.slice(0, 2))
	file.store_buffer(PackedByteArray([0xff, 0xfe, 0, comment.size() + 2]))
	file.store_buffer(comment)
	file.store_buffer(jpeg.slice(2))
	file.close()
	var long_id := "item-" + "z".repeat(64)
	assets.register_client_pack({"manifest": {"packId": "sample"}, "catalog": {"cards": {
		"a": {"cardId": "a", "name": {"en": "Painted"}, "artKey": "face", "text": {"en": "Open the gate."}},
		"b": {"cardId": "b", "name": {"en": "Typeset"}, "artKey": "text"},
		"c": {"cardId": "c", "name": {"en": "No file"}, "artKey": "absent"},
		long_id: {"cardId": long_id, "name": {"en": "Another face"}, "artKey": "face"},
	}}})
	var lab := DeckLabScene.new()
	var desktop := _desktop(lab)
	var locale := TcgI18n.new()
	var lab_cos := CosmeticsManager.new()
	lab_cos.settings_path = SETTINGS
	lab.bind_services(null, locale, assets, lab_cos)
	lab.load_pack("sample")
	await process_frame
	await process_frame
	var inspector := _inspector(lab)
	var long_card := _card_by_id(lab, "cat-" + long_id)
	_assert(long_card.size.x <= CardView.SIZE_STANDARD.x, "Long identifiers do not expand a catalog column")
	_point_at(long_card, false)
	await process_frame
	_assert(_visible_labels(inspector).any(func(label): return long_id in label)
		and desktop.get_visible_rect().encloses(inspector.get_global_rect()), "Long identifiers remain readable in the inspector")
	for id in ["a", "b", "c"]:
		_point_at(_card_by_id(lab, "cat-" + id))
		var expected: String = {"a": "Local image", "b": "Text-only image", "c": "Image unavailable"}[id]
		_assert(_visible_labels(inspector).has(expected), "Inspector distinguishes " + expected)
	_assert(JSON.parse_string(lab.export_deck_json()).sections.main == ["a", "b", "c"], "Missing images never prevent adding cards")
	await process_frame
	var thumbnail := _find_button(lab, "Painted (a)")
	_assert(thumbnail != null and thumbnail.size.x <= 54 and thumbnail.size.y <= 70,
		"Deck list includes a compact labeled preview")
	if thumbnail != null:
		_assert(_visible_images(thumbnail).size() == 1, "Deck thumbnail displays the local artwork")
		_point_at(thumbnail)
		_assert(_visible_labels(inspector).has("Painted") and _visible_labels(inspector).has("Local image"),
			"Clicking a deck preview inspects that card")
		await process_frame
		var preview: TextureRect = _visible_images(inspector).front()
		_assert(preview.size.y >= 320 and preview.stretch_mode == TextureRect.STRETCH_KEEP_ASPECT_CENTERED,
			"Deck inspector uses the available height to show the whole face")
		_point_at(preview)
		await process_frame
		await process_frame
		_assert(_visible_images(inspector).any(func(image): return image.texture == preview.texture and image.size.y > 550),
			"Clicking a face opens a larger copy of the same image")
		for dialog in inspector.find_children("*", "AcceptDialog", true, false):
			dialog.hide()
		await process_frame
		_point_at(_find_button(lab, "+"))
		_assert(_visible_labels(lab).has("2x Painted (a)"), "Plus increases copies after inspection")
		await process_frame
		_point_at(_find_button(lab, "-"))
		_assert(JSON.parse_string(lab.export_deck_json()).sections.main == ["b", "c", "a"], "Minus removes one copy without changing other rows")
		await process_frame
		_point_at(_find_button(lab, "No file (c)"))
		_assert(_visible_labels(inspector).has("Image unavailable"), "The deck list also inspects cards without files")
		var draft := lab.export_deck_json()
		file = FileAccess.open(folder.path_join("absent.jpg"), FileAccess.WRITE)
		file.store_buffer(jpeg)
		file.store_buffer(comment) # Text after EOI is not a JPEG comment.
		file.close()
		assets.clear_texture_cache()
		_assert(_visible_images(_card_by_id(lab, "cat-c")).size() == 1
			and _visible_images(_find_button(lab, "No file (c)")).size() == 1
			and _visible_labels(inspector).has("Local image") and lab.export_deck_json() == draft,
			"Reload updates catalog, deck and current inspection while preserving draft")
		locale.set_locale("zh")
		lab.refresh_locale()
		_assert(_visible_labels(inspector).has("本地图片"), "Current inspection follows the language switch")
	desktop.queue_free()
	await _test_art_reload(assets)
	await _test_hidden_art(assets)

func _test_art_reload(assets: PackAssetLoader) -> void:
	var shell := AppShell.new()
	shell.settings_path_override = SETTINGS
	shell.profile_path_override = PROFILE
	var desktop := _desktop(shell)
	shell.assets.asset_root = assets.asset_root.path_join("empty")
	shell.assets.register_client_pack(assets.get_pack("sample"))
	var projection := _two_row_projection("a")
	projection.packId = "sample"
	shell.tabletop_scene.apply_projection(projection)
	shell.replay_scene.load_frames([{"projection": projection}])
	shell.deck_lab_scene.load_pack("sample")
	shell.deck_lab_scene.add_card_to_deck("a")
	for page in ["tabletop", "replays"]:
		shell._switch_page(page)
		await process_frame
		await process_frame
		var card := _card_by_id(shell, "near-0-0")
		_point_at(card, false)
		_assert(_visible_images(card).is_empty() and _visible_labels(shell).has("Image unavailable"),
			"Missing face still supports inspection in " + page)
	shell._switch_page("cosmetics")
	shell.cosmetics_scene._asset_root_edit.text = assets.asset_root
	await process_frame
	await process_frame
	_point_at(_find_button(shell, "Apply & Reload Art"))
	for page in ["tabletop", "replays"]:
		shell._switch_page(page)
		_assert(_visible_images(_card_by_id(shell, "near-0-0")).size() == 1 and _visible_labels(shell).has("Local image"),
			"Applying a new art directory refreshes the field and current inspection in " + page)
	shell._switch_page("deck_lab")
	_assert(_visible_images(_card_by_id(shell, "cat-a")).size() == 1 and _visible_images(_find_button(shell, "Painted (a)")).size() == 1,
		"Applying a new art directory refreshes the catalogue and deck without reopening the pack")
	desktop.queue_free()

func _test_hidden_art(assets: PackAssetLoader) -> void:
	var service := _session()
	var table := TabletopScene.new()
	var desktop := _desktop(table)
	var hidden_cos := CosmeticsManager.new()
	hidden_cos.settings_path = SETTINGS
	table.bind_services(service, TcgI18n.new(), assets, hidden_cos)
	var projection := _two_row_projection("a")
	projection.packId = "sample"
	projection.zones[2].entities[0].cardId = "b"
	table.apply_projection(projection)
	await process_frame
	await process_frame
	var inspector := _inspector(table)
	_point_at(_card_by_id(table, "hand-0-0"))
	_assert(_visible_labels(inspector).has("Text-only image") and _visible_images(inspector).size() == 1,
		"Owner can inspect a private hand image")
	await process_frame
	_point_at(_visible_images(inspector).front())
	await process_frame
	_assert(_visible_images(inspector).size() == 2, "Owner can open a larger hand image")
	var concealed := projection.duplicate(true)
	concealed.zones[2].entities[0].hidden = true
	table.apply_projection(concealed)
	_assert(_visible_images(inspector).is_empty() and not inspector.find_children("*", "AcceptDialog", true, false).any(
		func(dialog): return dialog.visible), "Concealing a card closes its enlarged image and clears its previous face")
	var concealed_hand := projection.duplicate(true)
	concealed_hand.zones[2].visibility = "hidden"
	table.apply_projection(concealed_hand)
	_assert(_card_by_id(table, "hand-0-0") == null and _visible_images(table).size() == 6,
		"Zone visibility conceals hand faces without relying on individual hidden flags")
	table.apply_projection(projection)
	await process_frame
	_point_at(_card_by_id(table, "near-0-0"))
	var private_row := projection.duplicate(true)
	private_row.zones[0].visibility = "hidden"
	table.apply_projection(private_row)
	_assert(_visible_images(inspector).is_empty() and _card_by_id(table, "near-0-0") == null,
		"A concealed row clears inspection even when its entities lack a hidden flag")
	table.apply_projection(projection)
	await process_frame
	_point_at(_card_by_id(table, "near-0-0"))
	var concealed_spec := projection.duplicate(true)
	concealed_spec.topology.cardZones[0].visibility = "hidden"
	table.apply_projection(concealed_spec)
	_assert(_visible_images(inspector).is_empty() and _card_by_id(table, "near-0-0") == null,
		"Concealing a field in the topology clears its inspected face too")
	table.apply_projection(projection)
	await process_frame
	_point_at(_card_by_id(table, "near-0-0"))
	var replaced := projection.duplicate(true)
	replaced.zones[0].entities[0].ref.generation += 1
	replaced.zones[0].entities[0].cardId = "b"
	table.apply_projection(replaced)
	_assert(_visible_images(inspector).is_empty() and not _visible_labels(inspector).has("Typeset"),
		"Reusing an entity ID with a later generation does not inherit an inspection")
	table.apply_projection(projection)
	await process_frame
	_point_at(_card_by_id(table, "hand-0-0"))
	var spectator := projection.duplicate(true)
	spectator.viewer = {"kind": "spectator"}
	spectator.zones[0].entities[0].orientation = "face_down"
	spectator.zones[1].entities[0].hidden = true
	table.apply_projection(spectator)
	await process_frame
	_assert(_visible_images(inspector).is_empty() and not _visible_labels(inspector).has("Typeset"),
		"Spectator perspective drops previous private inspection")
	_assert(_visible_cards(table).size() == 6 and _visible_images(table).size() == 4, "Only face-up field cards show images to a spectator")
	for id in ["near-0-0", "far-0-0"]:
		var card := _card_by_id(table, id)
		_point_at(card)
		var labels := _visible_labels(inspector)
		_assert(_visible_images(card).is_empty() and _visible_images(inspector).is_empty() and labels.has("Face-Down Card")
			and not labels.any(func(label): return "image" in label.to_lower() or "Painted" in label),
			"Hidden cards disclose neither face nor file status")
	var reused := _card_by_id(table, "near-0-1")
	reused.setup("sample", {"hidden": true}, table.i18n, assets, table.cosmetics)
	_assert(_visible_images(reused).is_empty() and not _visible_labels(reused).has("Painted"),
		"Reusing a visible card as a sleeve hides the old face, including artwork and labels")
	desktop.queue_free()
	service.queue_free()

func _test_prompt_overlay(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cards := assets.list_cards("demo-elements")
	var cid1 := str(cards[0]["cardId"])
	var cid2 := str(cards[1]["cardId"])
	var cname1 := i18n.resolve_text(cards[0].get("name", cid1))
	var cname2 := i18n.resolve_text(cards[1].get("name", cid2))
	var proj := _make_sample_projection("1v1", "demo-elements", cid1)
	proj["zones"].append({
		"zoneId": "battle",
		"teamId": "seat-0",
		"count": 1,
		"entities": [{
			"ref": {"entityId": "e-2"},
			"cardId": cid2,
			"ownerSeat": 0,
			"orientation": "rested",
			"stats": {"ap": 2, "hp": 4},
		}],
	})

	var overlay := PromptOverlay.new()
	root.add_child(overlay)
	var hovered_events: Array = []
	overlay.candidate_hovered.connect(func(ent: Dictionary, meta: Dictionary) -> void:
		hovered_events.append({"ent": ent, "meta": meta})
	)
	overlay.show_prompt({
		"promptId": "p-1",
		"kind": "select_entities",
		"label": {"en": "Choose up to 2 targets"},
		"min": 0,
		"max": 2,
		"ordered": true,
		"candidateRefs": [{"entityId": "e-1"}, {"entityId": "e-2"}],
		"candidateMeta": {
			"e-1": {
				"cardId": cid1,
				"zoneId": "hand",
				"ownerSeat": 0,
				"orientation": "active",
				"stats": {"ap": 5, "hp": 6},
			},
		},
	}, i18n, [], proj, assets)
	_assert(overlay.visible == true, "PromptOverlay visible for active prompt")
	_assert(overlay._submit_btn.text == "Confirm (0 — Skip)", "Zero-min prompt shows Skip submit text (got '%s')" % overlay._submit_btn.text)

	var checkboxes: Array = []
	for child in overlay._options_box.get_children():
		if child is CheckBox:
			checkboxes.append(child)
	_assert(checkboxes.size() == 2, "PromptOverlay renders 2 candidate checkboxes")
	var cb1_text := (checkboxes[0] as CheckBox).text
	var cb2_text := (checkboxes[1] as CheckBox).text
	_assert(cb1_text.begins_with("#1") and cb1_text.find(cname1) >= 0 and cb1_text.find("AP 5") >= 0, "Checkbox 1 formats #1 + card name + stats (got '%s')" % cb1_text)
	_assert(cb2_text.begins_with("#2") and cb2_text.find(cname2) >= 0 and cb2_text.find("rested") >= 0, "Checkbox 2 falls back to projection zones + rested (got '%s')" % cb2_text)

	(checkboxes[0] as CheckBox).mouse_entered.emit()
	_assert(hovered_events.size() == 1, "Checkbox mouse_entered emits candidate_hovered")

	_assert(overlay.toggle_board_candidate({"entityId": "e-1"}) == true, "Can toggle valid candidate")
	_assert(overlay.get_selected_refs().size() == 1, "1 candidate selected")
	_assert(overlay.toggle_board_candidate({"entityId": "e-99"}) == false, "Invalid candidate rejected")
	var changes := []
	overlay.selection_changed.connect(func(): changes.append(overlay._hint_label.text))
	checkboxes[1].button_pressed = true
	_assert(changes.size() == 1 and "Selected 2" in changes[0], "Checkbox updates hint and emits change")
	_assert("[Order #1]" in checkboxes[0].text and "[Order #2]" in checkboxes[1].text, "Ordered choices show selection order")
	overlay.show_prompt(overlay._prompt, i18n)
	_assert(overlay.get_selected_refs().size() == 2, "Same prompt preserves selection")
	overlay.show_prompt({"kind": "select_entities", "promptId": "zero", "max": 0, "candidateRefs": [{"entityId": "e-1"}]}, i18n)
	overlay.toggle_board_candidate({"entityId": "e-1"})
	_assert(overlay.get_selected_refs().is_empty(), "Maximum zero prevents selection")
	var attachment := {"entityId": "attached", "generation": 3}
	var parent: Dictionary = proj.zones.back().entities[0]
	parent.attachments = [{"ref": attachment, "cardId": cid1}]
	var prompt := {"kind": "select_entities", "promptId": "attachment", "candidateRefs": [attachment],
		"candidateMeta": {"attached": {"cardId": cid1, "label": "Private name"}}}
	parent.hidden = true
	overlay.show_prompt(prompt, i18n, [], proj, assets)
	var option := overlay._options_box.get_child(0) as CheckBox
	option.mouse_entered.emit()
	_assert("Face-Down Card" in option.text and hovered_events.back().ent.get("hidden", false) and hovered_events.back().meta.is_empty(),
		"Prompt metadata cannot reveal an attachment under a hidden parent")
	parent.attachments = [{"ref": {"entityId": "middle"}, "attachments": parent.attachments}]
	overlay.show_prompt(prompt, i18n, [], proj, assets)
	option = overlay._options_box.get_child(0) as CheckBox
	_assert("Face-Down Card" in option.text, "A hidden parent also conceals nested attachments")
	parent.hidden = false
	proj.zones.back().visibility = "owner_only"
	proj.zones.back().ownerSeat = 1
	overlay.show_prompt(prompt, i18n, [], proj, assets)
	option = overlay._options_box.get_child(0) as CheckBox
	option.mouse_entered.emit()
	_assert("Face-Down Card" in option.text and hovered_events.back().ent.get("hidden", false),
		"Prompts keep attachments in another seat's owner-only zone concealed")
	proj.zones.back().ownerSeat = 0
	overlay.show_prompt(prompt, i18n, [], proj, assets)
	option = overlay._options_box.get_child(0) as CheckBox
	option.mouse_entered.emit()
	_assert("Private name" in option.text and hovered_events.back().ent.get("cardId") == cid1,
		"The owner can inspect the same attachment when the entire branch is visible")
	overlay.queue_free()

func _test_table_surface_interactions(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var cards := assets.list_cards("demo-elements")
	var cid := str(cards[0]["cardId"])
	var surface := CardTableSurface.new()
	root.add_child(surface)

	var emitted_intents: Array = []
	var clicked_events: Array = []
	surface.action_triggered.connect(func(intent: Dictionary) -> void: emitted_intents.append(intent))
	surface.entity_clicked.connect(func(e: Dictionary, _m: Dictionary) -> void: clicked_events.append(e))

	# Bug 2: prompt_active=true blocks action_triggered and _pending_attack_source mutation
	var proj_prompt := _make_sample_projection("1v1", "demo-elements", cid)
	proj_prompt["legalActions"] = {
		"actions": [
			{"intentKind": "deploy", "sourceRef": {"entityId": "h-a"}, "label": {"en": "Deploy"}},
			{"intentKind": "attack", "sourceRef": {"entityId": "u-1"}, "validTargetTeams": ["seat-1"], "label": {"en": "Attack"}},
		],
	}
	surface.render_projection(proj_prompt, i18n, assets, cos, [], {}, true)
	surface._on_hand_card_clicked({"ref": {"entityId": "h-a"}, "cardId": cid}, {})
	_assert(clicked_events.size() == 1, "Hand click during prompt_active still emits entity_clicked")
	_assert(emitted_intents.is_empty(), "Hand click during prompt_active must NOT emit action_triggered")
	surface._on_board_card_clicked({"ref": {"entityId": "u-1"}, "cardId": cid}, {})
	_assert(clicked_events.size() == 2, "Board click during prompt_active still emits entity_clicked")
	_assert(emitted_intents.is_empty() and surface._pending_attack_source.is_empty(), "Board click during prompt_active must NOT emit action or set _pending_attack_source")

	# Bug 3: Hand click targeted vs untargeted vs dual-mode
	var proj_hand := _make_sample_projection("1v1", "demo-elements", cid)
	proj_hand["zones"][2]["entities"] = [
		{"ref": {"entityId": "u-ally"}, "cardId": cid, "ownerSeat": 0, "orientation": "active", "stats": {"ap": 3, "hp": 3}, "counters": {}, "attachments": []},
	]
	proj_hand["zones"][4]["entities"] = [
		{"ref": {"entityId": "h-untargeted"}, "cardId": cid, "hidden": false},
		{"ref": {"entityId": "h-targeted"}, "cardId": cid, "hidden": false},
		{"ref": {"entityId": "h-dual"}, "cardId": cid, "hidden": false},
	]
	proj_hand["legalActions"] = {
		"actions": [
			{"intentKind": "deploy", "sourceRef": {"entityId": "h-untargeted"}, "label": {"en": "Deploy"}},
			{"intentKind": "pair_pilot", "sourceRef": {"entityId": "h-targeted"}, "validTargetRefs": [{"entityId": "u-ally"}], "label": {"en": "Pair Pilot"}},
			{"intentKind": "cast_command", "sourceRef": {"entityId": "h-dual"}, "label": {"en": "Cast Command"}},
			{"intentKind": "pair_pilot", "sourceRef": {"entityId": "h-dual"}, "validTargetRefs": [{"entityId": "u-ally"}], "label": {"en": "Pair as Pilot"}},
		],
	}
	surface.render_projection(proj_hand, i18n, assets, cos, [], {}, false)
	surface._on_hand_card_clicked({"ref": {"entityId": "h-untargeted"}, "cardId": cid}, {})
	_assert(emitted_intents.size() == 1 and str(emitted_intents[0].get("kind", "")) == "deploy", "1 untargeted hand action emits immediately")

	surface._on_hand_card_clicked({"ref": {"entityId": "h-targeted"}, "cardId": cid}, {})
	_assert(emitted_intents.size() == 1, "1 targeted hand action waits for target selection")
	_assert(surface._action_bar.visible == true, "Action bar visible with Cancel during target selection")
	surface._on_board_card_clicked({"ref": {"entityId": "u-ally"}, "cardId": cid}, {})
	_assert(emitted_intents.size() == 2 and str(emitted_intents[1].get("targetRef", {}).get("entityId", "")) == "u-ally", "Board click completes targeted hand action")

	surface._on_hand_card_clicked({"ref": {"entityId": "h-dual"}, "cardId": cid}, {})
	_assert(surface._action_bar.visible == true and surface._action_bar.get_child_count() >= 2, "Dual-mode hand card populates choice buttons in _action_bar")
	var dual_btns: Array = []
	for child in surface._action_bar.get_children():
		if child is Button:
			dual_btns.append(child)
	(dual_btns[1] as Button).pressed.emit()
	_assert(not surface._pending_targeted_action.is_empty(), "Clicking targeted choice on dual-mode card starts target selection")
	surface._on_board_card_clicked({"ref": {"entityId": "u-ally"}, "cardId": cid}, {})
	_assert(emitted_intents.size() == 3 and str(emitted_intents[2].get("kind", "")) == "pair_pilot", "Target click completes dual-mode targeted choice")

	# Bug 4: Board unit multi-action (attack + activate_ability) & base activate_ability
	emitted_intents.clear()
	var proj_board := _make_sample_projection("1v1", "demo-elements", cid)
	proj_board["zones"][2]["entities"] = [
		{"ref": {"entityId": "u-multi"}, "cardId": cid, "ownerSeat": 0, "orientation": "active", "stats": {"ap": 4, "hp": 4}, "counters": {}, "attachments": []},
	]
	proj_board["zones"][3]["entities"] = [
		{"ref": {"entityId": "u-enemy"}, "cardId": cid, "ownerSeat": 1, "orientation": "rested", "stats": {"ap": 2, "hp": 2}, "counters": {}, "attachments": []},
	]
	proj_board["legalActions"] = {
		"actions": [
			{"intentKind": "attack", "sourceRef": {"entityId": "u-multi"}, "validTargetRefs": [{"entityId": "u-enemy"}], "validTargetTeams": ["seat-1"], "label": {"en": "Attack"}},
			{"intentKind": "activate_ability", "sourceRef": {"entityId": "u-multi"}, "label": {"en": "Activate"}},
			{"intentKind": "activate_ability", "sourceRef": {"entityId": "b-0"}, "label": {"en": "Base Ability"}},
		],
	}
	surface.render_projection(proj_board, i18n, assets, cos, [], {}, false)
	surface._on_board_card_clicked({"ref": {"entityId": "b-0"}, "cardId": cid}, {})
	_assert(emitted_intents.size() == 1 and str(emitted_intents[0].get("kind", "")) == "activate_ability", "Single untargeted base ability emits immediately")

	surface._on_board_card_clicked({"ref": {"entityId": "u-multi"}, "cardId": cid}, {})
	_assert(surface._action_bar.visible == true and surface._action_bar.get_child_count() >= 2, "Board unit with attack + ability renders choice buttons in _action_bar")
	var board_btns: Array = []
	for child in surface._action_bar.get_children():
		if child is Button:
			board_btns.append(child)
	(board_btns[0] as Button).pressed.emit()
	_assert(str(surface._pending_attack_source.get("entityId", "")) == "u-multi", "Clicking Attack choice sets _pending_attack_source")
	surface.trigger_attack_against_team("seat-1")
	_assert(emitted_intents.size() == 2 and str(emitted_intents[1].get("targetTeamId", "")) == "seat-1", "trigger_attack_against_team dispatches attack for _pending_attack_source")

	emitted_intents.clear()
	surface.begin_action_target_selection({"intentKind": "choose", "validTargetSeats": [1]})
	var seat_btn := surface._action_bar.get_child(1) as Button
	_assert(seat_btn != null and seat_btn.text == "Target P2", "Seat target creates button")
	seat_btn.pressed.emit()
	_assert(emitted_intents.back().targetSeat == 1, "Seat button submits index")
	emitted_intents.clear()
	var attack: Dictionary = proj_board.legalActions.actions[0]
	attack.validTargetRefs[0].generation = 2
	proj_board.legalActions.actions.append({"intentKind": "attack", "sourceRef": {"entityId": "other"}, "validTargetTeams": ["seat-1"]})
	surface.render_projection(proj_board, i18n, assets, cos, [], {})
	surface.trigger_attack_against_team("seat-1")
	_assert(emitted_intents.is_empty() and surface._action_bar.get_child_count() == 3 and "with" in surface._action_bar.get_child(0).text, "Multiple attackers require choice")
	surface.begin_action_target_selection(attack)
	surface._on_board_card_clicked({"ref": {"entityId": "b-0"}}, {})
	_assert(surface._pending_targeted_action.is_empty() and emitted_intents.is_empty(), "Invalid target cancels without activating card")
	var stale := {"ref": {"entityId": "u-enemy", "generation": 1}}
	var drag := {"entity": {"ref": attack.sourceRef}, "actions": [attack]}
	surface._on_card_dropped_on_entity(drag, stale)
	surface.begin_action_target_selection(attack)
	surface._on_board_card_clicked(stale, {})
	_assert(emitted_intents.is_empty(), "Reject stale generation on drop and click")
	surface._on_card_dropped_on_entity(drag, {"ref": attack.validTargetRefs[0]})
	_assert(emitted_intents.size() == 1, "Matching generation accepts drop")
	surface.queue_free()

func _test_inspector_multi_target(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var insp := InspectorPanel.new()
	root.add_child(insp)
	insp.configure(i18n, assets, cos)

	var quick_intents: Array = []
	var target_requests: Array = []
	insp.quick_action_triggered.connect(func(intent: Dictionary) -> void: quick_intents.append(intent))
	insp.action_target_selection_requested.connect(func(act: Dictionary) -> void: target_requests.append(act))

	insp.update_match_state({
		"turnNumber": 1,
		"phase": "main",
		"turn": {"activeSeats": [0]},
		"seats": [{"seatIndex": 0}],
		"legalActions": {
			"actions": [
				{
					"intentKind": "attack",
					"sourceRef": {"entityId": "u-1"},
					"validTargetRefs": [{"entityId": "e-1"}, {"entityId": "e-2"}],
					"label": {"en": "Multi Target Attack"},
				},
				{
					"intentKind": "attack",
					"sourceRef": {"entityId": "u-2"},
					"validTargetRefs": [{"entityId": "e-1"}],
					"label": {"en": "Single Target Attack"},
				},
			],
		},
	}, false, 0)

	var btns: Array = []
	for child in insp._quick_actions_box.get_children():
		if child is Button:
			btns.append(child)
	_assert(btns.size() == 2, "Inspector renders 2 quick action buttons")
	(btns[0] as Button).pressed.emit()
	_assert(target_requests.size() == 1 and quick_intents.is_empty(), "Multi-target quick action emits action_target_selection_requested")
	(btns[1] as Button).pressed.emit()
	_assert(quick_intents.size() == 1 and str(quick_intents[0].get("targetRef", {}).get("entityId", "")) == "e-1", "Single-target quick action emits quick_action_triggered")
	insp._on_quick_action({"intentKind": "attack", "validTargetRefs": [{"entityId": "a"}], "validTargetTeams": ["b"]})
	_assert(target_requests.size() == 2 and quick_intents.size() == 1, "Mixed ref and team require target selection")
	insp._on_quick_action({"intentKind": "choose", "validTargetSeats": [2]})
	_assert(quick_intents.back().targetSeat == 2, "Single seat quick action")
	insp.inspect_card("demo-elements", {"attachments": [{"cardId": "one"}, {"cardId": "two"}]}, {"text": "[b]"})
	_assert("[lb]b]" in insp._card_text.text and insp._card_text.text.count("Attached:") == 2, "Escape card text and show both attachments")
	insp.inspect_card("demo-elements", {"ref": {"entityId": "pil-1"}}, {"name": "Pilot", "stats": {"apBonus": 2, "hpBonus": 1}})
	_assert("+2 / +1" in insp._card_text.text, "Inspector renders bonus stats (apBonus/hpBonus)")
	insp.inspect_card("demo-elements", {"ref": {"entityId": "gen-1"}, "stats": {"shot": 3, "range": 2}}, {"name": "Unit"})
	_assert("range 2" in insp._card_text.text and "shot 3" in insp._card_text.text, "Inspector renders generic pack stats")
	insp.inspect_card("demo-elements", {"orientation": "face_down"}, {"name": "secret"})
	_assert(insp._card_name.text == "Face-Down Card" and insp._art_preview.texture == null, "Hide face-down details")
	insp.update_match_state({"viewer": {"kind": "spectator"}, "legalActions": {"canConcede": true}}, false, 0)
	_assert(insp._concede_btn.disabled, "Spectator cannot concede")
	insp.update_match_state({"viewer": {"kind": "seat"}, "legalActions": {"canConcede": false}}, false, 0)
	_assert(insp._concede_btn.disabled, "Honor canConcede false")
	insp.set_read_only(true)
	_assert(not insp._concede_btn.visible and not insp._pass_btn.visible and not insp._end_btn.visible, "Read-only hides live controls")
	insp.queue_free()

func _test_deck_lab(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var lab := DeckLabScene.new()
	root.add_child(lab)
	lab.bind_services(null, i18n, assets, cos)
	lab.load_pack("demo-elements")
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	lab.add_card_to_deck(cid)
	lab.add_card_to_deck(cid)
	var exported := lab.export_deck_json()
	_assert(exported.find(cid) >= 0, "DeckLab exports added cards to JSON")
	lab.remove_card_from_deck(cid, lab._active_section_id)
	_assert(lab.import_deck_json(exported) == true, "DeckLab re-imports exported JSON cleanly")
	_assert((lab._sections[lab._active_section_id] as Array).size() == 2, "DeckLab restored 2 copies on import")
	lab._deck_id = "old"
	var before := lab.export_deck_json()
	for invalid in [{"packId": "other", "sections": {}}, {"sections": {"main": [1]}},
			{"sections": {"main": [""]}}, {"sections": {"main": "bad"}}]:
		_assert(not lab.import_deck_json(JSON.stringify(invalid)) and lab.export_deck_json() == before and lab._deck_id == "old", "Invalid import is atomic")
	_assert(lab.import_deck_json(exported) and lab._deck_id == "" and lab._delete_btn.disabled, "Import creates a fresh draft")
	lab._saved_decks = [{"deckId": "saved", "formatId": "demo-2v2", "legal": true, "deck": {"sections": {"main": [cid]}}}]
	lab._on_saved_deck_selected(0)
	_assert(lab._format_id == "demo-2v2" and lab._deck_id == "saved" and not lab._delete_btn.disabled and "LEGAL" in lab._status_label.text, "Saved identity and format restored")
	lab.remove_card_from_deck(cid, "main")
	_assert("LEGAL" not in lab._status_label.text and not lab.validate_local_deck().is_empty(), "Removal invalidates legality and checks minimum")
	lab._format_meta = lab._format_meta.duplicate(true)
	var rule: Dictionary = lab._format_meta.deckRules.sections[0]
	rule.minCards = 1
	rule.maxCopiesPerCard = 1
	lab.add_card_to_deck(cid)
	lab.add_card_to_deck(cid)
	_assert(lab._sections.main == [cid] and lab.validate_local_deck().is_empty(), "Block excess copies")
	rule.allowedCardTypes = ["other"]
	lab.add_card_to_deck(cid)
	_assert("type" in lab._status_label.text and not lab.validate_local_deck().is_empty(), "Block disallowed type")
	rule.allowedCardTypes = []
	lab._format_meta.banlist[cid] = 0
	lab.remove_card_from_deck(cid, "main")
	lab.add_card_to_deck(cid)
	_assert(lab._sections.main.is_empty(), "Banlist overrides copy limit")
	lab._format_meta.banlist.clear()
	rule.maxCards = 1
	lab.add_card_to_deck(cid)
	lab.add_card_to_deck(cid)
	_assert("full" in lab._status_label.text, "Block overfull section")
	var launches := []
	lab.launch_deck_match.connect(func(_p, _f, _id, _mode, deck): launches.append(deck))
	lab._launch_test("bot")
	lab.remove_card_from_deck(cid, "main")
	_assert(launches[0].sections.main == [cid], "Launch snapshots live deck")
	lab._sections.extra = [cid]
	lab._on_format_changed(0)
	_assert(not lab._sections.has("extra"), "Format prunes obsolete sections")
	var service := _session()
	lab.session = service
	service.auth_token = "test"
	lab.save_current_deck()
	lab.refresh_saved_decks()
	lab.delete_current_deck()
	_assert(service.requests.back().payload.deckId == "saved", "Delete uses saved deck identity")
	lab.load_pack("missing")
	service.reply(0, {"deckId": "late", "legal": true})
	service.reply(1, {"decks": [{"deckId": "late"}]})
	service.reply(2, {})
	_assert(lab._sections.is_empty() and lab._deck_id == "" and lab._saved_decks.is_empty() and lab._delete_btn.disabled, "Pack change clears state and ignores late callbacks")
	lab.load_pack("demo-elements")
	lab._saved_decks = [{"deckId": "remove", "formatId": "demo-2v2", "deck": {"sections": {}}}]
	lab._on_saved_deck_selected(0)
	lab._delete_btn.pressed.emit()
	_assert(lab._delete_dialog.visible, "Delete button opens ConfirmationDialog")
	lab._delete_dialog.hide()
	lab._delete_dialog.confirmed.emit()
	service.reply(-1, {"deleted": true})
	_assert(lab._deck_id == "" and lab._delete_btn.disabled and service.requests.back().id == "tcg_deck_list", "Successful deletion clears identity and refreshes list")
	_assert(lab.import_deck_json(exported) and lab._format_id == "demo-1v1", "Import restores matching format")
	lab.save_current_deck()
	lab.import_deck_json(exported)
	service.reply(-1, {"deckId": "previous", "legal": true})
	_assert(lab._deck_id == "" and "LEGAL" not in lab._status_label.text, "Old save cannot claim a new draft")
	var catalog := {}
	for idx in range(41):
		var id := "item-%d" % idx
		catalog[id] = {"cardId": id}
	assets.register_client_pack({"manifest": {"packId": "large"}, "catalog": {"cards": catalog}})
	lab.load_pack("large")
	_assert(lab._catalog_grid.get_child_count() == 40 and lab._inspector._read_only, "Catalog immediately renders one page with read-only inspector")
	lab._next_btn.pressed.emit()
	_assert(lab._catalog_grid.get_child_count() == 1 and lab._next_btn.disabled, "Catalog final page")
	lab._search_edit.text = "item-20"
	lab._search_edit.text_changed.emit("item-20")
	_assert(not lab._search_timer.is_stopped() and lab._catalog_page == 1, "Search defers render")
	lab._search_timer.timeout.emit()
	_assert(lab._catalog_page == 0 and lab._catalog_grid.get_child_count() == 1, "Search resets pagination")
	service.queue_free()
	lab.queue_free()

func _test_replay_player(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	var player := ReplayPlayerScene.new()
	root.add_child(player)
	player.bind_services(null, i18n, assets, cos)
	var frames := [
		{"stepIndex": 0, "totalSteps": 1, "action": null, "projection": _make_sample_projection("1v1", "demo-elements", cid)},
		{"stepIndex": 1, "totalSteps": 1, "action": {"seatIndex": 0, "intent": {"kind": "end_turn"}}, "projection": _make_sample_projection("team_2v2", "demo-elements", cid)},
	]
	player.load_frames(frames)
	_assert(player._current_index == 0, "Replay starts at step 0")
	player.step_forward()
	_assert(player._current_index == 1, "Replay steps forward to step 1")
	player.step_back()
	_assert(player._current_index == 0, "Replay rewinds back to step 0")
	player.toggle_play()
	player.hide()
	player._process(1.0)
	_assert(not player._playing and player._current_index == 0, "Hidden replay pauses")
	player.load_frames([])
	_assert(player._surface._current_projection.is_empty() and player._status_label.text == "Step 0 / 0", "Empty replay clears surface")
	var service := _session()
	service.auth_token = "test"
	player.bind_services(service, i18n, assets, cos)
	player.refresh_replays()
	player.refresh_replays()
	service.reply(1, {"replays": [
		{"replayId": "new", "seatCount": 2},
		{"replayId": "four", "seatCount": 4},
		{"replayId": "pair", "participants": [{}, {}]},
		{"replayId": "unknown"},
	]})
	service.reply(0, {"replays": []})
	_assert(player._replays.size() == 4, "Ignore stale replay list")
	player._viewer_opt.select(4)
	player._on_replay_selected(0)
	_assert(player._viewer_opt.selected == 0 and service.requests.back().payload.viewerSeat == -1, "P4 switches to spectator before fetching two-seat replay")
	player._viewer_opt.select(2)
	player._viewer_opt.item_selected.emit(2)
	_assert(service.requests.back().payload.viewerSeat == 1, "Direct P2 selection requests seat index one")
	service.reply(2, {"frames": frames})
	_assert(player._frames.is_empty(), "Ignore stale frames")
	service.reply(3, {"frames": [null, frames[0]], "seatCount": 2})
	_assert(player._viewer_opt.item_count == 3 and player._viewer_opt.selected == 2 and player._frames.size() == 1, "Filter frames and retain valid perspective")
	_assert(player._inspector._read_only, "Replay inspector read-only")
	for idx in [2, 3]:
		player._on_replay_selected(1)
		service.reply(-1, {"frames": frames, "seatCount": 4})
		player._viewer_opt.select(4)
		player._on_replay_selected(idx)
		var request: Dictionary = service.requests.back()
		_assert(player._viewer_opt.selected == 0 and request.id == "tcg_replay_frames"
			and request.payload == {
				"replayId": player._replays[idx].replayId,
				"viewerKind": "spectator",
				"viewerSeat": -1,
				"startStep": 0,
				"maxFrames": 50,
				"includeLegalActions": false,
				"compactTopology": true,
			},
			"P4 switches to spectator for replay " + player._replays[idx].replayId)
	service.reply(-1, {"frames": null})
	_assert(player._frames.is_empty() and "Replay error" in player._action_label.text, "Malformed frame response clears loading")
	player.load_frames(frames)
	service.rpc_error.emit("tcg_replay_frames", "offline")
	_assert(player._frames.is_empty() and player._action_label.text == "Replay error: offline", "Replay failure clears prior view")
	player.load_frames(frames)
	service.rpc_error.emit("tcg_replay_list", "offline")
	_assert(player._frames.is_empty() and player._replays.is_empty(), "List failure clears replay state")
	service.queue_free()
	player.queue_free()

func _test_app_shell_boot() -> void:
	var packed: PackedScene = load("res://scenes/app_shell.tscn")
	_assert(packed != null, "res://scenes/app_shell.tscn loads cleanly")
	var shell := packed.instantiate() as AppShell
	shell.settings_path_override = SETTINGS
	shell.profile_path_override = PROFILE
	root.add_child(shell)
	_assert(shell.lobby_scene != null and shell.tabletop_scene != null, "AppShell creates Lobby & Tabletop")
	_assert(shell.deck_lab_scene != null and shell.replay_scene != null and shell.cosmetics_scene != null, "AppShell creates DeckLab, Replay, Cosmetics")
	shell.set_language("ja")
	_assert(shell.i18n.current_locale == "ja", "AppShell live-switches to Japanese")
	_assert(shell.lobby_scene._leave_room_btn.text == shell.i18n.tr_key("lobby.leave_room") and shell.deck_lab_scene._delete_btn.text == shell.i18n.tr_key("deck.delete") and shell.cosmetics_scene._square_check.text == shell.i18n.tr_key("table.square_cards"), "Language change refreshes scene controls")
	shell.set_language("zh")
	_assert(shell.i18n.current_locale == "zh", "AppShell live-switches to Chinese")
	shell.set_language("en")
	shell.session.ws_error.emit(1, "offline")
	_assert(shell._error_bar.visible and "offline" in shell._error_label.text, "Shell displays socket errors")
	shell._error_bar.get_child(0).get_child(1).pressed.emit()
	_assert(not shell._error_bar.visible, "Dismiss shared error")
	shell.session.rpc_error.emit("test", "failed")
	_assert(shell._error_bar.visible and "failed" in shell._error_label.text, "Shell displays RPC errors")
	shell.session.socket_disconnected.emit()
	_assert("Reconnecting" in shell._conn_badge.text, "Reconnect badge")
	shell.session.auto_reconnect = false
	shell.session.socket_disconnected.emit()
	_assert("Disconnected" in shell._conn_badge.text, "Disconnected badge")
	shell.session.socket_connected.emit()
	_assert("Connected" in shell._conn_badge.text, "Connected badge")
	shell.session.session_refreshed.emit("u1", "Tester")
	_assert("Tester" in shell._conn_badge.text and "Refreshed" in shell._conn_badge.text, "session_refreshed surfaces status in AppShell badge")
	shell.session.auth_failed.emit("test")
	_assert("Auth Failed" in shell._conn_badge.text, "Auth failure badge")
	shell.cosmetics_scene._asset_root_edit.text = "  "
	shell.cosmetics_scene._on_reload_art()
	_assert(shell.assets.asset_root == "user://asset-packs" and shell.cosmetics.settings_path == SETTINGS and shell.session.profile_path == PROFILE, "Isolated persistence and fallback root")
	shell.lobby_scene._handle_room_response({"roomCode": "WAIT"}, "multiplayer", "")
	shell._switch_page("cosmetics")
	_assert(shell.lobby_scene._waiting_room_code == "", "Tab change cancels polling")
	shell.cosmetics_scene._asset_root_edit.text = " user://test-art/// "
	shell.cosmetics_scene._on_reload_art()
	_assert(shell.assets.asset_root == "user://test-art", "Trim trailing separators on art reload")
	var service := _session()
	shell.session = service
	var draft := {"name": "draft", "sections": {"main": ["card"]}}
	shell.deck_lab_scene.launch_deck_match.emit("pack", "format", "saved", "bot", draft)
	var payload: Dictionary = service.requests.back().payload
	_assert(payload.deck == draft and not payload.has("deckId"), "Shell prefers live deck over saved ID")
	service.reply(-1, {"matchId": null})
	_assert(service.active_match_id == "" and shell.cosmetics_scene.visible, "Null match leaves current page intact")
	shell.deck_lab_scene.launch_deck_match.emit("pack", "format", "saved", "hotseat", {})
	_assert(service.requests.back().payload.deckId == "saved", "Shell supports saved deck fallback")
	service.reply(-1, {"matchId": "live", "roomCode": "ABC"})
	_assert(service.active_match_id == "live" and service.is_hotseat_mode and service.active_room_code == "ABC" and shell.tabletop_scene.visible, "Valid launch enters tabletop")
	service.queue_free()
	shell.queue_free()

func _test_utils() -> void:
	_assert(TcgUtils.as_nonempty_string(null) == "" and not TcgUtils.as_bool("false"), "Safe null and string coercion")
	var ref := {"entityId": "unit", "generation": 1}
	_assert(not TcgUtils.same_entity_ref(ref, {"entityId": "unit", "generation": 2}), "Different generations are distinct")
	_assert(TcgUtils.escape_bbcode("[b]") == "[lb]b]", "Escape markup")
	var act := {"intentKind": "move", "actionId": "a", "targetZoneId": "battle",
		"validTargetRefs": [ref], "validTargetTeams": ["B"], "requiresCost": {"suggestedRefs": [ref]}}
	_assert(TcgUtils.count_action_targets(act) == 2, "Count refs and teams together")
	act.validTargetSeats = [0, 1]
	_assert(TcgUtils.count_action_targets(act) == 4, "Count seat targets")
	var intent := TcgUtils.build_action_intent(act)
	_assert(intent.actionId == "a" and intent.targetZoneId == "battle", "Preserve action and zone")
	_assert(intent.paymentRefs == [ref] and not TcgUtils.build_action_intent(act, false).has("paymentRefs"), "Optional automatic payment")
	_assert(TcgUtils.is_loopback_url("https://[::1]:7350") and TcgUtils.is_loopback_url("http://localhost/"), "Recognize loopback")
	_assert(not TcgUtils.is_loopback_url("http://127.0.0.1.example") and not TcgUtils.is_loopback_url("http://localhost:99999"), "Reject invalid loopback hosts")

func _projection_frame(match_id: String, seat: int) -> String:
	var data := JSON.stringify({"viewer": {"kind": "seat", "seatIndex": seat}})
	return JSON.stringify({"match_data": {"match_id": match_id, "op_code": TcgSession.OP_PROJECTION,
		"data": Marshalls.utf8_to_base64(data)}})

func _test_session() -> void:
	var service := _session()
	var errors := []
	var frames := []
	service.ws_error.connect(func(code, msg): errors.append([code, msg]))
	service.projection_received.connect(func(p): frames.append(p))
	service.join_match("<null>")
	_assert(errors.size() == 1 and service.active_match_id == "", "Reject null match placeholder")
	service._handle_ws_frame(JSON.stringify({"error": {"code": 9, "message": "failed"}}))
	_assert(errors.back() == [9, "failed"], "Forward socket error frames")
	service.join_match("current", false, true)
	service._handle_ws_frame(_projection_frame("old", 1))
	_assert(frames.is_empty(), "Ignore old match frames")
	service.request_sync(1)
	_assert(service.pending_hotseat_seat == 1 and service.send_intent(1, {}) == "" and service.sent.size() == 1, "Seat request immediately locks actions")
	service._handle_ws_frame(_projection_frame("current", 0))
	_assert(frames.size() == 1 and service.pending_hotseat_seat == 1 and service.hotseat_view_seat == 0, "Old seat cannot unlock")
	service._handle_ws_frame(_projection_frame("current", 1))
	_assert(service.pending_hotseat_seat == -1 and service.hotseat_view_seat == 1 and service.send_intent(2, {}) != "", "Confirmed seat unlocks")
	service.auth_token = "old"
	service.authenticate_device("http://localhost:1", "test", "test-device")
	for child in service.get_children():
		if child is HTTPRequest:
			child.cancel_request()
	_assert(service.auth_token == "" and service.active_match_id == "", "Auth switch invalidates previous session immediately")
	service.free()

func _test_art_paths() -> void:
	var loader := PackAssetLoader.new()
	var manifest := {"packId": "test"}
	var card := {}
	loader.register_client_pack({"manifest": manifest, "catalog": {"cards": {"id": card}}})
	for invalid in ["../escape", "a\\b", "res://art", "<null>", "x\ny"]:
		manifest.assetNamespace = invalid
		_assert(loader.get_card_texture("test", "id") == null and loader._texture_cache.is_empty(), "Reject namespace " + invalid)
		manifest.assetNamespace = "test"
		card.artKey = invalid
		_assert(loader.get_card_texture("test", "id") == null and loader._texture_cache.is_empty(), "Reject art key " + invalid)
		card.artKey = "safe"
		_assert(loader.get_card_texture("test", "id", invalid) == null and loader._texture_cache.is_empty(), "Reject override " + invalid)
	var tmp_art_root := "user://art-paths-test-%d-%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	var tmp_ns_dir := ProjectSettings.globalize_path(tmp_art_root.path_join("test"))
	DirAccess.make_dir_recursive_absolute(tmp_ns_dir)
	var sample_img := Image.create(48, 48, false, Image.FORMAT_RGBA8)
	sample_img.fill(Color.STEEL_BLUE)
	for art_name in ["safe", "a", "b", "c"]:
		sample_img.save_png(tmp_ns_dir.path_join(art_name + ".png"))
	loader.asset_root = tmp_art_root
	for ns in ["", null]:
		loader.clear_texture_cache()
		manifest.assetNamespace = ns
		var loaded_ns_tex := loader.get_card_texture("test", "id")
		var keys := loader._texture_cache.keys()
		_assert(loaded_ns_tex != null and keys.size() == 1 and str(keys[0]).ends_with("/test/safe"), "Fallback namespace for %s" % ns)
	loader.clear_texture_cache()
	loader.max_texture_cache_entries = 2
	for key in ["a", "b", "a", "c"]:
		loader.get_card_texture("test", "id", key)
	var cache_keys := loader._texture_cache.keys()
	_assert(cache_keys.size() == 2 and str(cache_keys[0]).ends_with("/a") and str(cache_keys[1]).ends_with("/c"), "Evict least recently used art")
	_assert(loader.get_card_texture("test", "id", "missing_art") == null and loader._texture_cache.size() == 2 and loader._miss_cache.size() == 1,
		"Negative misses stay isolated in _miss_cache without evicting decoded _texture_cache")
	for art_name in ["safe", "a", "b", "c"]:
		DirAccess.remove_absolute(tmp_ns_dir.path_join(art_name + ".png"))
	DirAccess.remove_absolute(tmp_ns_dir)
	DirAccess.remove_absolute(ProjectSettings.globalize_path(tmp_art_root))

func _test_table_prompts(assets: PackAssetLoader) -> void:
	var service := _session()
	service.join_match("test")
	var table := TabletopScene.new()
	root.add_child(table)
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var prefs := CosmeticsManager.new()
	prefs.settings_path = SETTINGS
	prefs.sfx_muted = true
	table.bind_services(service, i18n, assets, prefs)
	table._last_projection = {"revision": 4, "viewer": {"kind": "seat", "seatIndex": 0}}
	var overlay := table._prompt_overlay
	var refs := [{"entityId": "r"}]
	var pay := {"promptId": "p", "kind": "pay_cost", "poolRefs": refs, "suggestedRefs": refs, "allowManualOverride": false}
	overlay.show_prompt(pay, i18n)
	_assert(overlay._options_box.get_child(0).disabled, "Mandatory cost selection is locked")
	overlay._submit_btn.pressed.emit()
	var intent: Dictionary = service.sent.back().payload.intent
	_assert(intent.paymentRefs == refs and not intent.has("selectedRefs"), "Payment sends paymentRefs only")
	pay = pay.duplicate(true)
	pay.promptId = "manual"
	pay.allowManualOverride = true
	overlay.show_prompt(pay, i18n, [], {}, assets, false)
	_assert(overlay.get_selected_refs().is_empty(), "Manual cost skips suggested selection")
	overlay.show_prompt({"promptId": "choice", "kind": "choose_option", "cancelable": true,
		"options": [{"id": "one", "payload": {"extra": 42}}]}, i18n)
	overlay._options_box.get_child(0).pressed.emit()
	intent = service.sent.back().payload.intent
	_assert(intent.optionId == "one" and intent.extra == 42, "Option merges payload")
	_assert(overlay._cancel_btn.visible, "Cancelable prompt shows cancel")
	overlay._cancel_btn.pressed.emit()
	_assert(service.sent.back().payload.intent.cancelled, "Cancel emits cancelled response")
	table._on_receipt({"result": "rejected", "code": "STALE_REVISION"})
	_assert(service.sent.back().opcode == TcgSession.OP_SYNC, "Stale revision resyncs")
	table._on_receipt({"result": "unexpected"})
	_assert("Unknown receipt result" in table._inspector._log_box.get_parsed_text(), "Unknown receipt logs warning")
	table._last_projection.gameOver = {"reason": "complete"}
	table._rerender()
	var rematch := table._inspector._rematch_btn
	_assert(not rematch.visible and rematch.disabled, "Series boards hide and disable rematch")
	service.active_room_code = "ABC"
	table._rerender()
	_assert(rematch.visible and not rematch.disabled, "Private rooms enable rematch after game over")
	table.queue_free()
	service.queue_free()

func _test_lobby(assets: PackAssetLoader) -> void:
	var lobby := LobbyScene.new()
	root.add_child(lobby)
	var service := _session()
	service.user_id = "me"
	lobby.bind_services(service, TcgI18n.new(), assets)
	var joins := []
	var banners := []
	lobby.enter_match.connect(func(mid, spec, hotseat, code): joins.append([mid, spec, hotseat, code]))
	lobby.series_banner_updated.connect(func(msg): banners.append(msg))
	lobby._handle_room_response({"matchId": null, "roomCode": "ABC", "seats": [{"ready": true}, {}]}, "multiplayer", "")
	_assert(joins.is_empty() and lobby._waiting_room_code == "ABC" and "1/2 ready" in lobby._room_info_label.text, "Null match waits with ready count")
	_assert(lobby._leave_room_btn.visible and not lobby._room_poll_timer.is_stopped(), "Waiting starts polling")
	lobby._poll_room()
	lobby._leave_room_btn.pressed.emit()
	service.reply(0, {"matchId": "late"})
	_assert(joins.is_empty() and lobby._room_poll_timer.is_stopped() and not lobby._leave_room_btn.visible and lobby._waiting_room_code == "", "Leaving discards late poll")
	lobby._handle_room_response({"matchId": null}, "multiplayer", "ABC")
	lobby._poll_room()
	service.reply(1, {"matchId": "ready"})
	_assert(joins == [["ready", false, false, "ABC"]] and lobby._room_poll_timer.is_stopped(), "Poll enters ready match once")
	lobby._packs_summary = [{"packId": "old"}, {"packId": "new", "formats": [{"formatId": "x"}, {"formatId": "y"}],
		"presets": [{"id": "all"}, {"id": "x", "formatIds": ["x"]}]}]
	lobby._pack_opt.add_item("old")
	lobby._pack_opt.add_item("new")
	lobby._on_pack_changed(0)
	lobby._pack_opt.select(1)
	lobby._on_pack_changed(1)
	service.reply(5, {"decks": [{"deckId": "y", "formatId": "y", "legal": true}, {"legal": "false"}]})
	service.reply(2, {"manifest": {"packId": "old"}})
	service.reply(3, {"decks": []})
	_assert(assets.get_pack("old").is_empty() and lobby._deck_opt.item_count == 2 and lobby._deck_opt.get_item_metadata(1).id == "x", "Reject stale packs and mismatched saved decks")
	lobby._format_opt.select(1)
	lobby._on_format_changed(1)
	_assert(lobby._deck_opt.item_count == 2 and lobby._deck_opt.get_item_metadata(1).id == "y", "Format change filters presets and saved decks")
	lobby._on_create_series()
	_assert(service.requests.back().payload.boardCount == 3, "Series defaults to three boards")
	_assert(service.requests.back().payload.formatId == "y", "Missing series metadata preserves selection")
	service.reply(-1, {"seriesCode": "CODE", "boards": [{"teamAUserId": "me", "matchId": "a"}, {"boardIndex": 1, "teamBUserId": "other", "matchId": "b"}]})
	lobby._series_team_opt.select(1)
	lobby._series_board_idx_opt.select(1)
	lobby._join_series_btn.pressed.emit()
	var req: Dictionary = service.requests.back().payload
	_assert(req.team == "B" and req.boardIndex == 1 and req.seriesCode == "CODE" and req.presetId == "all", "Join selected board with deck")
	for row in lobby._series_boards_box.get_children():
		row.get_child(1).pressed.emit()
	_assert(joins.slice(1) == [["a", false, false, ""], ["b", true, false, ""]] and "Board 2" in banners.back(), "Join own board and spectate other board with banner")
	service.rpc_error.emit("tcg_series_status", "NOT_SERIES_MEMBER")
	_assert("Join Team Series first" in lobby._series_info_label.text, "Inspect failure explains membership")
	lobby._packs_summary[1].formats = [
		{"formatId": "y", "roomKind": "single_table"},
		{"formatId": "pair", "roomKind": "team_series", "parallelBoards": 2},
		{"formatId": "trio", "roomKind": "team_series", "parallelBoards": 3},
	]
	lobby._on_create_series()
	_assert(service.requests.back().payload.formatId == "trio", "Three boards select 3on3")
	lobby._series_board_count_opt.select(0)
	lobby._on_create_series()
	_assert(service.requests.back().payload.formatId == "pair" and service.requests.back().payload.boardCount == 2, "Two boards select 2on2")
	lobby._selected_format_id = "trio"
	lobby._on_create_series()
	_assert(service.requests.back().payload.formatId == "trio", "Explicit series selection takes priority")
	lobby._selected_format_id = "y"
	lobby._pack_opt.select(0)
	lobby._packs_summary[1].formats[1].parallelBoards = 3
	lobby._on_create_series()
	_assert(service.requests.back().payload.formatId == "pair", "Stale pack index and unmatched count use first series format")
	service.session_refreshed.emit("me", "RefreshedUser")
	_assert("RefreshedUser" in lobby._status_label.text, "LobbyScene surfaces session_refreshed status")
	service.socket_disconnected.emit()
	_assert("Reconnecting" in lobby._status_label.text, "LobbyScene surfaces socket_disconnected reconnect status")
	lobby.bind_services(service, TcgI18n.new(), assets)
	_assert(service.session_refreshed.get_connections().size() == 1, "LobbyScene disconnects prior session handlers on rebind")
	lobby.queue_free()
	service.queue_free()

func _make_test_jwt(uid: String, usn: String, exp_unix: int) -> String:
	var header := Marshalls.utf8_to_base64(JSON.stringify({"alg": "HS256", "typ": "JWT"})).trim_suffix("=").replace("+", "-").replace("/", "_")
	var claims := {"uid": uid, "usn": usn}
	if exp_unix > 0:
		claims["exp"] = exp_unix
	var body := Marshalls.utf8_to_base64(JSON.stringify(claims)).trim_suffix("=").replace("+", "-").replace("/", "_")
	return "%s.%s.sig" % [header, body]

func _rpc_ok_raw(value: Variant) -> PackedByteArray:
	return JSON.stringify({"payload": JSON.stringify({"ok": true, "value": value})}).to_utf8_buffer()

func _test_session_renewal() -> void:
	var now := int(Time.get_unix_time_from_system())
	var s := TcgSession.new()
	s.profile_path = PROFILE
	s.base_http_url = "http://127.0.0.1:7350"
	s.server_key = "defaultkey"
	s.device_id = "dev-renew"
	root.add_child(s)

	# 1. is_token_expiring_soon checks
	s.auth_token = ""
	_assert(s.is_token_expiring_soon(), "Empty auth_token counts as expiring soon")
	s.auth_token = "opaque-no-exp"
	s.auth_expires_at_unix = 0
	_assert(not s.is_token_expiring_soon(), "Token without exp claim does not trigger proactive refresh")
	s.auth_token = _make_test_jwt("u-1", "P1", now + 5)
	s._decode_jwt_identity(s.auth_token)
	_assert(s.is_token_expiring_soon(15), "Token within 15s skew is expiring soon")
	_assert(not s.is_token_expiring_soon(1), "Token outside 1s skew is not expiring soon")

	# 2. Proactive refresh + concurrent RPC coalescing
	var http_calls: Array = []
	s._request_executor = func(url: String, headers: PackedStringArray, _method: int, body: String, cb: Callable) -> void:
		http_calls.append({"url": url, "headers": headers, "body": body, "cb": cb})
	s.refresh_token = "rt-1"
	var sig_counts := {"authed": 0, "refreshed": 0}
	s.authenticated.connect(func(_u: String, _n: String) -> void: sig_counts["authed"] += 1)
	s.session_refreshed.connect(func(_u: String, _n: String) -> void: sig_counts["refreshed"] += 1)

	var rpc_results: Array = []
	s.call_rpc("tcg_list_packs", {"a": 1}, func(v: Variant) -> void: rpc_results.append(["r1", v]))
	s.call_rpc("tcg_deck_list", {"b": 2}, func(v: Variant) -> void: rpc_results.append(["r2", v]))
	_assert(http_calls.size() == 1 and http_calls[0]["url"].ends_with("/v2/account/session/refresh"),
		"Concurrent RPCs with expiring token coalesce into one /v2/account/session/refresh request")
	var fresh_jwt := _make_test_jwt("u-1", "P1", now + 3600)
	http_calls[0]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), JSON.stringify({"token": fresh_jwt, "refresh_token": "rt-2"}).to_utf8_buffer())
	_assert(sig_counts["refreshed"] == 1 and sig_counts["authed"] == 0 and s.refresh_token == "rt-2", "session_refreshed emitted once without authenticated")
	_assert(http_calls.size() == 3 and http_calls[1]["url"].ends_with("/v2/rpc/tcg_list_packs") and http_calls[2]["url"].ends_with("/v2/rpc/tcg_deck_list"),
		"Both queued RPCs dispatch after single-flight refresh")
	http_calls[1]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), _rpc_ok_raw({"packs": []}))
	http_calls[2]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), _rpc_ok_raw({"decks": []}))
	_assert(rpc_results.size() == 2, "Both coalesced RPC callbacks received results")

	# 3. 401 retry once & stop after 1 retry
	http_calls.clear()
	rpc_results.clear()
	var rpc_errs: Array = []
	s.rpc_error.connect(func(id: String, msg: String) -> void: rpc_errs.append([id, msg]))
	s.call_rpc("tcg_get_pack", {}, func(v: Variant) -> void: rpc_results.append(v))
	_assert(http_calls.size() == 1, "Fresh token dispatches RPC directly")
	http_calls[0]["cb"].call(HTTPRequest.RESULT_SUCCESS, 401, PackedStringArray(), "Unauthorized".to_utf8_buffer())
	_assert(http_calls.size() == 2 and http_calls[1]["url"].ends_with("/v2/account/session/refresh"), "HTTP 401 triggers refresh")
	var jwt3 := _make_test_jwt("u-1", "P1", now + 3600)
	http_calls[1]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), JSON.stringify({"token": jwt3, "refresh_token": "rt-3"}).to_utf8_buffer())
	_assert(http_calls.size() == 3 and http_calls[2]["url"].ends_with("/v2/rpc/tcg_get_pack"), "HTTP 401 retries RPC once")
	http_calls[2]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), _rpc_ok_raw({"packId": "p1"}))
	_assert(rpc_results.size() == 1 and rpc_results[0].get("packId") == "p1", "401 retry delivers value")

	http_calls.clear()
	s.call_rpc("tcg_get_pack", {}, func(_v: Variant) -> void: pass)
	http_calls[0]["cb"].call(HTTPRequest.RESULT_SUCCESS, 401, PackedStringArray(), "Unauthorized".to_utf8_buffer())
	http_calls[1]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), JSON.stringify({"token": jwt3, "refresh_token": "rt-4"}).to_utf8_buffer())
	http_calls[2]["cb"].call(HTTPRequest.RESULT_SUCCESS, 401, PackedStringArray(), "Still Unauthorized".to_utf8_buffer())
	_assert(http_calls.size() == 3 and rpc_errs.size() == 1 and "401" in rpc_errs[0][1], "Second 401 fails without looping")

	# 4. Refresh failure falls back to device auth in-place without resetting match
	http_calls.clear()
	s.active_match_id = "match-keep"
	s.auth_token = ""
	s.refresh_session()
	_assert(http_calls.size() == 1 and http_calls[0]["url"].ends_with("/v2/account/session/refresh"), "Starts with session/refresh")
	http_calls[0]["cb"].call(HTTPRequest.RESULT_SUCCESS, 401, PackedStringArray(), "Expired".to_utf8_buffer())
	_assert(http_calls.size() == 2 and http_calls[1]["url"].ends_with("/v2/account/authenticate/device?create=true"),
		"Falls back to device auth on refresh failure")
	var jwt4 := _make_test_jwt("u-1", "P1", now + 3600)
	http_calls[1]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), JSON.stringify({"token": jwt4, "refresh_token": "rt-5"}).to_utf8_buffer())
	_assert(s.active_match_id == "match-keep" and sig_counts["authed"] == 0 and sig_counts["refreshed"] == 4,
		"In-place device fallback preserves match state and emits session_refreshed instead of authenticated")

	# 5. WS reconnect & endpoint-switch cancellation
	s.auth_token = ""
	_assert(s._can_reconnect(), "_can_reconnect allows reconnect when renewal credentials exist")
	s.connect_socket()
	_assert(s._pending_ws_connect and http_calls.size() == 3, "connect_socket refreshes before opening WS when token empty/expiring")
	s.authenticate_device("http://127.0.0.1:7351", "otherkey", "dev-other")
	_assert(not s._pending_ws_connect and not s._refresh_in_flight, "Endpoint switch clears in-flight refresh")
	var prev_token := s.auth_token
	http_calls[2]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), JSON.stringify({"token": jwt4}).to_utf8_buffer())
	_assert(s.auth_token == prev_token, "Stale refresh ignored after endpoint switch")
	s.free()

func _test_chunked_replay(assets: PackAssetLoader) -> void:
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	var player := ReplayPlayerScene.new()
	root.add_child(player)
	var service := _session()
	service.auth_token = "test"
	player.bind_services(service, i18n, assets, cos)

	var proj0 := _make_sample_projection("1v1", "demo-elements", cid)
	var shared_topo: Dictionary = proj0["topology"].duplicate(true)
	proj0.erase("topology")
	var proj1 := _make_sample_projection("1v1", "demo-elements", cid)
	proj1.erase("topology")
	var proj2 := _make_sample_projection("1v1", "demo-elements", cid)
	proj2.erase("topology")

	player._replays = [{"replayId": "chunked-r", "seatCount": 4, "participants": ["u1", "u2"]}]
	player._on_replay_selected(0)
	_assert(player._viewer_opt.item_count == 5, "summary.seatCount preferred over participants.size()")
	var req0: Dictionary = service.requests.back()
	_assert(req0.payload.startStep == 0 and req0.payload.maxFrames == 50 and req0.payload.includeLegalActions == false and req0.payload.compactTopology == true,
		"First chunk requests startStep=0, maxFrames=50, includeLegalActions=false, compactTopology=true")

	service.reply(service.requests.size() - 1, {
		"replayId": "chunked-r",
		"seatCount": 2,
		"totalFrames": 3,
		"startStep": 0,
		"nextStartStep": 2,
		"truncated": true,
		"topology": shared_topo,
		"frames": [
			{"stepIndex": 0, "action": null, "projection": proj0},
			{"stepIndex": 1, "action": {"seatIndex": 0, "intent": {"kind": "end_turn"}}, "projection": proj1},
		],
	})
	_assert("loading 2/3" in player._status_label.text, "Status label shows chunk loading progress while truncated")
	_assert(player._frames.size() == 2 and player._frames[0].projection.get("topology") == shared_topo,
		"Chunk 0 is immediately playable with chunk-level topology re-attached")
	player.step_forward()
	_assert(player._current_index == 1 and service.requests.back().payload.startStep == 2,
		"Playable after chunk 0 while fetching nextStartStep=2")

	var req_count_before_final := service.requests.size()
	service.reply(req_count_before_final - 1, {
		"replayId": "chunked-r",
		"seatCount": 2,
		"totalFrames": 3,
		"startStep": 2,
		"nextStartStep": 3,
		"truncated": false,
		"frames": [
			{"stepIndex": 2, "action": {"seatIndex": 1, "intent": {"kind": "pass"}}, "projection": proj2},
		],
	})
	_assert(player._frames.size() == 3 and player._current_index == 1 and player._frames[2].projection.get("topology") == shared_topo,
		"Chunk 1 appends progressively without resetting current frame and re-attaches topology")
	_assert(service.requests.size() == req_count_before_final,
		"No extra tcg_replay_frames RPC queued after terminal chunk (truncated=false, nextStartStep=totalFrames)")
	_assert("loading" not in player._status_label.text and player._status_label.text == "Step 1 / 2",
		"Terminal chunk clears loading suffix from status label")

	# Keyboard shortcuts & transport button ergonomics
	var ev_right := InputEventKey.new()
	ev_right.keycode = KEY_RIGHT
	ev_right.pressed = true
	player._unhandled_input(ev_right)
	_assert(player._current_index == 2 and player._step_fwd_btn.disabled, "KEY_RIGHT steps forward and disables next at last frame")
	var ev_home := InputEventKey.new()
	ev_home.keycode = KEY_HOME
	ev_home.pressed = true
	player._unhandled_input(ev_home)
	_assert(player._current_index == 0 and player._step_back_btn.disabled, "KEY_HOME rewinds to step 0 and disables back")
	var ev_end := InputEventKey.new()
	ev_end.keycode = KEY_END
	ev_end.pressed = true
	player._unhandled_input(ev_end)
	_assert(player._current_index == 2, "KEY_END jumps to final step")
	var ev_space := InputEventKey.new()
	ev_space.keycode = KEY_SPACE
	ev_space.pressed = true
	player._unhandled_input(ev_space)
	_assert(player._playing, "KEY_SPACE toggles replay playback")
	player.pause_playback()

	# Cancellation via _load_seq when switching perspective mid-chunk
	player._on_replay_selected(0)
	var stale_idx := service.requests.size() - 1
	service.reply(stale_idx, {"seatCount": 2, "startStep": 0, "nextStartStep": 2, "truncated": true, "topology": shared_topo, "frames": [{"projection": proj0.duplicate(true)}]})
	var stale_chunk2_idx := service.requests.size() - 1
	player._viewer_opt.select(1)
	player._viewer_opt.item_selected.emit(1)
	service.reply(stale_chunk2_idx, {"seatCount": 2, "startStep": 2, "nextStartStep": 3, "truncated": false, "frames": [{"projection": proj1.duplicate(true)}, {"projection": proj2.duplicate(true)}]})
	_assert(player._frames.is_empty(), "Stale chunk callback ignored after perspective switch (_load_seq)")

	# textures_cleared signal connects/disconnects properly
	var prior_assets := PackAssetLoader.new()
	player.bind_services(service, i18n, prior_assets, cos)
	_assert(prior_assets.textures_cleared.is_connected(player.refresh_locale), "ReplayPlayerScene connects textures_cleared")
	player.bind_services(service, i18n, assets, cos)
	_assert(not prior_assets.textures_cleared.is_connected(player.refresh_locale) and assets.textures_cleared.is_connected(player.refresh_locale),
		"ReplayPlayerScene disconnects prior assets on rebind")
	service.queue_free()
	player.queue_free()

func _test_tabletop_waiting_status(assets: PackAssetLoader) -> void:
	var service := _session()
	service.join_match("wait-m")
	var table := TabletopScene.new()
	root.add_child(table)
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var prior_assets := PackAssetLoader.new()
	table.bind_services(service, i18n, prior_assets, cos)
	_assert(prior_assets.textures_cleared.is_connected(table.refresh_locale), "TabletopScene connects textures_cleared")
	table.bind_services(service, i18n, assets, cos)
	_assert(not prior_assets.textures_cleared.is_connected(table.refresh_locale) and assets.textures_cleared.is_connected(table.refresh_locale),
		"TabletopScene disconnects prior assets on rebind")
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	var proj := _make_sample_projection("1v1", "demo-elements", cid)
	table.apply_projection(proj)
	_assert(table._wait_banner.visible and table._wait_label.text == i18n.tr_key("table.waiting_opponent"),
		"TabletopScene shows waiting-for-opponent/bot banner when no prompt or actions")
	i18n.set_locale("ja")
	assets.textures_cleared.emit()
	_assert(table._wait_label.text == i18n.tr_key("table.waiting_opponent"), "textures_cleared refreshes waiting status locale")
	i18n.set_locale("en")
	var with_act := proj.duplicate(true)
	with_act["legalActions"] = {"actions": [{"intentKind": "pass"}]}
	table.apply_projection(with_act)
	_assert(not table._wait_banner.visible, "Waiting banner hides when actions exist")
	var over := proj.duplicate(true)
	over["gameOver"] = {"reason": "complete"}
	table.apply_projection(over)
	_assert(not table._wait_banner.visible, "Waiting banner hides on gameOver")
	table.queue_free()
	service.queue_free()

func _test_pr12_fixes(assets: PackAssetLoader) -> void:
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS

	# 1. TcgUtils fixes: empty-string fallback, team-scoped owner_only, empty {} zone vs missing zoneId spec
	var team_proj := {
		"viewer": {"kind": "seat", "seatIndex": 0},
		"seats": [
			{"seatIndex": 0, "teamId": ""},
			{"seatIndex": 1, "teamId": "team-a"},
			{"seatIndex": 2, "teamId": "team-b"},
		],
		"teams": [
			{"teamId": "team-a", "seats": [0, 1]},
			{"teamId": "team-b", "seats": [2]},
		],
		"topology": {"cardZones": [{"visibility": "hidden"}]},
	}
	var synth_teams := TcgUtils.projection_teams({"seats": [{"seatIndex": 0, "teamId": ""}]})
	_assert(synth_teams[0]["teamId"] == "seat-0", "Empty-string teamId falls back to seat-0")
	_assert(not TcgUtils.is_zone_concealed(team_proj, {"zoneId": "shared-secret", "ownerScope": "team", "teamId": "team-a", "visibility": "owner_only"}),
		"Team-scoped owner_only zone is visible to own team members")
	_assert(TcgUtils.is_zone_concealed(team_proj, {"zoneId": "shared-secret", "ownerScope": "team", "teamId": "team-b", "visibility": "owner_only"}),
		"Team-scoped owner_only zone is concealed from opposing team")
	_assert(TcgUtils.is_zone_concealed(team_proj, {"zoneId": "hand", "ownerScope": "seat", "ownerSeat": 1, "teamId": "team-a", "visibility": "owner_only"}),
		"Seat-scoped owner_only zone remains concealed from teammate")
	_assert(not TcgUtils.is_zone_concealed(team_proj, {}),
		"Empty {} zone does not match malformed spec missing zoneId")

	# 2. PackAssetLoader JPEG standalone markers + 0xff fill bytes
	var jpg_root := "user://jpg-test-%d-%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	var jpg_dir := ProjectSettings.globalize_path(jpg_root.path_join("jpack"))
	DirAccess.make_dir_recursive_absolute(jpg_dir)
	var img := Image.create(48, 48, false, Image.FORMAT_RGB8)
	img.fill(Color.DARK_GREEN)
	var base_jpg := img.save_jpg_to_buffer()
	var comment := "MultiTCG.local-render.v1:test\n".to_utf8_buffer()
	var jf := FileAccess.open(jpg_dir.path_join("marker.jpg"), FileAccess.WRITE)
	jf.store_buffer(base_jpg.slice(0, 2))
	jf.store_buffer(PackedByteArray([0xff, 0xff, 0xfe, 0, comment.size() + 2]))
	jf.store_buffer(comment)
	jf.store_buffer(base_jpg.slice(2))
	jf.close()
	var jloader := PackAssetLoader.new()
	jloader.asset_root = jpg_root
	jloader.register_client_pack({"manifest": {"packId": "jpack"}, "catalog": {"cards": {"m": {"cardId": "m", "artKey": "marker"}}}})
	var jtex := jloader.get_card_texture("jpack", "m")
	_assert(jtex != null and PackAssetLoader.is_text_render(jtex), "JPEG parser skips 0xff fill bytes to detect COM")
	var standalone_path := jpg_dir.path_join("standalone.jpg")
	var sf := FileAccess.open(standalone_path, FileAccess.WRITE)
	sf.store_buffer(PackedByteArray([0xff, 0xd8, 0xff, 0x01, 0xff, 0xd0, 0xff, 0xd8, 0xff, 0xff, 0xfe, 0, comment.size() + 2]))
	sf.store_buffer(comment)
	sf.store_buffer(PackedByteArray([0xff, 0xd9]))
	sf.close()
	_assert(jloader._has_text_render_comment(standalone_path), "JPEG parser skips standalone markers 0x01 and 0xd0..0xd8 before COM")
	var trunc_path := jpg_dir.path_join("trunc.jpg")
	var tf := FileAccess.open(trunc_path, FileAccess.WRITE)
	tf.store_buffer(PackedByteArray([0xff, 0xd8, 0xff, 0xff, 0xfe]))
	tf.close()
	_assert(not jloader._has_text_render_comment(trunc_path), "JPEG parser safely guards EOF after 0xff fill bytes")
	DirAccess.remove_absolute(standalone_path)
	DirAccess.remove_absolute(trunc_path)
	DirAccess.remove_absolute(jpg_dir.path_join("marker.jpg"))
	DirAccess.remove_absolute(jpg_dir)
	DirAccess.remove_absolute(ProjectSettings.globalize_path(jpg_root))

	# 3. CardView hidden attachment & invisible label clear
	var cv := CardView.new()
	root.add_child(cv)
	cv.setup("demo-elements", {"ref": {"entityId": "u1"}, "cardId": cid, "attachments": [{"hidden": true}]}, i18n, assets, cos)
	_assert("Face-Down Card" in cv._attach_label.text, "Hidden attachment displays Face-Down Card directly")
	cv.setup("demo-elements", {"ref": {"entityId": "u1"}, "hidden": true}, i18n, assets, cos)
	_assert(cv._title_label.text == "" and cv._attach_label.text == "" and not cv._attach_strip.visible,
		"Reusing CardView as hidden clears invisible label text")
	cv.queue_free()

	# 4. PromptOverlay deck search candidateMeta (with orientation: face_down) & InspectorPanel persistence + art dialog close
	var overlay := PromptOverlay.new()
	root.add_child(overlay)
	var deck_proj := _make_sample_projection("1v1", "demo-elements", cid)
	deck_proj["matchId"] = "m-1"
	deck_proj["zones"].append({"zoneId": "deck", "ownerSeat": 0, "visibility": "hidden", "count": 2, "entities": []})
	var search_prompt := {
		"promptId": "deck-search",
		"kind": "select_entities",
		"label": {"en": "Search Deck"},
		"min": 0,
		"max": 1,
		"candidateRefs": [{"entityId": "d-1"}],
		"candidateMeta": {"d-1": {"cardId": cid, "zoneId": "deck", "ownerSeat": 0, "orientation": "face_down"}},
	}
	deck_proj["legalActions"] = {"prompt": search_prompt, "actions": []}
	overlay.show_prompt(search_prompt, i18n, [], deck_proj, assets)
	var deck_cb := overlay._options_box.get_child(0) as CheckBox
	var cname := i18n.resolve_text(assets.get_card_meta("demo-elements", cid).get("name", cid))
	_assert(cname in deck_cb.text, "PromptOverlay displays visible server candidateMeta for deck search even with orientation=face_down")
	overlay.queue_free()

	var shell := AppShell.new()
	shell.settings_path_override = SETTINGS
	shell.profile_path_override = PROFILE
	var desktop := _desktop(shell)
	shell.assets.register_client_pack(assets.get_pack("demo-elements"))
	var insp := shell.tabletop_scene._inspector
	shell._switch_page("tabletop")
	shell.tabletop_scene.apply_projection(deck_proj)
	await process_frame
	insp.inspect_card("demo-elements", {"ref": {"entityId": "d-1"}, "cardId": cid}, assets.get_card_meta("demo-elements", cid))
	_assert(insp._card_name.text == cname, "Inspector inspects deck search card")
	insp.update_match_state(deck_proj, false, 0)
	_assert(insp._card_name.text == cname, "Inspector preserves inspection for active prompt candidateMeta with same viewer & promptId")
	var next_match_proj := deck_proj.duplicate(true)
	next_match_proj["matchId"] = "m-2"
	insp.update_match_state(next_match_proj, false, 0)
	_assert(insp._card_name.text != cname, "Inspector clears inspection on matchId change")

	var art_img := Image.create(20, 20, false, Image.FORMAT_RGB8)
	var art_tex := ImageTexture.create_from_image(art_img)
	insp._art_preview.texture = art_tex
	insp._enlarge_art()
	_assert(insp._art_dialog.visible and insp._large_art.texture == art_tex, "Enlarged art dialog opens")
	insp.set_interaction_locked(true)
	_assert(not insp._art_dialog.visible and insp._large_art.texture == null, "set_interaction_locked(true) closes art dialog and clears texture")
	insp.set_interaction_locked(false)
	insp._art_preview.texture = art_tex
	insp._enlarge_art()
	insp.hide()
	_assert(not insp._art_dialog.visible and insp._large_art.texture == null, "Hiding InspectorPanel closes art dialog and clears texture (NOTIFICATION_VISIBILITY_CHANGED)")
	insp.show()
	insp._art_preview.texture = art_tex
	insp._enlarge_art()
	shell._switch_page("lobby")
	_assert(not insp._art_dialog.visible and insp._large_art.texture == null, "AppShell._switch_page closes art dialog and clears texture")
	desktop.queue_free()

	# 5. CardTableSurface PR #12 fixes: shared band, null visibility/ownerScope, 4P FFA vertical fit, hand_panel visibility, teammate hand per-card + multi-mate + click, multi-action drop
	var surface := CardTableSurface.new()
	var s_desktop := _desktop(surface)
	var ffa4 := {
		"packId": "demo-elements",
		"turnNumber": 1,
		"phase": "main",
		"revision": 1,
		"viewer": {"kind": "seat", "seatIndex": 0},
		"topology": {
			"layoutMode": "ffa_ring",
			"seatCount": 4,
			"cardZones": [
				{"zoneId": "", "anchor": "front_row"},
				{"anchor": "front_row"},
				{"zoneId": "secret", "anchor": "front_row", "visibility": "hidden"},
				{"zoneId": "shared_row", "label": {"en": "Shared Row"}, "owner": "shared", "visibility": null, "anchor": "front_row"},
				{"zoneId": "front", "label": {"en": "Front"}, "owner": "seat", "visibility": "public", "anchor": "front_row"},
				{"zoneId": "back", "label": {"en": "Back"}, "owner": "seat", "visibility": "public", "anchor": "back_row"},
			],
		},
		"seats": [{"seatIndex": 0}, {"seatIndex": 1}, {"seatIndex": 2}, {"seatIndex": 3}],
		"teams": [
			{"teamId": "seat-0", "seats": [0]},
			{"teamId": "seat-1", "seats": [1]},
			{"teamId": "seat-2", "seats": [2]},
			{"teamId": "seat-3", "seats": [3]},
		],
		"zones": [
			{"zoneId": "shared_row", "ownerScope": "shared", "visibility": null, "entities": [{"ref": {"entityId": "sh-1"}, "cardId": cid}]},
			{"zoneId": "secret", "ownerScope": "seat", "ownerSeat": 0, "entities": [{"ref": {"entityId": "sec-1"}, "cardId": cid}]},
			{"zoneId": "shields", "ownerSeat": 1, "count": 4, "entities": []},
			{"zoneId": "front", "ownerScope": null, "ownerSeat": 0, "entities": [{"ref": {"entityId": "f-0"}, "cardId": cid}]},
			{"zoneId": "back", "ownerSeat": 0, "entities": [{"ref": {"entityId": "b-0"}, "cardId": cid}]},
			{"zoneId": "front", "ownerSeat": 1, "entities": [{"ref": {"entityId": "f-1"}, "cardId": cid}]},
			{"zoneId": "back", "ownerSeat": 1, "entities": [{"ref": {"entityId": "b-1"}, "cardId": cid}]},
			{"zoneId": "front", "ownerSeat": 2, "entities": [{"ref": {"entityId": "f-2"}, "cardId": cid}]},
			{"zoneId": "back", "ownerSeat": 2, "entities": [{"ref": {"entityId": "b-2"}, "cardId": cid}]},
			{"zoneId": "front", "ownerSeat": 3, "entities": [{"ref": {"entityId": "f-3"}, "cardId": cid}]},
			{"zoneId": "back", "ownerSeat": 3, "entities": [{"ref": {"entityId": "b-3"}, "cardId": cid}]},
			{"zoneId": "hand", "ownerSeat": 0, "count": 1, "entities": [{"ref": {"entityId": "h-0"}, "cardId": cid, "hidden": false}]},
		],
		"legalActions": {
			"actions": [
				{"intentKind": "pair_a", "sourceRef": {"entityId": "h-0"}, "validTargetRefs": [{"entityId": "f-0"}], "label": {"en": "Pair A"}},
				{"intentKind": "pair_b", "sourceRef": {"entityId": "h-0"}, "validTargetRefs": [{"entityId": "f-0"}], "label": {"en": "Pair B"}},
			],
		},
	}
	surface.render_projection(ffa4, i18n, assets, cos, [], {}, false)
	await process_frame
	await process_frame
	_assert(surface._shared_panel.visible and _card_by_id(surface, "sh-1") != null, "Shared public field row renders in dedicated shared band")
	_assert(_card_by_id(surface, "sec-1") == null, "Non-public field spec filtered out")
	_assert(surface._hand_panel.visible, "Hand panel visible for seat viewer")
	_assert(_visible_labels(surface).any(func(lbl): return "Shields: 4" in lbl), "owner_seat resolves seat-keyed shields even when projection.teams present")
	var all_fit_x := true
	for card in _visible_cards(surface):
		var rect := card.get_global_rect()
		var parent := card.get_parent()
		while parent is Control:
			var pctrl := parent as Control
			if pctrl.clip_contents:
				var prect := pctrl.get_global_rect()
				if rect.position.x < prect.position.x - 0.5 or rect.end.x > prect.end.x + 0.5:
					all_fit_x = false
			parent = parent.get_parent()
		if rect.position.x < 0.0 or rect.end.x > s_desktop.size.x:
			all_fit_x = false
	_assert(all_fit_x, "4P FFA multi-row cards fit horizontally inside 1424x824 desktop bounds without clipping")

	# Multi-action drop opens _action_bar instead of silently firing first
	var drop_intents: Array = []
	surface.action_triggered.connect(func(intent: Dictionary) -> void: drop_intents.append(intent))
	var hand_cv := _card_by_id(surface, "h-0")
	hand_cv.card_dropped_on_entity.emit({"entity": {"ref": {"entityId": "h-0"}}}, {"ref": {"entityId": "f-0"}})
	_assert(drop_intents.is_empty() and surface._action_bar.visible and surface._action_bar.get_child_count() >= 2,
		"Multi-action drag-drop opens _action_bar instead of firing first action")
	(surface._action_bar.get_child(1) as Button).pressed.emit()
	_assert(drop_intents.size() == 1 and drop_intents[0].get("kind") == "pair_b", "Choosing second drag-drop action submits pair_b")

	# Spectator hides hand_panel
	var spec_ffa := ffa4.duplicate(true)
	spec_ffa["viewer"] = {"kind": "spectator"}
	surface.render_projection(spec_ffa, i18n, assets, cos, [], {}, false)
	_assert(not surface._hand_panel.visible, "hand_panel hidden for spectator")

	# Teammate hand strip: hidden ents[0] + visible ents[1], multiple teammates preserving MateTitle, card_clicked connected
	var mate_proj := _make_sample_projection("team_2v2", "demo-elements", cid)
	mate_proj["seats"].append({"seatIndex": 4, "teamId": "team-a", "eliminated": false})
	mate_proj["teams"][0]["seats"] = [0, 1, 4]
	mate_proj["zones"][7] = {
		"zoneId": "hand",
		"ownerSeat": 1,
		"count": 2,
		"entities": [
			{"ref": {"entityId": "mh-hid"}, "hidden": true},
			{"ref": {"entityId": "mh-vis"}, "cardId": cid, "hidden": false},
		],
	}
	mate_proj["zones"].append({
		"zoneId": "hand",
		"ownerSeat": 4,
		"count": 1,
		"entities": [{"ref": {"entityId": "mh-vis2"}, "cardId": cid, "hidden": false}],
	})
	var mate_clicks: Array = []
	surface.entity_clicked.connect(func(e: Dictionary, _m: Dictionary) -> void: mate_clicks.append(e))
	surface.render_projection(mate_proj, i18n, assets, cos, [], {}, false)
	var mate_title := (surface._teammate_hand_panel.find_child("MateTitle", true, false) as Label).text
	_assert(surface._teammate_hand_panel.visible and surface._teammate_hand_row.get_child_count() == 3,
		"Teammate hand strip checks hiddenness per card rather than only ents[0]")
	_assert("P2 — 2" in mate_title and "P5 — 1" in mate_title, "Multiple teammates do not overwrite MateTitle")
	var vis_mate_cv := surface._teammate_hand_row.get_child(1) as CardView
	vis_mate_cv.card_clicked.emit(vis_mate_cv.entity, vis_mate_cv.card_meta)
	_assert(mate_clicks.size() == 1 and TcgUtils.ref_id(mate_clicks[0].get("ref")) == "mh-vis",
		"Teammate hand CardView connects card_clicked")
	s_desktop.queue_free()

func _make_layout_projection(mode: String, seat_count: int, multi_row: bool, cid: String) -> Dictionary:
	var seats := []
	var teams := []
	var zones := []
	if mode == "team_2v2":
		seats = [
			{"seatIndex": 0, "teamId": "team-a"},
			{"seatIndex": 1, "teamId": "team-a"},
			{"seatIndex": 2, "teamId": "team-b"},
			{"seatIndex": 3, "teamId": "team-b"},
		]
		teams = [
			{"teamId": "team-a", "seats": [0, 1], "leaderSeat": 0},
			{"teamId": "team-b", "seats": [2, 3], "leaderSeat": 2},
		]
	else:
		for i in range(seat_count):
			seats.append({"seatIndex": i, "teamId": "seat-%d" % i})
			teams.append({"teamId": "seat-%d" % i, "seats": [i], "leaderSeat": i})
	var card_zones := []
	if multi_row:
		card_zones = [
			{"zoneId": "front", "label": {"en": "Front"}, "owner": "seat", "visibility": "public", "anchor": "front_row"},
			{"zoneId": "back", "label": {"en": "Back"}, "owner": "seat", "visibility": "public", "anchor": "back_row"},
		]
		for i in range(seat_count):
			zones.append({"zoneId": "front", "ownerScope": "seat", "ownerSeat": i, "entities": [{"ref": {"entityId": "f-%d" % i}, "cardId": cid}]})
			zones.append({"zoneId": "back", "ownerScope": "seat", "ownerSeat": i, "entities": [{"ref": {"entityId": "b-%d" % i}, "cardId": cid}]})
	else:
		card_zones = [{"zoneId": "battle", "label": {"en": "Battle"}, "owner": "team" if mode == "team_2v2" else "seat", "visibility": "public", "anchor": "front_row"}]
		for t in teams:
			var tid: String = t["teamId"]
			var owner_s: int = t["seats"][0]
			zones.append({"zoneId": "battle", "teamId": tid, "ownerSeat": owner_s, "entities": [{"ref": {"entityId": "u-%s" % tid}, "cardId": cid}]})
	zones.append({"zoneId": "hand", "ownerSeat": 0, "count": 2, "entities": [
		{"ref": {"entityId": "h-0"}, "cardId": cid, "hidden": false},
		{"ref": {"entityId": "h-1"}, "cardId": cid, "hidden": false},
	]})
	return {
		"packId": "demo-elements",
		"turnNumber": 1,
		"phase": "main",
		"revision": 1,
		"viewer": {"kind": "seat", "seatIndex": 0},
		"topology": {"layoutMode": mode, "seatCount": seat_count, "cardZones": card_zones},
		"seats": seats,
		"teams": teams,
		"zones": zones,
		"legalActions": {"actions": []},
	}

func _test_multi_resolution_layouts(assets: PackAssetLoader) -> void:
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	var resolutions := [Vector2i(1280, 720), Vector2i(1440, 900), Vector2i(1920, 1080)]
	var configs := [
		["1v1", 2, false],
		["1v1", 2, true],
		["team_2v2", 4, false],
		["team_2v2", 4, true],
		["ffa_ring", 3, false],
		["ffa_ring", 3, true],
		["ffa_ring", 4, false],
		["ffa_ring", 4, true],
	]
	for res in resolutions:
		var table := TabletopScene.new()
		var desktop := SubViewport.new()
		desktop.size = res
		desktop.gui_embed_subwindows = true
		root.add_child(desktop)
		desktop.add_child(table)
		table.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
		var service := _session()
		table.bind_services(service, i18n, assets, cos)
		for cfg in configs:
			var proj := _make_layout_projection(cfg[0], cfg[1], cfg[2], cid)
			table.apply_projection(proj)
			await process_frame
			await process_frame
			var cards := _visible_cards(table)
			var no_x_clip := true
			for card in cards:
				var rect := card.get_global_rect()
				if rect.position.x < 0.0 or rect.end.x > float(res.x):
					no_x_clip = false
					break
				var parent := card.get_parent()
				while parent is Control:
					var pctrl := parent as Control
					if pctrl.clip_contents:
						var prect := pctrl.get_global_rect()
						if rect.position.x < prect.position.x - 0.5 or rect.end.x > prect.end.x + 0.5:
							no_x_clip = false
							break
					parent = parent.get_parent()
				if not no_x_clip:
					break
			_assert(cards.size() >= 4 and no_x_clip,
				"Layout %s (%dP, multi_row=%s) renders without horizontal clipping at %dx%d" % [cfg[0], cfg[1], str(cfg[2]), res.x, res.y])
		desktop.queue_free()
		service.queue_free()

func _test_large_deck_lab_catalog() -> void:
	var assets := PackAssetLoader.new()
	var cards := {}
	for i in range(2400):
		var cid := "BIG-%04d" % i
		cards[cid] = {
			"cardId": cid,
			"cardType": "unit" if i % 3 != 0 else "command",
			"colors": ["red"] if i % 2 == 0 else ["blue"],
			"name": {"en": "Card %d" % i, "ja": "カード%d" % i},
			"traits": ["alpha" if i % 5 == 0 else "beta"],
			"text": {"en": "Effect %d" % i},
		}
	assets.register_client_pack({
		"manifest": {"packId": "big-pack", "formats": [{"formatId": "std", "name": {"en": "Std"}, "deckRules": {"sections": [{"sectionId": "main", "minCards": 1, "maxCards": 50}]}}]},
		"catalog": {"cards": cards},
	})
	var lab := DeckLabScene.new()
	root.add_child(lab)
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	lab.bind_services(null, TcgI18n.new(), assets, cos)
	lab.load_pack("big-pack")
	_assert(lab._catalog_entries.size() == 2400 and lab._filtered_entries.size() == 2400 and lab._catalog_grid.get_child_count() == 40,
		"DeckLab indexes 2400 cards cleanly and renders page 1 (40 cards)")
	_assert(lab._page_label.text == "1 / 60 (2400)", "Page label shows page 1 / 60 (2400)")
	lab._next_btn.pressed.emit()
	_assert(lab._catalog_page == 1 and lab._catalog_grid.get_child_count() == 40, "Pagination reuses cached filtered entries on 2400-card catalog")
	lab._search_edit.text = "カード2399"
	lab._reset_catalog()
	_assert(lab._filtered_entries.size() == 1 and lab._filtered_entries[0]["cid"] == "BIG-2399",
		"Pre-indexed search_blob matches JA name on 2400-card catalog")
	lab._search_edit.text = ""
	lab._type_opt.select(1) # command
	lab._color_opt.select(2) # red
	lab._reset_catalog()
	_assert(lab._filtered_entries.size() == 400, "Combined type + color filter returns exact count (2400/6=400) on 2000+ catalog")
	lab.queue_free()

	# Responsive DeckLab catalog columns across 1280x720 and 1920x1080 without overflowing scroll_w
	var r_lab := DeckLabScene.new()
	var r_vp := SubViewport.new()
	r_vp.size = Vector2i(1280, 720)
	root.add_child(r_vp)
	r_vp.add_child(r_lab)
	r_lab.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	r_lab.bind_services(null, TcgI18n.new(), assets, cos)
	r_lab.load_pack("big-pack")
	await process_frame
	await process_frame
	var cols_720 := r_lab._catalog_grid.columns
	var fits_720 := r_lab._catalog_grid.get_combined_minimum_size().x <= r_lab._catalog_scroll.size.x
	r_vp.size = Vector2i(1920, 1080)
	await process_frame
	await process_frame
	var cols_1080 := r_lab._catalog_grid.columns
	var fits_1080 := r_lab._catalog_grid.get_combined_minimum_size().x <= r_lab._catalog_scroll.size.x
	_assert(cols_720 == 4 and fits_720 and cols_1080 >= 8 and fits_1080,
		"DeckLab _catalog_grid.columns scales responsively without overflow (%d cols at 720p, %d cols at 1080p)" % [cols_720, cols_1080])
	r_vp.queue_free()

func _test_wave2_hardening(assets: PackAssetLoader) -> void:
	# 1. Explicit black and brown FACTION_COLORS (not falling back to colorless)
	var colorless := TcgThemeFactory.faction_color("colorless")
	var black_col := TcgThemeFactory.faction_color("black")
	var brown_col := TcgThemeFactory.faction_color("brown")
	_assert(TcgThemeFactory.FACTION_COLORS.has("black") and TcgThemeFactory.FACTION_COLORS.has("brown"),
		"FACTION_COLORS defines explicit black and brown entries")
	_assert(black_col != colorless and brown_col != colorless and black_col != brown_col,
		"Black and brown faction colors are distinct from colorless")
	_assert(TcgThemeFactory.faction_color("BLACK") == black_col and TcgThemeFactory.faction_color("Brown") == brown_col,
		"faction_color normalizes case for black and brown")

	# 1b. CardView reuse resets hover tween/scale/pointer flags and avoids card_id duplication in _cost_label
	var reuse_cv := CardView.new()
	root.add_child(reuse_cv)
	reuse_cv.setup("demo-elements", {"ref": {"entityId": "tok-1"}, "cardId": "TOKEN-X", "entityKind": "token"}, TcgI18n.new(), assets, CosmeticsManager.new())
	_assert(reuse_cv._cost_label.text == "TOKEN", "CardView _cost_label shows cardType/entityKind instead of duplicating card_id")
	reuse_cv.scale = Vector2(1.06, 1.06)
	reuse_cv._pointer_down = true
	reuse_cv._drag_started = true
	reuse_cv.setup("demo-elements", {"ref": {"entityId": "tok-1"}, "cardId": "TOKEN-X", "entityKind": "token"}, TcgI18n.new(), assets, CosmeticsManager.new())
	_assert(reuse_cv.scale == Vector2.ONE and not reuse_cv._pointer_down and not reuse_cv._drag_started,
		"CardView reuse resets scale, _pointer_down, and _drag_started")
	reuse_cv.queue_free()

	# 2. Rapid hotseat seat-switching & reconnect jitter
	var s := _session()
	s.base_http_url = "http://127.0.0.1:7350"
	s.server_key = "defaultkey"
	s.device_id = "dev-jitter"
	s.user_id = "u-1"
	s.refresh_token = "rt-jitter"
	var table := TabletopScene.new()
	root.add_child(table)
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	table.bind_services(s, TcgI18n.new(), assets, cos)
	s.join_match("hotseat-rapid", false, true)
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])
	var base_proj := _make_sample_projection("team_2v2", "demo-elements", cid)
	s._handle_ws_frame(_projection_frame("hotseat-rapid", 0))
	s.request_sync(1)
	s.request_sync(2)
	s.request_sync(3)
	_assert(s.pending_hotseat_seat == 3 and table._surface._interaction_locked,
		"Rapid hotseat P2->P3->P4 tracks final target seat 3 and keeps UI locked")
	s._handle_ws_frame(_projection_frame("hotseat-rapid", 1))
	s._handle_ws_frame(_projection_frame("hotseat-rapid", 2))
	_assert(s.pending_hotseat_seat == 3 and s.hotseat_view_seat == 0 and table._surface._interaction_locked,
		"Stale intermediate seat confirmations (1, 2) do not unlock pending seat 3")
	var p3_proj := base_proj.duplicate(true)
	p3_proj["matchId"] = "hotseat-rapid"
	p3_proj["viewer"] = {"kind": "seat", "seatIndex": 3}
	s._handle_ws_frame(JSON.stringify({"match_data": {"match_id": "hotseat-rapid", "op_code": TcgSession.OP_PROJECTION,
		"data": Marshalls.utf8_to_base64(JSON.stringify(p3_proj))}}))
	_assert(s.pending_hotseat_seat == -1 and s.hotseat_view_seat == 3 and not table._surface._interaction_locked,
		"Final target seat 3 unlocks tabletop and renders seat 3")

	# Pending seat preserved on STALE_REVISION resync
	s.sent.clear()
	s.request_sync(2)
	s.request_sync()
	_assert(s.sent.size() == 2 and s.sent[1].payload.get("hotseatViewSeat", -1) == 2,
		"Resync during pending hotseat switch preserves pending_hotseat_seat")
	# Confirm seat 2, then verify WS reconnect syncs hotseat_view_seat without emitting hotseat_switch_pending
	s._handle_ws_frame(_projection_frame("hotseat-rapid", 2))
	var pending_emits := {"cnt": 0}
	s.hotseat_switch_pending.connect(func(_seat: int) -> void: pending_emits["cnt"] += 1)
	s.sent.clear()
	s._send_match_data(TcgSession.OP_SYNC, {"hotseatViewSeat": s.hotseat_view_seat})
	_assert(pending_emits["cnt"] == 0 and s.pending_hotseat_seat == -1 and s.sent.size() == 1 and s.sent[0].payload.get("hotseatViewSeat") == 2,
		"Hotseat WS reconnect syncs current seat directly without emitting hotseat_switch_pending")

	# Reconnect jitter & transient refresh failure preserves refresh_token and reschedules
	s._reconnect_attempts = 2
	s._schedule_reconnect()
	_assert(s._reconnect_scheduled and s._reconnect_countdown >= 0.2 and s._reconnect_countdown <= 30.0,
		"Reconnect backoff schedules within jitter bounds")
	var old_cd := s._reconnect_countdown
	s._schedule_reconnect()
	_assert(s._reconnect_countdown == old_cd, "Duplicate _schedule_reconnect does not reset active countdown")
	s._reconnect_scheduled = false

	var http_calls: Array = []
	s._request_executor = func(url: String, _h: PackedStringArray, _m: int, _b: String, cb: Callable) -> void:
		http_calls.append({"url": url, "cb": cb})
	s.auth_token = ""
	s.connect_socket()
	_assert(s._pending_ws_connect and http_calls.size() == 1, "WS reconnect refreshes empty token first")
	http_calls[0]["cb"].call(HTTPRequest.RESULT_SUCCESS, 503, PackedStringArray(), "Unavailable".to_utf8_buffer())
	_assert(http_calls.size() == 2 and s.refresh_token == "rt-jitter",
		"Transient 503 preserves refresh_token before fallback")
	http_calls[1]["cb"].call(HTTPRequest.RESULT_CANT_CONNECT, 0, PackedStringArray(), PackedByteArray())
	_assert(s.refresh_token == "rt-jitter" and s._reconnect_scheduled and not s._pending_ws_connect,
		"Transient network failure during WS refresh reschedules reconnect without wiping refresh_token")
	table.queue_free()
	s.queue_free()

	# 3. Multi-chunk 200+ frame (220 frames) replay scrubbing, playback continuity & cancellation
	var rp := ReplayPlayerScene.new()
	root.add_child(rp)
	var rs := _session()
	rs.auth_token = "test"
	rp.bind_services(rs, TcgI18n.new(), assets, cos)
	rp._replays = [{"replayId": "r-220", "seatCount": 2}]
	rp._on_replay_selected(0)
	var base_frame_proj := _make_sample_projection("1v1", "demo-elements", cid)
	var topo: Dictionary = base_frame_proj["topology"].duplicate(true)
	base_frame_proj.erase("topology")
	var make_chunk_frames := func(start_i: int, count: int) -> Array:
		var arr := []
		for k in range(count):
			var idx := start_i + k
			arr.append({
				"stepIndex": idx,
				"action": null if idx == 0 else {"seatIndex": idx % 2, "intent": {"kind": "pass"}},
				"projection": base_frame_proj.duplicate(true),
			})
		return arr

	# Chunk 0: 50 frames of 220
	rs.reply(0, {"replayId": "r-220", "seatCount": 2, "totalFrames": 220, "startStep": 0, "nextStartStep": 50,
		"truncated": true, "topology": topo, "frames": make_chunk_frames.call(0, 50)})
	_assert(rp._frames.size() == 50 and "loading 50/220" in rp._status_label.text,
		"220-frame replay loads chunk 0 (50/220) and is immediately playable")
	rp.seek_step(49)
	rp.toggle_play()
	rp._process(1.0)
	_assert(rp._playing and rp._current_index == 49,
		"Playback stays active at chunk boundary while more chunks are loading")

	# Chunks 1..3 (50 frames each) and final Chunk 4 (20 frames)
	for c_idx in range(1, 5):
		var start_s := c_idx * 50
		var cnt := 50 if c_idx < 4 else 20
		var is_trunc := c_idx < 4
		rs.reply(c_idx, {"replayId": "r-220", "seatCount": 2, "totalFrames": 220, "startStep": start_s,
			"nextStartStep": start_s + cnt, "truncated": is_trunc, "frames": make_chunk_frames.call(start_s, cnt)})
	_assert(rp._frames.size() == 220 and rp._current_index == 49 and not rp._loading_chunks,
		"All 5 chunks (220 frames) stitch cleanly while preserving scrubber step 49")
	_assert(rp._frames[219].projection.get("topology") == topo and rs.requests.size() == 5,
		"Final chunk frame 219 has topology attached and issued exactly 5 RPCs")
	rp.seek_step(210)
	_assert(rp._current_index == 210 and rp._status_label.text == "Step 210 / 219",
		"Smooth scrubbing across 220-frame timeline updates status cleanly")

	# Cancellation mid-stream on 220-frame replay
	rp._on_replay_selected(0)
	var cancel_req0 := rs.requests.size() - 1
	rs.reply(cancel_req0, {"replayId": "r-220", "seatCount": 2, "totalFrames": 220, "startStep": 0, "nextStartStep": 50,
		"truncated": true, "topology": topo, "frames": make_chunk_frames.call(0, 50)})
	var cancel_req1 := rs.requests.size() - 1
	rp.load_frames([{"projection": _make_sample_projection("1v1", "demo-elements", cid)}])
	rs.reply(cancel_req1, {"replayId": "r-220", "seatCount": 2, "totalFrames": 220, "startStep": 50, "nextStartStep": 100,
		"truncated": true, "frames": make_chunk_frames.call(50, 50)})
	_assert(rp._frames.size() == 1 and not rp._loading_chunks,
		"load_frames cancels in-flight 220-frame chunk stream cleanly")
	# Forced-termination action renders reason without "P0 -> action"
	rp.load_frames([{"action": {"seatIndex": -1, "terminate": {"reason": "timeout"}}, "projection": _make_sample_projection("1v1", "demo-elements", cid)}])
	_assert(rp._action_label.text == "Match Terminated (timeout)",
		"Forced-termination frame displays termination reason instead of P0 -> action")
	# Stale rpc_error from superseded tcg_replay_frames request does not wipe newly selected replay
	var real_s := TcgSession.new()
	real_s.profile_path = PROFILE
	real_s.base_http_url = "http://127.0.0.1:7350"
	real_s.auth_token = "tok"
	root.add_child(real_s)
	var real_reqs: Array = []
	real_s._request_executor = func(_u: String, _h: PackedStringArray, _m: int, _b: String, cb: Callable) -> void:
		real_reqs.append(cb)
	rp.bind_services(real_s, TcgI18n.new(), assets, cos)
	rp._replays = [{"replayId": "r-old", "seatCount": 2}, {"replayId": "r-new", "seatCount": 2}]
	rp._on_replay_selected(0)
	rp._on_replay_selected(1)
	real_reqs[1].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), _rpc_ok_raw({
		"replayId": "r-new", "seatCount": 2, "totalFrames": 1, "startStep": 0, "nextStartStep": 1,
		"truncated": false, "topology": topo, "frames": [{"projection": base_frame_proj.duplicate(true)}],
	}))
	real_reqs[0].call(HTTPRequest.RESULT_CANT_CONNECT, 0, PackedStringArray(), PackedByteArray())
	_assert(rp._frames.size() == 1 and not ("Replay error" in rp._action_label.text),
		"Stale tcg_replay_frames rpc_error from superseded request does not clear active replay")
	rp.queue_free()
	real_s.queue_free()
	rs.queue_free()

	# 4. LobbyScene dropdown clipping, immediate preset population & locale refresh (#386)
	var l_vp := SubViewport.new()
	l_vp.size = Vector2i(1280, 720)
	root.add_child(l_vp)
	var l_i18n := TcgI18n.new()
	var l_sess := _session()
	var lobby := LobbyScene.new()
	l_vp.add_child(lobby)
	lobby.bind_services(l_sess, l_i18n, assets)
	var long_preset_name := "Very Long Synthetic Tournament Deck Preset Title Exceeding Seventy Characters For Width Clipping"
	lobby._packs_summary = [{
		"packId": "syn-pack",
		"name": {"en": "Synthetic Pack EN", "ja": "合成パックJA", "zh": "合成扩展包ZH"},
		"formats": [
			{"formatId": "fmt-1", "name": {"en": "Standard EN", "ja": "標準JA", "zh": "标准赛制ZH"}},
			{"formatId": "fmt-2", "name": {"en": "Blitz EN", "ja": "速攻JA", "zh": "快攻赛制ZH"}},
		],
		"presets": [
			{"id": "p-a", "formatIds": ["fmt-1", "fmt-2"], "name": {"en": "[A] " + long_preset_name, "ja": "プリセットA", "zh": "预设甲"}},
			{"id": "p-b", "formatIds": ["fmt-2"], "name": {"en": "Preset B EN", "ja": "プリセットB", "zh": "预设乙"}},
		],
	}]
	lobby._pack_opt.add_item("Synthetic Pack EN")
	lobby._on_pack_changed(0)
	_assert(lobby._deck_opt.item_count == 1 and lobby._deck_opt.get_item_metadata(0).get("id") == "p-a",
		"LobbyScene populates manifest presets in _deck_opt immediately before async tcg_deck_list replies")
	_assert(lobby._pack_opt.clip_text and not lobby._pack_opt.fit_to_longest_item
		and lobby._format_opt.clip_text and not lobby._format_opt.fit_to_longest_item
		and lobby._deck_opt.clip_text and not lobby._deck_opt.fit_to_longest_item,
		"LobbyScene dropdowns clip long labels instead of forcing column bloat")
	lobby._format_opt.select(1)
	lobby._on_format_changed(1)
	lobby._deck_opt.select(1)
	l_i18n.set_locale("zh")
	lobby.refresh_locale()
	_assert(lobby._pack_opt.get_item_text(0) == "合成扩展包ZH"
		and lobby._format_opt.get_item_text(1) == "快攻赛制ZH"
		and lobby._format_opt.selected == 1
		and "预设乙" in lobby._deck_opt.get_item_text(1)
		and lobby._deck_opt.selected == 1,
		"LobbyScene refresh_locale translates pack/format/preset dropdowns while preserving selection")
	l_i18n.set_locale("ja")
	lobby.refresh_locale()
	_assert(lobby._pack_opt.get_item_text(0) == "合成パックJA"
		and lobby._format_opt.get_item_text(1) == "速攻JA"
		and "プリセットB" in lobby._deck_opt.get_item_text(1),
		"LobbyScene refresh_locale updates dropdown items cleanly on second locale switch")
	lobby.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	await process_frame
	await process_frame
	var cols_hbox := lobby.get_child(0).get_child(0) as HBoxContainer
	var c1_w := (cols_hbox.get_child(0) as Control).size.x
	var c2_w := (cols_hbox.get_child(1) as Control).size.x
	_assert(absf(c1_w - c2_w) <= 24.0,
		"LobbyScene Col 1 stays balanced with Col 2 under long preset text at 1280x720 (%.1f vs %.1f)" % [c1_w, c2_w])
	l_vp.queue_free()
	l_sess.queue_free()

	# 5. PromptOverlay null candidateMeta.label fallback & 16-candidate grid cap
	var po := PromptOverlay.new()
	root.add_child(po)
	var p_i18n := TcgI18n.new()
	var skip_prompt := {
		"promptId": "p-skip",
		"kind": "select_entities",
		"min": 0,
		"max": 1,
		"candidateRefs": [{"entityId": "cand-1", "generation": 1}],
		"candidateMeta": {"cand-1": {"label": null, "cardId": "SYN-C1"}},
	}
	po.show_prompt(skip_prompt, p_i18n, [], {"packId": "demo-elements"}, assets, true)
	var po_cbs := po._options_box.get_children()
	_assert(po._submit_btn.text == "Confirm (0 — Skip)" and po_cbs.size() == 1 and not ("<null>" in (po_cbs[0] as CheckBox).text) and "SYN-C1" in (po_cbs[0] as CheckBox).text,
		"PromptOverlay guards null candidateMeta.label without '<null>' and shows skip label at 0 selected")
	po.toggle_board_candidate({"entityId": "cand-1", "generation": 1})
	_assert(po._submit_btn.text == "Confirm (1 / 0..1)",
		"PromptOverlay updates submit button label when candidate selected after skip state")
	var big_cands := []
	for k in range(16):
		big_cands.append({"entityId": "big-%d" % k, "generation": 1})
	po.show_prompt({"promptId": "p-big", "kind": "select_entities", "min": 1, "max": 3, "candidateRefs": big_cands}, p_i18n, [], {}, assets, true)
	_assert(po._submit_btn.text == "Confirm (0 / 1..3)" and po._submit_btn.disabled
		and po._options_box.get_child_count() == 16 and po._scroll.custom_minimum_size.y == 220.0,
		"PromptOverlay updates submit label on mandatory prompt and caps 16-candidate scroll height at 220px")
	po.queue_free()

func _test_wave3_ux_and_stress(assets: PackAssetLoader) -> void:
	# 1. All FACTION_COLORS (including black & brown) render distinct header bars in CardView
	var w3_pack := {
		"manifest": {
			"packId": "syn-w3",
			"name": {"en": "Synthetic Wave 3", "ja": "合成ウェーブ3", "zh": "合成第三波"},
			"formats": [{"formatId": "f-long", "name": {"en": "Ultra Long Synthetic Competitive Tournament Format Name Beyond Forty Characters"}}],
		},
		"catalog": {"cards": {}},
	}
	var all_factions := ["blue", "azure", "green", "emerald", "red", "crimson", "white", "ivory", "purple", "yellow", "black", "brown"]
	var colorless_col := TcgThemeFactory.faction_color("colorless")
	for f in all_factions:
		_assert(TcgThemeFactory.FACTION_COLORS.has(f) and TcgThemeFactory.faction_color(f) != colorless_col,
			"FACTION_COLORS defines distinct non-colorless entry for %s" % f)
		w3_pack["catalog"]["cards"]["C-" + f] = {
			"cardId": "C-" + f,
			"cardType": "unit",
			"colors": [f],
			"level": 2,
			"cost": 1,
			"name": {
				"en": "Long Synthetic Unit Name Exceeding Standard Card Frame Width (%s)" % f,
				"ja": "非常に長い合成ユニットカード名・全角テスト用テキスト（%s）" % f,
				"zh": "超长合成单位卡牌名称测试文本防止标题溢出框体（%s）" % f,
			},
			"stats": {"ap": 3, "hp": 3},
		}
	assets.register_client_pack(w3_pack)

	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	for f in all_factions:
		var cv := CardView.new()
		root.add_child(cv)
		cv.setup("syn-w3", {"ref": {"entityId": "u-" + f}, "cardId": "C-" + f, "entityKind": "card", "stats": {"ap": 3, "hp": 3}}, i18n, assets, cos)
		var hdr_sb := cv._header_bar.get_theme_stylebox("panel") as StyleBoxFlat
		_assert(hdr_sb != null and hdr_sb.border_color == TcgThemeFactory.faction_color(f)
			and cv._title_label.clip_text and cv._title_label.text_overrun_behavior == TextServer.OVERRUN_TRIM_ELLIPSIS,
			"CardView renders %s header border color and ellipsis clipping" % f)
		cv.queue_free()

	# 2. Multi-seat 3P FFA (eliminated seat + CCW) & 2v2 layout at 1280x720
	var ffa_vp := SubViewport.new()
	ffa_vp.size = Vector2i(1280, 720)
	root.add_child(ffa_vp)
	var ffa_surface := CardTableSurface.new()
	ffa_vp.add_child(ffa_surface)
	ffa_surface.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var cid0 := str(assets.list_cards("demo-elements")[0]["cardId"])
	var ffa_proj := {
		"packId": "syn-w3",
		"matchId": "ffa-3p",
		"revision": 7,
		"turnNumber": 4,
		"phase": "main",
		"turn": {"turnDirection": "counterclockwise", "activeSeat": 0},
		"viewer": {"kind": "seat", "seatIndex": 0},
		"seats": [{"seatIndex": 0, "eliminated": false}, {"seatIndex": 1, "eliminated": true}, {"seatIndex": 2, "eliminated": false}],
		"teams": [
			{"teamId": "seat-0", "seats": [0], "leaderSeat": 0},
			{"teamId": "seat-1", "seats": [1], "leaderSeat": 1},
			{"teamId": "seat-2", "seats": [2], "leaderSeat": 2},
		],
		"topology": {
			"layoutMode": "ffa_ring",
			"cardZones": [
				{"zoneId": "front", "anchor": "front_row", "visibility": "public", "label": {"en": "Frontline Zone Long Header"}},
				{"zoneId": "hand", "visibility": "owner_only"},
			],
		},
		"zones": [
			{"zoneId": "front", "ownerSeat": 0, "ownerScope": "seat", "visibility": "public", "entities": [{"ref": {"entityId": "f0", "generation": 1}, "cardId": "C-black", "entityKind": "card", "stats": {"ap": 3, "hp": 3}}]},
			{"zoneId": "front", "ownerSeat": 1, "ownerScope": "seat", "visibility": "public", "entities": []},
			{"zoneId": "front", "ownerSeat": 2, "ownerScope": "seat", "visibility": "public", "entities": [{"ref": {"entityId": "f2", "generation": 1}, "cardId": "C-brown", "entityKind": "card", "stats": {"ap": 4, "hp": 2}}]},
			{"zoneId": "hand", "ownerSeat": 0, "ownerScope": "seat", "visibility": "owner_only", "count": 1, "entities": [{"ref": {"entityId": "h0", "generation": 1}, "cardId": "C-blue", "entityKind": "card"}]},
		],
		"legalActions": {"actions": []},
	}
	ffa_surface.render_projection(ffa_proj, i18n, assets, cos, [], {}, false)
	await process_frame
	await process_frame
	_assert(ffa_surface._opponents_box.get_child_count() == 2 and "CCW" in ffa_surface._direction_badge.text,
		"3P FFA renders both opponent panels and CCW badge")
	var opp0 := ffa_surface._opponents_box.get_child(0) as Control
	_assert(opp0.modulate.a < 0.9 and ffa_surface._opponents_box.size.x <= 1280.0,
		"3P FFA dims eliminated opponent seat and fits within 1280x720")
	# 2v2 perspective & teammate hand rendering on the same surface
	var proj_2v2 := _make_sample_projection("team_2v2", "demo-elements", cid0)
	ffa_surface.render_projection(proj_2v2, i18n, assets, cos, [], {}, false)
	_assert("TEAM_2V2" in ffa_surface._direction_badge.text and ffa_surface._teammate_hand_panel.visible,
		"2v2 renders TEAM_2V2 status and visible teammate hand strip")
	ffa_vp.queue_free()

	# 3. Long locale strings + empty/offline pack fallback in LobbyScene & DeckLabScene
	var dl_vp := SubViewport.new()
	dl_vp.size = Vector2i(1280, 720)
	root.add_child(dl_vp)
	var dl := DeckLabScene.new()
	dl_vp.add_child(dl)
	dl.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	dl.bind_services(null, i18n, assets, cos)
	dl.load_pack("syn-w3")
	await process_frame
	await process_frame
	var deck_panel := dl.get_child(0).get_child(1) as Control
	_assert(dl._format_opt.clip_text and not dl._format_opt.fit_to_longest_item and deck_panel.size.x <= 340.0,
		"DeckLab _format_opt clips ultra-long format names without expanding deck_panel (%.1fpx)" % deck_panel.size.x)
	# Empty/offline pack fallback
	dl.load_pack("nonexistent-offline-pack")
	_assert(dl._page_label.text == "1 / 1 (0)" and dl._catalog_grid.get_child_count() == 0,
		"DeckLab gracefully handles empty/offline pack without errors")
	# Multi-error validation tooltip
	dl._format_meta = {"deckRules": {"sections": [{"sectionId": "main", "minCards": 5, "maxCards": 10}, {"sectionId": "side", "minCards": 2, "maxCards": 4}]}}
	dl._sections = {"main": [], "side": []}
	dl._mark_dirty()
	_assert("main requires" in dl._status_label.tooltip_text and "side requires" in dl._status_label.tooltip_text,
		"DeckLab exposes all validation errors in _status_label tooltip")
	dl_vp.queue_free()

	var off_lobby := LobbyScene.new()
	root.add_child(off_lobby)
	off_lobby.bind_services(null, i18n, assets)
	off_lobby._packs_summary = [{"packId": "empty-pack", "name": {"en": "Empty Offline Pack"}, "formats": [], "presets": []}]
	off_lobby._pack_opt.add_item("Empty Offline Pack")
	off_lobby._on_pack_changed(0)
	_assert(off_lobby._deck_opt.item_count == 0 and off_lobby._deck_opt.disabled,
		"LobbyScene disables _deck_opt cleanly when empty/offline pack has 0 presets and no session")
	off_lobby._create_room("bot")
	_assert("Connect" in off_lobby._room_info_label.text,
		"LobbyScene rejects room creation gracefully when offline without session")
	off_lobby.queue_free()

	# 4. ReplayPlayerScene long action truncation, viewer-switch cancellation & terminate edge cases
	var rp_vp := SubViewport.new()
	rp_vp.size = Vector2i(1280, 720)
	root.add_child(rp_vp)
	var rp := ReplayPlayerScene.new()
	rp_vp.add_child(rp)
	rp.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var rps := _session()
	rps.auth_token = "ok"
	rp.bind_services(rps, i18n, assets, cos)
	rp._replays = [{"replayId": "r-long", "packId": "syn-w3", "formatId": "VeryLongFormatNameForTooltipCoverage", "actionCount": 12, "seatCount": 3}]
	rp._on_replay_selected(0)
	var chunk0 := {
		"replayId": "r-long",
		"seatCount": 3,
		"totalFrames": 2,
		"startStep": 0,
		"nextStartStep": 1,
		"truncated": true,
		"frames": [{"stepIndex": 0, "action": null, "projection": ffa_proj.duplicate(true)}],
	}
	rps.reply(0, chunk0)
	_assert(rp._viewer_opt.item_count == 4 and rp._loading_chunks,
		"3P replay builds Spectator + P1..P3 viewer options during chunked load")
	# Switching viewer mid-stream cancels stale chunk 1 from old viewer
	rp._viewer_opt.select(1)
	rp._fetch_replay_frames("r-long")
	rps.reply(1, {"replayId": "r-long", "seatCount": 3, "totalFrames": 2, "startStep": 1, "nextStartStep": 2, "truncated": false,
		"frames": [{"stepIndex": 1, "action": {"seatIndex": 2, "intent": {"kind": "pass"}}, "projection": ffa_proj.duplicate(true)}]})
	_assert(rp._frames.size() == 0 and rp._loading_chunks,
		"Viewer perspective switch mid-stream discards stale chunk responses from previous viewer")
	rps.reply(2, {
		"replayId": "r-long",
		"seatCount": 3,
		"totalFrames": 2,
		"startStep": 0,
		"nextStartStep": 2,
		"truncated": false,
		"frames": [
			{"stepIndex": 0, "action": {"seatIndex": -1, "intent": {"kind": "setup_sync"}}, "projection": ffa_proj.duplicate(true)},
			{"stepIndex": 1, "action": {"seatIndex": -1, "terminate": {"reason": ""}}, "projection": ffa_proj.duplicate(true)},
		],
	})
	_assert(rp._action_label.text == "System -> setup_sync" and rp._action_label.tooltip_text == "System -> setup_sync",
		"System negative-seat replay action formats cleanly and populates tooltip")
	rp.step_forward()
	_assert(rp._action_label.text == "Match Terminated",
		"Empty terminate reason formats cleanly as 'Match Terminated'")
	await process_frame
	await process_frame
	_assert(rp._action_label.clip_text and rp._action_label.size.x > 0.0 and rp.size.x <= 1280.0,
		"ReplayPlayerScene _action_label clips cleanly inside 1280x720 transport bar")
	rp_vp.queue_free()
	rps.queue_free()

func _wcag_lum(col: Color) -> float:
	var lin := func(c: float) -> float:
		return c / 12.92 if c <= 0.04045 else pow((c + 0.055) / 1.055, 2.4)
	return 0.2126 * lin.call(col.r) + 0.7152 * lin.call(col.g) + 0.0722 * lin.call(col.b)

func _contrast_ratio(a: Color, b: Color) -> float:
	var la := _wcag_lum(a)
	var lb := _wcag_lum(b)
	return (maxf(la, lb) + 0.05) / (minf(la, lb) + 0.05)

func _test_wave4_a11y_and_sync(assets: PackAssetLoader) -> void:
	# 1. Two-way Square Cards sync between CosmeticsScene and InspectorPanel via CosmeticsManager
	var w4_cos := CosmeticsManager.new()
	w4_cos.settings_path = SETTINGS
	var w4_i18n := TcgI18n.new()
	var w4_cos_scene := CosmeticsScene.new()
	var w4_insp := InspectorPanel.new()
	root.add_child(w4_cos_scene)
	root.add_child(w4_insp)
	w4_cos_scene.bind_services(w4_cos, assets, w4_i18n)
	w4_insp.configure(w4_i18n, assets, w4_cos)
	# Rebind once to assert zero duplicate connections
	w4_cos_scene.bind_services(w4_cos, assets, w4_i18n)
	w4_insp.configure(w4_i18n, assets, w4_cos)
	_assert(w4_cos.cosmetics_changed.get_connections().size() == 2,
		"CosmeticsScene and InspectorPanel each maintain a single cosmetics_changed connection")

	# Toggle ON in Inspector -> CosmeticsManager -> CosmeticsScene
	w4_cos.set_square_cards(true)
	_assert(w4_cos_scene._square_check.button_pressed and w4_insp._square_toggle.button_pressed,
		"Square-cards true syncs across both CosmeticsScene and InspectorPanel")
	# Toggle OFF via CosmeticsScene checkbox -> InspectorPanel
	w4_cos_scene._square_check.button_pressed = false
	_assert(not w4_cos.square_cards_mode and not w4_insp._square_toggle.button_pressed,
		"Toggling CosmeticsScene checkbox off immediately updates InspectorPanel toggle")
	w4_cos_scene.queue_free()
	w4_insp.queue_free()

	# 2. AnimationAudioBus banner stays bounded within 1280x720 on long error strings
	var b_vp := SubViewport.new()
	b_vp.size = Vector2i(1280, 720)
	root.add_child(b_vp)
	var bus := AnimationAudioBus.new()
	b_vp.add_child(bus)
	bus.show_banner("[WS Error] 409 STALE_REVISION: Synthetic authoritative state mismatch after concurrent replay/hotseat turn handoff exceeding viewport width", TcgThemeFactory.GLOW_ATTACK)
	await process_frame
	await process_frame
	_assert(bus._banner_label.autowrap_mode == TextServer.AUTOWRAP_WORD_SMART
		and bus._banner.position.x >= 0.0
		and bus._banner.position.x + bus._banner.size.x <= 1280.0,
		"AnimationAudioBus wraps long toast banners inside 1280x720 (x=%.1f, w=%.1f)" % [bus._banner.position.x, bus._banner.size.x])
	b_vp.queue_free()

	# 3. WCAG AA contrast across all 13 FACTION_COLORS (hdr text + seat chip + black header rim)
	var w4_pack := {
		"manifest": {"packId": "syn-wcag", "name": {"en": "Synthetic WCAG"}},
		"catalog": {"cards": {}},
	}
	for f in TcgThemeFactory.FACTION_COLORS.keys():
		w4_pack["catalog"]["cards"]["WC-" + str(f)] = {
			"cardId": "WC-" + str(f),
			"cardType": "unit",
			"colors": [str(f)],
			"level": 1,
			"cost": 1,
			"name": {"en": "Card " + str(f)},
		}
	assets.register_client_pack(w4_pack)
	for f in TcgThemeFactory.FACTION_COLORS.keys():
		var cv := CardView.new()
		root.add_child(cv)
		cv.setup("syn-wcag", {"ref": {"entityId": "wc-" + str(f)}, "cardId": "WC-" + str(f), "controllerSeat": 0}, w4_i18n, assets, w4_cos, false, false, [], false, false, true)
		var hdr_sb := cv._header_bar.get_theme_stylebox("panel") as StyleBoxFlat
		var cost_col := cv._cost_label.get_theme_color("font_color")
		var chip_col := cv._seat_chip.get_theme_color("font_color")
		var cost_cr := _contrast_ratio(hdr_sb.bg_color, cost_col)
		var chip_cr := _contrast_ratio(hdr_sb.bg_color, chip_col)
		_assert(cost_cr >= 4.5 and chip_cr >= 4.5,
			"CardView %s header passes WCAG AA >= 4.5:1 (cost=%.2f, chip=%.2f)" % [str(f), cost_cr, chip_cr])
		if str(f) == "black":
			var rim_vs_fill := _contrast_ratio(hdr_sb.bg_color, hdr_sb.border_color)
			var rim_vs_card := _contrast_ratio(TcgThemeFactory.BG_PANEL_ELEVATED, hdr_sb.border_color)
			_assert(rim_vs_fill >= 3.0 and rim_vs_card >= 3.0,
				"Black faction header uses visible steel rim >= 3.0:1 (vs fill=%.2f, vs card=%.2f)" % [rim_vs_fill, rim_vs_card])
		cv.queue_free()

func _test_wave5_i18n_and_hotseat(assets: PackAssetLoader) -> void:
	# 1. CosmeticsScene full EN/JA/ZH localization via refresh_locale()
	var c_i18n := TcgI18n.new()
	var c_mgr := CosmeticsManager.new()
	c_mgr.settings_path = SETTINGS
	var c_scene := CosmeticsScene.new()
	root.add_child(c_scene)
	c_scene.bind_services(c_mgr, assets, c_i18n)
	_assert(c_scene._hdr_lbl.text == "COSMETICS & LOCAL ASSET PACKS"
		and "Mute Tabletop" in c_scene._mute_check.text
		and c_scene._reload_btn.text == "Apply & Reload Art",
		"CosmeticsScene renders EN headings, mute label, and reload button")
	for loc in ["ja", "zh"]:
		c_i18n.set_locale(loc)
		c_scene.refresh_locale()
		_assert(c_scene._hdr_lbl.text == c_i18n.tr_key("cosmetics.title")
			and c_scene._pm_lbl.text == c_i18n.tr_key("cosmetics.playmat")
			and c_scene._sl_lbl.text == c_i18n.tr_key("cosmetics.sleeve")
			and c_scene._square_check.text == c_i18n.tr_key("table.square_cards")
			and c_scene._autopay_check.text == c_i18n.tr_key("table.auto_pay")
			and c_scene._mute_check.text == c_i18n.tr_key("cosmetics.mute_sfx")
			and c_scene._art_lbl.text == c_i18n.tr_key("cosmetics.art_dir")
			and c_scene._reload_btn.text == c_i18n.tr_key("cosmetics.reload_art"),
			"CosmeticsScene.refresh_locale updates all labels and mute toggle for %s" % loc)
	c_scene.queue_free()

	# 2. Hotseat pending switch banner ("Pass device to P{N}...") across seat changes and locale refresh
	var hs := _session()
	var h_i18n := TcgI18n.new()
	var table := TabletopScene.new()
	root.add_child(table)
	table.bind_services(hs, h_i18n, assets, c_mgr)
	hs.join_match("hs-banner", false, true)
	var emit_hs_proj := func(seat: int) -> void:
		var raw_p := JSON.stringify({"viewer": {"kind": "seat", "seatIndex": seat}, "legalActions": {"actions": [{"intentKind": "pass"}]}})
		hs._handle_ws_frame(JSON.stringify({"match_data": {"match_id": "hs-banner", "op_code": TcgSession.OP_PROJECTION,
			"data": Marshalls.utf8_to_base64(raw_p)}}))
	emit_hs_proj.call(0)
	_assert(not table._wait_banner.visible and table._surface.visible,
		"Active hotseat seat view shows board surface and hides pass-device banner")
	hs.request_sync(1)
	_assert(not table._surface.visible and table._wait_banner.visible and "P2" in table._wait_label.text,
		"Pending hotseat switch to seat 1 hides board and shows P2 pass-device banner (got '%s')" % table._wait_label.text)
	hs.request_sync(3)
	_assert(not table._surface.visible and table._wait_banner.visible and "P4" in table._wait_label.text,
		"Rapid switch updates pass-device banner to P4 (got '%s')" % table._wait_label.text)
	h_i18n.set_locale("zh")
	table.refresh_locale()
	_assert(table._wait_banner.visible and "P4" in table._wait_label.text and "请将设备交给" in table._wait_label.text,
		"refresh_locale updates visible hotseat pass-device banner in zh")
	emit_hs_proj.call(3)
	_assert(table._surface.visible and not table._wait_banner.visible,
		"Confirming target seat 3 restores board surface and clears pass-device banner")
	table.queue_free()
	hs.queue_free()

func _ws_proj_frame(match_id: String, body: Dictionary) -> String:
	return JSON.stringify({
		"match_data": {
			"match_id": match_id,
			"op_code": TcgSession.OP_PROJECTION,
			"data": Marshalls.utf8_to_base64(JSON.stringify(body)),
		}
	})

func _test_wave6_i18n_and_session(assets: PackAssetLoader) -> void:
	var cid := str(assets.list_cards("demo-elements")[0]["cardId"])

	# 1. Full EN -> JA -> ZH live i18n parity across AppShell, Lobby, DeckLab, Replay, Tabletop, Inspector, PromptOverlay
	var shell := AppShell.new()
	shell.settings_path_override = SETTINGS
	shell.profile_path_override = PROFILE
	var vp := _desktop(shell)
	shell.assets.register_client_pack(assets.get_pack("demo-elements"))
	shell.deck_lab_scene.load_pack("demo-elements")
	shell.deck_lab_scene.add_card_to_deck(cid)
	var sample_proj := _make_sample_projection("1v1", "demo-elements", cid)
	sample_proj["legalActions"] = {
		"prompt": {"promptId": "p-i18n", "kind": "select_entities", "min": 0, "max": 1, "candidateRefs": [{"entityId": "h-a"}]},
		"actions": [],
	}
	shell.tabletop_scene.apply_projection(sample_proj)
	shell.replay_scene.load_frames([{"stepIndex": 0, "action": null, "projection": _make_sample_projection("1v1", "demo-elements", cid)}])

	for loc in ["ja", "zh", "en"]:
		shell.set_language(loc)
		var tr := shell.i18n
		_assert(tr.tr_key("status.offline") in shell._conn_badge.text,
			"AppShell connection badge translates offline state in %s" % loc)
		_assert(shell.lobby_scene._col1_lbl.text == tr.tr_key("lobby.col_server")
			and shell.lobby_scene._col2_lbl.text == tr.tr_key("lobby.col_play")
			and shell.lobby_scene._col3_lbl.text == tr.tr_key("lobby.col_series")
			and shell.lobby_scene._inspect_series_btn.text == tr.tr_key("lobby.inspect_series")
			and shell.lobby_scene._endpoint_edit.placeholder_text == tr.tr_key("lobby.endpoint_placeholder")
			and shell.lobby_scene._series_info_label.text == tr.tr_key("lobby.series_hint"),
			"LobbyScene headers, buttons, placeholders, and hints translate in %s" % loc)
		_assert(shell.deck_lab_scene._dtitle_lbl.text == tr.tr_key("deck.title")
			and shell.deck_lab_scene._saved_lbl.text == tr.tr_key("deck.saved_decks")
			and shell.deck_lab_scene._clear_btn.text == tr.tr_key("deck.clear")
			and shell.deck_lab_scene._hs_btn.text == tr.tr_key("deck.test_hotseat")
			and shell.deck_lab_scene._prev_btn.text == tr.tr_key("deck.prev")
			and shell.deck_lab_scene._next_btn.text == tr.tr_key("deck.next")
			and shell.deck_lab_scene._search_edit.placeholder_text == tr.tr_key("deck.search_placeholder")
			and shell.deck_lab_scene._color_opt.get_item_text(0) == tr.tr_key("deck.all_colors")
			and shell.deck_lab_scene._type_opt.get_item_text(0) == tr.tr_key("deck.all_types"),
			"DeckLabScene headings, buttons, filters, and placeholders translate in %s" % loc)
		_assert(shell.replay_scene._title_lbl.text == tr.tr_key("replay.title")
			and shell.replay_scene._refresh_btn.text == tr.tr_key("replay.refresh")
			and shell.replay_scene._viewer_lbl.text == tr.tr_key("replay.perspective")
			and shell.replay_scene._viewer_opt.get_item_text(0) == tr.tr_key("replay.spectator")
			and shell.replay_scene._action_label.text == tr.tr_key("replay.initial_state"),
			"ReplayPlayerScene sidebar, perspective, and action labels translate in %s" % loc)
		_assert(shell.tabletop_scene._inspector._card_name.text == tr.tr_key("table.hover_inspect")
			and shell.tabletop_scene._prompt_overlay._submit_btn.text == tr.tr_key("prompt.confirm_skip")
			and shell.tabletop_scene._prompt_overlay._cancel_btn.text == tr.tr_key("table.cancel"),
			"InspectorPanel and PromptOverlay translate in %s" % loc)

	# Verify DeckLab import dialog works under JA locale (decoupled from English title string)
	shell.set_language("ja")
	var exported_ja := shell.deck_lab_scene.export_deck_json()
	shell.deck_lab_scene._clear_deck()
	shell.deck_lab_scene._open_import_dialog()
	shell.deck_lab_scene._json_edit.text = exported_ja
	shell.deck_lab_scene._on_json_dialog_confirmed()
	shell.deck_lab_scene._json_dialog.hide()
	_assert(shell.deck_lab_scene._sections.get("main", []).size() == 1,
		"DeckLab JSON import dialog works under non-EN locale")
	shell.set_language("en")
	vp.queue_free()

	# 2. Long-session JWT renewal hardening (proactive background refresh, cooldown, clock-skew WS handshake, missing uid preservation)
	var now := int(Time.get_unix_time_from_system())
	var s := TcgSession.new()
	s.profile_path = PROFILE
	s.base_http_url = "http://127.0.0.1:7350"
	s.server_key = "defaultkey"
	s.device_id = "dev-long"
	s.user_id = "u-long"
	s.username = "LongRunner"
	s.refresh_token = "rt-long-1"
	s.active_match_id = "match-long-1"
	s.active_room_code = "LONG01"
	s.is_hotseat_mode = true
	s.hotseat_view_seat = 2
	root.add_child(s)
	var http_calls: Array = []
	s._request_executor = func(url: String, _h: PackedStringArray, _m: int, _b: String, cb: Callable) -> void:
		http_calls.append({"url": url, "cb": cb})
	var refreshed_count := {"n": 0}
	s.session_refreshed.connect(func(_u: String, _n: String) -> void: refreshed_count["n"] += 1)

	# Proactive background refresh triggers from _process when near expiry without calling call_rpc
	s.auth_token = _make_test_jwt("u-long", "LongRunner", now + 20)
	s._decode_jwt_identity(s.auth_token)
	s._process(0.016)
	_assert(http_calls.size() == 1 and http_calls[0]["url"].ends_with("/v2/account/session/refresh"),
		"Proactive _process triggers background JWT refresh within 30s skew")
	# Subsequent frames while in-flight or on cooldown do not spam requests
	s._process(0.016)
	_assert(http_calls.size() == 1, "In-flight proactive refresh does not spam duplicate requests")
	# Simulate transient 503 + network failure on fallback -> cooldown prevents immediate next-frame retry
	http_calls[0]["cb"].call(HTTPRequest.RESULT_SUCCESS, 503, PackedStringArray(), "Busy".to_utf8_buffer())
	http_calls[1]["cb"].call(HTTPRequest.RESULT_CANT_CONNECT, 0, PackedStringArray(), PackedByteArray())
	s._process(0.016)
	_assert(http_calls.size() == 2 and s.refresh_token == "rt-long-1",
		"Transient proactive refresh failure enforces cooldown and preserves refresh_token")

	# Manual/RPC queuing while _refresh_in_flight is true even if auth_token is still present
	s._proactive_refresh_cooldown_until = 0
	s.refresh_session()
	var queued_res := []
	s.call_rpc("tcg_list_packs", {}, func(v: Variant) -> void: queued_res.append(v))
	_assert(http_calls.size() == 3 and s._pending_rpcs.size() == 1,
		"RPC called while _refresh_in_flight queues instead of using rotating token")
	# Refreshed JWT lacking uid claim preserves existing user_id and match state
	var no_uid_jwt := _make_test_jwt("", "", now + 3600)
	http_calls[2]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), JSON.stringify({"token": no_uid_jwt, "refresh_token": "rt-long-2"}).to_utf8_buffer())
	_assert(s.user_id == "u-long" and s.username == "LongRunner" and refreshed_count["n"] == 1
		and s.active_match_id == "match-long-1" and s.hotseat_view_seat == 2,
		"Refresh preserves user_id/username/match state when refreshed JWT omits uid")
	_assert(http_calls.size() == 4 and http_calls[3]["url"].ends_with("/v2/rpc/tcg_list_packs"),
		"Queued RPC dispatches after in-flight refresh completes")
	http_calls[3]["cb"].call(HTTPRequest.RESULT_SUCCESS, 200, PackedStringArray(), _rpc_ok_raw({"packs": []}))
	_assert(queued_res.size() == 1, "Queued RPC delivers response after refresh")

	# Clock-skewed WS handshake failure marks _force_refresh_before_ws so next connect_socket refreshes
	s._ws_connecting = true
	s._ws_connected = false
	var ws_errs := []
	s.ws_error.connect(func(c: int, m: String) -> void: ws_errs.append([c, m]))
	s._process(0.016)
	_assert(s._force_refresh_before_ws and s._reconnect_scheduled,
		"Failed WS handshake sets _force_refresh_before_ws and schedules reconnect")
	s.connect_socket()
	_assert(s._pending_ws_connect and not s._force_refresh_before_ws and http_calls.size() == 5,
		"connect_socket refreshes JWT when _force_refresh_before_ws is set even with non-expiring local exp")
	# Exhausted reconnect attempts emit ws_error instead of dropping silently on transient refresh failure
	s._reconnect_attempts = s.max_reconnect_attempts
	http_calls[4]["cb"].call(HTTPRequest.RESULT_SUCCESS, 503, PackedStringArray(), "Unavailable".to_utf8_buffer())
	http_calls[5]["cb"].call(HTTPRequest.RESULT_CANT_CONNECT, 0, PackedStringArray(), PackedByteArray())
	_assert(ws_errs.size() == 2 and ws_errs.back()[0] == ERR_UNAUTHORIZED,
		"_fail_refresh emits ws_error when transient failure exhausts max_reconnect_attempts")
	s.free()

	# 3. Bot-acts-before-first-human-prompt handling (synthetic multi-step sequence + out-of-order guard)
	var bs := _session()
	var table := TabletopScene.new()
	var b_vp := _desktop(table)
	var b_i18n := TcgI18n.new()
	var b_cos := CosmeticsManager.new()
	b_cos.settings_path = SETTINGS
	b_cos.sfx_muted = true
	table.bind_services(bs, b_i18n, assets, b_cos)
	bs.join_match("m-bot-first", false, false)
	_assert(not bs.has_received_human_prompt and not bs.awaiting_opening_opponent and bs.last_projection_revision == -1,
		"Fresh match join resets prompt/bot-opening tracking")

	var make_bot_proj := func(rev: int, turn_num: int, active_seat: int, bot_units: int, prompt_dict: Dictionary) -> Dictionary:
		var p := _make_sample_projection("1v1", "demo-elements", cid)
		p["matchId"] = "m-bot-first"
		p["revision"] = rev
		p["turnNumber"] = turn_num
		p["phase"] = "setup" if rev == 0 else "main"
		p["turn"] = {"turnDirection": "clockwise", "activeSeats": [active_seat]}
		var units := []
		for i in range(bot_units):
			units.append({"ref": {"entityId": "bot-u-%d" % i, "generation": 1}, "cardId": cid, "ownerSeat": 1, "orientation": "active", "stats": {"ap": 3, "hp": 3}})
		p["zones"][3]["entities"] = units
		p["zones"][3]["count"] = units.size()
		var legal := {"actions": [], "canConcede": true}
		if not prompt_dict.is_empty():
			legal["prompt"] = prompt_dict
		p["legalActions"] = legal
		return p

	# Rev 0: Bot acts first (setup); human has neither prompt nor actions yet
	var rev0: Dictionary = make_bot_proj.call(0, 1, 1, 0, {})
	bs._handle_ws_frame(_ws_proj_frame("m-bot-first", rev0))
	_assert(bs.awaiting_opening_opponent and not bs.has_received_human_prompt and bs.last_projection_revision == 0,
		"Rev 0 bot-first opening sets awaiting_opening_opponent=true and has_received_human_prompt=false")
	_assert(table._wait_banner.visible and table._wait_label.text == b_i18n.tr_key("table.waiting_opponent")
		and not table._prompt_overlay.visible and table._inspector._end_btn.disabled and not table._inspector._concede_btn.disabled,
		"Tabletop displays waiting banner, disables End Phase, and preserves Concede while bot opens")

	# Rev 1: Bot plays opening unit before human's first prompt
	var rev1: Dictionary = make_bot_proj.call(1, 1, 1, 1, {})
	bs._handle_ws_frame(_ws_proj_frame("m-bot-first", rev1))
	_assert(bs.awaiting_opening_opponent and _card_by_id(table, "bot-u-0") != null and table._wait_banner.visible,
		"Rev 1 renders bot unit on board while keeping waiting banner active before first human prompt")

	# Out-of-order stale Rev 0 arriving after Rev 1 is dropped cleanly
	bs._handle_ws_frame(_ws_proj_frame("m-bot-first", rev0))
	_assert(bs.last_projection_revision == 1 and _card_by_id(table, "bot-u-0") != null,
		"Stale Rev 0 projection arriving out-of-order is ignored")

	# Rev 2: Bot finishes Turn 1 -> Turn 2 begins and Human receives their FIRST prompt
	var first_prompt := {
		"promptId": "p-first-human",
		"kind": "choose_option",
		"label": {"en": "Choose opening bonus"},
		"options": [{"id": "opt-a", "label": {"en": "Draw 1"}}, {"id": "opt-b", "label": {"en": "Gain 1 Resource"}}],
	}
	var rev2: Dictionary = make_bot_proj.call(2, 2, 0, 1, first_prompt)
	bs._handle_ws_frame(_ws_proj_frame("m-bot-first", rev2))
	_assert(bs.has_received_human_prompt and not bs.awaiting_opening_opponent and bs.last_projection_revision == 2,
		"Rev 2 first human prompt flips has_received_human_prompt=true and clears awaiting_opening_opponent")
	_assert(table._prompt_overlay.visible and table._surface._prompt_active and not table._wait_banner.visible
		and "TURN 2" in table._fx_bus._banner_label.text,
		"First human prompt opens PromptOverlay, locks board actions, hides wait banner, and shows Turn 2 banner")

	# Out-of-order stale Rev 1 (without prompt) cannot wipe out Human's active first prompt!
	bs._handle_ws_frame(_ws_proj_frame("m-bot-first", rev1))
	_assert(bs.last_projection_revision == 2 and table._prompt_overlay.visible and table._prompt_overlay._prompt.get("promptId") == "p-first-human",
		"Stale pre-prompt Rev 1 arriving out-of-order cannot clobber first human prompt")

	# Same-revision OP_SYNC resync (Rev 2) after reconnect restores cleanly
	bs._handle_ws_frame(_ws_proj_frame("m-bot-first", rev2))
	_assert(table._prompt_overlay.visible and table._prompt_overlay._prompt.get("promptId") == "p-first-human",
		"Same-revision OP_SYNC resync preserves active first human prompt")

	# Late-bound TabletopScene syncs cached session.last_projection / last_clocks automatically
	bs._handle_ws_frame(JSON.stringify({
		"match_data": {
			"match_id": "m-bot-first",
			"op_code": TcgSession.OP_CLOCKS,
			"data": Marshalls.utf8_to_base64(JSON.stringify({"seats": [{"seatIndex": 0, "turnRemainingMs": 45000, "decisionRemainingMs": 15000, "connected": true}]})),
		}
	}))
	var late_table := TabletopScene.new()
	root.add_child(late_table)
	late_table.bind_services(bs, b_i18n, assets, b_cos)
	_assert(late_table._prompt_overlay.visible and "45s/15s" in late_table._inspector._clock_label.text,
		"Late-bound TabletopScene restores cached session projection and clocks")
	late_table.queue_free()

	# Bot wins before first human prompt ever arrives -> clears awaiting_opening_opponent and waiting banner
	bs.join_match("m-bot-otk", false, false)
	bs._handle_ws_frame(_ws_proj_frame("m-bot-otk", make_bot_proj.call(0, 1, 1, 0, {})))
	var bot_win: Dictionary = make_bot_proj.call(1, 1, 1, 1, {})
	bot_win["matchId"] = "m-bot-otk"
	bot_win["gameOver"] = {"reason": "bot_victory", "winningSeats": [1]}
	bs._handle_ws_frame(_ws_proj_frame("m-bot-otk", bot_win))
	_assert(not bs.awaiting_opening_opponent and not table._wait_banner.visible and "MATCH OVER" in table._inspector._phase_label.text,
		"Terminal state before first human prompt clears awaiting_opening_opponent and shows MATCH OVER")

	# 4. CardTableSurface._is_team_eliminated matches seatIndex even when seats array is out of order
	var disordered_proj := _make_sample_projection("ffa_ring", "demo-elements", cid)
	disordered_proj["seats"] = [
		{"seatIndex": 2, "teamId": "seat-2", "eliminated": true},
		{"seatIndex": 1, "teamId": "seat-1", "eliminated": false},
		{"seatIndex": 0, "teamId": "seat-0", "eliminated": false},
	]
	_assert(not table._surface._is_team_eliminated(disordered_proj, [0])
		and not table._surface._is_team_eliminated(disordered_proj, [1])
		and table._surface._is_team_eliminated(disordered_proj, [2]),
		"_is_team_eliminated resolves seat status by seatIndex even when seats array is out of order")

	b_vp.queue_free()
	bs.queue_free()

func _test_wave7_ux_focus_and_lifecycle(assets: PackAssetLoader) -> void:
	# 1. Core hardening checks: PackAssetLoader (.jpeg, MIN_IMAGE_DIM=48, :v1:<tail>), CosmeticsManager, TcgUtils, TcgI18n
	var w7_root := "user://w7-art-%d-%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	var w7_dir := ProjectSettings.globalize_path(w7_root.path_join("w7pack"))
	DirAccess.make_dir_recursive_absolute(w7_dir)
	var ok_img := Image.create(48, 48, false, Image.FORMAT_RGB8)
	ok_img.fill(Color.DARK_CYAN)
	var jpeg_bytes := ok_img.save_jpg_to_buffer()
	var jf := FileAccess.open(w7_dir.path_join("good.jpeg"), FileAccess.WRITE)
	jf.store_buffer(jpeg_bytes)
	jf.close()
	var empty_tail_comment := "MultiTCG.local-render.v1:\n".to_utf8_buffer()
	var bad_com_path := w7_dir.path_join("empty_tail.jpg")
	var bf := FileAccess.open(bad_com_path, FileAccess.WRITE)
	bf.store_buffer(jpeg_bytes.slice(0, 2))
	bf.store_buffer(PackedByteArray([0xff, 0xfe, 0, empty_tail_comment.size() + 2]))
	bf.store_buffer(empty_tail_comment)
	bf.store_buffer(jpeg_bytes.slice(2))
	bf.close()
	var tiny_img := Image.create(16, 16, false, Image.FORMAT_RGBA8)
	tiny_img.fill(Color.RED)
	tiny_img.save_png(w7_dir.path_join("tiny.png"))

	var w7_loader := PackAssetLoader.new()
	w7_loader.asset_root = w7_root
	w7_loader.register_client_pack({
		"manifest": {"packId": "w7pack"},
		"catalog": {"cards": {
			"c_jpeg": {"cardId": "c_jpeg", "artKey": "good"},
			"c_tiny": {"cardId": "c_tiny", "artKey": "tiny"},
			"c_tail": {"cardId": "c_tail", "artKey": "empty_tail"},
		}},
	})
	_assert(w7_loader.get_card_texture("w7pack", "c_jpeg") != null, "PackAssetLoader loads .jpeg files >= 48x48")
	_assert(w7_loader.get_card_texture("w7pack", "c_tiny") == null, "PackAssetLoader rejects < 48x48 images")
	var tail_tex := w7_loader.get_card_texture("w7pack", "c_tail")
	_assert(tail_tex != null and not PackAssetLoader.is_text_render(tail_tex),
		"PackAssetLoader requires non-empty :v1:<tail> to mark local text-render artwork")
	for f in ["good.jpeg", "empty_tail.jpg", "tiny.png"]:
		DirAccess.remove_absolute(w7_dir.path_join(f))
	DirAccess.remove_absolute(w7_dir)
	DirAccess.remove_absolute(ProjectSettings.globalize_path(w7_root))

	var cos_test := CosmeticsManager.new()
	cos_test.settings_path = "user://nonexistent-w7-%d.cfg" % Time.get_ticks_usec()
	cos_test.reduced_motion = true
	cos_test.load_settings()
	_assert(not cos_test.reduced_motion and CosmeticsManager._sanitize_asset_root("../bad\n") == "user://asset-packs",
		"CosmeticsManager resets defaults on load and sanitizes traversal/control paths")
	var bad_cos := CosmeticsManager.new()
	bad_cos.settings_path = "user://w7-missing-dir-%d/sub/settings.cfg" % Time.get_ticks_usec()
	var cos_emitted := [0]
	bad_cos.cosmetics_changed.connect(func() -> void: cos_emitted[0] += 1)
	bad_cos.set_reduced_motion(true)
	_assert(bad_cos.last_save_error != OK and cos_emitted[0] == 0,
		"CosmeticsManager suppresses cosmetics_changed when save_settings fails")

	_assert(TcgUtils.as_int(NAN, 7) == 7 and TcgUtils.as_int(INF, 9) == 9,
		"TcgUtils.as_int guards NAN and INF")
	_assert(TcgUtils.is_zone_concealed({"viewer": {"kind": "seat", "seatIndex": 0}}, {"zoneId": "z", "ownerSeat": 1, "visibility": "mystery_vis"}),
		"TcgUtils.is_zone_concealed fails closed on unknown visibility strings")

	var tr7 := TcgI18n.new()
	_assert(tr7.resolve_text(null) == "" and tr7.resolve_text({"zz": "Alt", "aa": "First"}) == "First",
		"TcgI18n.resolve_text returns empty for null and picks sorted non-empty fallback")
	for loc in TcgI18n.LOCALES:
		tr7.set_locale(loc)
		for key in ["cosmetics.reduced_motion", "app.dismiss_error", "table.choose_action"]:
			_assert(tr7.tr_key(key) != key, "i18n %s provides translation for %s" % [loc, key])

	# 2. TcgSession #250 item 2 hardening: pending_hotseat_seat reset on WS error/reject, attempt_id guard, auth-close refresh
	var hs_sess := _session()
	hs_sess.join_match("m-w7-hs", false, true)
	var hs_confirmed := []
	hs_sess.hotseat_seat_confirmed.connect(func(s: int) -> void: hs_confirmed.append(s))
	hs_sess.request_sync(1)
	_assert(hs_sess.pending_hotseat_seat == 1, "Hotseat request_sync(1) sets pending_hotseat_seat")
	hs_sess._handle_ws_frame(JSON.stringify({"error": {"code": 400, "message": "seat rejected"}}))
	_assert(hs_sess.pending_hotseat_seat == -1 and hs_confirmed.size() == 1,
		"WS error clears pending_hotseat_seat and confirms unlock")
	hs_sess.request_sync(1)
	hs_sess._handle_ws_frame(JSON.stringify({
		"match_data": {
			"match_id": "m-w7-hs",
			"op_code": TcgSession.OP_RECEIPT,
			"data": Marshalls.utf8_to_base64(JSON.stringify({"result": "rejected", "code": "NOT_MEMBER", "message": "denied"})),
		}
	}))
	_assert(hs_sess.pending_hotseat_seat == -1, "Rejected NOT_MEMBER OP_RECEIPT clears pending_hotseat_seat")

	# Per-seat has_received_human_prompt in hotseat
	var cards7 := assets.list_cards("demo-elements")
	var cid7: String = cards7[0]["cardId"]
	var make_hs_proj := func(seat_i: int, rev: int, prompt: Dictionary) -> Dictionary:
		var p := _make_sample_projection("1v1", "demo-elements", cid7)
		p["matchId"] = "m-w7-hs"
		p["revision"] = rev
		p["viewer"] = {"kind": "seat", "seatIndex": seat_i}
		p["legalActions"] = {"actions": [], "prompt": prompt}
		return p
	hs_sess._handle_ws_frame(JSON.stringify({
		"match_data": {"match_id": "m-w7-hs", "op_code": TcgSession.OP_PROJECTION, "data": Marshalls.utf8_to_base64(JSON.stringify(make_hs_proj.call(0, 1, {"promptId": "p0", "kind": "choose_option"})))}
	}))
	var seat0_prompted := hs_sess.has_received_human_prompt
	hs_sess._handle_ws_frame(JSON.stringify({
		"match_data": {"match_id": "m-w7-hs", "op_code": TcgSession.OP_PROJECTION, "data": Marshalls.utf8_to_base64(JSON.stringify(make_hs_proj.call(1, 1, {})))}
	}))
	_assert(seat0_prompted and not hs_sess.has_received_human_prompt and hs_sess.awaiting_opening_opponent and hs_sess._human_prompt_seats.size() == 1 and hs_sess._human_prompt_seats.has(0) and not hs_sess._human_prompt_seats.has(1),
		"Hotseat tracks has_received_human_prompt per seat without seat 0 suppressing seat 1")

	# _fail_refresh attempt_id guard
	hs_sess.refresh_token = ""
	hs_sess._auth_attempt_id = 5
	var auth_fail_count := [0]
	hs_sess.auth_failed.connect(func(_r: String) -> void: auth_fail_count[0] += 1)
	hs_sess._fail_refresh("stale", false, 4)
	_assert(auth_fail_count[0] == 0, "Stale _fail_refresh attempt_id does not emit auth_failed")
	hs_sess.queue_free()

	# 3. CardTableSurface #250 item 3 & thin-client anchor lookup (#105 B.6)
	var surf := CardTableSurface.new()
	root.add_child(surf)
	var surf_cos := CosmeticsManager.new()
	surf_cos.settings_path = SETTINGS
	surf_cos.load_settings()
	var surf_proj := _make_sample_projection("1v1", "demo-elements", cid7)
	surf_proj["revision"] = 7
	var tgt_action := {
		"intentKind": "attack",
		"sourceRef": {"entityId": "h-a"},
		"validTargetRefs": [{"entityId": "opp-unit", "generation": 1}],
		"validTargetTeams": ["seat-1"],
	}
	surf_proj["legalActions"] = {"actions": [tgt_action], "prompt": {}}
	surf.render_projection(surf_proj, tr7, assets, surf_cos, [], {}, false)
	surf.begin_action_target_selection(tgt_action)
	_assert(not surf._pending_targeted_action.is_empty(), "Targeting action active before duplicate sync")
	surf.render_projection(surf_proj.duplicate(true), tr7, assets, surf_cos, [], {}, false)
	_assert(not surf._pending_targeted_action.is_empty(),
		"Duplicate same-revision OP_SYNC preserves _pending_targeted_action")
	var next_proj := surf_proj.duplicate(true)
	next_proj["revision"] = 8
	surf.render_projection(next_proj, tr7, assets, surf_cos, [], {}, false)
	_assert(surf._pending_targeted_action.is_empty(),
		"Advancing revision clears _pending_targeted_action")

	# Thin-client anchor zone lookup with custom zoneIds
	var custom_proj := {
		"matchId": "m-anchor",
		"packId": "demo-elements",
		"turnNumber": 1,
		"phase": "main",
		"viewer": {"kind": "seat", "seatIndex": 0},
		"teams": [{"teamId": "A", "seats": [0]}, {"teamId": "B", "seats": [1]}],
		"seats": [{"seatIndex": 0, "teamId": "A"}, {"seatIndex": 1, "teamId": "B"}],
		"topology": {
			"layoutMode": "1v1",
			"cardZones": [
				{"zoneId": "front", "anchor": "front_row", "visibility": "public", "owner": "seat", "label": {"en": "Front"}},
				{"zoneId": "life_cards", "anchor": "shields", "visibility": "hidden", "owner": "seat"},
				{"zoneId": "command_core", "anchor": "base", "visibility": "public", "owner": "seat"},
				{"zoneId": "energy_pool", "anchor": "resources", "visibility": "public", "owner": "seat"},
				{"zoneId": "discard_pile", "anchor": "trash", "visibility": "public", "owner": "seat"},
			],
		},
		"zones": [
			{"zoneId": "front", "ownerSeat": 0, "visibility": "public", "entities": []},
			{"zoneId": "front", "ownerSeat": 1, "visibility": "public", "entities": []},
			{"zoneId": "life_cards", "ownerSeat": 0, "teamId": "A", "count": 4, "visibility": "hidden", "entities": []},
			{"zoneId": "life_cards", "ownerSeat": 1, "teamId": "B", "count": 3, "visibility": "hidden", "entities": []},
			{"zoneId": "command_core", "ownerSeat": 0, "teamId": "A", "count": 1, "visibility": "public", "entities": [{"ref": {"entityId": "b0", "generation": 1}, "cardId": cid7, "stats": {"hp": 5}, "counters": {"damage": 1}}]},
			{"zoneId": "command_core", "ownerSeat": 1, "teamId": "B", "count": 1, "visibility": "public", "entities": [{"ref": {"entityId": "b1", "generation": 1}, "cardId": cid7, "stats": {"hp": 6}, "counters": {"damage": 0}}]},
			{"zoneId": "energy_pool", "ownerSeat": 0, "teamId": "A", "count": 2, "visibility": "public", "entities": [{"ref": {"entityId": "r0", "generation": 1}, "orientation": "active", "entityKind": "resource"}, {"ref": {"entityId": "r1", "generation": 1}, "orientation": "active", "entityKind": "token"}]},
			{"zoneId": "energy_pool", "ownerSeat": 1, "teamId": "B", "count": 1, "visibility": "public", "entities": [{"ref": {"entityId": "r2", "generation": 1}, "orientation": "rested", "entityKind": "resource"}]},
			{"zoneId": "discard_pile", "ownerSeat": 0, "teamId": "A", "count": 5, "visibility": "public", "entities": []},
			{"zoneId": "discard_pile", "ownerSeat": 1, "teamId": "B", "count": 2, "visibility": "public", "entities": []},
		],
		"legalActions": {"actions": [], "prompt": {}},
	}
	surf.render_projection(custom_proj, tr7, assets, surf_cos, [], {}, false)
	await process_frame
	var surf_labels := _visible_labels(surf)
	_assert(surf_labels.any(func(s: String) -> bool: return "4" in s and "4/5" in s)
		and surf_labels.any(func(s: String) -> bool: return "2/2 (EX:1)" in s and "5" in s),
		"CardTableSurface resolves custom zoneIds via topology.cardZones[].anchor for shields/base/resources/trash")
	root.remove_child(surf)
	surf.queue_free()

	# 4. Live 1280x720 SubViewport focus, keyboard, arrow, scrubber coalescing, and reduced-motion UX checks
	var ux_vp := SubViewport.new()
	ux_vp.size = Vector2i(1280, 720)
	ux_vp.gui_disable_input = false
	root.add_child(ux_vp)

	# 4a. CardView keyboard focus, reduced motion, generic stats, and exit cleanup
	var cv := CardView.new()
	var cv_cos := CosmeticsManager.new()
	cv_cos.settings_path = SETTINGS
	cv_cos.reduced_motion = true
	var cv_hovered := [0]
	var cv_clicked := [0]
	cv.card_hovered.connect(func(_e: Dictionary, _m: Dictionary) -> void: cv_hovered[0] += 1)
	cv.card_clicked.connect(func(_e: Dictionary, _m: Dictionary) -> void: cv_clicked[0] += 1)
	ux_vp.add_child(cv)
	cv.setup("demo-elements", {
		"ref": {"entityId": "cv-focus", "generation": 1},
		"cardId": cid7,
		"stats": {"atk": 3, "def": 2},
	}, tr7, assets, cv_cos, true, false)
	_assert(cv._stats_label.text == "atk:3 · def:2", "CardView formats generic non-ap/hp scalar stats")
	await process_frame
	cv.grab_focus()
	await process_frame
	_assert(cv.focus_mode == Control.FOCUS_ALL and cv.z_index == 10 and cv.scale == Vector2.ONE and cv_hovered[0] >= 1,
		"CardView focus raises z_index, emits card_hovered, and respects reduced_motion scale")
	var acc_ev := InputEventAction.new()
	acc_ev.action = "ui_accept"
	acc_ev.pressed = true
	ux_vp.push_input(acc_ev)
	await process_frame
	_assert(cv_clicked[0] == 1, "CardView activates via keyboard ui_accept")
	cv.hide()
	await process_frame
	_assert(cv.z_index == 0 and cv.scale == Vector2.ONE, "CardView resets z_index/scale when hidden")
	ux_vp.remove_child(cv)
	cv.queue_free()

	# 4b. TabletopScene + TargetingArrow + PromptOverlay Esc/Focus + InspectorPanel widths
	var tbl := TabletopScene.new()
	tbl.set_anchors_preset(Control.PRESET_FULL_RECT)
	ux_vp.add_child(tbl)
	var tbl_sess := _session()
	tbl_sess.join_match("m-w7-tbl")
	tbl.bind_services(tbl_sess, tr7, assets, surf_cos)
	tbl.apply_projection(surf_proj)
	await process_frame
	await process_frame
	_assert(tbl._inspector.size.x <= 350.0, "InspectorPanel stays <= 350px wide at 1280x720")
	tbl._surface.begin_action_target_selection(tgt_action)
	await process_frame
	_assert(tbl._arrow.active, "TargetingArrow activates on begin_action_target_selection")
	var mm := InputEventMouseMotion.new()
	mm.position = Vector2(420, 180)
	mm.global_position = Vector2(420, 180)
	ux_vp.push_input(mm)
	await process_frame
	_assert(tbl._arrow.end_pos.distance_to(Vector2(420, 180) - tbl._arrow.global_position) < 2.0,
		"TargetingArrow follows mouse motion while active")
	tbl.hide()
	await process_frame
	_assert(not tbl._arrow.active, "TargetingArrow clears when TabletopScene hides")
	tbl.show()
	await process_frame

	# PromptOverlay focus + Esc cancel
	var prompt_proj := surf_proj.duplicate(true)
	prompt_proj["revision"] = 9
	prompt_proj["legalActions"] = {"actions": [], "prompt": {
		"promptId": "p-esc",
		"kind": "select_entities",
		"min": 0,
		"max": 1,
		"cancelable": true,
		"candidateRefs": [{"entityId": "cand-a", "generation": 1}],
		"candidateMeta": {"cand-a": {"cardId": cid7, "label": {"en": "Candidate A"}}},
	}}
	tbl.apply_projection(prompt_proj)
	await process_frame
	await process_frame
	_assert(ux_vp.gui_get_focus_owner() == tbl._prompt_overlay._options_box.get_child(0),
		"PromptOverlay grabs initial focus on first candidate")
	var esc_ev := InputEventKey.new()
	esc_ev.keycode = KEY_ESCAPE
	esc_ev.pressed = true
	ux_vp.push_input(esc_ev)
	await process_frame
	_assert(tbl_sess.sent.size() == 1 and tbl_sess.sent[0].payload.get("intent", {}).get("cancelled") == true,
		"PromptOverlay Esc sends cancelled prompt_response")
	ux_vp.remove_child(tbl)
	tbl.queue_free()
	tbl_sess.queue_free()

	# 4c. ReplayPlayerScene scrubber coalescing + transport focus Space/Right
	var rp7 := ReplayPlayerScene.new()
	rp7.set_anchors_preset(Control.PRESET_FULL_RECT)
	ux_vp.add_child(rp7)
	rp7.bind_services(null, tr7, assets, surf_cos)
	var frames7 := []
	for step_i in range(6):
		var fp := _make_sample_projection("1v1", "demo-elements", cid7)
		fp["turnNumber"] = step_i + 1
		frames7.append({"projection": fp, "action": {"seatIndex": 0, "intent": {"kind": "pass"}}})
	rp7.load_frames(frames7)
	await process_frame
	await process_frame
	var before_renders := rp7._render_count
	rp7._scrubber.value = 1
	rp7._scrubber.value = 3
	rp7._scrubber.value = 5
	_assert(rp7._render_count == before_renders and rp7._current_index == 5,
		"ReplayPlayerScene scrubber defers heavy board rebuild while updating index immediately")
	await process_frame
	_assert(rp7._render_count == before_renders + 1 and rp7._current_index == 5,
		"ReplayPlayerScene scrubber coalesces rapid updates to 1 frame render")
	rp7._play_btn.grab_focus()
	await process_frame
	var sp_ev := InputEventKey.new()
	sp_ev.keycode = KEY_SPACE
	sp_ev.pressed = true
	ux_vp.push_input(sp_ev)
	await process_frame
	_assert(rp7._playing == true, "ReplayPlayerScene KEY_SPACE with focused _play_btn toggles once without double-trigger")
	rp7.pause_playback()
	rp7.seek_step(2)
	rp7._play_btn.grab_focus()
	await process_frame
	var rt_ev := InputEventKey.new()
	rt_ev.keycode = KEY_RIGHT
	rt_ev.pressed = true
	ux_vp.push_input(rt_ev)
	await process_frame
	_assert(rp7._current_index == 3 and ux_vp.gui_get_focus_owner() == rp7._play_btn,
		"ReplayPlayerScene KEY_RIGHT while transport focused steps forward without shifting button focus")
	ux_vp.remove_child(rp7)
	rp7.queue_free()

	# 4d. CosmeticsScene scroll, reduced_motion, non-clobbering input edit; AppShell badge & theme focus style
	var cs7 := CosmeticsScene.new()
	cs7.set_anchors_preset(Control.PRESET_FULL_RECT)
	ux_vp.add_child(cs7)
	cs7.bind_services(surf_cos, assets, tr7)
	await process_frame
	cs7._asset_root_edit.text = "user://unapplied-edit"
	cs7._reduced_motion_check.button_pressed = true
	await process_frame
	_assert(cs7.get_child(0) is ScrollContainer and cs7._asset_root_edit.text == "user://unapplied-edit" and surf_cos.reduced_motion,
		"CosmeticsScene wraps content in ScrollContainer and toggles reduced_motion without clobbering unapplied asset root")
	ux_vp.remove_child(cs7)
	cs7.queue_free()

	var app7 := AppShell.new()
	app7.settings_path_override = SETTINGS
	app7.profile_path_override = PROFILE
	ux_vp.add_child(app7)
	await process_frame
	app7.session.auth_failed.emit("expired")
	_assert("▲" in app7._conn_badge.text, "AppShell shows high-contrast glyph ▲ on auth_failed")
	app7.session.ws_error.emit(401, "unauthorized")
	_assert(app7._error_bar.visible, "AppShell shows _error_bar on ws_error")
	app7._switch_page("cosmetics")
	_assert(not app7._error_bar.visible, "AppShell hides _error_bar on page switch")
	var test_btn := Button.new()
	TcgThemeFactory.style_button(test_btn, true)
	_assert(test_btn.has_theme_stylebox_override("focus") and test_btn.has_theme_stylebox_override("disabled"),
		"TcgThemeFactory.style_button provides distinct focus and disabled StyleBoxes")
	test_btn.queue_free()
	ux_vp.remove_child(app7)
	app7.queue_free()

	ux_vp.queue_free()
	await process_frame

func _make_vp(w: int = 1280, h: int = 720) -> SubViewport:
	var vp := SubViewport.new()
	vp.size = Vector2i(w, h)
	vp.gui_disable_input = false
	root.add_child(vp)
	return vp

func _push_action(vp: Viewport, action_name: String) -> void:
	for down in [true, false]:
		var ev := InputEventAction.new()
		ev.action = action_name
		ev.pressed = down
		vp.push_input(ev)

func _push_joy_button(vp: Viewport, button_idx: int) -> void:
	var ev := InputEventJoypadButton.new()
	ev.button_index = button_idx
	ev.pressed = true
	vp.push_input(ev)
	var rel := InputEventJoypadButton.new()
	rel.button_index = button_idx
	rel.pressed = false
	vp.push_input(rel)

func _test_wave8_a11y_topology_and_motion(assets: PackAssetLoader) -> void:
	var cid: String = assets.list_cards("demo-elements")[0].cardId

	# 1. TcgSession topology cache, metadata.cacheTopology, hotseat OP_SYNC sinceRevision omission, and cold resync
	var ts := _session()
	ts.active_match_id = "topo-m1"
	ts.is_hotseat_mode = true
	ts._send_join()
	_assert(not ts.ws_sent.is_empty() and TcgUtils.as_dict(ts.ws_sent.back().get("match_join")).get("metadata") == {"cacheTopology": "true"},
		"TcgSession._send_join sends metadata.cacheTopology = 'true'")
	ts.is_spectating = true
	ts._send_join()
	_assert(TcgUtils.as_dict(ts.ws_sent.back().get("match_join")).get("metadata") == {"cacheTopology": "true", "spectator": "true"},
		"TcgSession._send_join merges spectator and cacheTopology metadata")
	ts.is_spectating = false

	var base_proj := _make_sample_projection("1v1", "demo-elements", cid)
	base_proj["matchId"] = "topo-m1"
	base_proj["revision"] = 5
	ts._handle_ws_frame(_ws_proj_frame("topo-m1", base_proj))
	_assert(not ts._cached_match_topology.is_empty(), "TcgSession caches topology from first OP_PROJECTION")
	var omitted_proj := base_proj.duplicate(true)
	omitted_proj.erase("topology")
	omitted_proj["revision"] = 6
	ts._handle_ws_frame(_ws_proj_frame("topo-m1", omitted_proj))
	var expected_topo: Dictionary = JSON.parse_string(JSON.stringify(base_proj["topology"]))
	_assert(TcgUtils.as_dict(ts.last_projection.get("topology")) == expected_topo,
		"TcgSession injects _cached_match_topology onto OP_PROJECTION frames omitting topology")

	ts.sent.clear()
	ts.request_sync()
	_assert(ts.sent.size() == 1 and ts.sent[0].payload.get("sinceRevision") == 6 and ts.sent[0].payload.get("omitTopology") == true,
		"Regular request_sync sends sinceRevision and omitTopology: true when topology cached")
	ts.sent.clear()
	ts.request_sync(1)
	_assert(ts.sent.size() == 1 and not ts.sent[0].payload.has("sinceRevision") and ts.sent[0].payload.get("hotseatViewSeat") == 1 and ts.sent[0].payload.get("omitTopology") == true,
		"Hotseat switch request_sync omits sinceRevision while preserving omitTopology: true")
	ts.sent.clear()
	ts.request_sync()
	_assert(ts.sent.size() == 1 and not ts.sent[0].payload.has("sinceRevision") and ts.sent[0].payload.get("hotseatViewSeat") == 1,
		"Pending hotseat sync omits sinceRevision")

	# Reconnect preserves _cached_match_topology; hotseat reconnect OP_SYNC omits sinceRevision
	ts._cached_match_topology.clear()
	ts._cold_topology_resync_sent = false
	ts._topology_cache_negotiated = true
	ts._ws_connected = true
	ts.sent.clear()
	ts._handle_ws_frame(_ws_proj_frame("topo-m1", omitted_proj))
	_assert(ts.sent.size() == 1 and ts.sent[0].payload.get("omitTopology") == false,
		"Cold topology cache triggers one-shot OP_SYNC omitTopology: false recovery when negotiated & connected")
	ts._handle_ws_frame(_ws_proj_frame("topo-m1", omitted_proj))
	_assert(ts.sent.size() == 1, "Cold topology cache recovery does not loop on second omitted-topology frame")
	ts.leave_match()
	_assert(ts._cached_match_topology.is_empty() and not ts._topology_cache_negotiated and not ts._cold_topology_resync_sent,
		"leave_match clears topology cache state cleanly")
	var mock_ts := _session()
	mock_ts.active_match_id = "mock-m"
	mock_ts._ws_connected = true
	mock_ts._handle_ws_frame(_ws_proj_frame("mock-m", {"matchId": "mock-m", "revision": 1, "viewer": {"kind": "seat", "seatIndex": 0}, "legalActions": {}}))
	_assert(mock_ts.sent.is_empty(), "Minimal mock projections without topology_cache_negotiated emit no OP_SYNC")
	ts.queue_free()
	mock_ts.queue_free()

	# 2. SubViewport UX tests: PromptOverlay ui_cancel & focus restore, TableSurface ui_cancel & ref_key retention
	var vp := _make_vp(1280, 720)
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
	cos.settings_path = SETTINGS
	cos.reduced_motion = false
	cos.sfx_muted = false
	var tbl := TabletopScene.new()
	var tbl_sess := _session()
	tbl_sess.join_match("w8-m")
	tbl.bind_services(tbl_sess, i18n, assets, cos)
	vp.add_child(tbl)
	var proj := _make_sample_projection("1v1", "demo-elements", cid)
	proj["matchId"] = "w8-m"
	proj["revision"] = 1
	proj["zones"][2]["count"] = 1
	proj["zones"][2]["entities"] = [{"ref": {"entityId": "u-0", "generation": 1}, "cardId": cid, "ownerSeat": 0, "orientation": "active", "stats": {"ap": 3, "hp": 3}, "counters": {}, "attachments": []}]
	proj["zones"][3]["count"] = 1
	proj["zones"][3]["entities"] = [{"ref": {"entityId": "u-1", "generation": 1}, "cardId": cid, "ownerSeat": 1, "orientation": "active", "stats": {"ap": 2, "hp": 2}, "counters": {}, "attachments": []}]
	proj["zones"][4]["entities"] = [{"ref": {"entityId": "h-0", "generation": 1}, "cardId": cid, "hidden": false, "ownerSeat": 0}]
	proj["legalActions"] = {
		"actions": [
			{"intentKind": "play_unit", "sourceRef": {"entityId": "h-0", "generation": 1}, "validTargetRefs": [{"entityId": "u-0", "generation": 1}]},
			{"intentKind": "activate", "sourceRef": {"entityId": "u-0", "generation": 1}, "validTargetRefs": [{"entityId": "u-1", "generation": 1}]},
		],
	}
	tbl.apply_projection(proj)
	await process_frame
	await process_frame

	# Focus u-0 -> rebuild at revision 2 keeping u-0 -> retains focus on new CardView u-0
	var cv_u0 := tbl._surface.get_card_view("u-0#1")
	_assert(cv_u0 != null, "CardTableSurface.get_card_view finds u-0#1")
	cv_u0.grab_focus()
	await process_frame
	_assert(vp.gui_get_focus_owner() == cv_u0, "CardView u-0#1 acquires focus")
	var proj_rev2 := proj.duplicate(true)
	proj_rev2["revision"] = 2
	tbl.apply_projection(proj_rev2)
	await process_frame
	var rebuilt_u0 := tbl._surface.get_card_view("u-0#1")
	_assert(rebuilt_u0 != null and vp.gui_get_focus_owner() == rebuilt_u0 and rebuilt_u0 != cv_u0,
		"CardTableSurface._rebuild_board_ui preserves focus onto rebuilt CardView by ref_key")

	# Remove u-0 -> focus falls back without nulling out or overwriting inspector
	var proj_no_u0 := proj_rev2.duplicate(true)
	proj_no_u0["revision"] = 3
	proj_no_u0["zones"][2]["entities"] = []
	tbl.apply_projection(proj_no_u0)
	await process_frame
	_assert(vp.gui_get_focus_owner() != null and tbl._surface.is_ancestor_of(vp.gui_get_focus_owner()),
		"CardTableSurface focus falls back cleanly inside surface when focused card leaves board")

	# Re-render u-0, test target selection ui_cancel + PromptOverlay ui_cancel & focus restore
	proj_rev2["revision"] = 4
	tbl.apply_projection(proj_rev2)
	await process_frame
	tbl._surface.get_card_view("u-0#1").grab_focus()
	await process_frame
	tbl._surface.begin_action_target_selection(proj_rev2["legalActions"]["actions"][1])
	await process_frame
	_assert(tbl._surface._targeting_active and tbl._arrow.active, "Targeting activates arrow & target mode")
	_push_action(vp, "ui_cancel")
	await process_frame
	_assert(not tbl._surface._targeting_active and tbl._surface._pending_targeted_action.is_empty() and not tbl._arrow.active and vp.gui_get_focus_owner() is CardView,
		"ui_cancel cancels target selection & restores CardView focus")

	var cancel_prompt_proj := proj_rev2.duplicate(true)
	cancel_prompt_proj["revision"] = 5
	cancel_prompt_proj["legalActions"] = {
		"actions": [],
		"prompt": {"promptId": "p-cancel", "kind": "choose_option", "cancelable": true, "options": [{"id": "opt1", "label": "Opt 1"}]},
	}
	tbl.apply_projection(cancel_prompt_proj)
	await process_frame
	await process_frame
	tbl_sess.sent.clear()
	_push_action(vp, "ui_cancel")
	await process_frame
	_assert(tbl_sess.sent.size() == 1 and tbl_sess.sent[0].payload.intent.get("cancelled") == true,
		"PromptOverlay ui_cancel emits prompt_cancelled & sends cancelled: true")
	tbl.apply_projection(proj_rev2)
	await process_frame
	_assert(vp.gui_get_focus_owner() is CardView, "Pre-prompt CardView focus restored when PromptOverlay closes")

	# !allowManualOverride pay_cost skips disabled checkboxes and focuses _submit_btn
	var locked_pay := proj_rev2.duplicate(true)
	locked_pay["revision"] = 6
	locked_pay["legalActions"] = {
		"actions": [],
		"prompt": {"promptId": "p-locked", "kind": "pay_cost", "amount": 1, "allowManualOverride": false, "poolRefs": [{"entityId": "u-0", "generation": 1}], "suggestedRefs": [{"entityId": "u-0", "generation": 1}]},
	}
	tbl.apply_projection(locked_pay)
	await process_frame
	await process_frame
	_assert(vp.gui_get_focus_owner() == tbl._prompt_overlay._submit_btn,
		"PromptOverlay skips disabled !allowManualOverride CheckBox and focuses _submit_btn")

	# square_cards_mode shrinks hand strip to 112px
	_assert(tbl._surface._hand_scroll.custom_minimum_size.y == 184, "Standard hand scroll height is 184")
	cos.set_square_cards(true)
	tbl._rerender()
	_assert(tbl._surface._hand_scroll.custom_minimum_size.y == 112, "square_cards_mode shrinks hand scroll height to 112")
	cos.set_square_cards(false)
	tbl.apply_projection(proj_rev2)
	await process_frame

	# 3. reduced_motion tween bypass & mid-animation snap on CardView and AnimationAudioBus
	var snap_cv := tbl._surface.get_card_view("u-0#1")
	snap_cv._on_hover_enter()
	_assert(snap_cv._hover_tween != null, "CardView creates hover tween when reduced_motion is false")
	cos.set_reduced_motion(true)
	_assert(snap_cv.scale == Vector2.ONE and snap_cv._hover_tween == null,
		"Enabling reduced_motion mid-hover snaps CardView scale to ONE and kills _hover_tween")
	snap_cv.grab_focus()
	_assert(snap_cv.scale == Vector2.ONE and snap_cv._hover_tween == null,
		"CardView skips creating hover tween when reduced_motion is true")

	var bus := tbl._fx_bus
	cos.set_reduced_motion(false)
	bus.show_banner("FADE TEST")
	_assert(bus._banner.visible and bus._banner.modulate.a < 1.0, "AnimationAudioBus fades from alpha 0 when reduced_motion is false")
	cos.set_reduced_motion(true)
	_assert(is_equal_approx(bus._banner.modulate.a, 1.0), "Toggling reduced_motion mid-fade snaps banner alpha to 1.0")
	bus.hide()
	_assert(not bus._banner.visible and bus._banner_tween == null, "Hiding AnimationAudioBus kills _banner_tween")
	cos.set_reduced_motion(false)

	# 4. AppShell LB/RB shoulder nav, quick mute, error dismiss focus restore & runtime en->ja->zh->en
	vp.remove_child(tbl)
	tbl.queue_free()
	tbl_sess.queue_free()
	var shell := AppShell.new()
	shell.settings_path_override = SETTINGS
	shell.profile_path_override = PROFILE
	vp.add_child(shell)
	await process_frame
	for expected_page in ["tabletop", "deck_lab", "replays", "cosmetics", "lobby"]:
		_push_joy_button(vp, JOY_BUTTON_RIGHT_SHOULDER)
		await process_frame
		var owner := vp.gui_get_focus_owner()
		var expected_ctrl: Control = shell._pages[expected_page]
		_assert(shell._active_page_id == expected_page and owner != null and (expected_ctrl.is_ancestor_of(owner) or owner == shell._nav_buttons[expected_page]),
			"RB tab_next switches to %s with live visible focus" % expected_page)
	_push_joy_button(vp, JOY_BUTTON_LEFT_SHOULDER)
	await process_frame
	_assert(shell._active_page_id == "cosmetics", "LB tab_prev wraps lobby -> cosmetics")

	shell._mute_btn.pressed.emit()
	_assert(shell.cosmetics.sfx_muted and shell._mute_btn.text == shell.i18n.tr_key("app.unmute_sfx"),
		"AppShell quick-mute button toggles sfx_muted and label")
	shell._mute_btn.pressed.emit()

	shell.cosmetics_scene._reload_btn.grab_focus()
	await process_frame
	shell._show_error("Sample error")
	_assert(shell._error_bar.visible, "AppShell shows error bar")
	shell._dismiss_error_btn.grab_focus()
	await process_frame
	_push_action(vp, "ui_cancel")
	await process_frame
	_assert(not shell._error_bar.visible and vp.gui_get_focus_owner() == shell.cosmetics_scene._reload_btn,
		"Dismissing AppShell error bar via ui_cancel restores pre-error focus")

	# Runtime en -> ja -> zh -> en parity check across CosmeticsScene & LobbyScene
	for loc in ["en", "ja", "zh", "en"]:
		shell.set_language(loc)
		await process_frame
		_assert(shell.cosmetics_scene._reduced_motion_check.text == shell.i18n.tr_key("cosmetics.reduced_motion")
			and shell.lobby_scene._col1_lbl.text == shell.i18n.tr_key("lobby.col_server"),
			"Runtime locale %s updates CosmeticsScene and LobbyScene text" % loc)

	# LobbyScene _series_req_token & scoped RPC error check
	var lsess := _session()
	shell.lobby_scene.bind_services(lsess, shell.i18n, shell.assets)
	shell.lobby_scene._selected_pack_id = "demo-elements"
	shell.lobby_scene._series_code_edit.text = "OLD1"
	shell.lobby_scene._on_inspect_series()
	shell.lobby_scene._series_code_edit.text = "NEW2"
	shell.lobby_scene._on_inspect_series()
	lsess.reply(0, {"seriesCode": "OLD1", "status": "open", "boardCount": 2, "scoreA": 0, "scoreB": 0, "boards": []})
	lsess.reply(1, {"seriesCode": "NEW2", "status": "active", "boardCount": 3, "scoreA": 1, "scoreB": 0, "boards": []})
	_assert(shell.lobby_scene._series_code_edit.text == "NEW2", "LobbyScene _series_req_token ignores stale series response")
	shell.lobby_scene._room_info_state = "left"
	shell.lobby_scene._update_room_info_label()
	lsess.rpc_error.emit("tcg_deck_list", "ignored-in-room-box")
	_assert(shell.lobby_scene._room_info_state == "left", "LobbyScene ignores non-room RPC errors in room status box")
	lsess.queue_free()

	# 5. ReplayPlayerScene non-destructive chunk N > 0 error handling
	var rps8 := _session()
	var rp8 := ReplayPlayerScene.new()
	vp.add_child(rp8)
	rp8.bind_services(rps8, shell.i18n, shell.assets, shell.cosmetics)
	var chunk0 := [{"projection": base_proj, "action": null}, {"projection": proj_rev2, "action": null}]
	rp8._frames = chunk0.duplicate()
	rp8._loading_chunks = true
	rp8._current_index = 1
	rp8._render_current_frame()
	rps8.rpc_error.emit("tcg_replay_frames", "chunk timeout")
	var rp_u0 := rp8._surface.get_card_view("u-0#1")
	_assert(rp8._frames.size() == 2 and not rp8._loading_chunks and "chunk timeout" in rp8._action_label.text and rp_u0 != null,
		"ReplayPlayerScene chunk N>0 RPC error keeps loaded frames & board intact")
	rp8._frames = [{"projection": proj.duplicate(true), "action": null}, {"projection": proj_rev2.duplicate(true), "action": null}]
	rp8.seek_step(0)
	await process_frame
	rp8._surface.get_card_view("u-0#1").grab_focus()
	await process_frame
	rp8.step_forward()
	await process_frame
	_assert(vp.gui_get_focus_owner() == rp8._surface.get_card_view("u-0#1"),
		"ReplayPlayerScene preserves CardView focus across frame step via TcgUtils.ref_key")
	vp.remove_child(rp8)
	rp8.queue_free()
	rps8.queue_free()

	# 6. TcgThemeFactory style helpers check
	var le := LineEdit.new()
	TcgThemeFactory.style_input(le)
	var ob := OptionButton.new()
	TcgThemeFactory.style_option(ob)
	var il := ItemList.new()
	TcgThemeFactory.style_list(il)
	var cb := CheckButton.new()
	TcgThemeFactory.style_check(cb)
	_assert(le.has_theme_stylebox_override("focus") and ob.has_theme_stylebox_override("focus") and il.has_theme_stylebox_override("focus") and cb.has_theme_stylebox_override("focus"),
		"TcgThemeFactory style_{input,option,list,check} apply focus StyleBoxes")
	le.queue_free()
	ob.queue_free()
	il.queue_free()
	cb.queue_free()

	vp.remove_child(shell)
	shell.queue_free()
	vp.queue_free()
	await process_frame

func _make_vp8l_webp_bytes(w: int, h: int) -> PackedByteArray:
	var b := PackedByteArray()
	b.resize(25)
	b[0] = 0x52; b[1] = 0x49; b[2] = 0x46; b[3] = 0x46 # "RIFF"
	b[4] = 17; b[5] = 0; b[6] = 0; b[7] = 0
	b[8] = 0x57; b[9] = 0x45; b[10] = 0x42; b[11] = 0x50 # "WEBP"
	b[12] = 0x56; b[13] = 0x50; b[14] = 0x38; b[15] = 0x4c # "VP8L"
	b[16] = 5; b[17] = 0; b[18] = 0; b[19] = 0
	b[20] = 0x2f
	var packed: int = ((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14)
	b[21] = packed & 0xff
	b[22] = (packed >> 8) & 0xff
	b[23] = (packed >> 16) & 0xff
	b[24] = (packed >> 24) & 0xff
	return b

func _test_wave9_remote_ux_and_a11y(assets: PackAssetLoader) -> void:
	var cid: String = assets.list_cards("demo-elements")[0].cardId
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var nonce := "%d_%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	var w9_settings := "user://w9_settings_%s.cfg" % nonce
	var w9_profile := "user://w9_profile_%s.cfg" % nonce

	# 1. TcgSession endpoint normalization, invalid scheme pre-flight rejection, HTTP error text, WS connect timeout
	_assert(TcgSession._normalize_http_endpoint("  HTTPS://example.com:7350/// ") == "https://example.com:7350",
		"TcgSession._normalize_http_endpoint trims whitespace and trailing slashes")
	_assert(TcgSession._format_http_error(HTTPRequest.RESULT_TLS_HANDSHAKE_ERROR).find("TLS") != -1,
		"TcgSession._format_http_error describes TLS handshake errors")
	_assert(TcgSession._format_http_error(HTTPRequest.RESULT_TIMEOUT).find("timed out") != -1,
		"TcgSession._format_http_error describes timeouts")
	var bad_sess := _session()
	bad_sess.profile_path = w9_profile
	var bad_errs: Array[String] = []
	bad_sess.auth_failed.connect(func(msg: String) -> void: bad_errs.append(msg))
	bad_sess.authenticate_device("ftp://example.com:7350", "defaultkey", "w9-dev")
	_assert(bad_errs.size() == 1 and bad_errs[0].find("http://") != -1,
		"TcgSession.authenticate_device rejects non-HTTP schemes before dispatch")
	var ws_errs: Array[String] = []
	bad_sess.ws_error.connect(func(c: int, m: String) -> void: ws_errs.append("%d:%s" % [c, m]))
	bad_sess._ws_connecting = true
	bad_sess._ws_connect_elapsed = bad_sess.ws_connect_timeout_sec + 0.5
	bad_sess._process(0.016)
	# Default _ws is STATE_CLOSED, so STATE_CONNECTING timeout check must only fire on real CONNECTING peer (or we verify threshold field).
	_assert(bad_sess.ws_connect_timeout_sec == 12.0 and not bad_sess._ws_connecting and ws_errs.size() == 1,
		"TcgSession exposes ws_connect_timeout_sec = 12.0 without regressing STATE_CLOSED test handling")
	bad_sess.queue_free()

	# 2. PackAssetLoader relative asset_root, WebP VP8L dimension peek, MAX_IMAGE_FILE_BYTES
	var rel_name := "w9_art_%s" % nonce
	var loader := PackAssetLoader.new()
	loader.register_client_pack(assets.get_pack("demo-elements"))
	loader.asset_root = rel_name
	var w9_art_dir := "user://%s" % rel_name
	var w9_pack_dir := w9_art_dir.path_join("demo-elements")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(w9_pack_dir))
	var img_rel := Image.create(64, 64, false, Image.FORMAT_RGBA8)
	img_rel.save_png(ProjectSettings.globalize_path(w9_pack_dir.path_join(cid + ".png")))
	var rel_tex := loader.get_card_texture("demo-elements", cid)
	_assert(rel_tex != null and rel_tex.get_width() == 64,
		"PackAssetLoader resolves relative asset_root under user://")
	DirAccess.remove_absolute(ProjectSettings.globalize_path(w9_pack_dir.path_join(cid + ".png")))
	DirAccess.remove_absolute(ProjectSettings.globalize_path(w9_pack_dir))
	var webp_path := w9_art_dir.path_join("sample.webp")
	var wf := FileAccess.open(webp_path, FileAccess.WRITE)
	wf.store_buffer(_make_vp8l_webp_bytes(320, 448))
	wf.close()
	var dims := loader._peek_image_dimensions(webp_path, ".webp")
	_assert(dims.x == 320 and dims.y == 448,
		"PackAssetLoader._peek_image_dimensions parses WebP VP8L header dimensions")
	_assert(PackAssetLoader.MAX_IMAGE_FILE_BYTES == 16777216,
		"PackAssetLoader defines MAX_IMAGE_FILE_BYTES = 16 MiB cap")
	DirAccess.remove_absolute(ProjectSettings.globalize_path(webp_path))
	DirAccess.remove_absolute(ProjectSettings.globalize_path(w9_art_dir))

	# 3. CosmeticsManager connection preset persistence & scheme sanitization
	var cos := CosmeticsManager.new()
	cos.settings_path = w9_settings
	cos.set_connection("remote", "  https://example.com:7350/ ")
	var cos2 := CosmeticsManager.new()
	cos2.settings_path = w9_settings
	cos2.load_settings()
	_assert(cos2.connection_preset == "remote" and cos2.remote_url == "https://example.com:7350",
		"CosmeticsManager persists [connection] preset and sanitized remote_url")
	cos2.set_connection("localhost", "javascript:alert(1)")
	_assert(cos2.connection_preset == "localhost" and cos2.remote_url == "https://example.com:7350",
		"CosmeticsManager preserves valid remote_url and rejects non-HTTP schemes")

	# 4. TcgThemeFactory Wave 9 helpers (style_option popup, style_dialog, style_text_edit, style_slider)
	var opt9 := OptionButton.new()
	opt9.add_item("Alpha")
	TcgThemeFactory.style_option(opt9)
	_assert(opt9.get_popup().has_theme_stylebox_override("panel") and opt9.get_popup().has_theme_stylebox_override("hover"),
		"TcgThemeFactory.style_option themes OptionButton popup menu")
	var dlg9 := AcceptDialog.new()
	TcgThemeFactory.style_dialog(dlg9)
	_assert(dlg9.has_theme_stylebox_override("panel"), "TcgThemeFactory.style_dialog themes dialog panel")
	var te9 := TextEdit.new()
	TcgThemeFactory.style_text_edit(te9)
	var sl9 := HSlider.new()
	TcgThemeFactory.style_slider(sl9)
	var vp := _make_vp(1280, 800)
	vp.add_child(te9)
	vp.add_child(sl9)
	await process_frame
	te9.grab_focus()
	await process_frame
	var sl_focus_sb := sl9.get_theme_stylebox("slider") as StyleBoxFlat
	_assert(te9.has_theme_stylebox_override("focus") and sl9.has_theme_stylebox_override("slider") and sl9.has_theme_color_override("font_color") == false,
		"TcgThemeFactory style_text_edit and style_slider apply styles cleanly")
	sl9.grab_focus()
	await process_frame
	sl_focus_sb = sl9.get_theme_stylebox("slider") as StyleBoxFlat
	_assert(sl_focus_sb != null and sl_focus_sb.border_color == Color("#f8fafc"),
		"HSlider gains accent border when focused via style_slider")
	opt9.queue_free(); dlg9.queue_free(); te9.queue_free(); sl9.queue_free()

	# 5. LobbyScene endpoint presets, key masking, invalid URL guard, error truncation, empty packs state
	var lob := LobbyScene.new()
	vp.add_child(lob)
	var lob_s := _session()
	lob_s.profile_path = w9_profile
	lob.bind_services(lob_s, i18n, assets, cos2)
	await process_frame
	_assert(lob._key_edit.secret and lob._endpoint_preset_opt.item_count == 3,
		"LobbyScene defaults server key masked and renders 3 endpoint presets")
	lob._toggle_key_btn.button_pressed = true
	_assert(not lob._key_edit.secret and lob._toggle_key_btn.text == i18n.tr_key("lobby.hide_key"),
		"LobbyScene key toggle reveals/masks server key with localized label")
	lob._endpoint_edit.text = "ftp://example.com:7350"
	lob._connect_btn.pressed.emit()
	_assert(lob._status_label.text.find(i18n.tr_key("lobby.err_invalid_url")) != -1 and not lob._connect_btn.disabled,
		"LobbyScene validates endpoint scheme and does not lock connect button on invalid URL")
	lob._on_auth_failed("<html><body><h1>502 Bad Gateway</h1><p>" + "x".repeat(220) + "</p></body></html>")
	_assert(lob._status_label.text.length() <= 165 and lob._status_label.text.find("<html>") == -1 and lob._status_label.tooltip_text.find("Bad Gateway") != -1,
		"LobbyScene strips HTML and clamps long proxy auth errors with full tooltip")
	lob.refresh_packs()
	lob_s.reply(-1, {"packs": []})
	_assert(lob._pack_opt.disabled and lob._pack_opt.get_item_text(0) == i18n.tr_key("lobby.no_packs"),
		"LobbyScene clears stale dropdown state and shows localized empty-packs hint when server returns []")
	vp.remove_child(lob); lob.queue_free(); lob_s.queue_free()

	# 6. CosmeticsScene bottom-loop focus neighbors
	var cos_sc := CosmeticsScene.new()
	vp.add_child(cos_sc)
	cos_sc.bind_services(cos2, assets, i18n)
	await process_frame
	_assert(cos_sc._asset_root_edit.focus_neighbor_top != NodePath("") and cos_sc._asset_root_edit.focus_neighbor_bottom != NodePath("") and cos_sc._reload_btn.focus_neighbor_bottom != NodePath(""),
		"CosmeticsScene wires bottom-loop gamepad focus neighbors cleanly")
	vp.remove_child(cos_sc); cos_sc.queue_free()

	# 7. AppShell launch single-flight guard, global ui_cancel for error banner, prompt tab block
	var shell := AppShell.new()
	shell.settings_path_override = w9_settings
	shell.profile_path_override = w9_profile
	vp.add_child(shell)
	await process_frame
	var s9 := _session()
	s9.auth_token = "t9"
	s9.user_id = "u9"
	var orig_session := shell.session
	shell.session = s9
	shell.deck_lab_scene.bind_services(s9, i18n, assets, cos2)
	var btn_focus := Button.new()
	vp.add_child(btn_focus)
	await process_frame
	btn_focus.grab_focus()
	await process_frame
	shell._show_error("Sample error")
	await process_frame
	_assert(shell._error_bar.visible and shell._pre_error_focus == btn_focus,
		"AppShell error banner records pre-error focus without stealing focus")
	_push_action(vp, "ui_cancel")
	await process_frame
	_assert(not shell._error_bar.visible and vp.gui_get_focus_owner() == btn_focus,
		"AppShell dismisses error banner with ui_cancel globally and preserves focus")
	shell._show_error("Sample error 2")
	await process_frame
	shell._dismiss_error_btn.grab_focus()
	await process_frame
	_push_action(vp, "ui_cancel")
	await process_frame
	_assert(not shell._error_bar.visible and vp.gui_get_focus_owner() == btn_focus,
		"AppShell dismisses error banner from dismiss button and restores focus")
	vp.remove_child(btn_focus); btn_focus.queue_free()

	shell._switch_page("deck_lab")
	var req_before := s9.requests.size()
	shell.deck_lab_scene.launch_deck_match.emit("demo-elements", "constructed", "", "bot", {"sections": {}})
	shell.deck_lab_scene.launch_deck_match.emit("demo-elements", "constructed", "", "bot", {"sections": {}})
	_assert(s9.requests.size() == req_before + 1 and shell._launch_in_flight,
		"AppShell deduplicates rapid deck match launch requests")
	orig_session.rpc_error.emit("tcg_room_create", "room limit")
	_assert(not shell._launch_in_flight, "AppShell resets _launch_in_flight on tcg_room_create rpc_error")

	shell._switch_page("tabletop")
	shell.tabletop_scene._prompt_overlay.show_prompt({"promptId": "p9", "kind": "choose_option", "label": "Pick", "options": [{"id": "o1", "label": "One"}]}, i18n)
	await process_frame
	_push_action(vp, "tab_next")
	await process_frame
	_assert(shell._active_page_id == "tabletop", "AppShell blocks tab_next while Tabletop PromptOverlay modal is active")
	shell.tabletop_scene._prompt_overlay.show_prompt({}, i18n)
	shell.session = orig_session
	s9.queue_free()

	# 8. DeckLabScene & ReplayPlayerScene Wave 9 guards & retry
	var dl := DeckLabScene.new()
	vp.add_child(dl)
	var dls := _session()
	dls.auth_token = "t"
	dl.bind_services(dls, i18n, assets, cos2)
	await process_frame
	dl.load_pack("demo-elements")
	dl._deck_name_edit.text = "W9 Test"
	var sv_req := dls.requests.size()
	dl._save_btn.pressed.emit()
	dl._save_btn.pressed.emit()
	_assert(dls.requests.size() == sv_req + 1 and dl._save_in_flight,
		"DeckLabScene deduplicates rapid deck save presses")
	dls.rpc_error.emit("tcg_deck_save", "net")
	_assert(not dl._save_in_flight, "DeckLabScene resets _save_in_flight on tcg_deck_save rpc_error")
	dls.rpc_error.emit("tcg_deck_list", "timeout")
	_assert(dl._status_label.text.find("timeout") != -1 and dl._status_state == "retry_decks",
		"DeckLabScene surfaces retry banner when tcg_deck_list fails")
	_assert(dl._json_dialog.has_theme_stylebox_override("panel") and dl._json_edit.has_theme_stylebox_override("focus"),
		"DeckLabScene styles JSON modal dialog and editor")
	vp.remove_child(dl); dl.queue_free(); dls.queue_free()

	var rp := ReplayPlayerScene.new()
	vp.add_child(rp)
	var rps := _session()
	rps.auth_token = "t"
	rp.bind_services(rps, i18n, assets, cos2)
	await process_frame
	var proj := _make_sample_projection("1v1", "demo-elements", cid)
	rp.refresh_replays()
	rps.reply(-1, {"replays": [{"replayId": "r9", "seatCount": 2}]})
	rp._on_replay_selected(0)
	rps.reply(-1, {"frames": [{"projection": proj.duplicate(true)}, {"projection": proj.duplicate(true)}], "nextStartStep": 2, "truncated": true, "totalFrames": 4, "seatCount": 2})
	rps.rpc_error.emit("tcg_replay_frames", "partial timeout")
	_assert(rp._retry_chunk_btn.visible and rp._next_chunk_start == 2,
		"ReplayPlayerScene surfaces Retry Missing Frames button after chunk N>0 error")
	var req_before_retry := rps.requests.size()
	rp._retry_chunk_btn.pressed.emit()
	_assert(rps.requests.size() == req_before_retry + 1 and rps.requests.back().payload.get("startStep") == 2,
		"ReplayPlayerScene retries chunk fetch from _next_chunk_start")
	rp.seek_step(0)
	_push_joy_button(vp, JOY_BUTTON_B)
	_assert(rp._current_index == 1, "ReplayPlayerScene steps forward on JOY_BUTTON_B without conflicting with AppShell RB tab")
	_push_joy_button(vp, JOY_BUTTON_X)
	_assert(rp._current_index == 0, "ReplayPlayerScene steps back on JOY_BUTTON_X without conflicting with AppShell LB tab")
	vp.remove_child(rp); rp.queue_free(); rps.queue_free()

	# 9. TabletopScene rematch guard, intent debounce, ws_error hotseat unlock & cross-panel focus
	var tbl := TabletopScene.new()
	vp.add_child(tbl)
	var ts := _session()
	ts.active_room_code = "RM99"
	ts.active_match_id = "m9"
	tbl.bind_services(ts, i18n, assets, cos2)
	await process_frame
	var rm_before := ts.requests.size()
	tbl._on_rematch()
	tbl._on_rematch()
	_assert(ts.requests.size() == rm_before + 1 and tbl._rematch_in_flight,
		"TabletopScene._on_rematch enforces single-flight RPC guard")
	ts.rpc_error.emit("tcg_room_rematch", "busy")
	_assert(not tbl._rematch_in_flight, "TabletopScene clears _rematch_in_flight on rpc_error")
	var act_proj := proj.duplicate(true)
	act_proj["revision"] = 4
	act_proj["legalActions"] = {"actions": [{"intentKind": "end_turn"}]}
	tbl.apply_projection(act_proj)
	await process_frame
	ts.sent.clear()
	tbl._on_end_phase()
	tbl._on_end_phase()
	_assert(ts.sent.size() == 1, "TabletopScene._submit_intent debounces duplicate (revision, intent) bursts")
	tbl._on_receipt({"result": "rejected", "code": "WAIT", "message": "retry"})
	tbl._on_end_phase()
	_assert(ts.sent.size() == 2, "TabletopScene clears duplicate debounce after rejected receipt")

	# 10. CardView exit-tree cosmetics disconnect, hidden tooltip, drag defer, InspectorPanel 200-line cap, PromptOverlay trap, AnimationAudioBus FIFO queue
	var stray_cv := CardView.new()
	stray_cv.setup("demo-elements", {"ref": {"entityId": "hid-1", "seatIndex": 0}, "hidden": true}, i18n, assets, cos2)
	_assert(stray_cv.tooltip_text == i18n.tr_key("common.face_down_card"),
		"CardView sets localized face-down tooltip text when entity is hidden")
	vp.add_child(stray_cv)
	_assert(cos2.cosmetics_changed.is_connected(stray_cv._on_cosmetics_changed),
		"CardView connected to CosmeticsManager.cosmetics_changed while in tree")
	vp.remove_child(stray_cv)
	_assert(not cos2.cosmetics_changed.is_connected(stray_cv._on_cosmetics_changed),
		"CardView disconnects CosmeticsManager.cosmetics_changed on NOTIFICATION_EXIT_TREE")
	stray_cv.queue_free()

	var surf := tbl._surface
	var first_cv := surf.get_primary_focus_control() as CardView
	var rc_before := surf.render_count
	if first_cv != null:
		first_cv._drag_started = true
		surf.render_projection(act_proj, i18n, assets, cos2, [], {}, false)
		_assert(surf.render_count == rc_before and surf._rebuild_deferred_during_drag,
			"CardTableSurface defers same-revision rebuild while CardView drag is active")
		first_cv._notification(Control.NOTIFICATION_DRAG_END)
		_assert(not first_cv._drag_started and surf.render_count == rc_before + 1,
			"CardTableSurface flushes deferred rebuild on CardView.drag_ended")
	var insp_ctrl := tbl._inspector.get_primary_focus_control()
	_assert(surf.get_primary_focus_control() != null and surf.get_primary_focus_control().focus_neighbor_right != NodePath("") and insp_ctrl != null and insp_ctrl.focus_neighbor_left != NodePath(""),
		"TabletopScene wires bidirectional focus_neighbor between CardTableSurface and InspectorPanel")
	tbl._on_hotseat_switch_pending(1)
	_assert(tbl._pending_hotseat_seat == 1 and tbl._inspector._interaction_locked,
		"Hotseat switch locks tabletop before ws_error test")
	ts.ws_error.emit(4001, "sync failed")
	_assert(tbl._pending_hotseat_seat == -1 and not tbl._inspector._interaction_locked,
		"TabletopScene unlocks hotseat switch state on ws_error")
	_assert(tbl._inspector._enlarge.has_theme_stylebox_override("focus") and tbl._inspector._card_text.has_theme_stylebox_override("focus") and tbl._inspector._log_box.has_theme_stylebox_override("focus"),
		"InspectorPanel applies focus StyleBoxes to art enlarge trigger and text boxes")
	tbl._inspector.reset_match()
	for n in range(250):
		tbl._inspector.append_log("Line %d" % n)
	_assert(tbl._inspector._log_lines.size() == InspectorPanel.MAX_LOG_LINES and tbl._inspector._log_lines[0] == "Line 50",
		"InspectorPanel caps match log buffer at MAX_LOG_LINES (200)")

	tbl._prompt_overlay.show_prompt({
		"promptId": "trap-p",
		"kind": "select_entities",
		"min": 0,
		"max": 1,
		"cancelable": false,
		"candidateRefs": [{"entityId": "c1", "seatIndex": 0}],
		"candidateMeta": {"c1": {"label": "Candidate 1"}},
	}, i18n, [], act_proj, assets)
	await process_frame
	var trap_focusables := tbl._prompt_overlay._collect_focusables()
	_assert(trap_focusables.size() >= 2 and trap_focusables[0].focus_previous == trap_focusables[0].get_path_to(trap_focusables.back()) and trap_focusables.back().focus_next == trap_focusables.back().get_path_to(trap_focusables[0]),
		"PromptOverlay installs circular focus_next/focus_previous modal focus trap")
	tbl._prompt_overlay.show_prompt({}, i18n)

	tbl._fx_bus.hide()
	tbl._fx_bus.show()
	tbl._fx_bus.show_banner("Banner First")
	tbl._fx_bus.show_banner("Banner Second")
	_assert(tbl._fx_bus._banner.visible and tbl._fx_bus._banner_label.text == "Banner First" and tbl._fx_bus._banner_queue.size() == 1,
		"AnimationAudioBus queues subsequent banners FIFO instead of overwriting active banner")
	tbl._fx_bus._on_banner_finished()
	_assert(tbl._fx_bus._banner.visible and tbl._fx_bus._banner_label.text == "Banner Second" and tbl._fx_bus._banner_queue.is_empty(),
		"AnimationAudioBus drains queued banner after previous banner completes")

	vp.remove_child(tbl); tbl.queue_free(); ts.queue_free()
	vp.remove_child(shell); shell.queue_free()
	vp.queue_free()
	await process_frame
	for path in [w9_settings, w9_profile]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

func _test_wave10_polish_and_resilience(assets: PackAssetLoader) -> void:
	var cid: String = assets.list_cards("demo-elements")[0].cardId
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	var nonce := "%d_%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	var w10_settings := "user://w10_settings_%s.cfg" % nonce
	var w10_profile := "user://w10_profile_%s.cfg" % nonce
	var cos := CosmeticsManager.new()
	cos.settings_path = w10_settings

	# 1. TcgSession: transient refresh gating + WS unrecoverable match reset
	var ts := _session()
	ts.profile_path = w10_profile
	ts.base_http_url = "http://127.0.0.1:7350"
	ts.server_key = "defaultkey"
	ts.device_id = "w10-dev"
	ts.user_id = "u10"
	ts.refresh_token = "ref-tok-10"
	var http_urls: Array[String] = []
	ts._request_executor = func(url: String, _hdrs: PackedStringArray, _m: int, _b: String, cb: Callable) -> void:
		http_urls.append(url)
		cb.call(HTTPRequest.RESULT_SUCCESS, 429, PackedStringArray(), "rate limited".to_utf8_buffer())
	ts.refresh_session()
	_assert(http_urls.size() == 1 and http_urls[0].find("/session/refresh") != -1 and ts.refresh_token == "ref-tok-10" and not ts._refresh_in_flight,
		"TcgSession._refresh_via_token preserves refresh_token and skips device fallback on transient 429")
	ts.active_match_id = "gone-m10"
	var match_changes: Array[String] = []
	ts.match_changed.connect(func(mid: String, _s: bool, _h: bool) -> void: match_changes.append(mid))
	ts._handle_ws_frame(JSON.stringify({"error": {"code": 5, "message": "Match not found"}}))
	_assert(ts.active_match_id == "" and match_changes == [""],
		"TcgSession._handle_ws_frame resets active match on unrecoverable Match not found error")
	ts.queue_free()

	# 2. PackAssetLoader byte-LRU & pack registration LRU
	var w10_art := "user://w10_art_%s" % nonce
	var w10_pack_dir := w10_art.path_join("demo-elements")
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(w10_pack_dir))
	var cards := assets.list_cards("demo-elements")
	var cid2: String = str(cards[1].get("cardId", cid))
	for id_i in [cid, cid2]:
		var im := Image.create(64, 64, false, Image.FORMAT_RGBA8)
		im.save_png(ProjectSettings.globalize_path(w10_pack_dir.path_join(id_i + ".png")))
	var loader := PackAssetLoader.new()
	loader.asset_root = w10_art
	loader.max_registered_packs = 2
	loader.max_texture_cache_bytes = 20000 # 64*64*4 = 16384 B, fits 1 texture at a time
	loader.register_client_pack(assets.get_pack("demo-elements"))
	loader.register_client_pack({"manifest": {"packId": "p-a"}, "catalog": {"cards": {}}})
	loader.register_client_pack({"manifest": {"packId": "p-b"}, "catalog": {"cards": {}}})
	_assert(loader.get_pack("demo-elements").is_empty() and not loader.get_pack("p-b").is_empty(),
		"PackAssetLoader enforces max_registered_packs LRU eviction")
	loader.register_client_pack(assets.get_pack("demo-elements"))
	loader.get_card_texture("demo-elements", cid)
	loader.get_card_texture("demo-elements", cid2)
	_assert(loader._texture_cache.size() == 1 and loader.get_texture_cache_bytes() == 16384,
		"PackAssetLoader enforces max_texture_cache_bytes LRU eviction")
	loader.unregister_pack("demo-elements")
	_assert(loader.get_pack("demo-elements").is_empty(), "PackAssetLoader.unregister_pack removes pack entry")
	for id_i in [cid, cid2]:
		DirAccess.remove_absolute(ProjectSettings.globalize_path(w10_pack_dir.path_join(id_i + ".png")))
	DirAccess.remove_absolute(ProjectSettings.globalize_path(w10_pack_dir))
	DirAccess.remove_absolute(ProjectSettings.globalize_path(w10_art))

	# 3. Theme contrast & font scaling
	_assert(TcgThemeFactory.contrast_text_for_bg(Color("#e2e8f0")) == Color("#0f1726") and TcgThemeFactory.contrast_text_for_bg(Color("#0f1726")) == Color.WHITE,
		"TcgThemeFactory.contrast_text_for_bg selects dark foreground on light backgrounds")
	_assert(TcgThemeFactory.scaled_font(10) >= 10, "TcgThemeFactory.scaled_font preserves readable >=10px minimum")

	# 4. Lobby focus_exited persistence, single-flight room guard, DeckLab confirm dialog, and exit-tree disconnects
	var vp := _make_vp(640, 800)
	var shell := AppShell.new()
	shell.settings_path_override = w10_settings
	shell.profile_path_override = w10_profile
	vp.add_child(shell)
	await process_frame
	var s10 := _session()
	s10.auth_token = "t10"
	var orig_s := shell.session
	shell.session = s10
	shell.deck_lab_scene.bind_services(s10, i18n, assets, cos)
	shell.deck_lab_scene.launch_deck_match.emit("demo-elements", "constructed", "", "bot", {"sections": {}})
	_assert(shell._launch_session == s10, "AppShell tracks _launch_session while launch is active")
	orig_s.rpc_error.emit("tcg_room_create", "err")
	_assert(not shell._launch_in_flight and shell._launch_session == null,
		"AppShell clears _launch_session alongside _launch_in_flight on rpc_error")
	shell.session = orig_s
	s10.queue_free()

	var lob := LobbyScene.new()
	var ls := _session()
	ls.auth_token = "t"
	vp.add_child(lob)
	lob.bind_services(ls, i18n, assets, cos)
	await process_frame
	lob._select_preset_id("remote")
	lob._endpoint_edit.text = "https://example.com:7443/"
	lob._on_endpoint_focus_exited()
	_assert(cos.connection_preset == "remote" and cos.remote_url == "https://example.com:7443",
		"LobbyScene persists valid remote_url cleanly on endpoint focus exit")
	lob._packs_summary = [{"packId": "demo-elements", "formats": [{"formatId": "demo-1v1"}]}]
	lob._selected_pack_id = "demo-elements"
	lob._selected_format_id = "demo-1v1"
	var l_reqs := ls.requests.size()
	lob._create_room("bot")
	lob._create_room("bot")
	_assert(ls.requests.size() == l_reqs + 1 and lob._room_req_in_flight,
		"LobbyScene deduplicates rapid room creation requests")
	ls.rpc_error.emit("tcg_room_create", "busy")
	_assert(not lob._room_req_in_flight and lob._room_info_label.text.find("busy") != -1,
		"LobbyScene clears _room_req_in_flight and localizes RPC error prefix")
	vp.remove_child(lob); lob.queue_free(); ls.queue_free()

	var dl := DeckLabScene.new()
	var dls := _session()
	dls.auth_token = "t"
	vp.add_child(dl)
	dl.bind_services(dls, i18n, assets, cos)
	await process_frame
	dl.load_pack("demo-elements")
	dl._deck_id = "d10"
	dl._deck_name_edit.text = "Confirm Deck"
	dl._update_delete_btn()
	var reqs_before_del := dls.requests.size()
	dl._delete_btn.pressed.emit()
	_assert(dl._delete_dialog.visible and dl._delete_dialog.dialog_text.find("Confirm Deck") != -1,
		"DeckLabScene delete button opens localized ConfirmationDialog naming the deck")
	dl._delete_dialog.hide()
	_assert(dl._deck_id == "d10" and dls.requests.size() == reqs_before_del, "Canceling delete confirmation leaves deck intact")
	vp.remove_child(dl)
	_assert(not dls.rpc_error.is_connected(dl._on_rpc_error) and not assets.textures_cleared.is_connected(dl.refresh_locale),
		"DeckLabScene disconnects session and asset signals on NOTIFICATION_EXIT_TREE")
	dl.queue_free(); dls.queue_free()

	var rp := ReplayPlayerScene.new()
	var rps := _session()
	vp.add_child(rp)
	rp.bind_services(rps, i18n, assets, cos)
	vp.remove_child(rp)
	_assert(not rps.rpc_error.is_connected(rp._on_rpc_error) and not assets.textures_cleared.is_connected(rp.refresh_locale),
		"ReplayPlayerScene disconnects session and asset signals on NOTIFICATION_EXIT_TREE")
	rp.queue_free(); rps.queue_free()

	var cs := CosmeticsScene.new()
	vp.add_child(cs)
	cs.bind_services(cos, assets, i18n)
	vp.remove_child(cs)
	_assert(not cos.cosmetics_changed.is_connected(cs._sync_from_state),
		"CosmeticsScene disconnects CosmeticsManager.cosmetics_changed on NOTIFICATION_EXIT_TREE")
	cs.queue_free()

	# 5. Tabletop portrait responsive split, contrast, prompt diffing, focus neighbors, SFX pool, banner dedupe
	var tbl := TabletopScene.new()
	var ts2 := _session()
	tbl.custom_minimum_size = Vector2(640, 800)
	tbl.size = Vector2(640, 800)
	vp.add_child(tbl)
	tbl.bind_services(ts2, i18n, assets, cos)
	await process_frame
	tbl._sync_responsive_layout()
	_assert(tbl._main_split.vertical, "TabletopScene stacks surface and inspector vertically on narrow <=800px viewports")
	var white_pack := assets.get_pack("demo-elements").duplicate(true)
	white_pack["manifest"] = white_pack["manifest"].duplicate(true)
	white_pack["manifest"]["packId"] = "w10-light"
	white_pack["catalog"] = {"cards": {"LIGHT-1": {"cardId": "LIGHT-1", "name": {"en": "Light Card"}, "colors": ["white"], "cost": 1, "cardType": "unit"}}}
	assets.register_client_pack(white_pack)
	var light_cv := CardView.new()
	light_cv.setup("w10-light", {"ref": {"entityId": "l1", "seatIndex": 0}, "cardId": "LIGHT-1", "zoneId": "hand", "ownerSeat": 0}, i18n, assets, cos)
	_assert(light_cv._cost_label.get_theme_color("font_color") == Color("#0f1726"),
		"CardView uses dark cost label text over light white faction headers for WCAG AA contrast")
	light_cv.queue_free()
	assets.unregister_pack("w10-light")

	var proj := _make_sample_projection("1v1", "demo-elements", cid)
	proj["revision"] = 2
	proj["zones"][2]["entities"] = [{"ref": {"entityId": "u-0", "generation": 1}, "cardId": cid, "ownerSeat": 0, "orientation": "active", "stats": {"ap": 3, "hp": 3}, "counters": {}, "attachments": []}]
	proj["legalActions"] = {
		"prompt": {
			"promptId": "diff-p10",
			"kind": "select_entities",
			"min": 0,
			"max": 2,
			"candidateRefs": [{"entityId": "u-0", "generation": 1}],
			"candidateMeta": {"u-0": {"label": "Unit 0"}},
		},
		"actions": [],
	}
	tbl.apply_projection(proj)
	await process_frame
	var before_cv := tbl._surface.get_card_view("u-0#1")
	var before_rc := tbl._surface.render_count
	tbl._prompt_overlay.toggle_board_candidate({"entityId": "u-0", "generation": 1})
	_assert(tbl._surface.render_count == before_rc and tbl._surface.get_card_view("u-0#1") == before_cv and before_cv != null and before_cv.is_selected,
		"CardTableSurface updates prompt candidate selection in-place without destroying CardView nodes")
	var has_extra_neighbor := false
	for extra in tbl._surface._surface_focus_controls:
		if extra != null and is_instance_valid(extra) and extra.is_visible_in_tree() and extra.focus_neighbor_right != NodePath(""):
			has_extra_neighbor = true
			break
	_assert(has_extra_neighbor, "CardTableSurface wires focus_neighbor_right across non-CardView interactive controls")

	tbl._fx_bus.hide(); tbl._fx_bus.show()
	tbl._fx_bus.show_banner("Dup Toast")
	tbl._fx_bus.show_banner("Dup Toast")
	_assert(tbl._fx_bus._sfx_pool.size() == AnimationAudioBus.MAX_SFX_PLAYERS and tbl._fx_bus._banner_queue.is_empty(),
		"AnimationAudioBus initializes 3-player SFX pool and deduplicates identical active banners")
	vp.remove_child(tbl)
	_assert(not cos.cosmetics_changed.is_connected(tbl._inspector._on_cosmetics_changed),
		"InspectorPanel disconnects CosmeticsManager.cosmetics_changed on NOTIFICATION_EXIT_TREE")
	tbl.queue_free(); ts2.queue_free()

	vp.remove_child(shell); shell.queue_free()
	vp.queue_free()
	await process_frame
	for path in [w10_settings, w10_profile]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

	for path in [w10_settings, w10_profile]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

func _test_wave11_ops_replay_and_a11y(assets: PackAssetLoader) -> void:
	# 1. CosmeticsManager audio volume, UI scale, high contrast persistence + ThemeFactory tokens
	var w11_settings := "user://w11-settings-%d.cfg" % Time.get_ticks_usec()
	var w11_profile := "user://w11-profile-%d.cfg" % Time.get_ticks_usec()
	var cos := CosmeticsManager.new()
	cos.settings_path = w11_settings
	cos.set_sfx_volume(45)
	cos.set_ui_scale(1.15)
	cos.set_high_contrast(true)

	var cos_reload := CosmeticsManager.new()
	cos_reload.settings_path = w11_settings
	cos_reload.load_settings()
	_assert(cos_reload.sfx_volume_pct == 45 and is_equal_approx(cos_reload.ui_scale, 1.15) and cos_reload.high_contrast_mode == true,
		"CosmeticsManager persists sfx_volume_pct, ui_scale, and high_contrast_mode across reload")
	_assert(TcgThemeFactory.high_contrast and TcgThemeFactory.scaled_font(12) >= 13 and TcgThemeFactory.text_muted() == Color("#f1f5f9"),
		"TcgThemeFactory applies high_contrast tokens and ui_scale typography")

	var vp := SubViewport.new()
	vp.size = Vector2i(1280, 760)
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	root.add_child(vp)

	var cs := CosmeticsScene.new()
	var key_rx := RegEx.new()
	key_rx.compile("(?:tr_key|_tr)\\(\"([a-z0-9_]+\\.[a-z0-9_]+)\"(?:\\)|,)")
	var scan_dirs: Array[String] = ["res://scenes"]
	while not scan_dirs.is_empty():
		var dir_path: String = scan_dirs.pop_back()
		var d := DirAccess.open(dir_path)
		if d == null:
			continue
		d.list_dir_begin()
		var fn := d.get_next()
		while fn != "":
			if not fn.begins_with("."):
				var full := dir_path.path_join(fn)
				if d.current_is_dir():
					scan_dirs.append(full)
				elif fn.ends_with(".gd"):
					var src := FileAccess.get_file_as_string(full)
					for m in key_rx.search_all(src):
						var found_k := m.get_string(1)
						_assert(TcgI18n.UI_STRINGS.has(found_k), "UI_STRINGS has key %s referenced in %s" % [found_k, full])
			fn = d.get_next()
		d.list_dir_end()
	var i18n := TcgI18n.new()
	vp.add_child(cs)
	cs.bind_services(cos_reload, assets, i18n)
	await process_frame
	_assert(is_equal_approx(cs._volume_slider.value, 45.0) and cs._high_contrast_check.button_pressed,
		"CosmeticsScene syncs volume slider and high-contrast toggle from persisted state")
	_assert(cs._mute_check.focus_neighbor_bottom == cs._mute_check.get_path_to(cs._volume_slider)
		and cs._volume_slider.focus_neighbor_bottom == cs._volume_slider.get_path_to(cs._ui_scale_opt)
		and cs._ui_scale_opt.focus_neighbor_bottom == cs._ui_scale_opt.get_path_to(cs._high_contrast_check),
		"CosmeticsScene wires focus_neighbor loop across volume, UI scale, and high-contrast controls")
	cs._volume_slider.value_changed.emit(30.0)
	_assert(cos_reload.sfx_volume_pct == 30 and cs._volume_lbl.text.find("30%") >= 0,
		"CosmeticsScene volume slider updates CosmeticsManager and localized label")
	cos_reload.set_high_contrast(false)
	cos_reload.set_ui_scale(1.0)
	vp.remove_child(cs); cs.queue_free()

	# 2. PackAssetLoader incremental preload queue + unregister cancellation
	var w11_art_root := "user://w11-art-%d" % Time.get_ticks_usec()
	var w11_art_dir := ProjectSettings.globalize_path(w11_art_root.path_join("w11ns"))
	DirAccess.make_dir_recursive_absolute(w11_art_dir)
	var pre_img := Image.create(64, 64, false, Image.FORMAT_RGBA8)
	pre_img.fill(Color("#38bdf8"))
	for cid in ["c1", "c2", "c3", "c4"]:
		pre_img.save_png(w11_art_dir.path_join("%s.png" % cid))
	var pre_loader := PackAssetLoader.new()
	pre_loader.asset_root = w11_art_root
	pre_loader.register_client_pack({
		"manifest": {"packId": "w11-preload", "assetNamespace": "w11ns", "formats": []},
		"catalog": {"cards": {
			"c1": {"cardId": "c1", "artKey": "c1"},
			"c2": {"cardId": "c2", "artKey": "c2"},
			"c3": {"cardId": "c3", "artKey": "c3"},
			"c4": {"cardId": "c4", "artKey": "c4"},
		}},
	})
	var ready_ids: Array[String] = []
	pre_loader.texture_ready.connect(func(_pid: String, card_id: String) -> void: ready_ids.append(card_id))
	pre_loader.queue_pack_art_preload("w11-preload", ["c1", "c2", "c3", "c4"], 2)
	_assert(pre_loader.get_preload_queue_size() == 4, "queue_pack_art_preload enqueues 4 uncached cards")
	var batch_count := pre_loader.process_preload_batch(2)
	_assert(batch_count == 2 and ready_ids.size() == 2 and pre_loader.get_preload_queue_size() == 2,
		"process_preload_batch decodes bounded batch and emits texture_ready")
	pre_loader.unregister_pack("w11-preload")
	_assert(pre_loader.get_preload_queue_size() == 0, "unregister_pack clears pending preload queue items")
	var stale_after := pre_loader.process_preload_batch(4)
	_assert(stale_after == 0 and ready_ids.size() == 2, "Cancelled preload emits zero stale texture_ready signals")
	for cid in ["c1", "c2", "c3", "c4"]:
		DirAccess.remove_absolute(w11_art_dir.path_join("%s.png" % cid))
	DirAccess.remove_absolute(w11_art_dir)
	DirAccess.remove_absolute(ProjectSettings.globalize_path(w11_art_root))

	# 3. AppShell + LobbyScene copy helpers + DeckLab JSON preview/shortcuts + ReplayPlayerScene search/filter/delete
	var shell := AppShell.new()
	shell.settings_path_override = w11_settings
	shell.profile_path_override = w11_profile
	vp.add_child(shell)
	await process_frame

	var lobby := shell.lobby_scene
	_assert(lobby._copy_room_btn.disabled and lobby._copy_series_btn.disabled,
		"Lobby copy buttons stay disabled until a room or series code exists")
	lobby._waiting_room_code = "RM42XY"
	lobby._update_copy_buttons()
	lobby._series_code_edit.text = "SR99AB"
	lobby._series_code_edit.text_changed.emit("SR99AB")
	_assert(not lobby._copy_room_btn.disabled and not lobby._copy_series_btn.disabled,
		"Lobby copy buttons enable when room and series codes are present")
	lobby._copy_room_btn.pressed.emit()
	_assert(lobby._last_copied_text == "RM42XY" and lobby._copy_room_btn.text == i18n.tr_key("lobby.copied_code"),
		"Lobby Copy Room Code copies RM42XY and shows localized Copied feedback")
	lobby._copy_series_btn.pressed.emit()
	_assert(lobby._last_copied_text == "SR99AB" and lobby._copy_series_btn.text == i18n.tr_key("lobby.copied_code"),
		"Lobby Copy Series Code copies SR99AB and shows localized Copied feedback")

	# DeckLab JSON Copy/Paste + readonly export + live preview + Ctrl+F / Ctrl+S shortcuts
	var lab := shell.deck_lab_scene
	var lab_sess := _session()
	lab_sess.auth_token = "tok"
	shell.assets.register_client_pack({
		"manifest": {
			"packId": "w11-deck-pack",
			"formats": [{"formatId": "std", "name": {"en": "Standard"}, "deckRules": [{"sectionId": "main", "minCards": 0, "maxCards": 60}]}],
		},
		"catalog": {"cards": {
			"card-a": {"cardId": "card-a", "name": {"en": "Card A"}, "cardType": "unit"},
			"card-b": {"cardId": "card-b", "name": {"en": "Card B"}, "cardType": "unit"},
		}},
	})
	lab.session = lab_sess
	lab.load_pack("w11-deck-pack")
	await process_frame
	lab._deck_name_edit.text = "Shortcut Deck"
	lab._sections["main"] = ["card-a", "card-b"]
	lab._open_export_dialog()
	_assert(lab._json_edit.editable == false and lab._json_copy_btn.visible and not lab._json_paste_btn.visible,
		"DeckLab export modal makes JSON TextEdit read-only and hides Paste button")
	lab._json_copy_btn.pressed.emit()
	_assert(lab._last_copied_json.find("Shortcut Deck") >= 0, "DeckLab Copy JSON copies serialized deck payload")
	lab._json_dialog.hide()

	lab._open_import_dialog()
	_assert(lab._json_edit.editable == true and lab._json_paste_btn.visible,
		"DeckLab import modal enables editable JSON TextEdit and Paste button")
	lab._json_edit.text = "{bad json"
	lab._json_edit.text_changed.emit()
	_assert(lab._json_preview_lbl.text == i18n.tr_key("deck.json_preview_invalid"),
		"DeckLab JSON preview reports invalid syntax immediately")
	lab._json_paste_btn.pressed.emit()
	_assert(lab._json_preview_lbl.text.find("2") >= 0,
		"DeckLab Paste JSON restores valid JSON and updates live card count preview")
	lab._json_dialog.hide()

	shell._switch_page("deck_lab")
	lab._deck_name_edit.grab_focus()
	var ev_f := InputEventKey.new()
	ev_f.keycode = KEY_F
	ev_f.ctrl_pressed = true
	ev_f.pressed = true
	lab._input(ev_f)
	_assert(vp.gui_get_focus_owner() == lab._search_edit, "DeckLab Ctrl+F moves keyboard focus to card search input")
	var reqs_before_save := lab_sess.requests.size()
	var ev_s := InputEventKey.new()
	ev_s.keycode = KEY_S
	ev_s.ctrl_pressed = true
	ev_s.pressed = true
	lab._input(ev_s)
	_assert(lab_sess.requests.size() == reqs_before_save + 1 and str(lab_sess.requests.back().get("id")) == "tcg_deck_save",
		"DeckLab Ctrl+S triggers save_current_deck()")
	lab_sess.reply(lab_sess.requests.size() - 1, {"deck": {"deckId": "saved-w11"}})
	lab_sess.queue_free()

	# ReplayPlayerScene search, pack filter, J/K/L & PageUp/Down, delete + AppShell Esc modal guard
	shell._switch_page("replays")
	var rp := shell.replay_scene
	var rp_sess := _session()
	rp_sess.auth_token = "tok"
	rp.bind_services(rp_sess, i18n, assets, cos)
	rp.refresh_replays()
	await process_frame
	_assert(rp_sess.requests.size() == 1 and str(rp_sess.requests[0].get("id")) == "tcg_replay_list" and (rp_sess.requests[0].get("payload") as Dictionary).is_empty(),
		"ReplayPlayerScene sends empty {} payload for All Packs filter")
	rp_sess.reply(0, {"replays": [
		{"replayId": "r-alpha", "packId": "pack-a", "formatId": "std", "actionCount": 14, "winnerTeam": "A"},
		{"replayId": "r-beta", "packId": "pack-b", "formatId": "ffa4", "actionCount": 14, "winnerTeam": "B"},
	]})
	_assert(rp._pack_filter_opt.item_count == 3 and rp._replay_list.item_count == 2,
		"ReplayPlayerScene populates distinct pack filter options and lists both replays")

	var pack_b_idx := -1
	for pi in range(rp._pack_filter_opt.item_count):
		if str(rp._pack_filter_opt.get_item_metadata(pi)) == "pack-b":
			pack_b_idx = pi
			break
	_assert(pack_b_idx > 0, "Replay pack filter includes pack-b option")
	rp._pack_filter_opt.select(pack_b_idx)
	rp._pack_filter_opt.item_selected.emit(pack_b_idx)
	await process_frame
	_assert(rp_sess.requests.size() == 2 and (rp_sess.requests[1].get("payload") as Dictionary).get("packId") == "pack-b",
		"Replay pack filter requests tcg_replay_list with { packId: 'pack-b' }")
	rp_sess.reply(1, {"replays": [{"replayId": "r-beta", "packId": "pack-b", "formatId": "ffa4", "actionCount": 14, "winnerTeam": "B"}]})
	rp._pack_filter_opt.select(0)
	rp._pack_filter_opt.item_selected.emit(0)
	await process_frame
	rp_sess.reply(2, {"replays": [
		{"replayId": "r-alpha", "packId": "pack-a", "formatId": "std", "actionCount": 14, "winnerTeam": "A"},
		{"replayId": "r-beta", "packId": "pack-b", "formatId": "ffa4", "actionCount": 14, "winnerTeam": "B"},
	]})

	rp._replay_search_edit.text = "r-beta"
	rp._replay_search_edit.text_changed.emit("r-beta")
	_assert(rp._replay_list.item_count == 1 and str(rp._filtered_replays[0].get("replayId")) == "r-beta",
		"Replay search input filters list to matching replay ID")
	rp._replay_list.select(0)
	rp._replay_list.item_activated.emit(0)
	var frames_out: Array = []
	for fi in range(14):
		frames_out.append({"step": fi, "projection": {"packId": "pack-a", "turnNumber": 1, "phase": "main", "viewer": {"kind": "spectator"}, "teams": [], "zones": []}})
	rp_sess.reply(rp_sess.requests.size() - 1, {"seatCount": 2, "totalFrames": 14, "frames": frames_out})
	await process_frame
	_assert(rp._frames.size() == 14 and vp.gui_get_focus_owner() == rp._play_btn,
		"Replay item_activated loads frames and shifts focus to Play button")

	var ev_pgdn := InputEventKey.new(); ev_pgdn.keycode = KEY_PAGEDOWN; ev_pgdn.pressed = true
	rp._handle_shortcut_key(ev_pgdn)
	_assert(rp._current_index == 10, "Replay PageDown seeks +10 frames")
	var ev_j := InputEventKey.new(); ev_j.keycode = KEY_J; ev_j.pressed = true
	rp._handle_shortcut_key(ev_j)
	_assert(rp._current_index == 0, "Replay J seeks -10 frames")
	var ev_l := InputEventKey.new(); ev_l.keycode = KEY_L; ev_l.pressed = true
	rp._handle_shortcut_key(ev_l)
	_assert(rp._current_index == 10, "Replay L seeks +10 frames")
	var ev_k := InputEventKey.new(); ev_k.keycode = KEY_K; ev_k.pressed = true
	rp._handle_shortcut_key(ev_k)
	_assert(rp._playing == true, "Replay K toggles playback")
	rp.pause_playback()

	# Delete Replay confirm dialog (false then true) + AppShell Esc guard
	rp._delete_replay_btn.pressed.emit()
	_assert(rp._delete_dialog.visible, "Delete Replay opens ConfirmationDialog")
	var esc_ev := InputEventAction.new(); esc_ev.action = "ui_cancel"; esc_ev.pressed = true
	shell._error_bar.visible = true
	shell._input(esc_ev)
	_assert(shell._error_bar.visible, "AppShell._input does not swallow ui_cancel while Replay delete dialog is open")
	shell._error_bar.visible = false
	var req_before_del := rp_sess.requests.size()
	rp._delete_dialog.confirmed.emit()
	_assert(rp_sess.requests.size() == req_before_del + 1 and str(rp_sess.requests.back().get("id")) == "tcg_replay_delete",
		"Confirming Delete Replay dispatches tcg_replay_delete RPC")
	rp_sess.reply(rp_sess.requests.size() - 1, {"deleted": false})
	_assert(rp._replays.size() == 2 and rp._action_state == "delete_not_owned",
		"Replay delete with {deleted: false} retains list and shows not-owned message")
	rp._delete_replay_btn.pressed.emit()
	rp._delete_dialog.confirmed.emit()
	rp_sess.reply(rp_sess.requests.size() - 1, {"deleted": true})
	_assert(rp._replays.size() == 1 and rp._frames.is_empty(),
		"Replay delete with {deleted: true} removes active replay and clears playback view")
	rp_sess.queue_free()

	# 4. Tabletop 4P FFA Spectator Perspective Rotation + Prompt Focus Restore + Audio Volume = 0
	var tbl := TabletopScene.new()
	var ts_w11 := _session()
	vp.add_child(tbl)
	tbl.bind_services(ts_w11, i18n, assets, cos)
	var ffa_proj := {
		"matchId": "ffa-w11",
		"revision": 3,
		"packId": "sample-pack",
		"turnNumber": 2,
		"phase": "main",
		"turn": {"activeSeat": 0, "turnDirection": "clockwise"},
		"viewer": {"kind": "spectator"},
		"teams": [
			{"teamId": "t0", "seats": [0]},
			{"teamId": "t1", "seats": [1]},
			{"teamId": "t2", "seats": [2]},
			{"teamId": "t3", "seats": [3]},
		],
		"seats": [{"seatIndex": 0}, {"seatIndex": 1}, {"seatIndex": 2}, {"seatIndex": 3}],
		"topology": {
			"layoutMode": "ffa_ring",
			"cardZones": [{"zoneId": "hand", "ownerScope": "seat", "anchor": "hand"}],
		},
		"zones": [
			{"zoneId": "hand", "ownerSeat": 0, "concealed": true, "entities": [{"ref": {"entityId": "h0", "generation": 1}, "hidden": true}]},
			{"zoneId": "hand", "ownerSeat": 2, "concealed": true, "entities": [{"ref": {"entityId": "h2", "generation": 1}, "hidden": true}]},
		],
		"legalActions": {},
	}
	tbl.apply_projection(ffa_proj)
	await process_frame
	var renders_before := tbl._surface.render_count
	_assert(tbl._inspector._show_spectator_seats and tbl._inspector._hotseat_box.get_child_count() == 4,
		"InspectorPanel displays enabled spectator P1..P4 perspective buttons on 4P FFA")
	_assert(not (tbl._inspector._hotseat_box.get_child(2) as Button).disabled,
		"Spectator perspective buttons stay clickable even while _spectator=true")
	(tbl._inspector._hotseat_box.get_child(2) as Button).pressed.emit()
	_assert(tbl._surface.spectator_focus_seat == 2 and tbl._surface.render_count > renders_before and not tbl._surface._hand_panel.visible,
		"Spectator perspective rotation updates render_count on same revision without exposing hands")
	tbl.reset_for_match()
	_assert(tbl._surface.spectator_focus_seat == -1, "reset_for_match clears spectator_focus_seat")

	# Prompt focus restore when OP_SYNC destroys pre-prompt CardView via _clear_children
	var p1_proj := {
		"matchId": "prompt-w11",
		"revision": 1,
		"packId": "sample-pack",
		"turnNumber": 1,
		"phase": "main",
		"turn": {"activeSeat": 0},
		"viewer": {"kind": "seat", "seatIndex": 0},
		"teams": [{"teamId": "t0", "seats": [0]}, {"teamId": "t1", "seats": [1]}],
		"seats": [{"seatIndex": 0}, {"seatIndex": 1}],
		"topology": {"layoutMode": "1v1", "cardZones": [{"zoneId": "hand", "ownerScope": "seat", "anchor": "hand"}]},
		"zones": [{"zoneId": "hand", "ownerSeat": 0, "entities": [{"ref": {"entityId": "src-card", "generation": 1}, "cardId": "card-a"}]}],
		"legalActions": {},
	}
	tbl.apply_projection(p1_proj)
	await process_frame
	var src_cv := tbl._surface.get_card_view("src-card#1")
	_assert(src_cv != null, "Pre-prompt CardView exists on surface")
	src_cv.grab_focus()
	var p1_prompt := p1_proj.duplicate(true)
	p1_prompt["revision"] = 2
	p1_prompt["legalActions"] = {
		"prompt": {
			"promptId": "pr-w11",
			"kind": "choose_option",
			"label": {"en": "Pick mode"},
			"options": [{"optionId": "opt0", "label": {"en": "Continue"}}],
		},
		"actions": [],
	}
	tbl.apply_projection(p1_prompt)
	await process_frame
	_assert(tbl._prompt_overlay.visible, "PromptOverlay opened over TabletopScene")
	var p1_after := p1_proj.duplicate(true)
	p1_after["revision"] = 3
	p1_after["zones"] = [{"zoneId": "hand", "ownerSeat": 0, "entities": [{"ref": {"entityId": "next-card", "generation": 1}, "cardId": "card-a"}]}]
	tbl.apply_projection(p1_after)
	await process_frame
	var after_owner := vp.gui_get_focus_owner()
	_assert(after_owner != null and is_instance_valid(after_owner) and tbl.is_ancestor_of(after_owner),
		"Closing prompt after OP_SYNC destroys pre-prompt CardView restores focus to a live Tabletop control")

	cos.set_sfx_volume(0)
	tbl._fx_bus.play_tone(440.0, 0.05)
	cos.set_sfx_volume(100)
	vp.remove_child(tbl); tbl.queue_free(); ts_w11.queue_free()

	vp.remove_child(shell); shell.queue_free()
	vp.queue_free()
	await process_frame
	for path in [w11_settings, w11_profile]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

func _test_wave12_series_batch_and_polish(_assets: PackAssetLoader) -> void:
	var w12_settings := "user://w12-settings-%d.cfg" % Time.get_ticks_usec()
	var w12_profile := "user://w12-profile-%d.cfg" % Time.get_ticks_usec()
	var vp := SubViewport.new()
	vp.size = Vector2i(1280, 760)
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	root.add_child(vp)

	var shell := AppShell.new()
	shell.settings_path_override = w12_settings
	shell.profile_path_override = w12_profile
	vp.add_child(shell)
	await process_frame

	var i18n := shell.i18n
	var cos := shell.cosmetics

	# 1. LobbyScene tcg_series_recover + focus restore + _leave_room_btn focus/Esc safety
	var lobby := shell.lobby_scene
	var lob_sess := _session()
	lob_sess.auth_token = "tok"
	lobby.bind_services(lob_sess, i18n, shell.assets, cos)
	_assert(lobby._recover_series_btn.disabled, "Recover Series stays disabled when series code is empty")
	lobby._series_code_edit.text = "REC123"
	lobby._series_code_edit.text_changed.emit("REC123")
	_assert(not lobby._recover_series_btn.disabled, "Recover Series enables when series code is entered")

	lobby._recover_series_btn.grab_focus()
	lobby._on_recover_series()
	_assert(lob_sess.requests.size() == 1 and str(lob_sess.requests[0].get("id")) == "tcg_series_recover"
		and (lob_sess.requests[0].get("payload") as Dictionary).get("seriesCode") == "REC123",
		"Recover Series dispatches tcg_series_recover with { seriesCode: 'REC123' }")
	lob_sess.reply(0, {
		"seriesCode": "REC123", "status": "completed", "boardCount": 2, "scoreA": 2, "scoreB": 0,
		"boards": [{"boardIndex": 0, "teamAUserId": "u1", "teamBUserId": "u2", "winnerTeam": "A", "matchId": "m-done"}],
	})
	await process_frame
	_assert(lobby._recover_series_btn.disabled and vp.gui_get_focus_owner() != null and vp.gui_get_focus_owner() != lobby._recover_series_btn,
		"Completed Recover Series response disables button and restores focus onto board action or Inspect")

	lob_sess.rpc_error.emit("tcg_series_recover", "SERIES_NOT_FOUND")
	_assert(not lobby._recover_in_flight and "SERIES_NOT_FOUND" in lobby._series_info_label.text,
		"tcg_series_recover rpc_error resets in-flight guard and surfaces error in _series_info_label")

	lobby._waiting_room_code = "WAIT99"
	lobby._leave_room_btn.show()
	lobby._leave_room_btn.grab_focus()
	lobby._leave_room_btn.pressed.emit()
	_assert(lobby._waiting_room_code == "" and vp.gui_get_focus_owner() == lobby._room_code_edit,
		"Leaving waiting room moves keyboard focus off hidden _leave_room_btn onto _room_code_edit")
	lob_sess.queue_free()

	# 2. ReplayPlayerScene SELECT_MULTI batch delete + outcome filter + focus restore
	shell._switch_page("replays")
	var rp := shell.replay_scene
	var rp_sess := _session()
	rp_sess.auth_token = "tok"
	rp.bind_services(rp_sess, i18n, shell.assets, cos)
	rp.refresh_replays()
	await process_frame
	_assert(rp._outcome_filter_opt.selected == 0 and (rp_sess.requests[0].get("payload") as Dictionary).is_empty(),
		"ReplayPlayerScene defaults outcome filter to All Outcomes without sending outcome key")
	rp_sess.reply(0, {"replays": [
		{"replayId": "r1", "packId": "p1", "formatId": "std", "actionCount": 5},
		{"replayId": "r2", "packId": "p1", "formatId": "std", "actionCount": 5},
		{"replayId": "r3", "packId": "p1", "formatId": "std", "actionCount": 5},
		{"replayId": "r4", "packId": "p1", "formatId": "std", "actionCount": 5},
	]})
	_assert(rp._replay_list.select_mode == ItemList.SELECT_MULTI and rp._replay_list.item_count == 4,
		"ReplayPlayerScene enables ItemList.SELECT_MULTI")

	var win_idx := -1
	for oi in range(rp._outcome_filter_opt.item_count):
		if str(rp._outcome_filter_opt.get_item_metadata(oi)) == "win":
			win_idx = oi
			break
	_assert(win_idx > 0, "ReplayPlayerScene exposes win outcome filter")
	rp._outcome_filter_opt.select(win_idx)
	rp._outcome_filter_opt.item_selected.emit(win_idx)
	await process_frame
	_assert((rp_sess.requests.back().get("payload") as Dictionary).get("outcome") == "win",
		"Selecting Wins outcome filter passes { outcome: 'win' } to tcg_replay_list")
	rp_sess.reply(rp_sess.requests.size() - 1, {"replays": [
		{"replayId": "r1", "packId": "p1", "formatId": "std", "actionCount": 5},
		{"replayId": "r2", "packId": "p1", "formatId": "std", "actionCount": 5},
		{"replayId": "r3", "packId": "p1", "formatId": "std", "actionCount": 5},
		{"replayId": "r4", "packId": "p1", "formatId": "std", "actionCount": 5},
	]})

	var reqs_before_sel := rp_sess.requests.size()
	rp._replay_list.select(0)
	rp._replay_list.select(1, false)
	rp._replay_list.multi_selected.emit(1, true)
	rp._replay_list.select(2, false)
	rp._replay_list.multi_selected.emit(2, true)
	_assert(rp_sess.requests.size() == reqs_before_sel and rp._delete_replay_btn.text == (i18n.tr_key("replay.delete_batch_fmt") % 3),
		"Multi-selecting 3 replays updates batch delete button without fetching replay frames")

	rp._prompt_delete_replay()
	_assert(rp._delete_dialog.visible, "Batch delete opens ConfirmationDialog")
	var req_before_batch := rp_sess.requests.size()
	rp._delete_dialog.hide()
	rp._delete_dialog.confirmed.emit()
	_assert(rp_sess.requests.size() == req_before_batch + 1
		and (rp_sess.requests.back().get("payload") as Dictionary).get("replayIds") == ["r1", "r2", "r3"],
		"Batch delete dispatches tcg_replay_delete with { replayIds: [...] }")
	rp_sess.reply(rp_sess.requests.size() - 1, {"deletedIds": ["r1", "r2"], "missingIds": ["r3"]})
	await process_frame
	_assert(rp._replays.size() == 2 and rp._action_state == "batch_deleted"
		and vp.gui_get_focus_owner() != null and not rp._delete_replay_btn.disabled,
		"Batch delete removes deletedIds, retains missingIds, and updates focus/button cleanly")

	# Guard > 25 batch selection
	var many_replays: Array = []
	for mi in range(26):
		many_replays.append({"replayId": "rm-%d" % mi, "packId": "p1", "formatId": "std", "actionCount": 2})
	rp._replays = many_replays
	rp._rebuild_replay_list()
	for mi in range(26):
		rp._replay_list.select(mi, mi == 0)
	var req_before_cap := rp_sess.requests.size()
	rp._prompt_delete_replay()
	_assert(rp_sess.requests.size() == req_before_cap and rp._action_state == "batch_limit" and not rp._delete_dialog.visible,
		"Batch delete blocks > 25 selections locally with batch_limit status")
	rp_sess.queue_free()

	# 3. AnimationAudioBus gain math, contextual cues, ENTER_TREE reconnect + TabletopScene live contrast/disconnect
	_assert(is_equal_approx(AnimationAudioBus.compute_tone_volume_db(100), -14.0)
		and AnimationAudioBus.compute_tone_volume_db(50) < -19.0,
		"AnimationAudioBus compute_tone_volume_db scales decibels across 1..100%")
	var tbl := shell.tabletop_scene
	tbl._fx_bus.cue_count = 0
	cos.set_sfx_muted(false)
	cos.set_sfx_volume(50)
	tbl._fx_bus.play_turn_chime()
	tbl._fx_bus.play_attack_cue()
	tbl._fx_bus.play_prompt_cue()
	_assert(tbl._fx_bus.cue_count == 3 and str(tbl._fx_bus.last_cue.get("kind")) == "prompt",
		"AnimationAudioBus records distinct contextual cues in headless telemetry")
	cos.set_sfx_muted(true)
	tbl._fx_bus.play_turn_chime()
	_assert(tbl._fx_bus.cue_count == 3 and not tbl._fx_bus.should_play_tone(),
		"Muted state suppresses contextual audio cues")
	cos.set_sfx_muted(false)
	cos.set_sfx_volume(100)

	var bus_parent := tbl._fx_bus.get_parent()
	bus_parent.remove_child(tbl._fx_bus)
	_assert(not cos.cosmetics_changed.is_connected(tbl._fx_bus._on_cosmetics_changed),
		"AnimationAudioBus disconnects cosmetics_changed on EXIT_TREE")
	bus_parent.add_child(tbl._fx_bus)
	_assert(cos.cosmetics_changed.is_connected(tbl._fx_bus._on_cosmetics_changed),
		"AnimationAudioBus reconnects cosmetics_changed on ENTER_TREE")

	tbl._arrow.begin_arrow(Vector2(10, 10))
	tbl._last_intent_rev = 4
	tbl._last_intent_key = "cached"
	tbl._on_socket_disconnected()
	_assert(not tbl._arrow.active and tbl._last_intent_rev == -1 and tbl._last_intent_key == "",
		"TabletopScene._on_socket_disconnected clears stuck arrow and intent deduplication state")

	tbl._arrow.begin_arrow(Vector2(20, 20))
	var esc_cancel := InputEventAction.new(); esc_cancel.action = "ui_cancel"; esc_cancel.pressed = true
	tbl._input(esc_cancel)
	_assert(not tbl._arrow.active, "TabletopScene._input cancels active targeting arrow on ui_cancel")

	vp.remove_child(shell); shell.queue_free()
	vp.queue_free()
	await process_frame
	for path in [w12_settings, w12_profile]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

func _test_wave13_a11y_scale_and_resilience(assets: PackAssetLoader) -> void:
	_assert_wave13_cosmetics_and_theme()
	var w13_settings := "user://w13-settings-%d.cfg" % Time.get_ticks_usec()
	var w13_profile := "user://w13-profile-%d.cfg" % Time.get_ticks_usec()
	var vp := SubViewport.new()
	vp.size = Vector2i(1280, 760)
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	root.add_child(vp)

	var shell := AppShell.new()
	shell.settings_path_override = w13_settings
	shell.profile_path_override = w13_profile
	vp.add_child(shell)
	await process_frame

	await _assert_wave13_tabletop_and_audio(assets, shell, vp)
	await _assert_wave13_scenes_a11y_and_focus(assets, shell, vp)

	TcgThemeFactory.ui_scale = 1.0
	TcgThemeFactory.high_contrast = false
	vp.remove_child(shell); shell.queue_free()
	vp.queue_free()
	await process_frame
	for path in [w13_settings, w13_profile]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

func _assert_wave13_cosmetics_and_theme() -> void:
	var c_path := "user://w13-cos-%d.cfg" % Time.get_ticks_usec()
	var cos := CosmeticsManager.new()
	cos.settings_path = c_path
	var emit_count := [0]
	cos.cosmetics_changed.connect(func() -> void: emit_count[0] += 1)
	cos.set_sfx_volume(-10)
	_assert(cos.sfx_volume_pct == 0, "CosmeticsManager.set_sfx_volume clamps negative to 0")
	cos.set_sfx_volume(250)
	_assert(cos.sfx_volume_pct == 100 and emit_count[0] == 2, "CosmeticsManager.set_sfx_volume clamps >100 to 100 with single emit per change")
	cos.set_custom_asset_root("  user://custom-w13  ")
	_assert(cos.custom_asset_root == "user://custom-w13" and emit_count[0] == 3, "CosmeticsManager.set_custom_asset_root trims and emits once")
	cos.set_ui_scale(1.3)
	cos.set_high_contrast(true)
	cos.set_sfx_muted(true)
	cos.reset_defaults()
	_assert(cos.sfx_volume_pct == 100 and is_equal_approx(cos.ui_scale, 1.0)
		and not cos.high_contrast_mode and not cos.sfx_muted
		and cos.custom_asset_root == "user://asset-packs",
		"CosmeticsManager.reset_defaults restores canonical default values")
	if FileAccess.file_exists(c_path):
		DirAccess.remove_absolute(ProjectSettings.globalize_path(c_path))

	TcgThemeFactory.ui_scale = 0.85
	_assert(TcgThemeFactory.scaled_font(8) == 10, "TcgThemeFactory.scaled_font enforces 10px minimum floor")
	TcgThemeFactory.ui_scale = 1.3
	_assert(TcgThemeFactory.scaled_font(12) == 16, "TcgThemeFactory.scaled_font scales 12px at 1.3x to 16px")
	TcgThemeFactory.ui_scale = 1.5
	_assert(TcgThemeFactory.scaled_font(30) == 32, "TcgThemeFactory.scaled_font caps font size at 32px ceiling")
	TcgThemeFactory.ui_scale = 1.0
	TcgThemeFactory.high_contrast = false
	var lum_border_lo := TcgThemeFactory.color_luminance(TcgThemeFactory.border_subtle())
	var lum_muted_lo := TcgThemeFactory.color_luminance(TcgThemeFactory.text_muted())
	TcgThemeFactory.high_contrast = true
	_assert(TcgThemeFactory.color_luminance(TcgThemeFactory.border_subtle()) > lum_border_lo
		and TcgThemeFactory.color_luminance(TcgThemeFactory.text_muted()) > lum_muted_lo
		and TcgThemeFactory.contrast_text_for_bg(TcgThemeFactory.border_subtle()) == Color("#0f1726"),
		"TcgThemeFactory high_contrast increases border/muted luminance and computes contrast text")
	TcgThemeFactory.high_contrast = false

func _assert_wave13_tabletop_and_audio(assets: PackAssetLoader, shell: AppShell, vp: SubViewport) -> void:
	var cos := shell.cosmetics
	var i18n := shell.i18n
	shell._switch_page("tabletop")
	var tbl := shell.tabletop_scene
	var fx := tbl._fx_bus
	_assert(AnimationAudioBus.compute_tone_volume_db(0) <= -50.0
		and is_equal_approx(AnimationAudioBus.compute_tone_volume_db(0), AnimationAudioBus.compute_tone_volume_db(1))
		and AnimationAudioBus.compute_tone_volume_db(50) > AnimationAudioBus.compute_tone_volume_db(1)
		and is_equal_approx(AnimationAudioBus.compute_tone_volume_db(100), -14.0),
		"AnimationAudioBus.compute_tone_volume_db follows monotonic 1..100% dB curve")
	cos.set_ui_scale(1.3)
	_assert(fx._banner_label.get_theme_font_size("font_size") == TcgThemeFactory.scaled_font(22),
		"AnimationAudioBus banner label font size tracks cosmetics ui_scale")

	cos.set_ui_scale(0.85)
	var cv := CardView.new()
	vp.add_child(cv)
	cv.setup(
		"sample",
		{
			"ref": {"entityId": "c1"}, "cardId": "UNIT-1", "entityKind": "unit", "orientation": "active",
			"badges": [{"id": "link", "label": "Link", "tone": "link"}],
			"stats": {"ap": 4, "hp": 3}, "counters": {}, "attachments": [],
		},
		i18n, assets, cos, true, true, [{"actionKind": "attack"}], false, false, true,
	)
	_assert(cv._title_label.text.begins_with("★ ")
		and "[Selected]" in cv.tooltip_text and "[Targetable]" in cv.tooltip_text
		and cv._badges_box.get_child_count() > 0
		and (cv._badges_box.get_child(0) as Label).text.begins_with("🔗 ")
		and (cv._badges_box.get_child(0) as Label).get_theme_font_size("font_size") >= 10,
		"CardView renders color-blind glyphs, target tooltips, and >=10px badge fonts")
	vp.remove_child(cv); cv.queue_free()

	cos.set_ui_scale(1.0)
	var sess := _session()
	sess.auth_token = "tok"
	tbl.bind_services(sess, i18n, assets, cos)
	vp.size = Vector2i(800, 600)
	var ffa_proj := {
		"packId": "sample", "revision": 1,
		"viewer": {"kind": "seat", "seatIndex": 0, "teamId": "t0"},
		"turn": {"activeSeatIndex": 1, "turnNumber": 1, "phase": "main", "direction": "cw"},
		"teams": [
			{"teamId": "t0", "seats": [0]}, {"teamId": "t1", "seats": [1]},
			{"teamId": "t2", "seats": [2]}, {"teamId": "t3", "seats": [3]},
		],
		"seats": [
			{"seatIndex": 0, "teamId": "t0"}, {"seatIndex": 1, "teamId": "t1"},
			{"seatIndex": 2, "teamId": "t2"}, {"seatIndex": 3, "teamId": "t3"},
		],
		"zones": [], "legalActions": {"actions": []},
	}
	tbl.apply_projection(ffa_proj)
	await process_frame
	_assert(tbl._surface.get_combined_minimum_size().x <= 800.0,
		"CardTableSurface 4P FFA layout fits within 800px width without overflow")
	var active_prefix := i18n.tr_key("table.active_turn_prefix")
	var found_active_hdr := false
	for ctrl in tbl._surface._surface_focus_controls:
		if ctrl is Label and active_prefix in (ctrl as Label).text and "T1" in (ctrl as Label).text:
			found_active_hdr = true
			break
	_assert(found_active_hdr, "CardTableSurface prefixes active turn team header with active_turn_prefix")

	var insp := tbl._inspector
	for btn_name in ["_end_btn", "_pass_btn", "_concede_btn", "_rematch_btn", "_square_toggle", "_mute_toggle"]:
		var ctrl := insp.get(btn_name) as Control
		_assert(ctrl != null and ctrl.tooltip_text.strip_edges() != "",
			"InspectorPanel.%s carries localized tooltip_text" % btn_name)
	cos.set_high_contrast(true)
	var insp_sb := insp.get_theme_stylebox("panel") as StyleBoxFlat
	_assert(insp_sb != null and insp_sb.border_color == TcgThemeFactory.border_subtle(),
		"InspectorPanel updates panel stylebox live on high_contrast toggle")
	_assert(insp._art_box.custom_minimum_size.y <= 92.0 and insp._act_scroll.custom_minimum_size.y <= 56.0,
		"InspectorPanel compacts vertical sub-panel minimums on <=800px split height")
	_assert(tbl._prompt_overlay._submit_btn.tooltip_text != "" and tbl._prompt_overlay._cancel_btn.tooltip_text != "",
		"PromptOverlay submit and cancel buttons carry localized tooltips")

	var ws_errs := []
	sess.ws_error.connect(func(c: int, m: String) -> void: ws_errs.append([c, m]))
	sess._reconnect_attempts = 1
	tbl._on_socket_disconnected()
	_assert(tbl._wait_banner.visible and "↻" in tbl._wait_label.text,
		"TabletopScene._on_socket_disconnected shows reconnecting glyph while retries remain")
	sess._reconnect_attempts = sess.max_reconnect_attempts
	sess._schedule_reconnect()
	sess._schedule_reconnect()
	_assert(ws_errs.size() == 1 and ws_errs[0][0] == ERR_CANT_CONNECT and tbl._wait_banner.visible and "⚠" in tbl._wait_label.text,
		"TcgSession._schedule_reconnect emits ws_error once on exhaustion and TabletopScene shows ⚠")
	vp.size = Vector2i(1280, 760)
	sess.queue_free()

func _assert_wave13_scenes_a11y_and_focus(assets: PackAssetLoader, shell: AppShell, vp: SubViewport) -> void:
	var cos := shell.cosmetics
	var i18n := shell.i18n
	cos.set_high_contrast(false)
	cos.set_ui_scale(1.0)
	i18n.set_locale("en")
	shell._refresh_locale()

	# 1. CosmeticsScene slider ticks, muted label, scale & reset
	shell._switch_page("cosmetics")
	var cs := shell.cosmetics_scene
	_assert(cs._volume_slider.tick_count == 5 and cs._volume_slider.tooltip_text.strip_edges() != "",
		"CosmeticsScene._volume_slider exposes 5 ticks and localized tooltip_text")
	cs._mute_check.toggled.emit(true)
	_assert("Muted" in cs._volume_lbl.text, "CosmeticsScene._volume_lbl appends muted suffix when muted")
	cs._ui_scale_opt.select(3)
	cs._ui_scale_opt.item_selected.emit(3)
	_assert(is_equal_approx(cos.ui_scale, 1.3), "CosmeticsScene selects 1.3x ui_scale")
	cs._reset_btn.pressed.emit()
	_assert(is_equal_approx(cos.ui_scale, 1.0) and not cos.sfx_muted and not cos.high_contrast_mode,
		"CosmeticsScene reset_defaults button restores default preferences")

	# 2. LobbyScene JA/ZH scaling, distinct tooltips & status prefixes
	shell._switch_page("lobby")
	var lobby := shell.lobby_scene
	var lsess := _session()
	lsess.auth_token = "tok"
	lobby.bind_services(lsess, i18n, assets, cos)
	i18n.set_locale("ja")
	cos.set_ui_scale(1.3)
	lobby.refresh_locale()
	await process_frame
	for lbtn in [lobby._toggle_key_btn, lobby._join_btn, lobby._copy_room_btn, lobby._spec_btn, lobby._inspect_series_btn, lobby._copy_series_btn]:
		_assert(lbtn.custom_minimum_size.x >= 90.0 and lbtn.size.x >= lbtn.custom_minimum_size.x,
			"LobbyScene scaled button width holds under ja @ 1.3x: %s" % lbtn.text)
	_assert(lobby._pack_opt.tooltip_text != lobby._format_opt.tooltip_text
		and lobby._room_code_edit.tooltip_text != "" and lobby._series_board_count_opt.tooltip_text != "",
		"LobbyScene pack/format/room/series controls carry distinct localized tooltips")
	lobby._status_state = "connected"; lobby._status_arg = "p1"; lobby._update_status_label()
	_assert(lobby._status_label.text.begins_with("✓ "), "LobbyScene prefixes connected status with ✓")
	lsess._reconnect_attempts = 0
	lobby._status_state = "reconnecting"; lobby._update_status_label()
	_assert(lobby._status_label.text.begins_with("↻ "), "LobbyScene prefixes reconnecting status with ↻")
	lsess.ws_error.emit(ERR_CANT_CONNECT, "Reconnect attempts exhausted")
	_assert(lobby._status_label.text.begins_with("⚠ "), "LobbyScene prefixes exhausted status with ⚠")
	lsess.queue_free()

	# 3. DeckLabScene live high_contrast, tooltips & focus recovery
	i18n.set_locale("en")
	cos.set_ui_scale(1.0)
	shell._switch_page("deck_lab")
	var dl := shell.deck_lab_scene
	var dsess := _session()
	dsess.auth_token = "tok"
	dl.bind_services(dsess, i18n, assets, cos)
	dl.load_pack("sample")
	cos.set_high_contrast(true)
	var dl_sb := dl._deck_panel.get_theme_stylebox("panel") as StyleBoxFlat
	_assert(dl_sb != null and dl_sb.border_color == TcgThemeFactory.border_subtle(),
		"DeckLabScene updates _deck_panel stylebox live on cosmetics_changed")
	_assert(dl._search_edit.tooltip_text != "" and dl._color_opt.tooltip_text != ""
		and dl._type_opt.tooltip_text != "" and dl._saved_list.tooltip_text != ""
		and dl._json_copy_btn.tooltip_text != "" and dl._localized_buttons["save"].tooltip_text != "",
		"DeckLabScene controls carry localized tooltips")
	dl.add_card_to_deck("UNIT-1", "main")
	await process_frame
	var first_minus: Button = null
	for ch in dl._deck_list_box.get_children():
		if ch is HBoxContainer:
			for b in ch.get_children():
				if b is Button and (b as Button).text == "-":
					first_minus = b as Button
					break
	_assert(first_minus != null, "DeckLabScene renders minus button for added deck card")
	if first_minus != null:
		first_minus.grab_focus()
		first_minus.pressed.emit()
		await process_frame
		var post_owner := vp.gui_get_focus_owner()
		_assert(post_owner != null and is_instance_valid(post_owner) and post_owner.is_visible_in_tree(),
			"DeckLabScene recovers focus cleanly after last card copy removed via minus_btn")
	cos.set_high_contrast(false)
	dsess.queue_free()

	# 4. ReplayPlayerScene JA 1.3x sizing, wrapping, tooltips & hidden retry neighbor guard
	shell._switch_page("replays")
	var rp := shell.replay_scene
	i18n.set_locale("ja")
	cos.set_ui_scale(1.3)
	rp.refresh_locale()
	await process_frame
	_assert(rp._left_panel.custom_minimum_size.x >= 300.0 and rp._play_btn.custom_minimum_size.x >= 110.0,
		"ReplayPlayerScene widens left_panel and _play_btn under ja @ 1.3x")
	_assert(rp._action_label.clip_text and rp._action_label.autowrap_mode == TextServer.AUTOWRAP_WORD_SMART and rp._action_label.max_lines_visible >= 2,
		"ReplayPlayerScene._action_label wraps cleanly up to 2 lines with overflow clip")
	rp._action_state = "deleted"; rp._action_arg = "r1"; rp._refresh_action_label()
	_assert(rp._action_icon_lbl.visible and rp._action_icon_lbl.text == "✓", "ReplayPlayerScene deleted status displays ✓ icon")
	rp._action_state = "error"; rp._action_arg = "ERR"; rp._refresh_action_label()
	_assert(rp._action_icon_lbl.visible and rp._action_icon_lbl.text == "⚠"
		and rp._action_label.text == (i18n.tr_key("replay.error_fmt") % "ERR"),
		"ReplayPlayerScene error status displays ⚠ icon while preserving text contract")
	_assert(rp._replay_search_edit.tooltip_text != "" and rp._pack_filter_opt.tooltip_text != ""
		and rp._outcome_filter_opt.tooltip_text != "" and rp._scrubber.tooltip_text != "",
		"ReplayPlayerScene filter and scrubber controls carry localized tooltips")
	rp._retry_chunk_btn.visible = false
	rp._sync_retry_chunk_neighbors()
	_assert(rp._refresh_btn.focus_neighbor_bottom == rp._refresh_btn.get_path_to(rp._replay_search_edit)
		and rp._retry_chunk_btn.focus_neighbor_top == NodePath(""),
		"ReplayPlayerScene skips hidden _retry_chunk_btn in keyboard focus_neighbor chain")
	i18n.set_locale("en")
	cos.set_ui_scale(1.0)

func _test_wave14_delta_offline_and_export(assets: PackAssetLoader) -> void:
	# 1. TcgUtils.expand_replay_chunk parity with @tcg/platform-kernel expandReplayTimelineChunk
	_assert(TcgUtils.expand_replay_chunk({"frames": [], "deltaFrames": [{"revision": 1}]}).is_empty(),
		"expand_replay_chunk returns [] when anchor frames are empty even if deltaFrames present")
	var base_zone_s0: Dictionary = {"zoneId": "hand", "ownerScope": "seat", "ownerSeat": 0, "entities": [{"cardId": "UNIT-1"}]}
	var base_zone_s1: Dictionary = {"zoneId": "hand", "ownerScope": "seat", "ownerSeat": 1, "entities": [{"cardId": "UNIT-2"}]}
	var temp_zone_s1: Dictionary = {"zoneId": "temp_stack", "ownerScope": "seat", "ownerSeat": 1, "entities": [{"cardId": "TOK-1"}]}
	var chunk_in: Dictionary = {
		"deltaEncode": true,
		"topology": {"cardZones": [{"zoneId": "hand", "ownerScope": "seat"}]},
		"frames": [{
			"stepIndex": 0, "totalSteps": 2, "action": null,
			"projection": {
				"protocolVersion": "tcg-platform-v1", "matchId": "m-w14", "packId": "sample",
				"packVersion": "1.0.0", "formatId": "std", "revision": 0, "turnNumber": 1,
				"phase": "main", "viewer": {"kind": "seat", "seatIndex": 0},
				"topologyOmitted": true,
				"zones": [base_zone_s0, base_zone_s1, temp_zone_s1],
				"seats": [{"seatIndex": 0, "life": 5}], "teams": [{"teamId": "a", "score": 0}],
				"turn": {"activeSeatIndex": 0}, "recentEvents": [],
			},
		}],
		"deltaFrames": [{
			"stepIndex": 1, "totalSteps": 2, "action": {"seatIndex": 0, "intent": {"kind": "draw"}},
			"revision": 1, "turnNumber": 1, "phase": "main", "turn": {"activeSeatIndex": 0},
			"changedZones": [
				{"zoneId": "hand", "ownerScope": "seat", "ownerSeat": 0, "entities": [{"cardId": "UNIT-1"}, {"cardId": "UNIT-3"}]},
				{"zoneId": "new_field", "ownerScope": "team", "teamId": "a", "entities": []},
			],
			"removedZones": [{"zoneId": "temp_stack", "ownerScope": "seat", "ownerSeat": 1}],
			"seatsChanged": [{"seatIndex": 0, "life": 4}],
			"trackPositions": {"momentum": {"0": 2}},
			"customFields": {"customBadge": "wave14", "__proto__": {"bad": true}, "phase": "hacked"},
			"recentEvents": [], "combat": null, "legalActions": null, "gameOver": null,
		}],
	}
	var expanded: Array = TcgUtils.expand_replay_chunk(chunk_in)
	_assert(expanded.size() == 2, "expand_replay_chunk reconstructs 2 frames from anchor + delta")
	var f0_proj: Dictionary = TcgUtils.as_dict((expanded[0] as Dictionary).get("projection"))
	var f1_proj: Dictionary = TcgUtils.as_dict((expanded[1] as Dictionary).get("projection"))
	_assert(f0_proj.has("topology") and not f0_proj.has("topologyOmitted"),
		"expand_replay_chunk hydrates chunk.topology and strips topologyOmitted")
	_assert(TcgUtils.as_array(TcgUtils.as_dict((chunk_in["frames"] as Array)[0]).get("projection").get("zones")).size() == 3,
		"expand_replay_chunk does not mutate input anchor projection")
	var f1_zones: Array = TcgUtils.as_array(f1_proj.get("zones"))
	_assert(f1_zones.size() == 3
		and TcgUtils.as_string((f1_zones[0] as Dictionary).get("zoneId")) == "hand"
		and TcgUtils.as_array((f1_zones[0] as Dictionary).get("entities")).size() == 2
		and TcgUtils.as_int((f1_zones[1] as Dictionary).get("ownerSeat"), -1) == 1
		and TcgUtils.as_array((f1_zones[1] as Dictionary).get("entities")).size() == 1
		and TcgUtils.as_string((f1_zones[2] as Dictionary).get("zoneId")) == "new_field"
		and TcgUtils.as_int((TcgUtils.as_array(f1_proj.get("seats"))[0] as Dictionary).get("life")) == 4
		and TcgUtils.as_array(f1_proj.get("teams")).size() == 1
		and TcgUtils.as_string(f1_proj.get("customBadge")) == "wave14"
		and not f1_proj.has("__proto__")
		and TcgUtils.as_string(f1_proj.get("phase")) == "main",
		"expand_replay_chunk enforces compound zone isolation, removes temp_stack, preserves teams, and sanitizes customFields")

	# 2. SubViewport AppShell integration across Wave 14 scenes
	var stamp := Time.get_ticks_usec()
	var w14_settings := "user://w14-settings-%d.cfg" % stamp
	var w14_profile := "user://w14-profile-%d.cfg" % stamp
	var w14_bookmarks := "user://w14-bookmarks-%d.cfg" % stamp
	var vp := SubViewport.new()
	vp.size = Vector2i(1280, 760)
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	root.add_child(vp)

	var shell := AppShell.new()
	shell.settings_path_override = w14_settings
	shell.profile_path_override = w14_profile
	vp.add_child(shell)
	await process_frame

	var i18n := shell.i18n
	var cos := shell.cosmetics

	# 2a. LobbyScene lock reset, pack error + retry, series auto-resync & finishedReason pills + Esc bypass
	shell._switch_page("lobby")
	var ls := shell.lobby_scene
	var lsess := _session()
	lsess.auth_token = "tok"
	ls.bind_services(lsess, i18n, assets, cos)
	ls._room_req_in_flight = true
	ls._recover_in_flight = true
	ls._series_code_edit.text = "REC777"
	lsess._reconnect_attempts = 1
	ls._endpoint_edit.text = "invalid-url"
	ls._on_connect()
	_assert(not ls._room_req_in_flight and not ls._recover_in_flight,
		"LobbyScene._on_connect resets _room_req_in_flight and _recover_in_flight")
	ls._room_req_in_flight = true
	ls._recover_in_flight = true
	lsess.ws_error.emit(ERR_CANT_CONNECT, "Reconnect attempts exhausted")
	_assert(not ls._room_req_in_flight and not ls._recover_in_flight and ls._status_state == "exhausted",
		"LobbyScene resets in-flight locks on reconnect exhaustion")
	lsess.rpc_error.emit("tcg_list_packs", "NETWORK_DOWN")
	_assert(ls._status_state == "pack_error" and ls._status_label.text.begins_with("⚠") and ls._retry_packs_btn.visible,
		"LobbyScene surfaces tcg_list_packs rpc_error with retry affordance")
	lsess.requests.clear()
	lsess.rpc_error.emit("tcg_series_status", "TIMEOUT")
	_assert(ls._last_series_val.is_empty() and ls._active_series_code == "REC777",
		"LobbyScene retains _active_series_code across transient series RPC error")
	lsess.socket_connected.emit()
	_assert(lsess.requests.size() >= 2 and lsess.requests.any(func(r): return r["id"] == "tcg_series_status" and r["payload"].get("seriesCode") == "REC777"),
		"LobbyScene auto-dispatches tcg_series_status on socket_connected via _active_series_code")
	ls._render_series_status({
		"seriesCode": "REC777", "status": "completed", "boardCount": 3, "scoreA": 1, "scoreB": 2,
		"boards": [
			{"boardIndex": 0, "teamAUserId": "a", "teamBUserId": "b", "winnerTeam": "A", "finishedReason": "waiting_timeout_forfeit"},
			{"boardIndex": 1, "teamAUserId": "a", "teamBUserId": "b", "winnerTeam": "B", "finishedReason": "clock_timeout:turn"},
			{"boardIndex": 2, "teamAUserId": "a", "teamBUserId": "b", "winnerTeam": "B", "finishedReason": "watchdog_max_lifetime"},
		],
	})
	var row0: Node = ls._series_boards_box.get_child(0)
	var row1: Node = ls._series_boards_box.get_child(1)
	var pill0_lbl := (row0.get_child(1) as PanelContainer).get_child(0) as Label
	var pill1_lbl := (row1.get_child(1) as PanelContainer).get_child(0) as Label
	_assert(ls._series_boards_box.get_child_count() == 3
		and "waiting_timeout_forfeit" in pill0_lbl.text
		and "clock_timeout:turn" in pill1_lbl.text,
		"LobbyScene renders localized finishedReason pills including clock_timeout:<kind>")
	i18n.set_locale("ja")
	ls.refresh_locale()
	pill1_lbl = ((ls._series_boards_box.get_child(1) as Node).get_child(1) as PanelContainer).get_child(0) as Label
	_assert("clock_timeout:turn" in pill1_lbl.text and "持ち時間切れ" in pill1_lbl.text,
		"LobbyScene refreshes finishedReason pills in JA on locale switch")
	i18n.set_locale("en")
	ls.refresh_locale()
	ls._waiting_room_code = "WAIT99"
	ls._room_code_edit.grab_focus()
	await process_frame
	var esc_ev := InputEventKey.new()
	esc_ev.keycode = KEY_ESCAPE
	esc_ev.pressed = true
	Input.parse_input_event(esc_ev)
	_assert(TcgUtils.should_bypass_scene_shortcuts(vp, [ls._pack_opt]),
		"should_bypass_scene_shortcuts returns true when LineEdit is focused")
	ls._input(esc_ev)
	_assert(ls._waiting_room_code == "WAIT99",
		"LobbyScene Esc ignores ui_cancel while LineEdit is focused")
	lsess.queue_free()

	# 2b. DeckLabScene save_failed/delete_failed, socket_connected retry & theme color retention
	shell._switch_page("deck_lab")
	var dl := shell.deck_lab_scene
	var dsess := _session()
	dsess.auth_token = "tok"
	dl.bind_services(dsess, i18n, assets, cos)
	dl.load_pack("sample")
	dl._status_state = "saving"
	dsess.rpc_error.emit("tcg_deck_save", "OFFLINE")
	_assert(dl._status_state == "save_failed" and dl._status_label.text.begins_with("⚠"),
		"DeckLabScene updates status cleanly on tcg_deck_save rpc_error")
	dsess.rpc_error.emit("tcg_deck_delete", "DENIED")
	_assert(dl._status_state == "delete_failed" and dl._status_label.text.begins_with("⚠"),
		"DeckLabScene updates status cleanly on tcg_deck_delete rpc_error")
	dsess.requests.clear()
	dl._status_state = "retry_decks"
	dsess.socket_connected.emit()
	_assert(dsess.requests.size() == 1 and dsess.requests[0]["id"] == "tcg_deck_list",
		"DeckLabScene auto-retries refresh_saved_decks on socket_connected from retry_decks")
	dsess.reply(0, {"decks": []})
	_assert(dl._status_state != "retry_decks",
		"DeckLabScene clears retry_decks state once auto-retry succeeds")
	dl._status_state = "saved_legal"
	dl._status_args = ["dk-1"]
	cos.set_high_contrast(true)
	await process_frame
	_assert(dl._status_label.get_theme_color("font_color") == TcgThemeFactory.GLOW_LEGAL,
		"DeckLabScene preserves saved_legal status tint across live cosmetics_changed")
	cos.set_high_contrast(false)
	dl.add_card_to_deck("UNIT-1", "main")
	cos.set_ui_scale(1.3)
	await process_frame
	var hdr0 := dl._deck_list_box.get_child(0) as Label
	_assert(hdr0.get_theme_font_size("font_size") == TcgThemeFactory.scaled_font(11),
		"DeckLabScene scales 11px deck headers via TcgThemeFactory.scaled_font(11)")
	cos.set_ui_scale(1.0)
	assets.register_client_pack({
		"manifest": {
			"packId": "demo-elements",
			"formats": [{"formatId": "std", "name": {"en": "Std"}, "deckRules": {"sections": [{"sectionId": "main", "minCards": 1, "maxCards": 10}]}}],
		},
		"catalog": {"cards": {"DE-01": {"cardId": "DE-01", "cardType": "unit", "name": {"en": "Ember"}}}},
	})
	dl.load_pack("demo-elements")
	dl.add_card_to_deck("DE-01", "main")
	var pre_pack_tok := dl._pack_load_token
	ls.pack_selected.emit("demo-elements")
	_assert(dl._pack_id == "demo-elements" and dl._pack_load_token == pre_pack_tok and dl._sections.get("main", []) == ["DE-01"],
		"AppShell ignores redundant lobby pack_selected when DeckLabScene already loaded that pack")
	ls.pack_selected.emit("sample")
	_assert(dl._pack_id == "sample" and dl._pack_load_token > pre_pack_tok,
		"AppShell switches DeckLabScene pack cleanly when lobby pack_selected targets a different pack")
	assets.unregister_pack("demo-elements")
	dsess.queue_free()

	# 2c. ReplayPlayerScene socket_disconnected recovery, bookmarks, shortcut bypass & JSON export/import
	shell._switch_page("replays")
	var rp := shell.replay_scene
	rp.bookmarks_path = w14_bookmarks
	var rsess := _session()
	rsess.auth_token = "tok"
	rp.bind_services(rsess, i18n, assets, cos)
	rp._active_replay_id = "rep-w14"
	rp._next_chunk_start = 50
	rp._loading_chunks = true
	rsess.socket_disconnected.emit()
	_assert(not rp._loading_chunks and rp._retry_chunk_btn.visible
		and rp._refresh_btn.focus_neighbor_bottom == rp._refresh_btn.get_path_to(rp._retry_chunk_btn),
		"ReplayPlayerScene resets _loading_chunks and wires _retry_chunk_btn focus on socket_disconnected")
	rsess.requests.clear()
	rp.use_delta_encode = true
	rp._retry_failed_chunks()
	_assert(rp._loading_chunks and rsess.requests.size() == 1
		and TcgUtils.as_int(rsess.requests[0]["payload"].get("startStep")) == 50
		and TcgUtils.as_bool(rsess.requests[0]["payload"].get("deltaEncode")),
		"ReplayPlayerScene._retry_failed_chunks dispatches from step 50")
	rp.use_delta_encode = false
	var local_frames: Array = [
		expanded[0],
		expanded[1],
		{
			"stepIndex": 2, "totalSteps": 3, "action": {"seatIndex": 0, "intent": {"kind": "pass"}},
			"projection": f1_proj.duplicate(true),
		},
	]
	rp.load_frames(local_frames)
	rp._active_replay_id = "rep-w14"
	_assert("1 / 3" in rp._scrubber.tooltip_text,
		"ReplayPlayerScene updates _scrubber.tooltip_text with live Step X / Y")
	rp._replay_search_edit.grab_focus()
	await process_frame
	var key_b := InputEventKey.new()
	key_b.keycode = KEY_B
	key_b.pressed = true
	rp._handle_shortcut_key(key_b)
	_assert(rp._bookmark_steps.is_empty(),
		"ReplayPlayerScene ignores B shortcut while _replay_search_edit holds focus")
	rp._play_btn.grab_focus()
	await process_frame
	rp._handle_shortcut_key(key_b)
	_assert(rp._bookmark_steps == [0] and "★" in rp._status_label.text,
		"ReplayPlayerScene B shortcut toggles bookmark and shows ★ on _status_label")
	rp.toggle_bookmark_step(2)
	var key_next := InputEventKey.new()
	key_next.keycode = KEY_BRACKETRIGHT
	key_next.pressed = true
	rp._handle_shortcut_key(key_next)
	_assert(rp._current_index == 2,
		"ReplayPlayerScene ] jumps forward to bookmark step 2")
	var key_prev := InputEventKey.new()
	key_prev.keycode = KEY_BRACKETLEFT
	key_prev.pressed = true
	rp._handle_shortcut_key(key_prev)
	_assert(rp._current_index == 0,
		"ReplayPlayerScene [ jumps backward to bookmark step 0")
	var exported_json := rp.export_replay_json()
	var parsed_exp: Variant = JSON.parse_string(exported_json)
	_assert(parsed_exp is Dictionary and (parsed_exp as Dictionary).get("schema") == "tcg-replay-export-1"
		and TcgUtils.as_array((parsed_exp as Dictionary).get("frames")).size() == 3,
		"ReplayPlayerScene.export_replay_json emits tcg-replay-export-1 bundle with 3 frames")
	var chunk_with_id: Dictionary = chunk_in.duplicate()
	chunk_with_id["replayId"] = "rep-w14"
	_assert(rp.import_replay_json(JSON.stringify(chunk_with_id)),
		"ReplayPlayerScene.import_replay_json expands deltaFrames bundles cleanly offline")
	_assert(rp._frames.size() == 2 and rp._bookmark_steps == [0] and rp._action_label.text == "Initial Match State",
		"ReplayPlayerScene preserves action label contract and reloads saved bookmarks cleanly")
	rp._open_json_dialog("export")
	shell._show_error("persist error")
	var cancel_ev := InputEventAction.new()
	cancel_ev.action = "ui_cancel"
	cancel_ev.pressed = true
	shell._input(cancel_ev)
	_assert(shell._error_bar.visible and shell._active_page_id == "replays",
		"AppShell._input suppresses ui_cancel while replay_scene._json_dialog is visible")
	rp._json_dialog.hide()
	shell._dismiss_error_bar()
	rsess.queue_free()

	# 2d. TabletopScene _rematch_in_flight reconnect reset, offline guard, receipt toast, spectator cycling & F1 drawer
	shell._switch_page("tabletop")
	var tbl := shell.tabletop_scene
	var tsess := _session()
	tsess.auth_token = "tok"
	tsess.active_room_code = "RM14"
	tsess._ws_connected = false
	tbl.bind_services(tsess, i18n, assets, cos)
	tbl._rematch_in_flight = true
	tbl._rematch_seq = 9
	tsess.socket_connected.emit()
	_assert(not tbl._rematch_in_flight and tbl._rematch_seq == 0,
		"TabletopScene resets _rematch_in_flight on socket_connected")
	tsess.socket_disconnected.emit()
	tbl._fx_bus._banner_queue.clear()
	tbl._fx_bus._on_banner_finished()
	tbl._on_rematch()
	_assert(tbl._fx_bus._banner_label.text.begins_with("⚠"),
		"TabletopScene surfaces localized offline banner when rematch pressed while disconnected")
	tsess.socket_connected.emit()
	tbl._fx_bus._banner_queue.clear()
	tbl._fx_bus._on_banner_finished()
	tbl._on_receipt({"result": "rejected", "code": "ILLEGAL", "message": "bad move"})
	_assert("⚠" in tbl._fx_bus._banner_label.text and "ILLEGAL" in tbl._fx_bus._banner_label.text,
		"TabletopScene prefixes rejected receipt banner cleanly")
	var ffa_spec_proj: Dictionary = {
		"protocolVersion": "tcg-platform-v1", "matchId": "m-ffa-w14", "packId": "sample",
		"packVersion": "1.0.0", "formatId": "ffa", "revision": 1, "turnNumber": 1, "phase": "main",
		"viewer": {"kind": "spectator"},
		"seats": [
			{"seatIndex": 0, "life": 10}, {"seatIndex": 1, "life": 10},
			{"seatIndex": 2, "life": 10}, {"seatIndex": 3, "life": 10},
		],
		"turn": {"activeSeatIndex": 0},
		"topology": {"boardLayout": "ffa_ring", "cardZones": []},
		"zones": [], "recentEvents": [], "legalActions": null, "gameOver": null,
	}
	cos.set_reduced_motion(true)
	tbl.apply_projection(ffa_spec_proj)
	await process_frame
	tbl._on_spectator_seat_selected(0)
	var spec_prev := InputEventKey.new()
	spec_prev.keycode = KEY_BRACKETLEFT
	spec_prev.pressed = true
	tbl._input(spec_prev)
	_assert(tbl._surface.spectator_focus_seat == 3 and "Viewing Seat P4" in tbl._inspector._log_box.get_parsed_text()
		and is_equal_approx(tbl._surface.modulate.a, 1.0),
		"TabletopScene [ wraps 4P FFA spectator seat 0 -> 3 with reduced_motion instant opacity and feedback")
	var spec_next := InputEventKey.new()
	spec_next.keycode = KEY_BRACKETRIGHT
	spec_next.pressed = true
	tbl._input(spec_next)
	_assert(tbl._surface.spectator_focus_seat == 0,
		"TabletopScene ] wraps 4P FFA spectator seat 3 -> 0")
	tbl._inspector._square_toggle.grab_focus()
	await process_frame
	var f1_ev := InputEventKey.new()
	f1_ev.keycode = KEY_F1
	f1_ev.pressed = true
	tbl._input(f1_ev)
	_assert(not tbl._inspector.visible and vp.gui_get_focus_owner() != tbl._inspector._square_toggle,
		"TabletopScene F1 collapses InspectorPanel and moves focus safely onto surface")
	tbl._input(f1_ev)
	_assert(tbl._inspector.visible and vp.gui_get_focus_owner() == tbl._inspector._square_toggle,
		"TabletopScene F1 reopens InspectorPanel and restores focus to previous inspector control")
	tsess.queue_free()

	TcgThemeFactory.ui_scale = 1.0
	TcgThemeFactory.high_contrast = false
	vp.remove_child(shell); shell.queue_free()
	vp.queue_free()
	await process_frame
	for path in [w14_settings, w14_profile, w14_bookmarks]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))

func _test_wave15_cosmetics_card_prompt_and_shell(assets: PackAssetLoader) -> void:
	var nonce := "%d_%d" % [OS.get_process_id(), Time.get_ticks_usec()]
	var w15_settings := "user://w15-settings-%s.cfg" % nonce
	var w15_profile := "user://w15-profile-%s.cfg" % nonce
	var w15_bookmarks := "user://w15-bookmarks-%s.cfg" % nonce

	var vp := SubViewport.new()
	vp.size = Vector2i(1280, 760)
	root.add_child(vp)

	var packed: PackedScene = load("res://scenes/app_shell.tscn")
	var shell := packed.instantiate() as AppShell
	shell.settings_path_override = w15_settings
	shell.profile_path_override = w15_profile
	vp.add_child(shell)
	await process_frame
	shell.replay_scene.bookmarks_path = w15_bookmarks

	var cos := shell.cosmetics
	var cs := shell.cosmetics_scene

	# 1. CosmeticsScene: un-applied path reset, wrap, 1.3x headroom, 3-locale tooltips
	shell._switch_page("cosmetics")
	cs._asset_root_edit.text = "user://unapplied-w15"
	cs._reset_btn.pressed.emit()
	_assert(cs._asset_root_edit.text == "user://asset-packs",
		"Wave15 CosmeticsScene reset restores un-applied _asset_root_edit text")
	_assert(cs._reset_btn.focus_neighbor_bottom == cs._reset_btn.get_path_to(cs._playmat_opt),
		"Wave15 CosmeticsScene wraps _reset_btn bottom focus cleanly to _playmat_opt")
	cs._volume_slider.value = 40.0
	cs._mute_check.button_pressed = true
	cs._ui_scale_opt.select(3) # 1.3x
	cs._ui_scale_opt.item_selected.emit(3)
	await process_frame
	_assert(cos.sfx_volume_pct == 40 and cos.sfx_muted and is_equal_approx(TcgThemeFactory.ui_scale, 1.3),
		"Wave15 CosmeticsScene widgets drive volume/mute/1.3x state")
	_assert(cs._panel.custom_minimum_size.x > 560.0 and cs._pm_lbl.custom_minimum_size.x > 180.0,
		"Wave15 CosmeticsScene scales panel & labels proportionally at 1.3x")
	for loc in ["en", "ja", "zh"]:
		shell.set_language(loc)
		_assert(cs._playmat_opt.tooltip_text != "" and cs._reset_btn.tooltip_text != "",
			"Wave15 CosmeticsScene exposes localized tooltip_text for %s" % loc)
	shell.set_language("en")

	# 2. CardView: focus ring across setup(), _hovered vs focus_exited, live cosmetics_changed
	var cv := CardView.new()
	vp.add_child(cv)
	cv.setup("sample", {"ref": {"entityId": "w15-c1"}, "cardId": "missing"}, shell.i18n, assets, cos)
	cv.grab_focus()
	cv._on_hover_enter()
	cv.setup("sample", {"ref": {"entityId": "w15-c1"}, "cardId": "missing"}, shell.i18n, assets, cos)
	var sb_focus := cv.get_theme_stylebox("panel") as StyleBoxFlat
	_assert(sb_focus != null and sb_focus.border_color == Color("#f8fafc"),
		"Wave15 CardView preserves white focus ring across setup() refresh")
	cv._on_focus_exit()
	_assert(cv.z_index == 10,
		"Wave15 CardView keeps hover z_index when focus exits while pointer hovers")
	cv._on_hover_exit()
	cos.set_ui_scale(1.3)
	_assert(cv._title_label.get_theme_font_size("font_size") == TcgThemeFactory.scaled_font(11),
		"Wave15 CardView rescales typography on cosmetics_changed without setup()")
	cv.queue_free()

	# 3. PromptOverlay: shrinking candidate focus clamp, pay_cost hints & Clear, en/ja/zh submit
	var po := PromptOverlay.new()
	po.bind_cosmetics(cos)
	vp.add_child(po)
	var base_p := {
		"promptId": "w15-p1", "kind": "select_entities", "min": 1, "max": 2,
		"candidateRefs": [{"entityId": "e1"}, {"entityId": "e2"}, {"entityId": "e3"}],
	}
	po.show_prompt(base_p, shell.i18n, [], {}, assets)
	await process_frame
	po._options_box.get_child(2).grab_focus()
	po.show_prompt({
		"promptId": "w15-p1", "kind": "select_entities", "min": 1, "max": 2,
		"candidateRefs": [{"entityId": "e1"}, {"entityId": "e2"}],
	}, shell.i18n, [], {}, assets)
	await process_frame
	_assert(vp.gui_get_focus_owner() == po._options_box.get_child(1),
		"Wave15 PromptOverlay clamps shrinking candidate focus index 2 -> 1")
	po.show_prompt({
		"promptId": "w15-pay", "kind": "pay_cost", "amount": 2,
		"poolRefs": [{"entityId": "r1"}, {"entityId": "r2"}],
		"suggestedRefs": [{"entityId": "r1"}, {"entityId": "r2"}],
		"allowManualOverride": true,
	}, shell.i18n, [], {}, assets, true)
	await process_frame
	_assert(shell.i18n.tr_key("prompt.auto_suggested_tag").strip_edges() in po._hint_label.text
		and po._clear_btn != null and po._clear_btn.visible,
		"Wave15 PromptOverlay shows pay_cost auto-suggested tag & Clear button")
	po._clear_btn.pressed.emit()
	_assert(po.get_selected_refs().is_empty(), "Wave15 PromptOverlay Clear empties selected refs")
	po.queue_free()

	# 4. AppShell modal bypass, top-bar 1.3x, InspectorPanel focus recovery, AnimationAudioBus matrix
	shell._switch_page("tabletop")
	_assert(shell._title_lbl.get_theme_font_size("font_size") == TcgThemeFactory.scaled_font(14),
		"Wave15 AppShell scales top-bar title font with ui_scale")
	var art_dlg := shell.tabletop_scene._inspector._art_dialog
	art_dlg.show()
	var tab_ev := InputEventKey.new()
	tab_ev.keycode = KEY_TAB
	tab_ev.ctrl_pressed = true
	tab_ev.pressed = true
	shell._input(tab_ev)
	_assert(shell._active_page_id == "tabletop",
		"Wave15 AppShell blocks Ctrl+Tab while _art_dialog modal is visible")
	art_dlg.hide()

	var bus := AnimationAudioBus.new()
	bus.cosmetics = cos
	vp.add_child(bus)
	cos.set_sfx_muted(false); cos.set_sfx_volume(100)
	_assert(bus.should_play_tone(), "Wave15 should_play_tone returns true when unmuted and volume > 0")
	cos.set_sfx_volume(0)
	_assert(not bus.should_play_tone(), "Wave15 should_play_tone returns false at 0% volume")
	cos.set_sfx_volume(50); cos.set_sfx_muted(true)
	_assert(not bus.should_play_tone(), "Wave15 should_play_tone returns false when muted")
	bus.cosmetics = null
	_assert(bus.should_play_tone(), "Wave15 should_play_tone allows audio cue when cosmetics is null")
	bus.cosmetics = cos
	bus.show_banner("W15 Multi-line\n1.3x Banner Test", TcgThemeFactory.GLOW_SHIELD)
	_assert(bus._banner.anchor_bottom - bus._banner.anchor_top >= 0.17 and bus._banner.custom_minimum_size.y >= 56.0,
		"Wave15 AnimationAudioBus expands banner vertical bounds at 1.3x")
	bus.queue_free()

	# InspectorPanel focus_neighbor_left + departing quick-action recovery
	var insp := shell.tabletop_scene._inspector
	var quick_proj := {
		"packId": "sample", "revision": 10, "turnNumber": 1, "phase": "main",
		"viewer": {"kind": "seat", "seatIndex": 0}, "seats": [{"seatIndex": 0}, {"seatIndex": 1}],
		"legalActions": {"actions": [{"intentKind": "play_card", "label": {"en": "Play Unit"}}]},
	}
	insp.update_match_state(quick_proj, false, 0)
	insp.set_surface_focus_target(shell.tabletop_scene._surface)
	_assert(insp._quick_actions_box.get_child_count() == 1,
		"Wave15 InspectorPanel builds quick action button for play_card")
	var qa_btn := insp._quick_actions_box.get_child(0) as Button
	qa_btn.grab_focus()
	await process_frame
	insp.update_match_state({"packId": "sample", "revision": 11, "turnNumber": 2, "phase": "main",
		"viewer": {"kind": "seat", "seatIndex": 0}, "seats": [{"seatIndex": 0}, {"seatIndex": 1}],
		"legalActions": {"actions": []}}, false, 0)
	await process_frame
	_assert(insp.get_primary_focus_control().focus_neighbor_left != NodePath(""),
		"Wave15 InspectorPanel preserves _surface_focus_target across update_match_state()")

	# Cleanup & restore globals
	cos.reset_defaults()
	TcgThemeFactory.ui_scale = 1.0
	TcgThemeFactory.high_contrast = false
	vp.remove_child(shell); shell.queue_free()
	vp.queue_free()
	await process_frame
	for path in [w15_settings, w15_profile, w15_bookmarks]:
		if FileAccess.file_exists(path):
			DirAccess.remove_absolute(ProjectSettings.globalize_path(path))
