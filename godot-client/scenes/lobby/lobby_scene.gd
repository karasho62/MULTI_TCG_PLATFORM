class_name LobbyScene
extends Control

## Modern 3-column Multi-TCG Lobby:
## Col 1: Server Connection, Pack/Format/Deck selector (Presets + Deck Lab saved decks)
## Col 2: Private 6-char Room, Single-Window Multi-Seat Hotseat, Solo Practice Bot, Spectate
## Col 3: Multi-Table Team Series (2on2 / 3on3 parallel 1v1 boards + cross-table spectate)

signal enter_match(match_id: String, spectate: bool, hotseat: bool, room_code: String)
signal pack_selected(pack_id: String)

var session: TcgSession
var i18n: TcgI18n
var assets: PackAssetLoader

var _endpoint_edit: LineEdit
var _key_edit: LineEdit
var _connect_btn: Button
var _status_label: Label
var _pack_opt: OptionButton
var _format_opt: OptionButton
var _deck_opt: OptionButton
var _room_code_edit: LineEdit
var _spectate_match_edit: LineEdit
var _room_info_label: Label
var _series_code_edit: LineEdit
var _series_info_label: Label

var _packs_summary: Array = []
var _saved_decks: Array = []
var _selected_pack_id: String = ""
var _selected_format_id: String = ""

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _build_ui() -> void:
	var pad := MarginContainer.new()
	pad.set_anchors_preset(Control.PRESET_FULL_RECT)
	pad.add_theme_constant_override("margin_left", 16)
	pad.add_theme_constant_override("margin_right", 16)
	pad.add_theme_constant_override("margin_top", 12)
	pad.add_theme_constant_override("margin_bottom", 12)
	add_child(pad)

	var cols := HBoxContainer.new()
	cols.add_theme_constant_override("separation", 14)
	pad.add_child(cols)

	# Column 1: Server & Pack Selection
	var col1 := _make_card_panel("1. SERVER & GAME PACK")
	cols.add_child(col1)
	var v1 := col1.get_child(0) as VBoxContainer

	_endpoint_edit = LineEdit.new()
	_endpoint_edit.text = "http://127.0.0.1:7350"
	_endpoint_edit.placeholder_text = "Nakama Endpoint URL"
	v1.add_child(_endpoint_edit)

	_key_edit = LineEdit.new()
	_key_edit.text = "defaultkey"
	_key_edit.placeholder_text = "Server Key"
	v1.add_child(_key_edit)

	_connect_btn = Button.new()
	_connect_btn.text = "Connect Server"
	TcgThemeFactory.style_button(_connect_btn, true)
	_connect_btn.pressed.connect(_on_connect)
	v1.add_child(_connect_btn)

	_status_label = Label.new()
	_status_label.text = "Disconnected"
	_status_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	v1.add_child(_status_label)

	v1.add_child(HSeparator.new())

	_pack_opt = OptionButton.new()
	_pack_opt.item_selected.connect(_on_pack_changed)
	v1.add_child(_pack_opt)

	_format_opt = OptionButton.new()
	_format_opt.item_selected.connect(_on_format_changed)
	v1.add_child(_format_opt)

	_deck_opt = OptionButton.new()
	v1.add_child(_deck_opt)

	# Column 2: Play Modes (Private Room / Hotseat / Practice Bot / Spectate)
	var col2 := _make_card_panel("2. PLAY & SELF-TEST")
	cols.add_child(col2)
	var v2 := col2.get_child(0) as VBoxContainer

	var hotseat_btn := Button.new()
	hotseat_btn.text = "🎮 Launch Hotseat Self-Test (1 Window)"
	TcgThemeFactory.style_button(hotseat_btn, true)
	hotseat_btn.pressed.connect(func() -> void: _create_room("hotseat"))
	v2.add_child(hotseat_btn)

	var bot_btn := Button.new()
	bot_btn.text = "🤖 Play Solo vs Practice Bot"
	TcgThemeFactory.style_button(bot_btn, true)
	bot_btn.pressed.connect(func() -> void: _create_room("bot"))
	v2.add_child(bot_btn)

	v2.add_child(HSeparator.new())

	var create_priv_btn := Button.new()
	create_priv_btn.text = "Create Private Room (6-Char Code)"
	TcgThemeFactory.style_button(create_priv_btn, false)
	create_priv_btn.pressed.connect(func() -> void: _create_room("multiplayer"))
	v2.add_child(create_priv_btn)

	var join_row := HBoxContainer.new()
	_room_code_edit = LineEdit.new()
	_room_code_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_room_code_edit.placeholder_text = "Enter 6-char room code..."
	join_row.add_child(_room_code_edit)
	var join_btn := Button.new()
	join_btn.text = "Join"
	TcgThemeFactory.style_button(join_btn, false)
	join_btn.pressed.connect(_on_join_room)
	join_row.add_child(join_btn)
	v2.add_child(join_row)

	var spec_row := HBoxContainer.new()
	_spectate_match_edit = LineEdit.new()
	_spectate_match_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_spectate_match_edit.placeholder_text = "Match ID to spectate..."
	spec_row.add_child(_spectate_match_edit)
	var spec_btn := Button.new()
	spec_btn.text = "Spectate"
	TcgThemeFactory.style_button(spec_btn, false)
	spec_btn.pressed.connect(func() -> void:
		var mid := _spectate_match_edit.text.strip_edges()
		if mid != "":
			enter_match.emit(mid, true, false, "")
	)
	spec_row.add_child(spec_btn)
	v2.add_child(spec_row)

	_room_info_label = Label.new()
	_room_info_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_room_info_label.add_theme_color_override("font_color", Color("#93c5fd"))
	v2.add_child(_room_info_label)

	# Column 3: Multi-Table Team Series (2on2 / 3on3 Parallel 1v1 Boards)
	var col3 := _make_card_panel("3. TEAM SERIES (2on2 / 3on3)")
	cols.add_child(col3)
	var v3 := col3.get_child(0) as VBoxContainer

	var create_s_btn := Button.new()
	create_s_btn.text = "Create 3on3 Team Series"
	TcgThemeFactory.style_button(create_s_btn, false)
	create_s_btn.pressed.connect(_on_create_series)
	v3.add_child(create_s_btn)

	var s_row := HBoxContainer.new()
	_series_code_edit = LineEdit.new()
	_series_code_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_series_code_edit.placeholder_text = "Series code..."
	s_row.add_child(_series_code_edit)
	var s_check_btn := Button.new()
	s_check_btn.text = "Inspect"
	TcgThemeFactory.style_button(s_check_btn, false)
	s_check_btn.pressed.connect(_on_inspect_series)
	s_row.add_child(s_check_btn)
	v3.add_child(s_row)

	_series_info_label = Label.new()
	_series_info_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_series_info_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	v3.add_child(_series_info_label)

