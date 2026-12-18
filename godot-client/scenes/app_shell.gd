class_name AppShell
extends Control

## Top-level desktop application shell for Multi-TCG Tabletop.
## Provides instant switching between Lobby, Tabletop, Deck Lab, Replays, and Cosmetics,
## plus live EN -> JA -> ZH localization toggling and shared Nakama session state.

var settings_path_override := ""
var profile_path_override := ""
var _error_bar := PanelContainer.new()
var _error_label := Label.new()
var session: TcgSession
var i18n: TcgI18n
var assets: PackAssetLoader
var cosmetics: CosmeticsManager

var lobby_scene: LobbyScene
var tabletop_scene: TabletopScene
var deck_lab_scene: DeckLabScene
var replay_scene: ReplayPlayerScene
var cosmetics_scene: CosmeticsScene

var _title_lbl: Label
var _dismiss_error_btn: Button
var _nav_buttons: Dictionary = {}
var _lang_buttons: Dictionary = {}
var _conn_badge: Label
var _conn_state: String = "offline"
var _conn_user: String = ""
var _pages: Dictionary = {}

func _ready() -> void:
	set_anchors_preset(Control.PRESET_FULL_RECT)
	i18n = TcgI18n.new()
	cosmetics = CosmeticsManager.new()
	if settings_path_override != "":
		cosmetics.settings_path = settings_path_override
	cosmetics.load_settings()
	i18n.set_locale(cosmetics.locale)

	assets = PackAssetLoader.new()
	assets.asset_root = cosmetics.custom_asset_root

	session = TcgSession.new()
	if profile_path_override != "":
		session.profile_path = profile_path_override
	add_child(session)

	_build_shell()
	_wire_signals()
	_switch_page("lobby")
	_refresh_locale()

func _build_shell() -> void:
	var bg := ColorRect.new()
	bg.color = TcgThemeFactory.BG_OBSIDIAN
	bg.set_anchors_preset(Control.PRESET_FULL_RECT)
	add_child(bg)

	var vbox := VBoxContainer.new()
	vbox.set_anchors_preset(Control.PRESET_FULL_RECT)
	vbox.add_theme_constant_override("separation", 6)
	add_child(vbox)

	# Top Navigation Bar
	var top_bar := PanelContainer.new()
	top_bar.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 0, 1, 8),
	)
	var hb := HBoxContainer.new()
	hb.add_theme_constant_override("separation", 6)
	top_bar.add_child(hb)

	_title_lbl = Label.new()
	_title_lbl.text = "MULTI-TCG TABLETOP"
	_title_lbl.add_theme_font_size_override("font_size", 14)
	_title_lbl.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	hb.add_child(_title_lbl)

	for page_id in ["lobby", "tabletop", "deck_lab", "replays", "cosmetics"]:
		var btn := Button.new()
		btn.text = page_id.capitalize()
		TcgThemeFactory.style_button(btn, false)
		var cap_id: String = page_id
		btn.pressed.connect(func() -> void: _switch_page(cap_id))
		hb.add_child(btn)
		_nav_buttons[page_id] = btn

	var sp := Control.new()
	sp.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	hb.add_child(sp)

	_conn_badge = Label.new()
	_conn_badge.text = "○ Offline"
	_conn_badge.custom_minimum_size = Vector2(96, 0)
	_conn_badge.clip_text = true
	_conn_badge.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_conn_badge.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_conn_badge.add_theme_font_size_override("font_size", 11)
	_conn_badge.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	hb.add_child(_conn_badge)

	# Language Switcher (EN -> JA -> ZH priority)
	for loc in ["en", "ja", "zh"]:
		var lbtn := Button.new()
		lbtn.text = loc.to_upper()
		TcgThemeFactory.style_button(lbtn, loc == i18n.current_locale)
		var cap_loc: String = loc
		lbtn.pressed.connect(func() -> void: set_language(cap_loc))
		hb.add_child(lbtn)
		_lang_buttons[loc] = lbtn

	vbox.add_child(top_bar)
	_error_bar.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color(0.28, 0.08, 0.12, 0.96), TcgThemeFactory.GLOW_ATTACK, 6, 1, 8),
	)
	var errors := HBoxContainer.new()
	errors.add_theme_constant_override("separation", 8)
	_error_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_error_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_error_label.add_theme_color_override("font_color", Color("#fee2e2"))
	errors.add_child(_error_label)
	_dismiss_error_btn = Button.new()
	_dismiss_error_btn.text = "×"
	TcgThemeFactory.style_button(_dismiss_error_btn, false)
	_dismiss_error_btn.pressed.connect(_error_bar.hide)
	errors.add_child(_dismiss_error_btn)
	_error_bar.add_child(errors)
	_error_bar.hide()
	vbox.add_child(_error_bar)

	# Main Page Stack
	var stack := MarginContainer.new()
	stack.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	stack.size_flags_vertical = Control.SIZE_EXPAND_FILL
	stack.add_theme_constant_override("margin_left", 8)
	stack.add_theme_constant_override("margin_right", 8)
	stack.add_theme_constant_override("margin_bottom", 8)
	vbox.add_child(stack)

	lobby_scene = LobbyScene.new()
	tabletop_scene = TabletopScene.new()
	deck_lab_scene = DeckLabScene.new()
	replay_scene = ReplayPlayerScene.new()
	cosmetics_scene = CosmeticsScene.new()

	_pages = {
		"lobby": lobby_scene,
		"tabletop": tabletop_scene,
		"deck_lab": deck_lab_scene,
		"replays": replay_scene,
		"cosmetics": cosmetics_scene,
	}
	for pid in _pages:
		var node: Control = _pages[pid]
		node.visible = false
		stack.add_child(node)

	lobby_scene.bind_services(session, i18n, assets)
	tabletop_scene.bind_services(session, i18n, assets, cosmetics)
	deck_lab_scene.bind_services(session, i18n, assets, cosmetics)
	replay_scene.bind_services(session, i18n, assets, cosmetics)
	cosmetics_scene.bind_services(cosmetics, assets, i18n)

