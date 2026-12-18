class_name CosmeticsScene
extends Control

## Cosmetics & Local Asset Pack Settings:
## - Playmat theme picker & Card Sleeve picker
## - Square-Cards default toggle & Smart Auto-Pay toggle & SFX Mute toggle
## - Custom Local Asset Pack root path (user://asset-packs) + Reload Textures button

signal cosmetics_updated

var cosmetics: CosmeticsManager
var assets: PackAssetLoader
var i18n: TcgI18n

var _hdr_lbl: Label
var _pm_lbl: Label
var _sl_lbl: Label
var _art_lbl: Label
var _reload_btn: Button
var _reset_btn: Button
var _playmat_opt: OptionButton
var _sleeve_opt: OptionButton
var _square_check: CheckButton
var _autopay_check: CheckButton
var _mute_check: CheckButton
var _volume_lbl: Label
var _volume_slider: HSlider
var _ui_scale_lbl: Label
var _ui_scale_opt: OptionButton
var _high_contrast_check: CheckButton
var _reduced_motion_check: CheckButton
var _asset_root_edit: LineEdit
var _feedback_label: Label
var _last_synced_asset_root: String = "user://asset-packs"
var _panel: PanelContainer
var _feedback_state: String = ""
var _feedback_arg: String = ""

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_sync_from_state):
			cosmetics.cosmetics_changed.connect(_sync_from_state)
	elif what == NOTIFICATION_EXIT_TREE:
		if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_sync_from_state):
			cosmetics.cosmetics_changed.disconnect(_sync_from_state)

