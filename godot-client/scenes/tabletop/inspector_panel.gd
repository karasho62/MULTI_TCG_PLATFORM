class_name InspectorPanel
extends PanelContainer

## High-craft right-side Card Inspector, Turn/Phase/Clock HUD, Hotseat Seat Switcher,
## Quick Action Buttons, and Match Log.

signal end_phase_pressed
signal pass_pressed
signal concede_pressed
signal hotseat_seat_selected(seat_index: int)
signal spectator_seat_selected(seat_index: int)
signal quick_action_triggered(intent: Dictionary)
signal action_target_selection_requested(action: Dictionary)
signal square_mode_toggled(enabled: bool)
signal rematch_pressed

var _i18n: TcgI18n
var _assets: PackAssetLoader
var _cosmetics: CosmeticsManager

var _insp_title: Label
var _read_only := false
var _interaction_locked := false
var _spectator := true
var _standalone_actions := false
var _game_over := false
var _can_rematch := false
var _has_prompt := false
var _can_end := false
var _can_pass := false
var _can_concede := false
var _show_hotseat := false
var _show_spectator_seats := false
var _art_preview: TextureRect
var _art_status: Label
var _enlarge := Button.new()
var _art_dialog := AcceptDialog.new()
var _large_art := TextureRect.new()
var _hud := PanelContainer.new()
var _inspection := {}
var _inspection_hidden := false
var _last_projection := {}
var _has_clocks := false
var _viewer := {}
var _match_id := ""
var _prompt_id := ""
var _card_name: Label
var _card_meta_line: Label
var _card_text: RichTextLabel
var _phase_label: Label
var _clock_label: Label
var _hotseat_box: HBoxContainer
var _quick_actions_box: VBoxContainer
const MAX_LOG_LINES := 200

var _log_title: Label
var _log_box: RichTextLabel
var _log_lines: Array[String] = []
var _end_btn: Button
var _pass_btn: Button
var _concede_btn: Button
var _rematch_btn: Button
var _square_toggle: CheckButton
var _mute_toggle: CheckButton
var _art_box: PanelContainer
var _act_scroll: ScrollContainer
var _restore_enlarge_focus := false
var _surface_focus_target: Control = null

func _init() -> void:
	custom_minimum_size = Vector2(330, 0)
	clip_contents = true
	add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 8, 1, 10),
	)
	_build_ui()
	_update_controls()
	resized.connect(_update_compact_heights)