func _show_error(message: String) -> void:
	_error_label.text = message
	_error_bar.show()

func _badge(message: String, color: Color, glyph: String = "●") -> void:
	_conn_badge.text = "%s %s" % [glyph, message]
	_conn_badge.tooltip_text = _conn_badge.text
	_conn_badge.add_theme_color_override("font_color", color)

func _update_conn_badge() -> void:
	match _conn_state:
		"authenticated":
			_badge(_conn_user if _conn_user != "" else i18n.tr_key("lobby.connected"), TcgThemeFactory.GLOW_LEGAL, "●")
		"refreshed":
			var who := _conn_user if _conn_user != "" else i18n.tr_key("status.session")
			_badge("%s (%s)" % [who, i18n.tr_key("status.refreshed")], TcgThemeFactory.GLOW_LEGAL, "●")
		"connected":
			_badge(_conn_user if _conn_user != "" else i18n.tr_key("lobby.connected"), TcgThemeFactory.GLOW_LEGAL, "●")
		"reconnecting":
			_badge(i18n.tr_key("status.reconnecting"), Color("#fbbf24"), "◐")
		"disconnected":
			_badge(i18n.tr_key("status.disconnected"), TcgThemeFactory.GLOW_ATTACK, "○")
		"auth_failed":
			_badge(i18n.tr_key("status.auth_failed"), TcgThemeFactory.GLOW_ATTACK, "▲")
		_:
			_badge(i18n.tr_key("status.offline"), TcgThemeFactory.TEXT_MUTED, "○")

