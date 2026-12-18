class_name LobbyScene
extends Control

## Modern 3-column Multi-TCG Lobby:
## Col 1: Server Connection, Pack/Format/Deck selector (Presets + Deck Lab saved decks)
## Col 2: Private 6-char Room, Single-Window Multi-Seat Hotseat, Solo Practice Bot, Spectate
## Col 3: Multi-Table Team Series (2on2 / 3on3 parallel 1v1 boards + cross-table spectate)

signal enter_match(match_id: String, spectate: bool, hotseat: bool, room_code: String)
signal series_banner_updated(text: String)
signal pack_selected(pack_id: String)

var session: TcgSession
var i18n: TcgI18n
var assets: PackAssetLoader
var cosmetics: CosmeticsManager

var _room_poll_timer := Timer.new()
var _room_poll_token := 0
var _waiting_room_code := ""
var _waiting_room_mode := ""
var _leave_room_btn := Button.new()
var _pack_req_token := 0
var _deck_req_token := 0
var _series_req_token := 0
var _hotseat_btn: Button
var _series_board_count_opt := OptionButton.new()
var _series_team_opt := OptionButton.new()
var _series_board_idx_opt := OptionButton.new()
var _join_series_btn := Button.new()
var _recover_series_btn := Button.new()
var _recover_in_flight: bool = false
var _series_boards_box := VBoxContainer.new()
var _localized_buttons := {}
var _col1_lbl: Label
var _col2_lbl: Label
var _col3_lbl: Label
var _inspect_series_btn: Button
var _join_btn: Button
var _spec_btn: Button
var _card_panels: Array[PanelContainer] = []
var _status_state: String = "disconnected"
var _status_arg: String = ""
var _room_info_state: String = ""
var _room_info_args: Array = []
var _last_series_val: Dictionary = {}
var _active_series_code: String = ""
var _series_error_args: Array = []
var _retry_packs_btn: Button

var _endpoint_preset_opt: OptionButton
var _endpoint_edit: LineEdit
var _key_edit: LineEdit
var _toggle_key_btn: Button
var _connect_btn: Button
var _syncing_preset: bool = false
var _room_req_in_flight: bool = false
var _status_label: Label
var _pack_opt: OptionButton
var _format_opt: OptionButton
var _deck_opt: OptionButton
var _room_code_edit: LineEdit
var _copy_room_btn: Button
var _spectate_match_edit: LineEdit
var _room_info_label: Label
var _series_code_edit: LineEdit
var _copy_series_btn: Button
var _copy_feedback_timer: Timer
var _copied_target: String = ""
var _last_copied_text: String = ""
var _series_info_label: Label