func _build_ui() -> void:
	var scroll := ScrollContainer.new()
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.follow_focus = true
	add_child(scroll)
	var vbox := VBoxContainer.new()
	vbox.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	vbox.size_flags_vertical = Control.SIZE_EXPAND_FILL
	vbox.add_theme_constant_override("separation", 8)
	scroll.add_child(vbox)

	# Match HUD & Clocks
	_hud.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL_ELEVATED, TcgThemeFactory.BORDER_ACCENT, 6, 1, 8),
	)
	var hud_v := VBoxContainer.new()
	hud_v.add_theme_constant_override("separation", 4)
	_phase_label = Label.new()
	_phase_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_phase_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(13))
	_phase_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	_phase_label.text = "WAITING FOR MATCH"
	hud_v.add_child(_phase_label)

	_clock_label = Label.new()
	_clock_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_clock_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_clock_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	_clock_label.text = "Clocks: --"
	hud_v.add_child(_clock_label)

	var hs_scroll := ScrollContainer.new()
	hs_scroll.vertical_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	hs_scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_AUTO
	hs_scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	hs_scroll.follow_focus = true
	hs_scroll.custom_minimum_size = Vector2(0, 32)
	_hotseat_box = HBoxContainer.new()
	_hotseat_box.add_theme_constant_override("separation", 4)
	hs_scroll.add_child(_hotseat_box)
	hs_scroll.visible = false
	hud_v.add_child(hs_scroll)
	_hud.add_child(hud_v)
	vbox.add_child(_hud)

	# Card Inspector
	var heading := HBoxContainer.new()
	_insp_title = Label.new()
	_insp_title.text = "CARD INSPECTOR"
	_insp_title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_insp_title.clip_text = true
	_insp_title.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_insp_title.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_insp_title.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	heading.add_child(_insp_title)
	_art_status = Label.new()
	_art_status.clip_text = true
	_art_status.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_art_status.custom_minimum_size = Vector2(90, 0)
	_art_status.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_art_status.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_art_status.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	heading.add_child(_art_status)
	vbox.add_child(heading)

	_art_box = PanelContainer.new()
	_art_box.custom_minimum_size = Vector2(0, 128)
	_art_box.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#0a101c"), TcgThemeFactory.BORDER_SUBTLE, 6, 1, 4),
	)
	_art_preview = TextureRect.new()
	_art_preview.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
	_art_preview.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
	_art_preview.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_art_preview.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_art_box.add_child(_art_preview)
	_enlarge.flat = true
	_enlarge.visible = false
	_enlarge.mouse_default_cursor_shape = Control.CURSOR_POINTING_HAND
	_enlarge.add_theme_stylebox_override("focus", TcgThemeFactory.make_transparent_focus_style())
	_enlarge.pressed.connect(_enlarge_art)
	_art_box.add_child(_enlarge)
	vbox.add_child(_art_box)
	_large_art.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
	_large_art.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
	TcgThemeFactory.style_dialog(_art_dialog)
	_art_dialog.add_child(_large_art)
	add_child(_art_dialog)
	_art_dialog.visibility_changed.connect(func() -> void:
		if not _art_dialog.visible:
			_large_art.texture = null
			_art_dialog.title = ""
			if _restore_enlarge_focus:
				_restore_enlarge_focus = false
				if is_instance_valid(_enlarge) and _enlarge.is_visible_in_tree():
					_enlarge.grab_focus()
	)

	_card_name = Label.new()
	_card_name.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_card_name.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(15))
	_card_name.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	_card_name.text = "Hover any card to inspect"
	vbox.add_child(_card_name)

	_card_meta_line = Label.new()
	_card_meta_line.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_card_meta_line.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_card_meta_line.add_theme_color_override("font_color", Color("#93c5fd"))
	vbox.add_child(_card_meta_line)

	_card_text = RichTextLabel.new()
	_card_text.custom_minimum_size = Vector2(0, 60)
	_card_text.fit_content = false
	_card_text.bbcode_enabled = true
	_card_text.focus_mode = Control.FOCUS_ALL
	_card_text.add_theme_stylebox_override("focus", TcgThemeFactory.make_transparent_focus_style())
	_card_text.add_theme_font_size_override("normal_font_size", TcgThemeFactory.scaled_font(12))
	vbox.add_child(_card_text)

	# Legal Quick Actions list (supports 1-click plays/activations without hunting menus)
	_act_scroll = ScrollContainer.new()
	_act_scroll.custom_minimum_size = Vector2(0, 80)
	_act_scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_act_scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_act_scroll.follow_focus = true
	_quick_actions_box = VBoxContainer.new()
	_quick_actions_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_quick_actions_box.add_theme_constant_override("separation", 4)
	_act_scroll.add_child(_quick_actions_box)
	vbox.add_child(_act_scroll)

	# Display & Audio Toggles
	_square_toggle = CheckButton.new()
	_square_toggle.text = "Square Cards View"
	_square_toggle.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	TcgThemeFactory.style_check(_square_toggle)
	_square_toggle.toggled.connect(func(on: bool) -> void: square_mode_toggled.emit(on))
	vbox.add_child(_square_toggle)

	_mute_toggle = CheckButton.new()
	_mute_toggle.text = "Mute SFX"
	_mute_toggle.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	TcgThemeFactory.style_check(_mute_toggle)
	_mute_toggle.toggled.connect(func(on: bool) -> void:
		if _cosmetics != null:
			_cosmetics.set_sfx_muted(on)
	)
	vbox.add_child(_mute_toggle)

	# Primary Controls
	var ctrl_row := HBoxContainer.new()
	ctrl_row.add_theme_constant_override("separation", 6)
	_end_btn = Button.new()
	_end_btn.text = "End Phase"
	_end_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_end_btn.clip_text = true
	_end_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_end_btn, true)
	_end_btn.pressed.connect(func() -> void: end_phase_pressed.emit())
	ctrl_row.add_child(_end_btn)

	_pass_btn = Button.new()
	_pass_btn.text = "Pass"
	_pass_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_pass_btn.clip_text = true
	_pass_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_pass_btn, false)
	_pass_btn.pressed.connect(func() -> void: pass_pressed.emit())
	ctrl_row.add_child(_pass_btn)
	vbox.add_child(ctrl_row)

	var ctrl_row2 := HBoxContainer.new()
	ctrl_row2.add_theme_constant_override("separation", 6)
	_concede_btn = Button.new()
	_concede_btn.text = "Concede"
	_concede_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_concede_btn.clip_text = true
	_concede_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_concede_btn, false)
	_concede_btn.pressed.connect(func() -> void: concede_pressed.emit())
	ctrl_row2.add_child(_concede_btn)

	_rematch_btn = Button.new()
	_rematch_btn.text = "Rematch"
	_rematch_btn.visible = false
	_rematch_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_rematch_btn.clip_text = true
	_rematch_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_rematch_btn, true)
	_rematch_btn.pressed.connect(func() -> void: rematch_pressed.emit())
	ctrl_row2.add_child(_rematch_btn)
	vbox.add_child(ctrl_row2)

	# Match Log
	_log_title = Label.new()
	_log_title.text = "Match Log"
	_log_title.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_log_title.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	vbox.add_child(_log_title)

	_log_box = RichTextLabel.new()
	_log_box.custom_minimum_size = Vector2(0, 68)
	_log_box.scroll_following = true
	_log_box.focus_mode = Control.FOCUS_ALL
	_log_box.add_theme_stylebox_override("focus", TcgThemeFactory.make_transparent_focus_style())
	_log_box.add_theme_font_size_override("normal_font_size", TcgThemeFactory.scaled_font(11))
	vbox.add_child(_log_box)