func _make_card_panel(title: String) -> PanelContainer:
	var p := PanelContainer.new()
	p.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	p.size_flags_vertical = Control.SIZE_EXPAND_FILL
	p.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 10, 1, 12),
	)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 10)
	var lbl := Label.new()
	lbl.text = title
	lbl.add_theme_font_size_override("font_size", 12)
	lbl.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	v.add_child(lbl)
	p.add_child(v)
	return p

func bind_services(p_session: TcgSession, p_i18n: TcgI18n, p_assets: PackAssetLoader) -> void:
	session = p_session
	i18n = p_i18n
	assets = p_assets
	session.authenticated.connect(func(_uid: String, uname: String) -> void:
		_status_label.text = "Connected as %s" % uname
		_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LEGAL)
		refresh_packs()
	)
	session.auth_failed.connect(func(reason: String) -> void:
		_status_label.text = "Auth error: " + reason
		_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_ATTACK)
	)
	session.rpc_error.connect(func(rpc_id: String, msg: String) -> void:
		_room_info_label.text = "[%s] %s" % [rpc_id, msg]
	)

func _on_connect() -> void:
	_status_label.text = "Connecting..."
	session.authenticate_device(_endpoint_edit.text, _key_edit.text)

func refresh_packs() -> void:
	session.call_rpc("tcg_list_packs", {}, func(val: Variant) -> void:
		if not (val is Dictionary):
			return
		_packs_summary = val.get("packs", [])
		_pack_opt.clear()
		for p in _packs_summary:
			_pack_opt.add_item(i18n.resolve_text(p.get("name", p.get("packId", ""))))
		if _packs_summary.size() > 0:
			_on_pack_changed(0)
	)