var _packs_summary: Array = []
var _saved_decks: Array = []
var _selected_pack_id: String = ""
var _selected_format_id: String = ""

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
			cosmetics.cosmetics_changed.connect(_apply_theme_from_cosmetics)
	elif what == NOTIFICATION_EXIT_TREE:
		cancel_room_polling()
		if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
			cosmetics.cosmetics_changed.disconnect(_apply_theme_from_cosmetics)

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
	_col1_lbl = col1.get_meta("title_label") as Label
	cols.add_child(col1)
	var v1 := col1.get_meta("body") as VBoxContainer

	_endpoint_preset_opt = _make_dropdown()
	for preset_id in ["localhost", "remote", "custom"]:
		_endpoint_preset_opt.add_item("Preset: " + preset_id.capitalize())
		_endpoint_preset_opt.set_item_metadata(_endpoint_preset_opt.item_count - 1, preset_id)
	_endpoint_preset_opt.item_selected.connect(_on_preset_selected)
	v1.add_child(_endpoint_preset_opt)

	_endpoint_edit = LineEdit.new()
	var env_url := TcgSession._normalize_http_endpoint(OS.get_environment("NAKAMA_HTTP_URL"))
	_endpoint_edit.text = env_url if env_url != "" else "http://127.0.0.1:7350"
	_endpoint_edit.placeholder_text = "Nakama Endpoint URL"
	TcgThemeFactory.style_input(_endpoint_edit)
	_endpoint_edit.text_submitted.connect(func(_t: String) -> void: _on_connect())
	_endpoint_edit.focus_exited.connect(_on_endpoint_focus_exited)
	v1.add_child(_endpoint_edit)

	var key_row := HBoxContainer.new()
	key_row.add_theme_constant_override("separation", 4)
	_key_edit = LineEdit.new()
	_key_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	var env_key := OS.get_environment("NAKAMA_SERVER_KEY").strip_edges()
	_key_edit.text = env_key if env_key != "" else "defaultkey"
	_key_edit.placeholder_text = "Server Key"
	_key_edit.secret = true
	TcgThemeFactory.style_input(_key_edit)
	_key_edit.text_submitted.connect(func(_t: String) -> void: _on_connect())
	key_row.add_child(_key_edit)
	_toggle_key_btn = Button.new()
	_toggle_key_btn.text = "Show"
	_toggle_key_btn.toggle_mode = true
	_toggle_key_btn.custom_minimum_size = Vector2(roundi(72.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	_toggle_key_btn.clip_text = true
	_toggle_key_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_toggle_key_btn, false)
	_toggle_key_btn.toggled.connect(func(on: bool) -> void:
		_key_edit.secret = not on
		_refresh_toggle_key_label()
	)
	key_row.add_child(_toggle_key_btn)
	v1.add_child(key_row)

	_connect_btn = Button.new()
	_connect_btn.text = "Connect Server"
	_connect_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_connect_btn.clip_text = true
	_connect_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_connect_btn, true)
	_connect_btn.pressed.connect(_on_connect)
	v1.add_child(_connect_btn)

	_status_label = Label.new()
	_status_label.text = "Disconnected"
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_status_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	v1.add_child(_status_label)

	_retry_packs_btn = Button.new()
	_retry_packs_btn.text = "Retry Packs"
	_retry_packs_btn.visible = false
	_retry_packs_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_retry_packs_btn.clip_text = true
	_retry_packs_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_retry_packs_btn, true)
	_retry_packs_btn.pressed.connect(refresh_packs)
	v1.add_child(_retry_packs_btn)

	v1.add_child(HSeparator.new())

	_pack_opt = _make_dropdown()
	_pack_opt.item_selected.connect(_on_pack_changed)
	v1.add_child(_pack_opt)

	_format_opt = _make_dropdown()
	_format_opt.item_selected.connect(_on_format_changed)
	v1.add_child(_format_opt)

	_deck_opt = _make_dropdown()
	v1.add_child(_deck_opt)

	# Column 2: Play Modes (Private Room / Hotseat / Practice Bot / Spectate)
	var col2 := _make_card_panel("2. PLAY & SELF-TEST")
	_col2_lbl = col2.get_meta("title_label") as Label
	cols.add_child(col2)
	var v2 := col2.get_meta("body") as VBoxContainer

	var hotseat_btn := Button.new()
	hotseat_btn.text = "🎮 Launch Hotseat Self-Test (1 Window)"
	hotseat_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	hotseat_btn.clip_text = true
	hotseat_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(hotseat_btn, true)
	hotseat_btn.pressed.connect(func() -> void: _create_room("hotseat"))
	_hotseat_btn = hotseat_btn
	v2.add_child(hotseat_btn)

	var bot_btn := Button.new()
	bot_btn.text = "🤖 Play Solo vs Practice Bot"
	bot_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	bot_btn.clip_text = true
	bot_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(bot_btn, true)
	bot_btn.pressed.connect(func() -> void: _create_room("bot"))
	v2.add_child(bot_btn)

	v2.add_child(HSeparator.new())

	var create_priv_btn := Button.new()
	create_priv_btn.text = "Create Private Room (6-Char Code)"
	create_priv_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	create_priv_btn.clip_text = true
	create_priv_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(create_priv_btn, false)
	create_priv_btn.pressed.connect(func() -> void: _create_room("multiplayer"))
	v2.add_child(create_priv_btn)

	var join_row := HBoxContainer.new()
	_room_code_edit = LineEdit.new()
	_room_code_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_room_code_edit.placeholder_text = "Enter 6-char room code..."
	TcgThemeFactory.style_input(_room_code_edit)
	_room_code_edit.text_changed.connect(func(_t: String) -> void: _update_copy_buttons())
	_room_code_edit.text_submitted.connect(func(_t: String) -> void: _on_join_room())
	join_row.add_child(_room_code_edit)
	var join_btn := Button.new()
	join_btn.text = "Join"
	join_btn.custom_minimum_size = Vector2(roundi(84.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	join_btn.clip_text = true
	join_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(join_btn, false)
	join_btn.pressed.connect(_on_join_room)
	join_row.add_child(join_btn)
	_join_btn = join_btn
	_copy_room_btn = Button.new()
	_copy_room_btn.text = "Copy Code"
	_copy_room_btn.custom_minimum_size = Vector2(roundi(100.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	_copy_room_btn.clip_text = true
	_copy_room_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_copy_room_btn, false)
	_copy_room_btn.pressed.connect(func() -> void: _copy_to_clipboard(_current_room_code_for_copy(), "room"))
	join_row.add_child(_copy_room_btn)
	v2.add_child(join_row)

	var spec_row := HBoxContainer.new()
	_spectate_match_edit = LineEdit.new()
	_spectate_match_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_spectate_match_edit.placeholder_text = "Match ID to spectate..."
	TcgThemeFactory.style_input(_spectate_match_edit)
	var do_spectate := func() -> void:
		var mid := _spectate_match_edit.text.strip_edges()
		if mid != "":
			series_banner_updated.emit("")
			enter_match.emit(mid, true, false, "")
	_spectate_match_edit.text_submitted.connect(func(_t: String) -> void: do_spectate.call())
	spec_row.add_child(_spectate_match_edit)
	var spec_btn := Button.new()
	spec_btn.text = "Spectate"
	spec_btn.custom_minimum_size = Vector2(roundi(96.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	spec_btn.clip_text = true
	spec_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(spec_btn, false)
	spec_btn.pressed.connect(do_spectate)
	spec_row.add_child(spec_btn)
	_spec_btn = spec_btn
	v2.add_child(spec_row)

	_room_info_label = Label.new()
	_room_info_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_room_info_label.add_theme_color_override("font_color", Color("#93c5fd"))
	v2.add_child(_room_info_label)
	_room_poll_timer.wait_time = 2.0
	_room_poll_timer.timeout.connect(_poll_room)
	add_child(_room_poll_timer)
	_leave_room_btn.hide()
	_leave_room_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_leave_room_btn.clip_text = true
	_leave_room_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_leave_room_btn, false)
	_leave_room_btn.pressed.connect(func() -> void:
		if _leave_room_btn.has_focus():
			if _room_code_edit != null and _room_code_edit.is_visible_in_tree():
				_room_code_edit.grab_focus()
			elif _hotseat_btn != null and _hotseat_btn.is_visible_in_tree():
				_hotseat_btn.grab_focus()
		cancel_room_polling()
		_room_info_state = "left"
		_room_info_args = []
		_update_room_info_label()
	)
	v2.add_child(_leave_room_btn)

	# Column 3: Multi-Table Team Series (2on2 / 3on3 Parallel 1v1 Boards)
	var col3 := _make_card_panel("3. TEAM SERIES (2on2 / 3on3)")
	_col3_lbl = col3.get_meta("title_label") as Label
	cols.add_child(col3)
	var v3 := col3.get_meta("body") as VBoxContainer

	_series_board_count_opt.clip_text = true
	_series_board_count_opt.fit_to_longest_item = false
	_series_board_count_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_series_board_count_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_series_board_count_opt)
	for count in [2, 3]:
		_series_board_count_opt.add_item("%don%d (%d Boards)" % [count, count, count])
		_series_board_count_opt.set_item_metadata(count - 2, count)
	_series_board_count_opt.select(1)
	v3.add_child(_series_board_count_opt)
	var create_s_btn := Button.new()
	create_s_btn.text = "Create Team Series"
	create_s_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	create_s_btn.clip_text = true
	create_s_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(create_s_btn, false)
	create_s_btn.pressed.connect(_on_create_series)
	v3.add_child(create_s_btn)

	var s_row := HBoxContainer.new()
	_series_code_edit = LineEdit.new()
	_series_code_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_series_code_edit.placeholder_text = "Series code..."
	TcgThemeFactory.style_input(_series_code_edit)
	_series_code_edit.text_changed.connect(func(_t: String) -> void:
		_update_copy_buttons()
		_update_recover_button()
	)
	_series_code_edit.text_submitted.connect(func(_t: String) -> void: _on_inspect_series())
	s_row.add_child(_series_code_edit)
	var s_check_btn := Button.new()
	s_check_btn.text = "Inspect"
	s_check_btn.custom_minimum_size = Vector2(roundi(88.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	s_check_btn.clip_text = true
	s_check_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(s_check_btn, false)
	s_check_btn.pressed.connect(_on_inspect_series)
	s_row.add_child(s_check_btn)
	_inspect_series_btn = s_check_btn
	_copy_series_btn = Button.new()
	_copy_series_btn.text = "Copy"
	_copy_series_btn.custom_minimum_size = Vector2(roundi(76.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	_copy_series_btn.clip_text = true
	_copy_series_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_copy_series_btn, false)
	_copy_series_btn.pressed.connect(func() -> void: _copy_to_clipboard(_series_code_edit.text.strip_edges().to_upper(), "series"))
	s_row.add_child(_copy_series_btn)
	v3.add_child(s_row)

	_copy_feedback_timer = Timer.new()
	_copy_feedback_timer.one_shot = true
	_copy_feedback_timer.wait_time = 1.5
	_copy_feedback_timer.timeout.connect(func() -> void:
		_copied_target = ""
		_update_copy_buttons()
	)
	add_child(_copy_feedback_timer)
	_update_copy_buttons()

	_series_info_label = Label.new()
	_series_info_label.text = "Create a Team Series, or enter a code and click Join Team Series first (Inspect requires membership)."
	_series_info_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_series_info_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	_series_team_opt.clip_text = true
	_series_team_opt.fit_to_longest_item = false
	_series_team_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_series_team_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_series_team_opt)
	for team in ["A", "B"]:
		_series_team_opt.add_item("Team " + team)
		_series_team_opt.set_item_metadata(_series_team_opt.item_count - 1, team)
	_series_board_idx_opt.clip_text = true
	_series_board_idx_opt.fit_to_longest_item = false
	_series_board_idx_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_series_board_idx_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_series_board_idx_opt)
	for idx in range(3):
		_series_board_idx_opt.add_item("Board %d" % (idx + 1))
		_series_board_idx_opt.set_item_metadata(idx, idx)
	var signup := HBoxContainer.new()
	signup.add_child(_series_team_opt)
	signup.add_child(_series_board_idx_opt)
	v3.add_child(signup)
	_join_series_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_join_series_btn.clip_text = true
	_join_series_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_join_series_btn, false)
	_join_series_btn.pressed.connect(_on_join_series)
	v3.add_child(_join_series_btn)
	_recover_series_btn.text = "Recover Series"
	_recover_series_btn.disabled = true
	_recover_series_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_recover_series_btn.clip_text = true
	_recover_series_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_recover_series_btn, false)
	_recover_series_btn.pressed.connect(_on_recover_series)
	v3.add_child(_recover_series_btn)
	v3.add_child(_series_info_label)
	v3.add_child(_series_boards_box)
	_localized_buttons = {
		"connect": _connect_btn, "hotseat": hotseat_btn, "practice_bot": bot_btn,
		"create_room": create_priv_btn, "join_room": join_btn, "spectate": spec_btn,
		"team_series": create_s_btn, "leave_room": _leave_room_btn, "join_series": _join_series_btn,
		"inspect_series": _inspect_series_btn, "recover_series": _recover_series_btn,
	}
	_endpoint_preset_opt.focus_neighbor_right = _endpoint_preset_opt.get_path_to(_hotseat_btn)
	_endpoint_edit.focus_neighbor_right = _endpoint_edit.get_path_to(_hotseat_btn)
	_toggle_key_btn.focus_neighbor_right = _toggle_key_btn.get_path_to(_hotseat_btn)
	_connect_btn.focus_neighbor_right = _connect_btn.get_path_to(_hotseat_btn)
	_hotseat_btn.focus_neighbor_left = _hotseat_btn.get_path_to(_connect_btn)
	_hotseat_btn.focus_neighbor_right = _hotseat_btn.get_path_to(_series_board_count_opt)
	_series_board_count_opt.focus_neighbor_left = _series_board_count_opt.get_path_to(_hotseat_btn)
	_series_code_edit.focus_neighbor_left = _series_code_edit.get_path_to(join_btn)
	_join_series_btn.focus_neighbor_left = _join_series_btn.get_path_to(spec_btn)
	_recover_series_btn.focus_neighbor_left = _recover_series_btn.get_path_to(spec_btn)
	join_btn.focus_neighbor_right = join_btn.get_path_to(_series_code_edit)
	spec_btn.focus_neighbor_right = spec_btn.get_path_to(_join_series_btn)
	_update_recover_button()

func _input(event: InputEvent) -> void:
	if not is_visible_in_tree():
		return
	if _waiting_room_code != "" and event.is_action_pressed("ui_cancel") and not event.is_echo():
		var vp := get_viewport()
		var lobby_popups: Array = [_endpoint_preset_opt, _pack_opt, _format_opt, _deck_opt, _series_board_count_opt, _series_team_opt, _series_board_idx_opt]
		if TcgUtils.should_bypass_scene_shortcuts(vp, lobby_popups):
			return
		cancel_room_polling()
		_room_info_state = "left"
		_room_info_args = []
		_update_room_info_label()
		if _room_code_edit != null and _room_code_edit.is_visible_in_tree():
			_room_code_edit.grab_focus()
		if vp != null:
			vp.set_input_as_handled()

func _tr(key: String, fallback: String) -> String:
	return i18n.tr_key(key) if i18n != null else fallback

func _update_status_label() -> void:
	match _status_state:
		"authenticated", "connected":
			var conn_lbl := _tr("lobby.connected", "Connected")
			var msg := "%s (%s)" % [conn_lbl, _status_arg] if _status_arg != "" else conn_lbl
			_status_label.text = msg if msg.begins_with("✓") else "✓ " + msg
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LEGAL)
		"refreshed":
			var conn_lbl := _tr("lobby.connected", "Connected")
			var who := _status_arg if _status_arg != "" else _tr("status.refreshed", "Refreshed")
			var msg := "%s (%s)" % [conn_lbl, who]
			_status_label.text = msg if msg.begins_with("✓") else "✓ " + msg
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LEGAL)
		"reconnecting":
			if session != null:
				var attempt := mini(session.max_reconnect_attempts, session._reconnect_attempts + 1)
				_status_label.text = _tr("lobby.reconnecting_attempt_fmt", "↻ Reconnecting (%d/%d)...") % [attempt, session.max_reconnect_attempts]
			else:
				var raw_rec := _tr("status.reconnecting", "Reconnecting...")
				_status_label.text = raw_rec if raw_rec.begins_with("↻") else "↻ " + raw_rec
			_status_label.add_theme_color_override("font_color", Color("#fbbf24"))
		"exhausted":
			_status_label.text = _tr("lobby.disconnected_exhausted", "⚠ Disconnected (reconnect exhausted)")
			_status_label.tooltip_text = ""
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_ATTACK)
		"connecting":
			_status_label.text = _tr("lobby.connecting", "Connecting...")
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		"auth_error":
			var err_txt := _tr("lobby.auth_error", "Auth error: %s") % _summarize_auth_error(_status_arg)
			_status_label.text = err_txt if err_txt.begins_with("⚠") else "⚠ " + err_txt
			_status_label.tooltip_text = _status_arg
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_ATTACK)
		"pack_error":
			var pack_err := _tr("lobby.pack_fetch_error_fmt", "⚠ Failed to load packs: %s") % _status_arg
			_status_label.text = pack_err if pack_err.begins_with("⚠") else "⚠ " + pack_err
			_status_label.tooltip_text = _status_arg
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_ATTACK)
		"no_packs":
			var np_txt := _tr("lobby.no_packs", "No packs mounted on server")
			_status_label.text = np_txt if np_txt.begins_with("⚠") else "⚠ " + np_txt
			_status_label.tooltip_text = ""
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LINK)
		_:
			var disc_txt := _tr("status.disconnected", "Disconnected")
			_status_label.text = ("⚠ " + disc_txt if not disc_txt.begins_with("⚠") else disc_txt) if _status_arg == "dropped" else disc_txt
			_status_label.tooltip_text = ""
			_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_ATTACK if _status_arg == "dropped" else TcgThemeFactory.TEXT_MUTED)
	if _retry_packs_btn != null:
		_retry_packs_btn.visible = (_status_state == "pack_error")