func configure(i18n: TcgI18n, assets: PackAssetLoader, cosmetics: CosmeticsManager) -> void:
	_i18n = i18n
	_assets = assets
	if _cosmetics != null and _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
		_cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
	_cosmetics = cosmetics
	if _cosmetics != null:
		_cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	_on_cosmetics_changed()
	refresh_locale()

func _apply_theme_from_cosmetics() -> void:
	if _cosmetics != null:
		TcgThemeFactory.apply_cosmetics(_cosmetics)
	add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.panel_bg(), TcgThemeFactory.border_subtle(), 8, 1, 10),
	)
	if _hud != null:
		_hud.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL_ELEVATED, TcgThemeFactory.BORDER_ACCENT, 6, 1, 8),
		)
	if _art_box != null:
		_art_box.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(Color("#0a101c"), TcgThemeFactory.border_subtle(), 6, 1, 4),
		)
	if _phase_label != null:
		_phase_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(13))
	if _clock_label != null:
		_clock_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		_clock_label.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	if _insp_title != null:
		_insp_title.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	if _art_status != null:
		_art_status.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		_art_status.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	if _card_name != null:
		_card_name.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(15))
	if _card_meta_line != null:
		_card_meta_line.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	if _card_text != null:
		_card_text.add_theme_font_size_override("normal_font_size", TcgThemeFactory.scaled_font(12))
	if _log_title != null:
		_log_title.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	if _log_box != null:
		_log_box.add_theme_font_size_override("normal_font_size", TcgThemeFactory.scaled_font(11))
	var scale_x := maxf(1.0, TcgThemeFactory.ui_scale)
	custom_minimum_size = Vector2(roundi(330.0 * scale_x), custom_minimum_size.y)
	if _art_status != null:
		_art_status.custom_minimum_size = Vector2(roundi(90.0 * scale_x), 0)
	if _art_dialog != null:
		TcgThemeFactory.style_dialog(_art_dialog)
	TcgThemeFactory.style_check(_square_toggle)
	if _mute_toggle != null:
		TcgThemeFactory.style_check(_mute_toggle)
	TcgThemeFactory.style_button(_end_btn, true)
	TcgThemeFactory.style_button(_pass_btn, false)
	TcgThemeFactory.style_button(_concede_btn, false)
	TcgThemeFactory.style_button(_rematch_btn, true)
	_update_compact_heights()

func _update_compact_heights() -> void:
	var compact := size.y > 0.0 and size.y <= 800.0
	if _art_box != null:
		_art_box.custom_minimum_size.y = 92.0 if compact else 128.0
	if _act_scroll != null:
		_act_scroll.custom_minimum_size.y = 56.0 if compact else 80.0
	if _log_box != null:
		_log_box.custom_minimum_size.y = 50.0 if compact else 68.0
	if _card_text != null:
		_card_text.custom_minimum_size.y = (108.0 if compact else 145.0) if _read_only else (44.0 if compact else 60.0)

func _on_cosmetics_changed() -> void:
	if _cosmetics != null:
		_square_toggle.set_pressed_no_signal(_cosmetics.square_cards_mode)
		if _mute_toggle != null:
			_mute_toggle.set_pressed_no_signal(_cosmetics.sfx_muted)
	_apply_theme_from_cosmetics()