func _build_ui() -> void:
	var scroll := ScrollContainer.new()
	scroll.set_anchors_preset(Control.PRESET_FULL_RECT)
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.follow_focus = true
	add_child(scroll)

	var pad := MarginContainer.new()
	pad.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	pad.size_flags_vertical = Control.SIZE_EXPAND_FILL
	pad.add_theme_constant_override("margin_left", 16)
	pad.add_theme_constant_override("margin_right", 16)
	pad.add_theme_constant_override("margin_top", 10)
	pad.add_theme_constant_override("margin_bottom", 10)
	scroll.add_child(pad)

	_panel = PanelContainer.new()
	_panel.size_flags_horizontal = Control.SIZE_SHRINK_CENTER
	_panel.size_flags_vertical = Control.SIZE_SHRINK_BEGIN
	_panel.custom_minimum_size = Vector2(560, 0)
	_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 10, 1, 12),
	)
	pad.add_child(_panel)
	resized.connect(_update_panel_width)

	var v := VBoxContainer.new()
	v.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	v.add_theme_constant_override("separation", 4)
	_panel.add_child(v)

	_hdr_lbl = Label.new()
	_hdr_lbl.text = "COSMETICS & LOCAL ASSET PACKS"
	_hdr_lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_hdr_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(14))
	_hdr_lbl.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	v.add_child(_hdr_lbl)

	var pm_row := HBoxContainer.new()
	pm_row.add_theme_constant_override("separation", 8)
	_pm_lbl = Label.new()
	_pm_lbl.text = "Tabletop Playmat Theme"
	_pm_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	_pm_lbl.custom_minimum_size = Vector2(roundi(180.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	pm_row.add_child(_pm_lbl)
	_playmat_opt = OptionButton.new()
	_playmat_opt.clip_text = true
	_playmat_opt.fit_to_longest_item = false
	_playmat_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_playmat_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_playmat_opt)
	for pid in TcgThemeFactory.PLAYMAT_THEMES.keys():
		_playmat_opt.add_item(str(TcgThemeFactory.PLAYMAT_THEMES[pid]["name"]))
		_playmat_opt.set_item_metadata(_playmat_opt.item_count - 1, pid)
	_playmat_opt.item_selected.connect(_on_playmat_selected)
	pm_row.add_child(_playmat_opt)
	v.add_child(pm_row)

	var sl_row := HBoxContainer.new()
	sl_row.add_theme_constant_override("separation", 8)
	_sl_lbl = Label.new()
	_sl_lbl.text = "Card Sleeve Design"
	_sl_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	_sl_lbl.custom_minimum_size = Vector2(roundi(180.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	sl_row.add_child(_sl_lbl)
	_sleeve_opt = OptionButton.new()
	_sleeve_opt.clip_text = true
	_sleeve_opt.fit_to_longest_item = false
	_sleeve_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_sleeve_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_sleeve_opt)
	for sid in TcgThemeFactory.SLEEVE_THEMES.keys():
		_sleeve_opt.add_item(str(TcgThemeFactory.SLEEVE_THEMES[sid]["name"]))
		_sleeve_opt.set_item_metadata(_sleeve_opt.item_count - 1, sid)
	_sleeve_opt.item_selected.connect(_on_sleeve_selected)
	sl_row.add_child(_sleeve_opt)
	v.add_child(sl_row)

	v.add_child(HSeparator.new())

	_square_check = CheckButton.new()
	_square_check.text = "Square Cards"
	_square_check.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	TcgThemeFactory.style_check(_square_check)
	_square_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.set_square_cards(on)
			_check_save_feedback()
			cosmetics_updated.emit()
	)
	v.add_child(_square_check)

	_autopay_check = CheckButton.new()
	_autopay_check.text = "Smart Auto-Pay"
	_autopay_check.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	TcgThemeFactory.style_check(_autopay_check)
	_autopay_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.set_smart_auto_pay(on)
			_check_save_feedback()
			cosmetics_updated.emit()
	)
	v.add_child(_autopay_check)

	_mute_check = CheckButton.new()
	_mute_check.text = "Mute Tabletop Procedural Audio SFX"
	_mute_check.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	TcgThemeFactory.style_check(_mute_check)
	_mute_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.set_sfx_muted(on)
			_refresh_volume_label(cosmetics.sfx_volume_pct)
			_check_save_feedback()
			cosmetics_updated.emit()
		else:
			_refresh_volume_label(int(round(_volume_slider.value)))
	)
	v.add_child(_mute_check)

	var vol_row := HBoxContainer.new()
	vol_row.add_theme_constant_override("separation", 8)
	_volume_lbl = Label.new()
	_volume_lbl.text = "SFX Volume: 100%"
	_volume_lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_volume_lbl.custom_minimum_size = Vector2(roundi(150.0 * TcgThemeFactory.ui_scale), 0)
	vol_row.add_child(_volume_lbl)

	_volume_slider = HSlider.new()
	_volume_slider.min_value = 0.0
	_volume_slider.max_value = 100.0
	_volume_slider.step = 5.0
	_volume_slider.value = 100.0
	_volume_slider.tick_count = 5
	_volume_slider.ticks_on_borders = true
	_volume_slider.tooltip_text = "Adjust tabletop cue volume (0-100%)"
	_volume_slider.custom_minimum_size = Vector2(roundi(180.0 * TcgThemeFactory.ui_scale), 20)
	_volume_slider.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_slider(_volume_slider)
	_volume_slider.value_changed.connect(func(val: float) -> void:
		var pct := clampi(int(round(val)), 0, 100)
		_refresh_volume_label(pct)
		if cosmetics:
			cosmetics.set_sfx_volume(pct)
			_check_save_feedback()
			cosmetics_updated.emit()
	)
	vol_row.add_child(_volume_slider)
	v.add_child(vol_row)

	var scale_row := HBoxContainer.new()
	scale_row.add_theme_constant_override("separation", 8)
	_ui_scale_lbl = Label.new()
	_ui_scale_lbl.text = "UI Scale"
	_ui_scale_lbl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scale_row.add_child(_ui_scale_lbl)

	_ui_scale_opt = OptionButton.new()
	_ui_scale_opt.clip_text = true
	_ui_scale_opt.fit_to_longest_item = false
	_ui_scale_opt.custom_minimum_size = Vector2(110, 0)
	_ui_scale_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_option(_ui_scale_opt)
	for scale_val in [0.9, 1.0, 1.15, 1.3]:
		var scale_txt := ("%.2f" % scale_val).rstrip("0").rstrip(".") + "x"
		_ui_scale_opt.add_item(scale_txt)
		_ui_scale_opt.set_item_metadata(_ui_scale_opt.item_count - 1, scale_val)
	_ui_scale_opt.select(1)
	_ui_scale_opt.item_selected.connect(func(idx: int) -> void:
		if cosmetics and idx >= 0:
			cosmetics.set_ui_scale(float(_ui_scale_opt.get_item_metadata(idx)))
			_check_save_feedback()
			refresh_locale()
			cosmetics_updated.emit()
	)
	scale_row.add_child(_ui_scale_opt)
	v.add_child(scale_row)

	_high_contrast_check = CheckButton.new()
	_high_contrast_check.text = "High Contrast Mode (Borders & Muted Text)"
	_high_contrast_check.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	TcgThemeFactory.style_check(_high_contrast_check)
	_high_contrast_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.set_high_contrast(on)
			_check_save_feedback()
			refresh_locale()
			cosmetics_updated.emit()
	)
	v.add_child(_high_contrast_check)

	_reduced_motion_check = CheckButton.new()
	_reduced_motion_check.text = "Reduce Tabletop Motion & Animations"
	_reduced_motion_check.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	TcgThemeFactory.style_check(_reduced_motion_check)
	_reduced_motion_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.set_reduced_motion(on)
			_check_save_feedback()
			cosmetics_updated.emit()
	)
	v.add_child(_reduced_motion_check)

	v.add_child(HSeparator.new())

	_art_lbl = Label.new()
	_art_lbl.text = "Local Card Artwork Directory (Zero Bundled IP Art)"
	_art_lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	v.add_child(_art_lbl)

	var row := HBoxContainer.new()
	row.add_theme_constant_override("separation", 8)
	_asset_root_edit = LineEdit.new()
	_asset_root_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_asset_root_edit.text = "user://asset-packs"
	TcgThemeFactory.style_input(_asset_root_edit)
	_asset_root_edit.text_submitted.connect(func(_t: String) -> void: _on_reload_art())
	row.add_child(_asset_root_edit)

	_reload_btn = Button.new()
	_reload_btn.text = "Apply & Reload Art"
	_reload_btn.clip_text = true
	_reload_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_reload_btn.custom_minimum_size = Vector2(140, 0)
	TcgThemeFactory.style_button(_reload_btn, true)
	_reload_btn.pressed.connect(_on_reload_art)
	row.add_child(_reload_btn)
	v.add_child(row)

	_feedback_label = Label.new()
	_feedback_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_feedback_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	v.add_child(_feedback_label)

	var reset_row := HBoxContainer.new()
	reset_row.alignment = BoxContainer.ALIGNMENT_END
	_reset_btn = Button.new()
	_reset_btn.text = "Reset Defaults"
	_reset_btn.clip_text = true
	_reset_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_reset_btn.custom_minimum_size = Vector2(roundi(140.0 * TcgThemeFactory.ui_scale), 0)
	TcgThemeFactory.style_button(_reset_btn, false)
	_reset_btn.pressed.connect(func() -> void:
		if cosmetics:
			cosmetics.reset_defaults()
			_sync_from_state()
			_asset_root_edit.text = cosmetics.custom_asset_root
			_last_synced_asset_root = cosmetics.custom_asset_root
			refresh_locale()
			_check_save_feedback()
			cosmetics_updated.emit()
	)
	reset_row.add_child(_reset_btn)
	v.add_child(reset_row)

	var chain: Array[Control] = [_playmat_opt, _sleeve_opt, _square_check, _autopay_check, _mute_check, _volume_slider, _ui_scale_opt, _high_contrast_check, _reduced_motion_check, _asset_root_edit, _reset_btn]
	for idx in range(chain.size()):
		if idx > 0:
			chain[idx].focus_neighbor_top = chain[idx].get_path_to(chain[idx - 1])
		if idx + 1 < chain.size():
			chain[idx].focus_neighbor_bottom = chain[idx].get_path_to(chain[idx + 1])
	_playmat_opt.focus_neighbor_top = _playmat_opt.get_path_to(_reset_btn)
	_reset_btn.focus_neighbor_bottom = _reset_btn.get_path_to(_playmat_opt)
	_asset_root_edit.focus_neighbor_right = _asset_root_edit.get_path_to(_reload_btn)
	_reload_btn.focus_neighbor_left = _reload_btn.get_path_to(_asset_root_edit)
	_reload_btn.focus_neighbor_top = _reload_btn.get_path_to(_reduced_motion_check)
	_reload_btn.focus_neighbor_bottom = _reload_btn.get_path_to(_reset_btn)

