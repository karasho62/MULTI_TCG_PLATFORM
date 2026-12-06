extends SceneTree

## Automated Godot 4.3 headless verification suite for Multi-TCG Tabletop.
## Runs in CI and locally via `npm run test:godot`.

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
	_test_i18n()
	_test_cosmetics()
	var assets := _test_pack_asset_loader()
	_test_card_view(assets)
	_test_table_surface_topologies(assets)
	_test_prompt_overlay()
	_test_deck_lab(assets)
	_test_replay_player(assets)
	_test_app_shell_boot()

	print("Passed assertions: %d, Failed: %d" % [_passed, _failures.size()])
	if _failures.size() > 0:
		for f in _failures:
			printerr("  - ", f)
		quit(1)
	else:
		print("=== ALL GODOT CLIENT TESTS PASSED ===")
		quit(0)
	return true

func _test_i18n() -> void:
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
	cos.set_square_cards(true)
	cos.set_playmat("crimson_foundry")
	cos.set_sleeve("imperial_gold")
	_assert(cos.square_cards_mode == true, "Square cards enabled")
	_assert(cos.get_playmat()["name"] == "Crimson Foundry", "Playmat switched")
	_assert(cos.get_sleeve()["name"] == "Imperial Gold", "Sleeve switched")
	var reloaded := CosmeticsManager.new()
	reloaded.load_settings()
	_assert(reloaded.square_cards_mode == true, "Square cards persisted")
	_assert(reloaded.playmat_id == "crimson_foundry", "Playmat persisted")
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
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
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
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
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
	surface.queue_free()

func _test_prompt_overlay() -> void:
	var i18n := TcgI18n.new()
	var overlay := PromptOverlay.new()
	root.add_child(overlay)
	overlay.show_prompt({
		"promptId": "p-1",
		"kind": "select_entities",
		"title": {"en": "Choose up to 2 targets"},
		"minSelect": 1,
		"maxSelect": 2,
		"candidateRefs": [{"entityId": "e-1"}, {"entityId": "e-2"}],
	}, i18n)
	_assert(overlay.visible == true, "PromptOverlay visible for active prompt")
	_assert(overlay.toggle_board_candidate({"entityId": "e-1"}) == true, "Can toggle valid candidate")
	_assert(overlay.get_selected_refs().size() == 1, "1 candidate selected")
	_assert(overlay.toggle_board_candidate({"entityId": "e-99"}) == false, "Invalid candidate rejected")
	overlay.queue_free()

func _test_deck_lab(assets: PackAssetLoader) -> void:
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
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
	lab.queue_free()

func _test_replay_player(assets: PackAssetLoader) -> void:
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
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
	player.queue_free()

func _test_app_shell_boot() -> void:
	var packed: PackedScene = load("res://scenes/app_shell.tscn")
	_assert(packed != null, "res://scenes/app_shell.tscn loads cleanly")
	var shell := packed.instantiate() as AppShell
	root.add_child(shell)
	_assert(shell.lobby_scene != null and shell.tabletop_scene != null, "AppShell creates Lobby & Tabletop")
	_assert(shell.deck_lab_scene != null and shell.replay_scene != null and shell.cosmetics_scene != null, "AppShell creates DeckLab, Replay, Cosmetics")
	shell.set_language("ja")
	_assert(shell.i18n.current_locale == "ja", "AppShell live-switches to Japanese")
	shell.set_language("zh")
	_assert(shell.i18n.current_locale == "zh", "AppShell live-switches to Chinese")
	shell.set_language("en")
	shell.queue_free()