func _current_room_code_for_copy() -> String:
	if _waiting_room_code != "":
		return _waiting_room_code
	if _room_info_state in ["matched", "waiting"] and _room_info_args.size() > 0:
		var arg_code := str(_room_info_args[0]).strip_edges().to_upper()
		if arg_code != "":
			return arg_code
	return _room_code_edit.text.strip_edges().to_upper() if _room_code_edit != null else ""

func _copy_to_clipboard(value: String, target: String) -> void:
	if value == "":
		return
	_last_copied_text = value
	if not DisplayServer.get_name().to_lower().contains("headless"):
		DisplayServer.clipboard_set(value)
	_copied_target = target
	_update_copy_buttons()
	if _copy_feedback_timer != null and is_inside_tree():
		_copy_feedback_timer.start()

func _update_copy_buttons() -> void:
	if _copy_room_btn != null:
		var room_code := _current_room_code_for_copy()
		_copy_room_btn.disabled = room_code == ""
		_copy_room_btn.text = _tr("lobby.copied_code", "Copied!") if _copied_target == "room" else _tr("lobby.copy_room_code", "Copy Code")
		_copy_room_btn.tooltip_text = _copy_room_btn.text
	if _copy_series_btn != null:
		var series_code := _series_code_edit.text.strip_edges().to_upper() if _series_code_edit != null else ""
		_copy_series_btn.disabled = series_code == ""
		_copy_series_btn.text = _tr("lobby.copied_code", "Copied!") if _copied_target == "series" else _tr("lobby.copy_series_code", "Copy")
		_copy_series_btn.tooltip_text = _copy_series_btn.text