func _on_pack_changed(idx: int) -> void:
	if idx < 0 or idx >= _packs_summary.size():
		return
	var p: Dictionary = _packs_summary[idx]
	_selected_pack_id = str(p.get("packId", ""))
	_format_opt.clear()
	var formats: Array = p.get("formats", [])
	for f in formats:
		_format_opt.add_item(i18n.resolve_text(f.get("name", f.get("formatId", ""))))
	if formats.size() > 0:
		_selected_format_id = str(formats[0].get("formatId", ""))

	# Fetch client-safe presentation pack JSON + user's saved decks
	session.call_rpc("tcg_get_pack", {"packId": _selected_pack_id}, func(pack_val: Variant) -> void:
		if pack_val is Dictionary:
			assets.register_client_pack(pack_val)
			pack_selected.emit(_selected_pack_id)
	)
	session.call_rpc("tcg_deck_list", {"packId": _selected_pack_id}, func(dval: Variant) -> void:
		_saved_decks = dval.get("decks", []) if dval is Dictionary else []
		_rebuild_deck_options(p)
	)

func _on_format_changed(idx: int) -> void:
	var p_idx := _pack_opt.selected
	if p_idx < 0 or p_idx >= _packs_summary.size():
		return
	var formats: Array = _packs_summary[p_idx].get("formats", [])
	if idx >= 0 and idx < formats.size():
		_selected_format_id = str(formats[idx].get("formatId", ""))

func _rebuild_deck_options(pack_summary: Dictionary) -> void:
	_deck_opt.clear()
	for preset in pack_summary.get("presets", []):
		_deck_opt.add_item("[Preset] " + i18n.resolve_text(preset.get("name", preset.get("id", ""))))
		_deck_opt.set_item_metadata(_deck_opt.item_count - 1, {"kind": "preset", "id": str(preset.get("id", ""))})
	for d in _saved_decks:
		if bool(d.get("legal", false)):
			_deck_opt.add_item("[My Deck] " + str(d.get("name", "")))
			_deck_opt.set_item_metadata(_deck_opt.item_count - 1, {"kind": "deck", "id": str(d.get("deckId", ""))})

func _selected_deck_payload() -> Dictionary:
	var idx := _deck_opt.selected
	if idx < 0:
		return {}
	var meta: Variant = _deck_opt.get_item_metadata(idx)
	if meta is Dictionary:
		if str(meta.get("kind", "")) == "deck":
			return {"deckId": str(meta["id"])}
		return {"presetId": str(meta["id"])}
	return {}

func _create_room(mode: String) -> void:
	if _selected_pack_id == "":
		_room_info_label.text = "Connect & select a pack first."
		return
	var req := {"packId": _selected_pack_id, "formatId": _selected_format_id, "roomMode": mode}
	req.merge(_selected_deck_payload())
	session.call_rpc("tcg_room_create", req, func(val: Variant) -> void:
		if not (val is Dictionary):
			return
		var code := str(val.get("roomCode", ""))
		var mid := str(val.get("matchId", ""))
		_room_info_label.text = "Room Code: %s\nMode: %s\nMatch ID: %s" % [code, mode, mid]
		if mid != "":
			enter_match.emit(mid, false, mode == "hotseat", code)
	)

func _on_join_room() -> void:
	var code := _room_code_edit.text.strip_edges().to_upper()
	if code == "":
		return
	var req := {"roomCode": code}
	req.merge(_selected_deck_payload())
	session.call_rpc("tcg_room_join", req, func(val: Variant) -> void:
		if not (val is Dictionary):
			return
		var mid := str(val.get("matchId", ""))
		_room_info_label.text = "Joined Room %s\nMatch ID: %s" % [code, mid]
		if mid != "":
			enter_match.emit(mid, false, false, code)
	)

func _on_create_series() -> void:
	if _selected_pack_id == "":
		return
	var req := {"packId": _selected_pack_id, "formatId": _selected_format_id, "boardCount": 3}
	req.merge(_selected_deck_payload())
	session.call_rpc("tcg_series_create", req, func(val: Variant) -> void:
		if val is Dictionary:
			var sc := str(val.get("seriesCode", ""))
			_series_code_edit.text = sc
			_series_info_label.text = "Created 3on3 Team Series: %s\nShare code for Board 1-3 signups." % sc
	)

func _on_inspect_series() -> void:
	var sc := _series_code_edit.text.strip_edges().to_upper()
	if sc == "":
		return
	session.call_rpc("tcg_series_status", {"seriesCode": sc}, func(val: Variant) -> void:
		if val is Dictionary:
			_series_info_label.text = "Series %s (%s)\nScore Team A %d - %d Team B" % [
				sc, str(val.get("status", "")), int(val.get("scoreA", 0)), int(val.get("scoreB", 0))
			]
	)