func _refresh_volume_label(pct: int) -> void:
	if _volume_lbl == null:
		return
	var fmt := i18n.tr_key("cosmetics.sfx_volume") if i18n != null else "SFX Volume: %d%%"
	var text := fmt % pct
	if cosmetics != null and cosmetics.sfx_muted:
		var muted_suffix := i18n.tr_key("cosmetics.sfx_muted_suffix") if i18n != null else " (Muted)"
		text += muted_suffix
	_volume_lbl.text = text

func _update_panel_width() -> void:
	if _panel == null or size.x <= 0.0:
		return
	var avail := maxf(240.0, size.x - 48.0)
	var target_w := 560.0 * maxf(1.0, TcgThemeFactory.ui_scale)
	if avail < target_w:
		_panel.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		_panel.custom_minimum_size = Vector2(0, 0)
	else:
		_panel.size_flags_horizontal = Control.SIZE_SHRINK_CENTER
		_panel.custom_minimum_size = Vector2(roundi(target_w), 0)

func bind_services(p_cosmetics: CosmeticsManager, p_assets: PackAssetLoader, p_i18n: TcgI18n) -> void:
	if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_sync_from_state):
		cosmetics.cosmetics_changed.disconnect(_sync_from_state)
	cosmetics = p_cosmetics
	if cosmetics != null:
		cosmetics.cosmetics_changed.connect(_sync_from_state)
	assets = p_assets
	i18n = p_i18n
	refresh_locale()
	_sync_from_state()