func _tr(key: String, fallback: String) -> String:
	return _i18n.tr_key(key) if _i18n != null else fallback

func refresh_locale() -> void:
	if _i18n == null:
		return
	_on_cosmetics_changed()
	_insp_title.text = _i18n.tr_key("table.inspector")
	_enlarge.tooltip_text = _i18n.tr_key("art.enlarge")
	_rematch_btn.text = _i18n.tr_key("table.rematch")
	_rematch_btn.tooltip_text = _i18n.tr_key("table.tooltip_rematch")
	_end_btn.text = _i18n.tr_key("table.end_phase")
	_end_btn.tooltip_text = _i18n.tr_key("table.tooltip_end_phase")
	_pass_btn.text = _i18n.tr_key("table.pass")
	_pass_btn.tooltip_text = _i18n.tr_key("table.tooltip_pass")
	_concede_btn.text = _i18n.tr_key("table.concede")
	_concede_btn.tooltip_text = _i18n.tr_key("table.tooltip_concede")
	_square_toggle.text = _i18n.tr_key("table.square_cards")
	_square_toggle.tooltip_text = _i18n.tr_key("table.tooltip_square_cards")
	if _mute_toggle != null:
		_mute_toggle.text = _i18n.tr_key("table.mute_sfx")
		_mute_toggle.tooltip_text = _i18n.tr_key("table.tooltip_mute_sfx")
	_log_title.text = _i18n.tr_key("table.action_log")
	if _last_projection.is_empty():
		_phase_label.text = _i18n.tr_key("table.waiting_match")
	else:
		_update_phase_label(_last_projection)
	if not _has_clocks:
		_clock_label.text = _i18n.tr_key("table.clocks_empty")
	if _inspection_hidden:
		_card_name.text = _i18n.tr_key("common.face_down_card")
		_card_meta_line.text = _i18n.tr_key("common.hidden")
	elif not _inspection.is_empty():
		inspect_card(_inspection.pack_id, _inspection.entity, _inspection.meta)
	else:
		_card_name.text = _i18n.tr_key("table.hover_inspect")

func set_read_only(enabled: bool) -> void:
	_read_only = enabled
	_hud.visible = not enabled
	_log_title.visible = not enabled
	_log_box.visible = not enabled
	_square_toggle.visible = not enabled
	if _mute_toggle != null:
		_mute_toggle.visible = not enabled
	_art_preview.get_parent().size_flags_vertical = Control.SIZE_EXPAND_FILL if enabled else Control.SIZE_FILL
	_card_text.size_flags_vertical = Control.SIZE_FILL
	_update_compact_heights()
	_update_controls()

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if _cosmetics != null and not _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			_cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	elif what == NOTIFICATION_EXIT_TREE:
		if _cosmetics != null and _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			_cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
	elif what == NOTIFICATION_VISIBILITY_CHANGED and not is_visible_in_tree():
		close_art_dialog()

func close_art_dialog() -> void:
	_restore_enlarge_focus = false
	_art_dialog.hide()
	_large_art.texture = null
	_art_dialog.title = ""

func set_interaction_locked(locked: bool) -> void:
	_interaction_locked = locked
	if locked:
		close_art_dialog()
	_update_controls()

func _update_controls() -> void:
	var blocked := _read_only or _interaction_locked or _spectator
	var inactive := blocked or _game_over or _has_prompt
	_end_btn.visible = not _read_only
	_pass_btn.visible = not _read_only
	_concede_btn.visible = not _read_only
	_end_btn.disabled = inactive or not _can_end
	_pass_btn.disabled = inactive or not _can_pass
	_concede_btn.disabled = blocked or _game_over or not _can_concede
	_rematch_btn.visible = _game_over and _can_rematch and not _read_only and not _spectator
	_rematch_btn.disabled = blocked or not _game_over or not _can_rematch
	if _hotseat_box != null and _hotseat_box.get_parent() is ScrollContainer:
		(_hotseat_box.get_parent() as Control).visible = _show_hotseat or _show_spectator_seats
	elif _hotseat_box != null:
		_hotseat_box.visible = (_show_hotseat and not _read_only and not _spectator) or _show_spectator_seats
	_quick_actions_box.get_parent().visible = not _read_only and not _interaction_locked
	for button in _quick_actions_box.get_children():
		button.disabled = _actions_blocked()
	for button in _hotseat_box.get_children():
		button.disabled = _interaction_locked if _show_spectator_seats else blocked

