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
	_test_prompt_overlay(assets)
	_test_table_surface_interactions(assets)
	_test_inspector_multi_target(assets)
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

func _test_prompt_overlay(assets: PackAssetLoader) -> void:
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
	overlay.queue_free()

func _test_table_surface_interactions(assets: PackAssetLoader) -> void:
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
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

	surface.queue_free()

func _test_inspector_multi_target(assets: PackAssetLoader) -> void:
	var i18n := TcgI18n.new()
	var cos := CosmeticsManager.new()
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
	insp.queue_free()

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