func refresh_locale() -> void:
	if i18n:
		_hdr_lbl.text = i18n.tr_key("cosmetics.title")
		_pm_lbl.text = i18n.tr_key("cosmetics.playmat")
		_sl_lbl.text = i18n.tr_key("cosmetics.sleeve")
		for i in range(_playmat_opt.item_count):
			var pid := str(_playmat_opt.get_item_metadata(i))
			var fallback := str(TcgThemeFactory.PLAYMAT_THEMES.get(pid, {}).get("name", pid))
			var key := "theme.playmat." + pid
			var localized := i18n.tr_key(key)
			_playmat_opt.set_item_text(i, localized if localized != key else fallback)
		for i in range(_sleeve_opt.item_count):
			var sid := str(_sleeve_opt.get_item_metadata(i))
			var fallback := str(TcgThemeFactory.SLEEVE_THEMES.get(sid, {}).get("name", sid))
			var key := "theme.sleeve." + sid
			var localized := i18n.tr_key(key)
			_sleeve_opt.set_item_text(i, localized if localized != key else fallback)
		_square_check.text = i18n.tr_key("table.square_cards")
		_autopay_check.text = i18n.tr_key("table.auto_pay")
		_mute_check.text = i18n.tr_key("cosmetics.mute_sfx")
		_refresh_volume_label(cosmetics.sfx_volume_pct if cosmetics != null else int(round(_volume_slider.value)))
		_ui_scale_lbl.text = i18n.tr_key("cosmetics.ui_scale")
		_high_contrast_check.text = i18n.tr_key("cosmetics.high_contrast")
		_reduced_motion_check.text = i18n.tr_key("cosmetics.reduced_motion")
		_art_lbl.text = i18n.tr_key("cosmetics.art_dir")
		_reload_btn.text = i18n.tr_key("cosmetics.reload_art")
		_volume_slider.tooltip_text = i18n.tr_key("cosmetics.sfx_volume_tooltip")
		_playmat_opt.tooltip_text = i18n.tr_key("cosmetics.tooltip_playmat")
		_sleeve_opt.tooltip_text = i18n.tr_key("cosmetics.tooltip_sleeve")
		_square_check.tooltip_text = i18n.tr_key("cosmetics.tooltip_square")
		_autopay_check.tooltip_text = i18n.tr_key("cosmetics.tooltip_autopay")
		_mute_check.tooltip_text = i18n.tr_key("cosmetics.tooltip_mute")
		_ui_scale_opt.tooltip_text = i18n.tr_key("cosmetics.tooltip_ui_scale")
		_high_contrast_check.tooltip_text = i18n.tr_key("cosmetics.tooltip_high_contrast")
		_reduced_motion_check.tooltip_text = i18n.tr_key("cosmetics.tooltip_reduced_motion")
		_asset_root_edit.tooltip_text = i18n.tr_key("cosmetics.tooltip_asset_root")
		_reload_btn.tooltip_text = i18n.tr_key("cosmetics.tooltip_reload_art")
		if _reset_btn != null:
			_reset_btn.text = i18n.tr_key("cosmetics.reset_defaults")
			_reset_btn.tooltip_text = i18n.tr_key("cosmetics.tooltip_reset")
	var body_font := TcgThemeFactory.scaled_font(12)
	var scale_x := maxf(1.0, TcgThemeFactory.ui_scale)
	if _hdr_lbl != null:
		_hdr_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(14))
	for body_lbl in [_pm_lbl, _sl_lbl, _volume_lbl, _ui_scale_lbl, _art_lbl, _feedback_label]:
		if body_lbl != null:
			body_lbl.add_theme_font_size_override("font_size", body_font)
	if _pm_lbl != null:
		_pm_lbl.custom_minimum_size = Vector2(roundi(180.0 * scale_x), 0)
	if _sl_lbl != null:
		_sl_lbl.custom_minimum_size = Vector2(roundi(180.0 * scale_x), 0)
	if _volume_lbl != null:
		_volume_lbl.custom_minimum_size = Vector2(roundi(150.0 * scale_x), 0)
	if _volume_slider != null:
		_volume_slider.custom_minimum_size = Vector2(roundi(180.0 * scale_x), 20)
	if _ui_scale_opt != null:
		_ui_scale_opt.custom_minimum_size = Vector2(roundi(110.0 * scale_x), 0)
	if _reload_btn != null:
		_reload_btn.custom_minimum_size = Vector2(roundi(140.0 * scale_x), 0)
	if _reset_btn != null:
		_reset_btn.custom_minimum_size = Vector2(roundi(140.0 * scale_x), 0)
	if _panel != null:
		_panel.add_theme_stylebox_override("panel", TcgThemeFactory.make_panel_style(TcgThemeFactory.panel_bg(), TcgThemeFactory.border_subtle(), 12, 1, 20))
	_update_panel_width()
	TcgThemeFactory.style_option(_playmat_opt)
	TcgThemeFactory.style_option(_sleeve_opt)
	TcgThemeFactory.style_option(_ui_scale_opt)
	TcgThemeFactory.style_check(_square_check)
	TcgThemeFactory.style_check(_autopay_check)
	TcgThemeFactory.style_check(_mute_check)
	TcgThemeFactory.style_check(_high_contrast_check)
	TcgThemeFactory.style_check(_reduced_motion_check)
	TcgThemeFactory.style_slider(_volume_slider)
	TcgThemeFactory.style_input(_asset_root_edit)
	TcgThemeFactory.style_button(_reload_btn, false)
	if _reset_btn != null:
		TcgThemeFactory.style_button(_reset_btn, false)
	_refresh_feedback_label()