func _update_room_info_label() -> void:
	match _room_info_state:
		"left":
			_room_info_label.text = _tr("lobby.left_room", "Left waiting room.")
		"connect_pack_first":
			_room_info_label.text = _tr("lobby.connect_pack_first", "Connect & select a pack first.")
		"matched":
			_room_info_label.text = _tr("lobby.room_matched", "Room Code: %s\nMatch ID: %s") % _room_info_args
		"waiting":
			var wait_lbl := _tr("lobby.waiting", "Waiting for players…")
			var args := [wait_lbl]
			args.append_array(_room_info_args)
			_room_info_label.text = _tr("lobby.room_waiting_fmt", "%s\nRoom Code: %s\nSeats: %d/%d ready") % args
		"rpc_error":
			_room_info_label.text = _tr("lobby.err_rpc_prefix", "Server error [%s]: %s") % _room_info_args
		_:
			_room_info_label.text = ""
	_update_copy_buttons()

func _refresh_series_selectors() -> void:
	var prev_count := _series_board_count_opt.selected
	_series_board_count_opt.clear()
	for count in [2, 3]:
		_series_board_count_opt.add_item(_tr("lobby.series_board_count", "%don%d (%d Boards)") % [count, count, count])
		_series_board_count_opt.set_item_metadata(count - 2, count)
	_series_board_count_opt.select(prev_count if prev_count >= 0 and prev_count < _series_board_count_opt.item_count else 1)

	var prev_team := _series_team_opt.selected
	_series_team_opt.clear()
	for team in ["A", "B"]:
		_series_team_opt.add_item(_tr("lobby.team_label", "Team %s") % team)
		_series_team_opt.set_item_metadata(_series_team_opt.item_count - 1, team)
	_series_team_opt.select(prev_team if prev_team >= 0 and prev_team < _series_team_opt.item_count else 0)

	var prev_bidx := _series_board_idx_opt.selected
	var third_disabled := _series_board_idx_opt.item_count > 2 and _series_board_idx_opt.is_item_disabled(2)
	_series_board_idx_opt.clear()
	for idx in range(3):
		_series_board_idx_opt.add_item(_tr("lobby.board_label", "Board %d") % (idx + 1))
		_series_board_idx_opt.set_item_metadata(idx, idx)
	_series_board_idx_opt.set_item_disabled(2, third_disabled)
	_series_board_idx_opt.select(prev_bidx if prev_bidx >= 0 and prev_bidx < _series_board_idx_opt.item_count else 0)

func _make_dropdown() -> OptionButton:
	var opt := OptionButton.new()
	opt.clip_text = true
	opt.fit_to_longest_item = false
	opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(opt)
	return opt

func _refresh_dropdown_locales() -> void:
	if i18n == null or _packs_summary.is_empty():
		return
	var prev_pack := _pack_opt.selected
	_pack_opt.clear()
	for p in _packs_summary:
		var pd := TcgUtils.as_dict(p)
		_pack_opt.add_item(i18n.resolve_text(pd.get("name", pd.get("packId", ""))))
	if prev_pack >= 0 and prev_pack < _pack_opt.item_count:
		_pack_opt.select(prev_pack)
	var p_idx := _pack_opt.selected
	if p_idx < 0 or p_idx >= _packs_summary.size():
		return
	var pack_summary := TcgUtils.as_dict(_packs_summary[p_idx])
	var prev_fmt := _format_opt.selected
	_format_opt.clear()
	for item in TcgUtils.as_array(pack_summary.get("formats")):
		var f := TcgUtils.as_dict(item)
		_format_opt.add_item(i18n.resolve_text(f.get("name", f.get("formatId", ""))))
	if prev_fmt >= 0 and prev_fmt < _format_opt.item_count:
		_format_opt.select(prev_fmt)
	var prev_deck := _deck_opt.selected
	var prev_meta: Variant = _deck_opt.get_item_metadata(prev_deck) if prev_deck >= 0 else null
	_rebuild_deck_options(pack_summary)
	if prev_meta is Dictionary:
		for i in range(_deck_opt.item_count):
			var meta: Variant = _deck_opt.get_item_metadata(i)
			if meta is Dictionary and meta.get("kind") == prev_meta.get("kind") and meta.get("id") == prev_meta.get("id"):
				_deck_opt.select(i)
				break
	elif prev_deck >= 0 and prev_deck < _deck_opt.item_count:
		_deck_opt.select(prev_deck)

func refresh_locale() -> void:
	if i18n:
		for key in _localized_buttons:
			_localized_buttons[key].text = i18n.tr_key("lobby." + key)
		_col1_lbl.text = i18n.tr_key("lobby.col_server")
		_col2_lbl.text = i18n.tr_key("lobby.col_play")
		_col3_lbl.text = i18n.tr_key("lobby.col_series")
		_endpoint_edit.placeholder_text = i18n.tr_key("lobby.endpoint_placeholder")
		_key_edit.placeholder_text = i18n.tr_key("lobby.server_key_placeholder")
		_room_code_edit.placeholder_text = i18n.tr_key("lobby.room_code_placeholder")
		_spectate_match_edit.placeholder_text = i18n.tr_key("lobby.spectate_placeholder")
		_series_code_edit.placeholder_text = i18n.tr_key("lobby.series_code_placeholder")
		_refresh_preset_locales()
		_refresh_toggle_key_label()
		if _endpoint_preset_opt != null:
			_endpoint_preset_opt.tooltip_text = i18n.tr_key("lobby.endpoint_placeholder")
		if _pack_opt != null:
			_pack_opt.tooltip_text = i18n.tr_key("lobby.tooltip_pack")
		if _format_opt != null:
			_format_opt.tooltip_text = i18n.tr_key("lobby.tooltip_format")
		if _room_code_edit != null:
			_room_code_edit.tooltip_text = i18n.tr_key("lobby.tooltip_room_code")
		if _spectate_match_edit != null:
			_spectate_match_edit.tooltip_text = i18n.tr_key("lobby.tooltip_spectate_match")
		if _series_code_edit != null:
			_series_code_edit.tooltip_text = i18n.tr_key("lobby.tooltip_series_code")
		if _series_board_count_opt != null:
			_series_board_count_opt.tooltip_text = i18n.tr_key("lobby.tooltip_series_board_count")
		if _series_team_opt != null:
			_series_team_opt.tooltip_text = i18n.tr_key("lobby.tooltip_series_team")
		if _series_board_idx_opt != null:
			_series_board_idx_opt.tooltip_text = i18n.tr_key("lobby.tooltip_series_board_idx")
		_refresh_series_selectors()
		_update_status_label()
		_update_room_info_label()
		_update_copy_buttons()
		_update_recover_button()
		if _recover_series_btn != null:
			_recover_series_btn.tooltip_text = i18n.tr_key("lobby.recover_series_hint")
		if _retry_packs_btn != null:
			_retry_packs_btn.text = i18n.tr_key("lobby.retry_packs")
			_retry_packs_btn.tooltip_text = _retry_packs_btn.text
		if not _last_series_val.is_empty():
			_render_series_status(_last_series_val)
		elif not _series_error_args.is_empty():
			_series_info_label.text = i18n.tr_key("lobby.series_not_member") % _series_error_args
		else:
			_series_info_label.text = i18n.tr_key("lobby.series_hint")
		if _packs_summary.is_empty() and _pack_opt.disabled and _pack_opt.item_count == 1:
			_pack_opt.set_item_text(0, i18n.tr_key("lobby.no_packs"))
		_refresh_dropdown_locales()
		_apply_theme_from_cosmetics_impl(false)

func _apply_theme_from_cosmetics() -> void:
	_apply_theme_from_cosmetics_impl(true)