func _enlarge_art() -> void:
	if _interaction_locked or _art_preview.texture == null:
		return
	_restore_enlarge_focus = true
	_large_art.texture = _art_preview.texture
	_art_dialog.title = "%s · %s" % [_card_name.text, _art_status.text]
	var bounds := Vector2i(get_viewport_rect().size * 0.9)
	var width := int(bounds.y * _large_art.texture.get_size().aspect())
	_art_dialog.min_size = Vector2i(mini(bounds.x, maxi(width, 320)), bounds.y)
	_art_dialog.popup_centered()

func clear_inspection() -> void:
	_inspection = {}
	_inspection_hidden = false
	close_art_dialog()
	_enlarge.visible = false
	_art_preview.texture = null
	_art_status.text = ""
	_card_name.text = _tr("table.hover_inspect", "Hover any card to inspect")
	_card_meta_line.text = ""
	_card_text.text = ""

func reset_match() -> void:
	_match_id = ""
	_prompt_id = ""
	_last_projection = {}
	_has_clocks = false
	clear_inspection()
	update_match_state({}, false, 0)
	_phase_label.text = _tr("table.waiting_match", "WAITING FOR MATCH")
	_clock_label.text = _tr("table.clocks_empty", "Clocks: --")
	_log_lines.clear()
	_log_box.clear()

func inspect_card(pack_id: String, entity: Dictionary, meta: Dictionary) -> void:
	if _interaction_locked:
		return
	if TcgUtils.is_entity_hidden(entity):
		clear_inspection()
		_inspection_hidden = true
		_card_name.text = _tr("common.face_down_card", "Face-Down Card")
		_card_meta_line.text = _tr("common.hidden", "Hidden")
		return
	if _i18n == null or _assets == null:
		return
	_inspection = {"pack_id": pack_id, "entity": entity, "meta": meta}
	var card_id := TcgUtils.as_string(entity.get("cardId", meta.get("cardId", "")))
	_art_preview.texture = _assets.get_card_texture(pack_id, card_id)
	if _art_dialog.visible and _large_art.texture != _art_preview.texture:
		_art_dialog.hide()
	_enlarge.visible = _art_preview.texture != null
	var status := "art.local"
	if _art_preview.texture == null:
		status = "art.unavailable"
	elif PackAssetLoader.is_text_render(_art_preview.texture):
		status = "art.text"
	_art_status.text = _i18n.tr_key(status)
	_card_name.text = _i18n.resolve_text(meta.get("name", card_id))

	var colors := TcgUtils.as_array(meta.get("colors", []))
	var traits := TcgUtils.as_array(meta.get("traits", []))
	_card_meta_line.text = _tr("table.card_meta_fmt", "%s · %s · Lv.%d / Cost %d · [%s]") % [
		card_id,
		TcgUtils.as_string(meta.get("cardType", "")).to_upper(),
		TcgUtils.as_int(meta.get("level", 0)),
		TcgUtils.as_int(meta.get("cost", 0)),
		", ".join(traits.map(func(x: Variant) -> String: return TcgUtils.as_string(x))) if traits.size() > 0 else ", ".join(colors.map(func(x: Variant) -> String: return TcgUtils.as_string(x))),
	]

	var body := _i18n.resolve_text(meta.get("text", ""))
	var stats := TcgUtils.as_dict(entity.get("stats", {}))
	if stats.is_empty():
		stats = TcgUtils.as_dict(meta.get("stats", {}))
	var stat_summary := ""
	if stats.has("ap") and stats.has("hp"):
		var dmg := TcgUtils.as_int(TcgUtils.as_dict(entity.get("counters", {})).get("damage", 0))
		stat_summary = _tr("table.stats_ap_hp_dmg", "\n[b]Current Stats:[/b] AP %d / HP %d (Damage: %d)") % [TcgUtils.as_int(stats["ap"]), TcgUtils.as_int(stats["hp"]), dmg]
	elif stats.has("hp"):
		var dmg := TcgUtils.as_int(TcgUtils.as_dict(entity.get("counters", {})).get("damage", 0))
		stat_summary = _tr("table.stats_hp_dmg", "\n[b]Current Stats:[/b] HP %d (Damage: %d)") % [TcgUtils.as_int(stats["hp"]), dmg]
	elif stats.has("apBonus") or stats.has("hpBonus"):
		stat_summary = _tr("table.stats_bonus", "\n[b]Bonus Stats:[/b] +%d / +%d") % [TcgUtils.as_int(stats.get("apBonus", 0)), TcgUtils.as_int(stats.get("hpBonus", 0))]
	elif not stats.is_empty():
		var extra_parts := PackedStringArray()
		var stat_keys := stats.keys()
		stat_keys.sort()
		for sk in stat_keys:
			var sv: Variant = stats[sk]
			if sv is int or sv is float or sv is String:
				extra_parts.append("%s %s" % [TcgUtils.escape_bbcode(str(sk)), TcgUtils.escape_bbcode(str(sv))])
		if not extra_parts.is_empty():
			stat_summary = _tr("table.stats_generic", "\n[b]Stats:[/b] %s") % ", ".join(extra_parts)
	var atts := TcgUtils.as_array(entity.get("attachments", []))
	for att in atts:
		if not att is Dictionary:
			continue
		var att_name := _tr("common.face_down_card", "Face-Down Card")
		if not TcgUtils.is_entity_hidden(att):
			var att_id := TcgUtils.as_string(att.get("cardId"))
			var att_meta := _assets.get_card_meta(pack_id, att_id)
			att_name = _i18n.resolve_text(att_meta.get("name", att_id))
		stat_summary += _tr("table.attached_fmt", "\n[color=#fde68a][b]Attached:[/b] %s[/color]") % TcgUtils.escape_bbcode(att_name)
	_card_text.text = TcgUtils.escape_bbcode(body) + stat_summary