func _wire_signals() -> void:
	session.rpc_error.connect(func(id: String, msg: String): _show_error("[%s] %s" % [id, msg]))
	session.ws_error.connect(func(code: int, msg: String): _show_error("[%d] %s" % [code, msg]))
	session.authenticated.connect(func(_uid: String, uname: String):
		_conn_state = "authenticated"
		_conn_user = uname
		_update_conn_badge()
	)
	session.session_refreshed.connect(func(_uid: String, uname: String):
		_conn_state = "refreshed"
		_conn_user = uname
		_update_conn_badge()
	)
	session.socket_connected.connect(func():
		_conn_state = "connected"
		_conn_user = session.username
		_error_bar.hide()
		_update_conn_badge()
	)
	session.socket_disconnected.connect(func():
		_conn_state = "reconnecting" if session.auto_reconnect else "disconnected"
		_update_conn_badge()
	)
	session.auth_failed.connect(func(_reason: String):
		_conn_state = "auth_failed"
		_update_conn_badge()
	)
	lobby_scene.series_banner_updated.connect(tabletop_scene.set_series_banner)
	lobby_scene.pack_selected.connect(func(pack_id: String) -> void:
		deck_lab_scene.load_pack(pack_id)
	)
	lobby_scene.enter_match.connect(func(match_id: String, spectate: bool, hotseat: bool, room_code: String) -> void:
		lobby_scene.cancel_room_polling()
		session.active_room_code = room_code
		session.join_match(match_id, spectate, hotseat)
		_switch_page("tabletop")
	)
	deck_lab_scene.launch_deck_match.connect(func(pack_id: String, format_id: String, deck_id: String, mode: String, deck_data: Dictionary) -> void:
		var req := {"packId": pack_id, "formatId": format_id, "roomMode": mode}
		if not deck_data.is_empty():
			req["deck"] = deck_data
		elif deck_id != "":
			req["deckId"] = deck_id
		session.call_rpc("tcg_room_create", req, func(val: Variant) -> void:
			var mid := TcgUtils.as_nonempty_string(TcgUtils.as_dict(val).get("matchId"))
			if mid != "":
				session.active_room_code = TcgUtils.as_nonempty_string(val.get("roomCode"))
				session.join_match(mid, false, mode == "hotseat")
				_switch_page("tabletop")
		)
	)
	cosmetics_scene.cosmetics_updated.connect(func() -> void:
		tabletop_scene.refresh_locale()
		replay_scene.refresh_locale()
	)

func _switch_page(page_id: String) -> void:
	_error_bar.hide()
	if page_id != "replays":
		replay_scene.pause_playback()
		replay_scene._inspector.close_art_dialog()
	if page_id != "tabletop":
		tabletop_scene._inspector.close_art_dialog()
	if page_id != "deck_lab":
		deck_lab_scene._inspector.close_art_dialog()
	if page_id != "lobby":
		lobby_scene.cancel_room_polling()
	for pid in _pages:
		var active: bool = pid == page_id
		(_pages[pid] as Control).visible = active
		TcgThemeFactory.style_button(_nav_buttons[pid], active)
	if page_id == "replays":
		replay_scene.refresh_replays()

func set_language(locale: String) -> void:
	i18n.set_locale(locale)
	cosmetics.locale = locale
	cosmetics.save_settings()
	for loc in _lang_buttons:
		TcgThemeFactory.style_button(_lang_buttons[loc], loc == locale)
	_refresh_locale()

func _refresh_locale() -> void:
	_title_lbl.text = i18n.tr_key("app.title")
	(_nav_buttons["lobby"] as Button).text = i18n.tr_key("nav.lobby")
	(_nav_buttons["tabletop"] as Button).text = i18n.tr_key("nav.tabletop")
	(_nav_buttons["deck_lab"] as Button).text = i18n.tr_key("nav.deck_lab")
	(_nav_buttons["replays"] as Button).text = i18n.tr_key("nav.replays")
	(_nav_buttons["cosmetics"] as Button).text = i18n.tr_key("nav.cosmetics")
	if _dismiss_error_btn != null:
		_dismiss_error_btn.tooltip_text = i18n.tr_key("app.dismiss_error")
	_update_conn_badge()
	tabletop_scene.refresh_locale()
	deck_lab_scene.refresh_locale()
	replay_scene.refresh_locale()
	lobby_scene.refresh_locale()
	cosmetics_scene.refresh_locale()