func _sync_from_state() -> void:
	if cosmetics == null:
		return
	TcgThemeFactory.apply_cosmetics(cosmetics)
	for i in range(_playmat_opt.item_count):
		if str(_playmat_opt.get_item_metadata(i)) == cosmetics.playmat_id:
			_playmat_opt.select(i)
			break
	for i in range(_sleeve_opt.item_count):
		if str(_sleeve_opt.get_item_metadata(i)) == cosmetics.sleeve_id:
			_sleeve_opt.select(i)
			break
	for i in range(_ui_scale_opt.item_count):
		if absf(float(_ui_scale_opt.get_item_metadata(i)) - cosmetics.ui_scale) < 0.04:
			_ui_scale_opt.select(i)
			break
	_square_check.set_pressed_no_signal(cosmetics.square_cards_mode)
	_autopay_check.set_pressed_no_signal(cosmetics.smart_auto_pay)
	_mute_check.set_pressed_no_signal(cosmetics.sfx_muted)
	_volume_slider.set_value_no_signal(cosmetics.sfx_volume_pct)
	_refresh_volume_label(cosmetics.sfx_volume_pct)
	_high_contrast_check.set_pressed_no_signal(cosmetics.high_contrast_mode)
	_reduced_motion_check.set_pressed_no_signal(cosmetics.reduced_motion)
	if not _asset_root_edit.has_focus() and _asset_root_edit.text == _last_synced_asset_root:
		_asset_root_edit.text = cosmetics.custom_asset_root
	_last_synced_asset_root = cosmetics.custom_asset_root