func update_match_state(projection: Dictionary, is_hotseat: bool, hotseat_seat: int, can_rematch: bool = false, spectator_focus_seat: int = -1) -> void:
	_can_rematch = can_rematch
	_hud.visible = not _read_only or not projection.is_empty()
	var game_over: Variant = projection.get("gameOver")
	var viewer := TcgUtils.as_dict(projection.get("viewer"))
	var next_match_id := TcgUtils.as_string(projection.get("matchId"))
	var match_changed := next_match_id != _match_id
	var legal: Variant = projection.get("legalActions")
	var prompt_dict := TcgUtils.as_dict(legal.get("prompt")) if legal is Dictionary else {}
	var next_prompt_id := TcgUtils.as_nonempty_string(prompt_dict.get("promptId"))
	if not _inspection.is_empty():
		if match_changed or viewer != _viewer or projection.get("packId") != _inspection.pack_id:
			clear_inspection()
		else:
			var ref := TcgUtils.as_dict(_inspection.entity.get("ref"))
			var hit := TcgUtils.find_projection_entity(projection, ref)
			var entity := TcgUtils.as_dict(hit.get("entity"))
			if not hit.is_empty() and not TcgUtils.is_entity_hidden(entity):
				var card_id := TcgUtils.as_string(entity.get("cardId"))
				inspect_card(_inspection.pack_id, entity, _assets.get_card_meta(_inspection.pack_id, card_id))
			elif not hit.is_empty():
				clear_inspection()
			else:
				var eid := TcgUtils.ref_id(ref)
				var cand_meta := TcgUtils.as_dict(TcgUtils.as_dict(prompt_dict.get("candidateMeta")).get(eid))
				var same_prompt := next_prompt_id != "" and next_prompt_id == _prompt_id
				var ref_list := TcgUtils.as_array(prompt_dict.get("poolRefs" if prompt_dict.get("kind") == "pay_cost" else "candidateRefs"))
				var ref_in_prompt := ref_list.is_empty() or ref_list.any(func(r: Variant) -> bool: return TcgUtils.same_entity_ref(r, ref))
				var meta_identifies := TcgUtils.as_nonempty_string(cand_meta.get("cardId")) != "" or cand_meta.has("label")
				if same_prompt and ref_in_prompt and meta_identifies and not TcgUtils.as_bool(cand_meta.get("hidden")):
					var cid := TcgUtils.as_nonempty_string(cand_meta.get("cardId"))
					var orient := TcgUtils.as_string(cand_meta.get("orientation"))
					if orient == "face_down":
						orient = ""
					var next_ent := {
						"ref": ref,
						"cardId": cid,
						"zoneId": TcgUtils.as_string(cand_meta.get("zoneId")),
						"ownerSeat": TcgUtils.as_int(cand_meta.get("ownerSeat")),
						"orientation": orient,
						"stats": TcgUtils.as_dict(cand_meta.get("stats")),
					}
					var next_meta := _assets.get_card_meta(_inspection.pack_id, cid) if (_assets != null and cid != "") else {}
					if next_meta.is_empty():
						next_meta = {"cardId": cid, "name": cand_meta.get("label", cid)}
					inspect_card(_inspection.pack_id, next_ent, next_meta)
				else:
					clear_inspection()
	_last_projection = projection
	_match_id = next_match_id
	_prompt_id = next_prompt_id
	_viewer = viewer.duplicate()
	# Standalone action lists can omit viewer information. Concede always requires a seat.
	_spectator = viewer.get("kind") != "seat"
	_standalone_actions = not projection.has("viewer") and not projection.has("matchId")
	_game_over = game_over is Dictionary
	_update_phase_label(projection)

	# Hotseat / Spectator Perspective Switcher (P1..P4)
	for c in _hotseat_box.get_children():
		_hotseat_box.remove_child(c)
		c.queue_free()
	var seats := TcgUtils.as_array(projection.get("seats", []))
	_show_hotseat = is_hotseat and seats.size() > 1
	_show_spectator_seats = not is_hotseat and _spectator and not _read_only and not _standalone_actions and seats.size() > 1
	if _show_hotseat or _show_spectator_seats:
		var active_spec_seat := spectator_focus_seat if spectator_focus_seat >= 0 else 0
		for s in seats:
			if not s is Dictionary:
				continue
			var idx := TcgUtils.as_int(s.get("seatIndex", 0))
			var btn := Button.new()
			if _show_spectator_seats:
				btn.text = _tr("table.view_seat_fmt", "Seat P%d") % (idx + 1)
				btn.tooltip_text = "%s: %s" % [_tr("table.spectator_view", "Board View"), btn.text]
				TcgThemeFactory.style_button(btn, idx == active_spec_seat)
				btn.pressed.connect(func() -> void: spectator_seat_selected.emit(idx))
			else:
				btn.text = "P%d" % (idx + 1)
				btn.tooltip_text = _tr("table.tooltip_hotseat_seat_fmt", "Switch hotseat view to Seat %d") % (idx + 1)
				TcgThemeFactory.style_button(btn, idx == hotseat_seat)
				btn.pressed.connect(func() -> void: hotseat_seat_selected.emit(idx))
			_hotseat_box.add_child(btn)

	# Quick legal actions
	var vp := get_viewport() if is_inside_tree() else null
	var cur_focus := vp.gui_get_focus_owner() if vp != null else null
	var quick_focus_lost := cur_focus != null and is_instance_valid(cur_focus) and _quick_actions_box.is_ancestor_of(cur_focus)
	for c in _quick_actions_box.get_children():
		_quick_actions_box.remove_child(c)
		c.queue_free()
	_can_end = false
	_can_pass = false
	_has_prompt = legal is Dictionary and legal.get("prompt") is Dictionary
	_can_concede = viewer.get("kind") == "seat" and legal is Dictionary and TcgUtils.as_bool(legal.get("canConcede"), true)
	if legal is Dictionary:
		for act in TcgUtils.as_array(legal.get("actions", [])):
			if not (act is Dictionary):
				continue
			var ik := TcgUtils.as_string(act.get("intentKind", ""))
			if ik == "end_main" or ik == "end_turn":
				_can_end = true
				continue
			if ik == "pass":
				_can_pass = true
				continue
			var btn := Button.new()
			btn.text = _i18n.resolve_text(act.get("label", ik)) if _i18n else ik
			btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
			btn.clip_text = true
			btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
			btn.tooltip_text = btn.text
			btn.alignment = HORIZONTAL_ALIGNMENT_LEFT
			TcgThemeFactory.style_button(btn, false)
			btn.pressed.connect(_on_quick_action.bind(act))
			_quick_actions_box.add_child(btn)
	_update_controls()
	if _surface_focus_target != null and is_instance_valid(_surface_focus_target):
		set_surface_focus_target(_surface_focus_target)
	if quick_focus_lost:
		var next_focus := get_primary_focus_control()
		if next_focus != null and is_instance_valid(next_focus) and next_focus.is_visible_in_tree():
			next_focus.grab_focus()