func _apply_theme_from_cosmetics_impl(re_render_series: bool) -> void:
	if cosmetics != null:
		TcgThemeFactory.apply_cosmetics(cosmetics)
	var scale_x := maxf(1.0, TcgThemeFactory.ui_scale)
	if _retry_packs_btn != null:
		TcgThemeFactory.style_button(_retry_packs_btn, true)
	if _recover_series_btn != null:
		TcgThemeFactory.style_button(_recover_series_btn, false)
	if _toggle_key_btn != null:
		_toggle_key_btn.custom_minimum_size = Vector2(roundi(72.0 * scale_x), 0)
		TcgThemeFactory.style_button(_toggle_key_btn, false)
	if _join_btn != null:
		_join_btn.custom_minimum_size = Vector2(roundi(84.0 * scale_x), 0)
		TcgThemeFactory.style_button(_join_btn, false)
	if _copy_room_btn != null:
		_copy_room_btn.custom_minimum_size = Vector2(roundi(100.0 * scale_x), 0)
		TcgThemeFactory.style_button(_copy_room_btn, false)
	if _spec_btn != null:
		_spec_btn.custom_minimum_size = Vector2(roundi(96.0 * scale_x), 0)
		TcgThemeFactory.style_button(_spec_btn, false)
	if _inspect_series_btn != null:
		_inspect_series_btn.custom_minimum_size = Vector2(roundi(88.0 * scale_x), 0)
		TcgThemeFactory.style_button(_inspect_series_btn, false)
	if _copy_series_btn != null:
		_copy_series_btn.custom_minimum_size = Vector2(roundi(76.0 * scale_x), 0)
		TcgThemeFactory.style_button(_copy_series_btn, false)
	for p in _card_panels:
		if is_instance_valid(p):
			p.add_theme_stylebox_override(
				"panel",
				TcgThemeFactory.make_panel_style(TcgThemeFactory.panel_bg(), TcgThemeFactory.border_subtle(), 10, 1, 14),
			)
	for opt in [_endpoint_preset_opt, _pack_opt, _format_opt, _deck_opt, _series_board_count_opt, _series_team_opt, _series_board_idx_opt]:
		if opt != null and is_instance_valid(opt):
			TcgThemeFactory.style_option(opt)
	for inp in [_endpoint_edit, _key_edit, _room_code_edit, _spectate_match_edit, _series_code_edit]:
		if inp != null and is_instance_valid(inp):
			TcgThemeFactory.style_input(inp)
	_update_status_label()
	if re_render_series and not _last_series_val.is_empty():
		_render_series_status(_last_series_val)

func _make_card_panel(title: String) -> PanelContainer:
	var p := PanelContainer.new()
	p.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	p.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_card_panels.append(p)
	p.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 10, 1, 12),
	)
	var scroll := ScrollContainer.new()
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.follow_focus = true
	var v := VBoxContainer.new()
	v.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	v.add_theme_constant_override("separation", 10)
	var lbl := Label.new()
	lbl.text = title
	lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	lbl.add_theme_font_size_override("font_size", 12)
	lbl.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	v.add_child(lbl)
	p.set_meta("title_label", lbl)
	p.set_meta("body", v)
	scroll.add_child(v)
	p.add_child(scroll)
	return p

func bind_services(p_session: TcgSession, p_i18n: TcgI18n, p_assets: PackAssetLoader, p_cosmetics: CosmeticsManager = null) -> void:
	if session != null:
		if session.authenticated.is_connected(_on_session_authenticated):
			session.authenticated.disconnect(_on_session_authenticated)
		if session.session_refreshed.is_connected(_on_session_refreshed):
			session.session_refreshed.disconnect(_on_session_refreshed)
		if session.socket_connected.is_connected(_on_socket_connected):
			session.socket_connected.disconnect(_on_socket_connected)
		if session.socket_disconnected.is_connected(_on_socket_disconnected):
			session.socket_disconnected.disconnect(_on_socket_disconnected)
		if session.auth_failed.is_connected(_on_auth_failed):
			session.auth_failed.disconnect(_on_auth_failed)
		if session.rpc_error.is_connected(_on_session_rpc_error):
			session.rpc_error.disconnect(_on_session_rpc_error)
		if session.ws_error.is_connected(_on_session_ws_error):
			session.ws_error.disconnect(_on_session_ws_error)
	session = p_session
	i18n = p_i18n
	assets = p_assets
	if p_cosmetics != null:
		set_cosmetics(p_cosmetics)
	refresh_locale()
	if session != null:
		session.authenticated.connect(_on_session_authenticated)
		session.session_refreshed.connect(_on_session_refreshed)
		session.socket_connected.connect(_on_socket_connected)
		session.socket_disconnected.connect(_on_socket_disconnected)
		session.auth_failed.connect(_on_auth_failed)
		session.rpc_error.connect(_on_session_rpc_error)
		session.ws_error.connect(_on_session_ws_error)

func set_cosmetics(p_cosmetics: CosmeticsManager) -> void:
	if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
		cosmetics.cosmetics_changed.disconnect(_apply_theme_from_cosmetics)
	cosmetics = p_cosmetics
	if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
		cosmetics.cosmetics_changed.connect(_apply_theme_from_cosmetics)
	_sync_connection_from_cosmetics()
	_apply_theme_from_cosmetics()

func _sync_connection_from_cosmetics() -> void:
	if cosmetics == null or _endpoint_preset_opt == null:
		return
	var env_url := TcgSession._normalize_http_endpoint(OS.get_environment("NAKAMA_HTTP_URL"))
	if env_url != "":
		_endpoint_edit.text = env_url
		_select_preset_id("custom")
		return
	_select_preset_id(cosmetics.connection_preset)
	if cosmetics.connection_preset == "localhost":
		_endpoint_edit.text = "http://127.0.0.1:7350"
	elif cosmetics.remote_url != "":
		_endpoint_edit.text = cosmetics.remote_url

func _select_preset_id(preset_id: String) -> void:
	_syncing_preset = true
	for i in range(_endpoint_preset_opt.item_count):
		if str(_endpoint_preset_opt.get_item_metadata(i)) == preset_id:
			_endpoint_preset_opt.select(i)
			break
	_syncing_preset = false

func _on_preset_selected(idx: int) -> void:
	if _syncing_preset or idx < 0 or idx >= _endpoint_preset_opt.item_count:
		return
	var pid := str(_endpoint_preset_opt.get_item_metadata(idx))
	if pid == "localhost":
		_endpoint_edit.text = "http://127.0.0.1:7350"
	elif pid == "remote" and cosmetics != null and cosmetics.remote_url != "":
		_endpoint_edit.text = cosmetics.remote_url
	elif pid == "custom" and _endpoint_edit.text.strip_edges() == "http://127.0.0.1:7350" and cosmetics != null and cosmetics.remote_url != "":
		_endpoint_edit.text = cosmetics.remote_url

func _refresh_preset_locales() -> void:
	if _endpoint_preset_opt == null:
		return
	for i in range(_endpoint_preset_opt.item_count):
		var pid := str(_endpoint_preset_opt.get_item_metadata(i))
		_endpoint_preset_opt.set_item_text(i, _tr("lobby.preset_" + pid, "Preset: " + pid.capitalize()))

func _on_endpoint_focus_exited() -> void:
	if cosmetics == null or _endpoint_preset_opt == null:
		return
	var norm_url := TcgSession._normalize_http_endpoint(_endpoint_edit.text)
	if norm_url == "":
		return
	var sel_idx := _endpoint_preset_opt.selected
	var preset := str(_endpoint_preset_opt.get_item_metadata(sel_idx)) if sel_idx >= 0 else "custom"
	if preset == "remote" or preset == "custom":
		_endpoint_edit.text = norm_url
		cosmetics.set_connection(preset, norm_url)

