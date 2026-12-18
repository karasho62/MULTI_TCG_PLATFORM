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
var _playmat_opt: OptionButton
var _sleeve_opt: OptionButton
var _square_check: CheckButton
var _autopay_check: CheckButton
var _mute_check: CheckButton
var _reduced_motion_check: CheckButton
var _asset_root_edit: LineEdit
var _feedback_label: Label
var _last_synced_asset_root: String = "user://asset-packs"

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _build_ui() -> void:
	var scroll := ScrollContainer.new()
	scroll.set_anchors_preset(Control.PRESET_FULL_RECT)
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.follow_focus = true
	add_child(scroll)

	var pad := MarginContainer.new()
	pad.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	pad.size_flags_vertical = Control.SIZE_EXPAND_FILL
	pad.add_theme_constant_override("margin_left", 24)
	pad.add_theme_constant_override("margin_right", 24)
	pad.add_theme_constant_override("margin_top", 10)
	pad.add_theme_constant_override("margin_bottom", 10)
	scroll.add_child(pad)

	var panel := PanelContainer.new()
	panel.custom_minimum_size = Vector2(560, 0)
	panel.size_flags_horizontal = Control.SIZE_SHRINK_CENTER
	panel.size_flags_vertical = Control.SIZE_SHRINK_BEGIN
	panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 10, 1, 12),
	)
	pad.add_child(panel)

	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 6)
	panel.add_child(v)

	_hdr_lbl = Label.new()
	_hdr_lbl.text = "COSMETICS & LOCAL ASSET PACKS"
	_hdr_lbl.add_theme_font_size_override("font_size", 14)
	_hdr_lbl.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	v.add_child(_hdr_lbl)

	_pm_lbl = Label.new()
	_pm_lbl.text = "Tabletop Playmat Theme"
	v.add_child(_pm_lbl)
	_playmat_opt = OptionButton.new()
	_playmat_opt.clip_text = true
	_playmat_opt.fit_to_longest_item = false
	_playmat_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	for pid in TcgThemeFactory.PLAYMAT_THEMES.keys():
		_playmat_opt.add_item(str(TcgThemeFactory.PLAYMAT_THEMES[pid]["name"]))
		_playmat_opt.set_item_metadata(_playmat_opt.item_count - 1, pid)
	_playmat_opt.item_selected.connect(_on_playmat_selected)
	v.add_child(_playmat_opt)

	_sl_lbl = Label.new()
	_sl_lbl.text = "Card Sleeve Design"
	v.add_child(_sl_lbl)
	_sleeve_opt = OptionButton.new()
	_sleeve_opt.clip_text = true
	_sleeve_opt.fit_to_longest_item = false
	_sleeve_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	for sid in TcgThemeFactory.SLEEVE_THEMES.keys():
		_sleeve_opt.add_item(str(TcgThemeFactory.SLEEVE_THEMES[sid]["name"]))
		_sleeve_opt.set_item_metadata(_sleeve_opt.item_count - 1, sid)
	_sleeve_opt.item_selected.connect(_on_sleeve_selected)
	v.add_child(_sleeve_opt)

	v.add_child(HSeparator.new())

	_square_check = CheckButton.new()
	_square_check.text = "Default to Compact Square-Cards View on Board"
	_square_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.set_square_cards(on)
			cosmetics_updated.emit()
	)
	v.add_child(_square_check)

	_autopay_check = CheckButton.new()
	_autopay_check.text = "Enable Smart Auto-Pay Resource Suggestions"
	_autopay_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.smart_auto_pay = on
			cosmetics.save_settings()
	)
	v.add_child(_autopay_check)

	_mute_check = CheckButton.new()
	_mute_check.text = "Mute Tabletop Procedural Audio SFX"
	_mute_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.sfx_muted = on
			cosmetics.save_settings()
	)
	v.add_child(_mute_check)

	_reduced_motion_check = CheckButton.new()
	_reduced_motion_check.text = "Reduced Motion (Disable Hover Scale & Toast Fades)"
	_reduced_motion_check.toggled.connect(func(on: bool) -> void:
		if cosmetics:
			cosmetics.set_reduced_motion(on)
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
	_asset_root_edit.text_submitted.connect(func(_t: String) -> void: _on_reload_art())
	row.add_child(_asset_root_edit)

	_reload_btn = Button.new()
	_reload_btn.text = "Apply & Reload Art"
	TcgThemeFactory.style_button(_reload_btn, true)
	_reload_btn.pressed.connect(_on_reload_art)
	row.add_child(_reload_btn)
	v.add_child(row)

	_feedback_label = Label.new()
	_feedback_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_feedback_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	v.add_child(_feedback_label)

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
		_square_check.text = i18n.tr_key("table.square_cards")
		_autopay_check.text = i18n.tr_key("table.auto_pay")
		_mute_check.text = i18n.tr_key("cosmetics.mute_sfx")
		_reduced_motion_check.text = i18n.tr_key("cosmetics.reduced_motion")
		_art_lbl.text = i18n.tr_key("cosmetics.art_dir")
		_reload_btn.text = i18n.tr_key("cosmetics.reload_art")

func _sync_from_state() -> void:
	if cosmetics == null:
		return
	for i in range(_playmat_opt.item_count):
		if str(_playmat_opt.get_item_metadata(i)) == cosmetics.playmat_id:
			_playmat_opt.select(i)
			break
	for i in range(_sleeve_opt.item_count):
		if str(_sleeve_opt.get_item_metadata(i)) == cosmetics.sleeve_id:
			_sleeve_opt.select(i)
			break
	_square_check.set_pressed_no_signal(cosmetics.square_cards_mode)
	_autopay_check.set_pressed_no_signal(cosmetics.smart_auto_pay)
	_mute_check.set_pressed_no_signal(cosmetics.sfx_muted)
	_reduced_motion_check.set_pressed_no_signal(cosmetics.reduced_motion)
	if not _asset_root_edit.has_focus() and _asset_root_edit.text == _last_synced_asset_root:
		_asset_root_edit.text = cosmetics.custom_asset_root
	_last_synced_asset_root = cosmetics.custom_asset_root

func _on_playmat_selected(idx: int) -> void:
	if cosmetics:
		cosmetics.set_playmat(str(_playmat_opt.get_item_metadata(idx)))
		cosmetics_updated.emit()

func _on_sleeve_selected(idx: int) -> void:
	if cosmetics:
		cosmetics.set_sleeve(str(_sleeve_opt.get_item_metadata(idx)))
		cosmetics_updated.emit()

func _on_reload_art() -> void:
	if cosmetics and assets:
		cosmetics.custom_asset_root = CosmeticsManager._sanitize_asset_root(_asset_root_edit.text)
		_asset_root_edit.text = cosmetics.custom_asset_root
		_last_synced_asset_root = cosmetics.custom_asset_root
		cosmetics.save_settings()
		if cosmetics.last_save_error != OK:
			var err_fmt := i18n.tr_key("cosmetics.save_failed") if i18n != null else "Settings save failed: %s"
			_feedback_label.text = err_fmt % error_string(cosmetics.last_save_error)
			return
		assets.asset_root = cosmetics.custom_asset_root
		assets.clear_texture_cache()
		var ok_fmt := i18n.tr_key("cosmetics.reloaded_art") if i18n != null else "Cleared texture cache; loading art from: %s"
		_feedback_label.text = ok_fmt % assets.asset_root
		cosmetics_updated.emit()