func _actions_blocked() -> bool:
	return _interaction_locked or _read_only or (_spectator and not _standalone_actions) or _game_over or _has_prompt

func _on_quick_action(act: Dictionary) -> void:
	if _actions_blocked():
		return
	if TcgUtils.count_action_targets(act) > 1:
		action_target_selection_requested.emit(act)
		return
	var intent := TcgUtils.build_action_intent(act, _cosmetics.smart_auto_pay if _cosmetics != null else true)
	var refs := TcgUtils.as_array(act.get("validTargetRefs"))
	var teams := TcgUtils.as_array(act.get("validTargetTeams"))
	var seats := TcgUtils.as_array(act.get("validTargetSeats"))
	if refs.size() == 1:
		intent["targetRef"] = refs[0]
	elif teams.size() == 1:
		intent["targetTeamId"] = teams[0]
	elif seats.size() == 1:
		intent["targetSeat"] = TcgUtils.as_int(seats[0])
	quick_action_triggered.emit(intent)

func _update_phase_label(projection: Dictionary) -> void:
	var game_over: Variant = projection.get("gameOver")
	if game_over is Dictionary:
		_phase_label.text = _tr("table.match_over_fmt", "MATCH OVER · %s") % TcgUtils.as_string(game_over.get("reason", "")).to_upper()
		return
	var turn := TcgUtils.as_dict(projection.get("turn"))
	var active := TcgUtils.as_array(turn.get("activeSeats"))
	if active.is_empty() and turn.has("activeSeat"):
		active = [turn.get("activeSeat")]
	var seat_tags := PackedStringArray()
	for s in active:
		seat_tags.append("P%d" % (TcgUtils.as_int(s) + 1))
	_phase_label.text = _tr("table.turn_phase_fmt", "Turn %d · %s · Active: %s") % [
		TcgUtils.as_int(projection.get("turnNumber", 1)),
		TcgUtils.as_string(projection.get("phase", "")).to_upper(),
		", ".join(seat_tags) if not seat_tags.is_empty() else "-",
	]