func _refresh_toggle_key_label() -> void:
	if _toggle_key_btn == null:
		return
	_toggle_key_btn.text = _tr("lobby.hide_key", "Hide") if _toggle_key_btn.button_pressed else _tr("lobby.show_key", "Show")
	_toggle_key_btn.tooltip_text = _toggle_key_btn.text

static func _summarize_auth_error(reason: String) -> String:
	var out := ""
	var in_tag := false
	for i in reason.length():
		var ch := reason[i]
		if ch == "<":
			in_tag = true
			continue
		if ch == ">":
			in_tag = false
			out += " "
			continue
		if not in_tag:
			out += " " if ch in ["\r", "\n", "\t"] else ch
	var parts := out.split(" ", false)
	var clean := " ".join(parts).strip_edges()
	if clean == "":
		clean = reason.strip_edges()
	if clean.length() > 140:
		clean = clean.substr(0, 137) + "..."
	return clean

func _on_session_authenticated(_uid: String, uname: String) -> void:
	_connect_btn.disabled = false
	_status_state = "authenticated"
	_status_arg = uname
	_update_status_label()
	refresh_packs()

func _on_session_refreshed(_uid: String, uname: String) -> void:
	_status_state = "refreshed"
	_status_arg = uname
	_update_status_label()

func _update_recover_button() -> void:
	if _recover_series_btn == null:
		return
	var code := _series_code_edit.text.strip_edges().to_upper() if _series_code_edit != null else ""
	var is_done := (
		not _last_series_val.is_empty()
		and TcgUtils.as_string(_last_series_val.get("seriesCode")).to_upper() == code
		and TcgUtils.as_string(_last_series_val.get("status")) == "completed"
	)
	_recover_series_btn.disabled = _recover_in_flight or code == "" or is_done

func _on_socket_connected() -> void:
	_status_state = "connected"
	_status_arg = session.username if session != null else ""
	_update_status_label()
	if _packs_summary.is_empty() and session != null and session.has_active_session():
		refresh_packs()
	if _waiting_room_code != "" and session != null and session.has_active_session():
		if is_inside_tree():
			_room_poll_timer.start()
		_poll_room()
	if session != null and session.has_active_session() and (not _last_series_val.is_empty() or _active_series_code != ""):
		if _series_code_edit != null and _series_code_edit.text.strip_edges() == "" and _active_series_code != "":
			_series_code_edit.text = _active_series_code
		_on_inspect_series()

func _on_session_ws_error(code: int, message: String) -> void:
	if code == ERR_CANT_CONNECT and message == "Reconnect attempts exhausted":
		_room_req_in_flight = false
		_recover_in_flight = false
		_pack_req_token += 1
		_series_req_token += 1
		_update_recover_button()
		_status_state = "exhausted"
		_status_arg = "dropped"
		_update_status_label()

func _on_socket_disconnected() -> void:
	var reconnecting := session != null and session._can_reconnect()
	if not reconnecting:
		_room_req_in_flight = false
		_recover_in_flight = false
		_pack_req_token += 1
		_series_req_token += 1
		_update_recover_button()
	if reconnecting:
		_room_poll_timer.stop()
	_status_state = "reconnecting" if reconnecting else "disconnected"
	_status_arg = "" if reconnecting else "dropped"
	_update_status_label()

func _on_auth_failed(reason: String) -> void:
	_connect_btn.disabled = false
	_status_state = "auth_error"
	_status_arg = reason
	_update_status_label()

func _on_session_rpc_error(rpc_id: String, msg: String) -> void:
	if rpc_id in ["tcg_room_create", "tcg_room_join", "tcg_room_status", "tcg_room_leave", "tcg_room_rematch"]:
		_room_req_in_flight = false
		_room_info_state = "rpc_error"
		_room_info_args = [rpc_id, msg]
		_update_room_info_label()
	elif rpc_id in ["tcg_series_status", "tcg_series_create", "tcg_series_join", "tcg_series_recover"]:
		if rpc_id == "tcg_series_recover":
			_recover_in_flight = false
			_update_recover_button()
		var typed_code := _series_code_edit.text.strip_edges().to_upper() if _series_code_edit != null else ""
		if typed_code != "":
			_active_series_code = typed_code
		_last_series_val = {}
		_series_error_args = [rpc_id, msg]
		_series_info_label.text = _tr("lobby.series_not_member", "[%s] %s — Join Team Series first if you are not yet a member.") % _series_error_args
	elif rpc_id in ["tcg_list_packs", "tcg_get_pack", "tcg_deck_list"]:
		_status_state = "pack_error"
		_status_arg = msg
		_update_status_label()

func _on_connect() -> void:
	_room_req_in_flight = false
	_recover_in_flight = false
	_pack_req_token += 1
	_deck_req_token += 1
	_series_req_token += 1
	_update_recover_button()
	var norm_url := TcgSession._normalize_http_endpoint(_endpoint_edit.text)
	if norm_url == "":
		_connect_btn.disabled = false
		_status_state = "auth_error"
		_status_arg = _tr("lobby.err_invalid_url", "Invalid URL (use http:// or https://)")
		_update_status_label()
		return
	_endpoint_edit.text = norm_url
	if cosmetics != null:
		var sel_idx := _endpoint_preset_opt.selected
		var preset := str(_endpoint_preset_opt.get_item_metadata(sel_idx)) if sel_idx >= 0 else "custom"
		if preset == "localhost" and norm_url != "http://127.0.0.1:7350":
			preset = "custom"
			_select_preset_id(preset)
		cosmetics.set_connection(preset, "" if preset == "localhost" else norm_url)
	_status_state = "connecting"
	_status_arg = ""
	_update_status_label()
	if session != null:
		_connect_btn.disabled = true
		session.authenticate_device(norm_url, _key_edit.text)

func refresh_packs() -> void:
	if session == null:
		return
	_pack_req_token += 1
	_deck_req_token += 1
	var token := _pack_req_token
	session.call_rpc("tcg_list_packs", {}, func(val: Variant) -> void:
		if token != _pack_req_token or not (val is Dictionary):
			return
		_packs_summary = TcgUtils.as_array(val.get("packs")).filter(func(p): return p is Dictionary)
		_pack_opt.clear()
		_format_opt.clear()
		_deck_opt.clear()
		_selected_pack_id = ""
		_selected_format_id = ""
		_saved_decks = []
		if _packs_summary.is_empty():
			_pack_opt.add_item(_tr("lobby.no_packs", "No packs mounted on server"))
			_pack_opt.disabled = true
			_format_opt.disabled = true
			_deck_opt.disabled = true
			_status_state = "no_packs"
			_status_arg = ""
			_update_status_label()
			return
		_pack_opt.disabled = false
		_format_opt.disabled = false
		if _status_state in ["pack_error", "no_packs"]:
			_status_state = "connected"
			_status_arg = session.username if session != null else ""
			_update_status_label()
		for p in _packs_summary:
			_pack_opt.add_item(i18n.resolve_text(p.get("name", p.get("packId", ""))))
		_on_pack_changed(0)
	)

