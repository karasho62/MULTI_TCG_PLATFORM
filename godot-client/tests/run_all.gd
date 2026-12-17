extends SceneTree

## Automated Godot 4.3 headless verification suite for Multi-TCG Tabletop.
## Runs in CI and locally via `npm run test:godot`.

const SETTINGS := "user://test_tabletop_settings.cfg"
const PROFILE := "user://test_profile.cfg"

class TestSession extends TcgSession:
	var requests := []
	var sent := []

	func call_rpc(rpc_id: String, payload: Dictionary, callback: Callable) -> void:
		requests.append({"id": rpc_id, "payload": payload.duplicate(true), "callback": callback})

	func _send_match_data(opcode: int, payload: Dictionary) -> bool:
		sent.append({"opcode": opcode, "payload": payload})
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
	_test_app_shell_boot()
	_test_presentations(assets)
	return false

func _test_presentations(assets: PackAssetLoader) -> void:
	await _test_field_rows(assets)
	_test_team_fields(assets)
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
	for key in TcgI18n.UI_STRINGS:
		for locale in ["en", "ja", "zh"]:
			_assert(TcgUtils.as_nonempty_string(TcgI18n.UI_STRINGS[key].get(locale)).strip_edges() != "", "%s translation for %s" % [locale, key])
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
		var confirm := _find_button(table, "Confirm (2 / 2..2)")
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
	replay.bind_services(null, TcgI18n.new(), assets, CosmeticsManager.new())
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
	lab.bind_services(null, locale, assets, CosmeticsManager.new())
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
	table.bind_services(service, TcgI18n.new(), assets, CosmeticsManager.new())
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
			and request.payload == {"replayId": player._replays[idx].replayId, "viewerSeat": -1},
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
	for ns in ["", null]:
		loader.clear_texture_cache()
		manifest.assetNamespace = ns
		loader.get_card_texture("test", "id")
		_assert(loader._cache_order.size() == 1 and loader._cache_order[0].ends_with("/test/safe"), "Fallback namespace for %s" % ns)
	loader.max_texture_cache_entries = 2
	for key in ["a", "b", "a", "c"]:
		loader.get_card_texture("test", "id", key)
	_assert(loader._texture_cache.size() == 2 and loader._cache_order[0].ends_with("/a") and loader._cache_order[1].ends_with("/c"), "Evict least recently used art")

func _test_table_prompts(assets: PackAssetLoader) -> void:
	var service := _session()
	service.join_match("test")
	var table := TabletopScene.new()
	root.add_child(table)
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
	lobby.queue_free()
	service.queue_free()