func update_clocks(clocks: Dictionary) -> void:
	var parts := PackedStringArray()
	for s in TcgUtils.as_array(clocks.get("seats", [])):
		if s is Dictionary:
			var idx := TcgUtils.as_int(s.get("seatIndex", 0)) + 1
			var turn_s := TcgUtils.as_int(s.get("turnRemainingMs", 0)) / 1000
			var dec_s := TcgUtils.as_int(s.get("decisionRemainingMs", 0)) / 1000
			var conn := "●" if TcgUtils.as_bool(s.get("connected", false)) else "○"
			parts.append("%sP%d %ds/%ds" % [conn, idx, turn_s, dec_s])
	_has_clocks = not parts.is_empty()
	_clock_label.text = "  |  ".join(parts) if _has_clocks else _tr("table.clocks_empty", "Clocks: --")

func append_log(line: String) -> void:
	_log_lines.append(line)
	if _log_lines.size() > MAX_LOG_LINES:
		while _log_lines.size() > MAX_LOG_LINES:
			_log_lines.pop_front()
		_log_box.clear()
		_log_box.append_text("\n".join(_log_lines) + "\n")
	else:
		_log_box.append_text(line + "\n")

func get_primary_focus_control() -> Control:
	var candidates: Array[Control] = []
	for child in _quick_actions_box.get_children():
		if child is Control:
			candidates.append(child)
	candidates.append_array([_end_btn, _pass_btn, _concede_btn, _rematch_btn, _square_toggle, _mute_toggle, _log_box])
	for ctrl in candidates:
		if ctrl != null and is_instance_valid(ctrl) and ctrl.visible and ctrl.focus_mode != Control.FOCUS_NONE:
			if ctrl is BaseButton and (ctrl as BaseButton).disabled:
				continue
			return ctrl
	return _square_toggle

func set_surface_focus_target(target: Control) -> void:
	_surface_focus_target = target
	var np := NodePath("")
	var targets: Array[Control] = [_enlarge, _card_text, _square_toggle, _mute_toggle, _end_btn, _concede_btn, _log_box]
	for child in _hotseat_box.get_children():
		if child is Control:
			targets.append(child)
			break
	for child in _quick_actions_box.get_children():
		if child is Control:
			targets.append(child)
	for ctrl in targets:
		if ctrl == null or not is_instance_valid(ctrl):
			continue
		if target != null and is_instance_valid(target) and ctrl.is_inside_tree() and target.is_inside_tree():
			ctrl.focus_neighbor_left = ctrl.get_path_to(target)
		else:
			ctrl.focus_neighbor_left = np