func _on_pack_changed(idx: int) -> void:
	if idx < 0 or idx >= _packs_summary.size():
		return
	var p: Dictionary = _packs_summary[idx]
	_pack_req_token += 1
	_deck_req_token += 1
	var pack_token := _pack_req_token
	var deck_token := _deck_req_token
	var captured_pack_id := TcgUtils.as_nonempty_string(p.get("packId"))
	_selected_pack_id = captured_pack_id
	_selected_format_id = ""
	_saved_decks = []
	_deck_opt.clear()
	_format_opt.clear()
	var formats := TcgUtils.as_array(p.get("formats"))
	for item in formats:
		var f := TcgUtils.as_dict(item)
		_format_opt.add_item(i18n.resolve_text(f.get("name", f.get("formatId", ""))))
	if formats.size() > 0:
		_selected_format_id = TcgUtils.as_nonempty_string(TcgUtils.as_dict(formats[0]).get("formatId"))
	_rebuild_deck_options(p)

	if session == null:
		return
	# Fetch client-safe presentation pack JSON + user's saved decks
	session.call_rpc("tcg_get_pack", {"packId": _selected_pack_id}, func(pack_val: Variant) -> void:
		if pack_token == _pack_req_token and pack_val is Dictionary and assets.register_client_pack(pack_val):
			pack_selected.emit(captured_pack_id)
	)
	session.call_rpc("tcg_deck_list", {"packId": _selected_pack_id}, func(dval: Variant) -> void:
		if deck_token != _deck_req_token:
			return
		_saved_decks = TcgUtils.as_array(TcgUtils.as_dict(dval).get("decks"))
		_rebuild_deck_options(p)
	)

func _on_format_changed(idx: int) -> void:
	var p_idx := _pack_opt.selected
	if p_idx < 0 or p_idx >= _packs_summary.size():
		return
	var formats := TcgUtils.as_array(_packs_summary[p_idx].get("formats"))
	if idx >= 0 and idx < formats.size():
		_selected_format_id = TcgUtils.as_nonempty_string(TcgUtils.as_dict(formats[idx]).get("formatId"))
		_rebuild_deck_options(_packs_summary[p_idx])

func _rebuild_deck_options(pack_summary: Dictionary) -> void:
	_deck_opt.clear()
	for preset in TcgUtils.as_array(pack_summary.get("presets")):
		if not preset is Dictionary:
			continue
		var ids := TcgUtils.as_array(preset.get("formatIds"))
		if not ids.is_empty() and not ids.has(_selected_format_id):
			continue
		_deck_opt.add_item(_tr("lobby.preset_prefix", "[Preset] %s") % i18n.resolve_text(preset.get("name", preset.get("id", ""))))
		_deck_opt.set_item_metadata(_deck_opt.item_count - 1, {"kind": "preset", "id": TcgUtils.as_string(preset.get("id", ""))})
	for d in _saved_decks:
		if not d is Dictionary:
			continue
		var format_id := TcgUtils.as_nonempty_string(d.get("formatId"))
		if TcgUtils.as_bool(d.get("legal")) and format_id in ["", _selected_format_id]:
			_deck_opt.add_item(_tr("lobby.my_deck_prefix", "[My Deck] %s") % TcgUtils.as_string(d.get("name", "")))
			_deck_opt.set_item_metadata(_deck_opt.item_count - 1, {"kind": "deck", "id": TcgUtils.as_string(d.get("deckId", ""))})
	_deck_opt.disabled = _deck_opt.item_count == 0

func _selected_deck_payload() -> Dictionary:
	var idx := _deck_opt.selected
	if idx < 0:
		return {}
	var meta: Variant = _deck_opt.get_item_metadata(idx)
	if meta is Dictionary:
		if TcgUtils.as_string(meta.get("kind", "")) == "deck":
			return {"deckId": TcgUtils.as_string(meta["id"])}
		return {"presetId": TcgUtils.as_string(meta["id"])}
	return {}

func _create_room(mode: String) -> void:
	if _selected_pack_id == "" or session == null:
		_room_info_state = "connect_pack_first"
		_room_info_args = []
		_update_room_info_label()
		return
	var req := {"packId": _selected_pack_id, "formatId": _selected_format_id, "roomMode": mode}
	req.merge(_selected_deck_payload())
	_request_room("tcg_room_create", req, mode, "")

func _on_join_room() -> void:
	var code := _room_code_edit.text.strip_edges().to_upper()
	if code != "":
		var req := {"roomCode": code}
		req.merge(_selected_deck_payload())
		_request_room("tcg_room_join", req, "multiplayer", code)

func _request_room(rpc: String, req: Dictionary, mode: String, code: String) -> void:
	if _room_req_in_flight:
		return
	cancel_room_polling()
	_room_req_in_flight = true
	var token := _room_poll_token
	session.call_rpc(rpc, req, func(val: Variant) -> void:
		if token == _room_poll_token:
			_room_req_in_flight = false
			_handle_room_response(val, mode, code)
	)

func cancel_room_polling() -> void:
	_room_poll_timer.stop()
	_room_req_in_flight = false
	if _waiting_room_code != "":
		_room_info_state = ""
		_room_info_args = []
		_update_room_info_label()
	_room_poll_token += 1
	_waiting_room_code = ""
	_waiting_room_mode = ""
	_leave_room_btn.hide()

func _poll_room() -> void:
	if _waiting_room_code == "" or not session:
		return
	var token := _room_poll_token
	session.call_rpc("tcg_room_status", {"roomCode": _waiting_room_code}, func(val: Variant) -> void:
		if token == _room_poll_token:
			_handle_room_response(val, _waiting_room_mode, _waiting_room_code)
	)

func _handle_room_response(val: Variant, fallback_mode: String, fallback_code: String) -> void:
	if not val is Dictionary:
		return
	var mid := TcgUtils.as_nonempty_string(val.get("matchId"))
	var code := TcgUtils.as_string(val.get("roomCode"), fallback_code)
	var mode := TcgUtils.as_string(val.get("roomMode"), fallback_mode)
	if mid != "":
		cancel_room_polling()
		_room_info_state = "matched"
		_room_info_args = [code, mid]
		_update_room_info_label()
		series_banner_updated.emit("")
		enter_match.emit(mid, false, mode == "hotseat", code)
	elif code != "":
		_room_poll_token += 1
		_waiting_room_code = code
		_waiting_room_mode = mode
		var seats := TcgUtils.as_array(val.get("seats"))
		var ready_count := 0
		for seat in seats:
			if TcgUtils.as_bool(TcgUtils.as_dict(seat).get("ready")):
				ready_count += 1
		_room_info_state = "waiting"
		_room_info_args = [code, ready_count, seats.size()]
		_update_room_info_label()
		_leave_room_btn.show()
		if is_inside_tree():
			_room_poll_timer.start()

func _resolve_series_format_id(board_count: int) -> String:
	var idx := _pack_opt.selected
	var pack := TcgUtils.as_dict(_packs_summary[idx]) if idx >= 0 and idx < _packs_summary.size() else {}
	if pack.get("packId") != _selected_pack_id:
		pack = {}
		for candidate in _packs_summary:
			if TcgUtils.as_dict(candidate).get("packId") == _selected_pack_id:
				pack = candidate
				break

	var formats := TcgUtils.as_array(pack.get("formats"))
	var first := ""
	var matching := ""
	for value in formats:
		var f := TcgUtils.as_dict(value)
		if TcgUtils.as_string(f.get("roomKind")) != "team_series":
			continue
		var format_id := TcgUtils.as_string(f.get("formatId"))
		if format_id == _selected_format_id:
			return _selected_format_id
		if first == "":
			first = format_id
		if matching == "" and TcgUtils.as_int(f.get("parallelBoards")) == board_count:
			matching = format_id
	if matching != "":
		return matching
	return first if first != "" else _selected_format_id