func _refresh_feedback_label() -> void:
	if _feedback_state == "save_failed":
		var err_fmt := i18n.tr_key("cosmetics.save_failed") if i18n != null else "Settings save failed: %s"
		_feedback_label.text = "⚠ " + (err_fmt % _feedback_arg)
		_feedback_label.add_theme_color_override("font_color", Color("#fca5a5"))
	elif _feedback_state == "reloaded_art":
		var ok_fmt := i18n.tr_key("cosmetics.reloaded_art") if i18n != null else "Cleared texture cache; loading art from: %s"
		_feedback_label.text = ok_fmt % _feedback_arg
		_feedback_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LEGAL)
	else:
		_feedback_label.text = ""
		_feedback_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)

func _check_save_feedback() -> void:
	if cosmetics != null and cosmetics.last_save_error != OK:
		_feedback_state = "save_failed"
		_feedback_arg = error_string(cosmetics.last_save_error)
		_refresh_feedback_label()

func _on_playmat_selected(idx: int) -> void:
	if cosmetics:
		cosmetics.set_playmat(str(_playmat_opt.get_item_metadata(idx)))
		_check_save_feedback()
		cosmetics_updated.emit()

func _on_sleeve_selected(idx: int) -> void:
	if cosmetics:
		cosmetics.set_sleeve(str(_sleeve_opt.get_item_metadata(idx)))
		_check_save_feedback()
		cosmetics_updated.emit()

func _on_reload_art() -> void:
	if cosmetics and assets:
		var next_root := CosmeticsManager._sanitize_asset_root(_asset_root_edit.text)
		_asset_root_edit.text = next_root
		_last_synced_asset_root = next_root
		cosmetics.set_custom_asset_root(next_root)
		if cosmetics.last_save_error != OK:
			_feedback_state = "save_failed"
			_feedback_arg = error_string(cosmetics.last_save_error)
			_refresh_feedback_label()
			return
		assets.asset_root = cosmetics.custom_asset_root
		assets.clear_texture_cache()
		_feedback_state = "reloaded_art"
		_feedback_arg = assets.asset_root
		_refresh_feedback_label()
		cosmetics_updated.emit()