func _on_create_series() -> void:
	if _selected_pack_id == "":
		return
	_series_req_token += 1
	var token := _series_req_token
	var board_count := TcgUtils.as_int(_series_board_count_opt.get_selected_metadata(), 3)
	var req := {"packId": _selected_pack_id, "formatId": _resolve_series_format_id(board_count),
		"boardCount": board_count}
	req.merge(_selected_deck_payload())
	session.call_rpc("tcg_series_create", req, func(val: Variant) -> void:
		if token == _series_req_token:
			_on_series_response(val)
	)

func _on_join_series() -> void:
	var code := _series_code_edit.text.strip_edges().to_upper()
	if code != "":
		_active_series_code = code
		_series_req_token += 1
		var token := _series_req_token
		var req := {"seriesCode": code, "team": _series_team_opt.get_selected_metadata(),
			"boardIndex": _series_board_idx_opt.get_selected_metadata()}
		req.merge(_selected_deck_payload())
		session.call_rpc("tcg_series_join", req, func(val: Variant) -> void:
			if token == _series_req_token:
				_on_series_response(val)
		)

func _on_inspect_series() -> void:
	var code := _series_code_edit.text.strip_edges().to_upper()
	if code != "":
		_active_series_code = code
		_series_req_token += 1
		var token := _series_req_token
		session.call_rpc("tcg_series_status", {"seriesCode": code}, func(val: Variant) -> void:
			if token == _series_req_token:
				_on_series_response(val)
		)

func _on_recover_series() -> void:
	var code := _series_code_edit.text.strip_edges().to_upper()
	if code == "" or _recover_in_flight or session == null:
		return
	_active_series_code = code
	_recover_in_flight = true
	_update_recover_button()
	_series_req_token += 1
	var token := _series_req_token
	session.call_rpc("tcg_series_recover", {"seriesCode": code}, func(val: Variant) -> void:
		if token == _series_req_token:
			_recover_in_flight = false
			_on_series_response(val)
			_update_recover_button()
	)

func _on_series_response(val: Variant) -> void:
	if val is Dictionary:
		_render_series_status(val)

func _render_series_status(val: Dictionary) -> void:
	var vp := get_viewport()
	var focus_owner := vp.gui_get_focus_owner() if vp != null else null
	var focus_in_boards := focus_owner != null and is_instance_valid(focus_owner) and _series_boards_box.is_ancestor_of(focus_owner)
	var focus_was_recover := focus_owner == _recover_series_btn
	_last_series_val = val
	_series_error_args = []
	var code := TcgUtils.as_nonempty_string(val.get("seriesCode"))
	if code != "":
		_active_series_code = code
	_series_code_edit.text = code
	_update_copy_buttons()
	_update_recover_button()
	var count := TcgUtils.as_int(val.get("boardCount"), 3)
	_series_board_idx_opt.set_item_disabled(2, count == 2)
	if count == 2 and _series_board_idx_opt.selected == 2:
		_series_board_idx_opt.select(0)
	var banner := _tr("lobby.series_banner", "Series %s (%s) · A %d - %d B") % [code, TcgUtils.as_string(val.get("status")),
		TcgUtils.as_int(val.get("scoreA")), TcgUtils.as_int(val.get("scoreB"))]
	_series_info_label.text = banner
	for child in _series_boards_box.get_children():
		_series_boards_box.remove_child(child)
		child.queue_free()
	var taken_lbl := _tr("lobby.slot_taken", "taken")
	var open_lbl := _tr("lobby.slot_open", "open")
	var first_board_btn: Button = null
	for board in TcgUtils.as_array(val.get("boards")):
		if not board is Dictionary:
			continue
		var a := TcgUtils.as_nonempty_string(board.get("teamAUserId"))
		var b := TcgUtils.as_nonempty_string(board.get("teamBUserId"))
		var number := TcgUtils.as_int(board.get("boardIndex")) + 1
		var row := HBoxContainer.new()
		row.add_theme_constant_override("separation", 6)
		_series_boards_box.add_child(row)
		var label := Label.new()
		label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		label.text = _tr("lobby.series_board_row", "Board %d · A: %s · B: %s · Winner: %s") % [number,
			taken_lbl if a else open_lbl, taken_lbl if b else open_lbl, TcgUtils.as_string(board.get("winnerTeam"), "-")]
		row.add_child(label)
		var reason := TcgUtils.as_nonempty_string(board.get("finishedReason"))
		if reason != "":
			row.add_child(_build_series_reason_pill(reason))
		var mid := TcgUtils.as_nonempty_string(board.get("matchId"))
		if mid != "":
			var spectate := session == null or session.user_id == "" or session.user_id not in [a, b]
			var btn := Button.new()
			btn.text = _tr("lobby.spectate_short", "Spectate") if spectate else _tr("lobby.join_short", "Join")
			btn.custom_minimum_size = Vector2(roundi(76.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
			btn.clip_text = true
			btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
			TcgThemeFactory.style_button(btn, false)
			btn.pressed.connect(func() -> void:
				enter_match.emit(mid, spectate, false, "")
				series_banner_updated.emit(_tr("lobby.series_banner_board", "%s · Board %d") % [banner, number])
			)
			row.add_child(btn)
			if first_board_btn == null:
				first_board_btn = btn
	if focus_in_boards or (focus_was_recover and _recover_series_btn.disabled):
		if first_board_btn != null and first_board_btn.is_inside_tree():
			first_board_btn.grab_focus.call_deferred()
		elif _inspect_series_btn != null and _inspect_series_btn.is_visible_in_tree():
			_inspect_series_btn.grab_focus.call_deferred()

func _build_series_reason_pill(reason: String) -> Control:
	var glyph := "• "
	var accent: Color = TcgThemeFactory.border_subtle()
	var text_val: String = reason
	if reason == "waiting_timeout_forfeit":
		glyph = "⏱ "
		accent = TcgThemeFactory.GLOW_LINK
		text_val = _tr("lobby.series_reason_waiting_forfeit", "Waiting Forfeit (%s)") % reason
	elif reason.begins_with("clock_timeout"):
		glyph = "⏱ "
		accent = TcgThemeFactory.GLOW_LINK
		text_val = _tr("lobby.series_reason_clock_timeout", "Clock Timeout (%s)") % reason
	elif reason == "watchdog_max_lifetime":
		glyph = "⚠ "
		accent = TcgThemeFactory.GLOW_ATTACK
		text_val = _tr("lobby.series_reason_watchdog", "Match Lifetime Limit (%s)") % reason
	elif reason == "abandoned":
		glyph = "⚠ "
		accent = TcgThemeFactory.GLOW_ATTACK
		text_val = _tr("lobby.series_reason_abandoned", "Abandoned (%s)") % reason
	elif reason == "ko":
		glyph = "🏆 "
		accent = TcgThemeFactory.GLOW_LEGAL
		text_val = _tr("lobby.series_reason_ko", "Knockout (%s)") % reason
	var pill := PanelContainer.new()
	pill.mouse_filter = Control.MOUSE_FILTER_IGNORE
	pill.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	var pill_bg := TcgThemeFactory.panel_bg() if TcgThemeFactory.high_contrast else accent.darkened(0.72)
	var pill_border := Color("#fde047") if (TcgThemeFactory.high_contrast and accent == TcgThemeFactory.GLOW_LINK) else accent
	pill.add_theme_stylebox_override("panel", TcgThemeFactory.make_panel_style(pill_bg, pill_border, 6, 1, 4))
	var lbl := Label.new()
	lbl.text = glyph + text_val
	lbl.tooltip_text = lbl.text
	lbl.clip_text = false
	lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
	lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY if TcgThemeFactory.high_contrast else accent.lightened(0.35))
	pill.add_child(lbl)
	return pill
