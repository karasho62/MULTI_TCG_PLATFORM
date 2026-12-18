class_name DeckLabScene
extends Control

## Universal Multi-TCG Deck Lab driven purely by ClientPack metadata:
## - Search across EN / JA / ZH names, card IDs, traits, and rules text
## - Filter by Card Type & Faction Color
## - Multi-section deck builder (Main / Resource / Sideboard / etc.) driven by format.deckRules
## - Live Cost/Level curve histogram + live legal/draft validation
## - Save to Nakama (`tcg_deck_save`), Load/Delete saved decks, Export/Import JSON
## - One-click "Test vs Bot" / "Test Hotseat" launch straight into Tabletop!

signal launch_deck_match(pack_id: String, format_id: String, deck_id: String, mode: String, deck_data: Dictionary)

var session: TcgSession
var i18n: TcgI18n
var assets: PackAssetLoader
var cosmetics: CosmeticsManager

const CATALOG_PAGE_SIZE := 40
var _catalog_page := 0
var _search_timer := Timer.new()
var _prev_btn := Button.new()
var _next_btn := Button.new()
var _page_label := Label.new()
var _delete_btn := Button.new()
var _save_btn: Button
var _save_in_flight: bool = false
var _delete_in_flight: bool = false
var _expected_list_req_id: int = 0
var _localized_buttons := {}
var _dtitle_lbl: Label
var _saved_lbl: Label
var _clear_btn: Button
var _hs_btn: Button
var _json_mode := ""
var _status_state := "select_pack"
var _status_args: Array = []
var _pack_load_token := 0
var _revision := 0
var _list_token := 0
var _pack_id: String = ""
var _indexed_pack_id: String = ""
var _catalog_entries: Array = []
var _filtered_entries: Array = []
var _filter_dirty := true
var _format_id: String = ""
var _deck_id: String = ""
var _sections: Dictionary = {} # sectionId -> Array[String]
var _active_section_id: String = "main"
var _format_meta: Dictionary = {}
var _saved_decks: Array = []

var _search_edit: LineEdit
var _color_opt: OptionButton
var _type_opt: OptionButton
var _format_opt: OptionButton
var _section_opt: OptionButton
var _deck_name_edit: LineEdit
var _catalog_scroll: ScrollContainer
var _catalog_grid: GridContainer
var _deck_list_box: VBoxContainer
var _deck_panel: PanelContainer
var _saved_list: ItemList
var _curve_label: Label
var _status_label: Label
var _json_dialog: AcceptDialog
var _json_edit: TextEdit
var _json_copy_btn: Button
var _json_paste_btn: Button
var _json_preview_lbl: Label
var _last_copied_json: String = ""
var _delete_dialog: ConfirmationDialog
var _delete_opener: Control = null
var _inspector: InspectorPanel

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if session != null and not session.rpc_error.is_connected(_on_rpc_error):
			session.rpc_error.connect(_on_rpc_error)
		if session != null and not session.socket_connected.is_connected(_on_socket_connected):
			session.socket_connected.connect(_on_socket_connected)
		if session != null and not session.socket_disconnected.is_connected(_on_socket_disconnected):
			session.socket_disconnected.connect(_on_socket_disconnected)
		if assets != null and not assets.textures_cleared.is_connected(refresh_locale):
			assets.textures_cleared.connect(refresh_locale)
		if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
			cosmetics.cosmetics_changed.connect(_apply_theme_from_cosmetics)
	elif what == NOTIFICATION_EXIT_TREE:
		if _search_timer != null:
			_search_timer.stop()
		if session != null and session.rpc_error.is_connected(_on_rpc_error):
			session.rpc_error.disconnect(_on_rpc_error)
		if session != null and session.socket_connected.is_connected(_on_socket_connected):
			session.socket_connected.disconnect(_on_socket_connected)
		if session != null and session.socket_disconnected.is_connected(_on_socket_disconnected):
			session.socket_disconnected.disconnect(_on_socket_disconnected)
		if assets != null and assets.textures_cleared.is_connected(refresh_locale):
			assets.textures_cleared.disconnect(refresh_locale)
		if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
			cosmetics.cosmetics_changed.disconnect(_apply_theme_from_cosmetics)

func _build_ui() -> void:
	var root := HBoxContainer.new()
	root.set_anchors_preset(Control.PRESET_FULL_RECT)
	root.add_theme_constant_override("separation", 8)
	add_child(root)

	# Left: Searchable Catalog Grid
	var left_v := VBoxContainer.new()
	left_v.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	left_v.size_flags_vertical = Control.SIZE_EXPAND_FILL
	left_v.add_theme_constant_override("separation", 6)
	root.add_child(left_v)

	var filter_bar := HBoxContainer.new()
	filter_bar.add_theme_constant_override("separation", 6)

	_search_edit = LineEdit.new()
	_search_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_search_edit.placeholder_text = "Search card name, ID, trait, or effect text (EN/JA/ZH)..."
	TcgThemeFactory.style_input(_search_edit)
	_search_timer.one_shot = true
	_search_timer.wait_time = 0.15
	_search_timer.timeout.connect(_reset_catalog)
	add_child(_search_timer)
	_search_edit.text_changed.connect(func(_t: String): _search_timer.start())
	filter_bar.add_child(_search_edit)

	_color_opt = OptionButton.new()
	_color_opt.clip_text = true
	_color_opt.fit_to_longest_item = false
	_color_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_color_opt.custom_minimum_size = Vector2(92, 0)
	TcgThemeFactory.style_option(_color_opt)
	_color_opt.add_item("All Colors")
	_color_opt.item_selected.connect(func(_i: int) -> void: _reset_catalog())
	filter_bar.add_child(_color_opt)

	_type_opt = OptionButton.new()
	_type_opt.clip_text = true
	_type_opt.fit_to_longest_item = false
	_type_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_type_opt.custom_minimum_size = Vector2(92, 0)
	TcgThemeFactory.style_option(_type_opt)
	_type_opt.add_item("All Types")
	_type_opt.item_selected.connect(func(_i: int) -> void: _reset_catalog())
	filter_bar.add_child(_type_opt)

	_section_opt = OptionButton.new()
	_section_opt.clip_text = true
	_section_opt.fit_to_longest_item = false
	_section_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_section_opt.custom_minimum_size = Vector2(92, 0)
	TcgThemeFactory.style_option(_section_opt)
	_section_opt.item_selected.connect(_on_section_changed)
	filter_bar.add_child(_section_opt)

	left_v.add_child(filter_bar)
	var pages := HBoxContainer.new()
	_prev_btn.text = "Prev"
	_next_btn.text = "Next"
	TcgThemeFactory.style_button(_prev_btn, false)
	TcgThemeFactory.style_button(_next_btn, false)
	_prev_btn.pressed.connect(_change_page.bind(-1))
	_next_btn.pressed.connect(_change_page.bind(1))
	pages.add_child(_prev_btn)
	pages.add_child(_page_label)
	pages.add_child(_next_btn)
	left_v.add_child(pages)

	_catalog_scroll = ScrollContainer.new()
	_catalog_scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_catalog_scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_catalog_scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_catalog_scroll.follow_focus = true
	_catalog_scroll.resized.connect(_update_catalog_columns)
	_catalog_grid = GridContainer.new()
	_catalog_grid.columns = 4
	_catalog_grid.add_theme_constant_override("h_separation", 8)
	_catalog_grid.add_theme_constant_override("v_separation", 8)
	_catalog_scroll.add_child(_catalog_grid)
	left_v.add_child(_catalog_scroll)

	# Middle: Current Deck List + Curve + Actions
	_deck_panel = PanelContainer.new()
	_deck_panel.custom_minimum_size = Vector2(310, 0)
	resized.connect(func() -> void:
		if size.x > 0.0:
			_deck_panel.custom_minimum_size = Vector2(260, 0) if size.x < 1200.0 else Vector2(310, 0)
	)
	_deck_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.panel_bg(), TcgThemeFactory.border_subtle(), 8, 1, 10),
	)
	var dv := VBoxContainer.new()
	dv.add_theme_constant_override("separation", 8)
	_deck_panel.add_child(dv)
	root.add_child(_deck_panel)

	var dtitle := Label.new()
	dtitle.text = "DECK BUILDER"
	dtitle.add_theme_font_size_override("font_size", 12)
	dtitle.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_dtitle_lbl = dtitle
	dv.add_child(dtitle)

	_format_opt = OptionButton.new()
	_format_opt.clip_text = true
	_format_opt.fit_to_longest_item = false
	_format_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_format_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_format_opt)
	_format_opt.item_selected.connect(_on_format_changed)
	dv.add_child(_format_opt)

	_deck_name_edit = LineEdit.new()
	_deck_name_edit.text = "New Custom Deck"
	_deck_name_edit.placeholder_text = "Deck Name"
	TcgThemeFactory.style_input(_deck_name_edit)
	dv.add_child(_deck_name_edit)
	_deck_name_edit.text_changed.connect(func(_name: String): _mark_dirty())

	_status_label = Label.new()
	_status_label.text = "Select a pack in Lobby to begin"
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_status_label.add_theme_font_size_override("font_size", 11)
	_status_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	dv.add_child(_status_label)

	_curve_label = Label.new()
	_curve_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_curve_label.add_theme_font_size_override("font_size", 11)
	_curve_label.add_theme_color_override("font_color", Color("#93c5fd"))
	dv.add_child(_curve_label)

	var dscroll := ScrollContainer.new()
	dscroll.custom_minimum_size = Vector2(0, 180)
	dscroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	dscroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	dscroll.follow_focus = true
	_deck_list_box = VBoxContainer.new()
	_deck_list_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_deck_list_box.add_theme_constant_override("separation", 4)
	dscroll.add_child(_deck_list_box)
	dv.add_child(dscroll)

	var save_row := HBoxContainer.new()
	save_row.add_theme_constant_override("separation", 6)
	var save_btn := Button.new()
	save_btn.text = "Save Deck"
	save_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	save_btn.clip_text = true
	save_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(save_btn, true)
	save_btn.pressed.connect(save_current_deck)
	_save_btn = save_btn
	save_row.add_child(save_btn)

	var clear_btn := Button.new()
	clear_btn.text = "Clear"
	clear_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	clear_btn.clip_text = true
	clear_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(clear_btn, false)
	clear_btn.pressed.connect(_clear_deck)
	_clear_btn = clear_btn
	save_row.add_child(clear_btn)
	_delete_btn.text = "Delete Deck"
	_delete_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_delete_btn.clip_text = true
	_delete_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_delete_btn.disabled = true
	TcgThemeFactory.style_button(_delete_btn, false)
	_delete_btn.pressed.connect(_open_delete_dialog)
	save_row.add_child(_delete_btn)
	dv.add_child(save_row)

	var io_row := HBoxContainer.new()
	io_row.add_theme_constant_override("separation", 6)
	var exp_btn := Button.new()
	exp_btn.text = "Export JSON"
	exp_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	exp_btn.clip_text = true
	exp_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(exp_btn, false)
	exp_btn.pressed.connect(_open_export_dialog)
	io_row.add_child(exp_btn)

	var imp_btn := Button.new()
	imp_btn.text = "Import JSON"
	imp_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	imp_btn.clip_text = true
	imp_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(imp_btn, false)
	imp_btn.pressed.connect(_open_import_dialog)
	io_row.add_child(imp_btn)
	dv.add_child(io_row)

	var play_row := HBoxContainer.new()
	play_row.add_theme_constant_override("separation", 6)
	var bot_btn := Button.new()
	bot_btn.text = "Test vs Bot"
	bot_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	bot_btn.clip_text = true
	bot_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(bot_btn, true)
	bot_btn.pressed.connect(func() -> void: _launch_test("bot"))
	play_row.add_child(bot_btn)

	var hs_btn := Button.new()
	hs_btn.text = "Test Hotseat"
	hs_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	hs_btn.clip_text = true
	hs_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(hs_btn, false)
	hs_btn.pressed.connect(func() -> void: _launch_test("hotseat"))
	_hs_btn = hs_btn
	play_row.add_child(hs_btn)
	dv.add_child(play_row)

	var saved_lbl := Label.new()
	saved_lbl.text = "SAVED DECKS"
	saved_lbl.add_theme_font_size_override("font_size", 11)
	saved_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	_saved_lbl = saved_lbl
	dv.add_child(saved_lbl)

	_saved_list = ItemList.new()
	_saved_list.custom_minimum_size = Vector2(0, 72)
	TcgThemeFactory.style_list(_saved_list)
	_saved_list.item_selected.connect(_on_saved_deck_selected)
	dv.add_child(_saved_list)

	# Right: Card Inspector
	_inspector = InspectorPanel.new()
	_inspector.set_read_only(true)
	root.add_child(_inspector)
	_search_edit.focus_neighbor_right = _search_edit.get_path_to(_color_opt)
	_search_edit.focus_neighbor_bottom = _search_edit.get_path_to(_prev_btn)
	_color_opt.focus_neighbor_left = _color_opt.get_path_to(_search_edit)
	_color_opt.focus_neighbor_right = _color_opt.get_path_to(_type_opt)
	_color_opt.focus_neighbor_bottom = _color_opt.get_path_to(_next_btn)
	_type_opt.focus_neighbor_left = _type_opt.get_path_to(_color_opt)
	_type_opt.focus_neighbor_right = _type_opt.get_path_to(_section_opt)
	_type_opt.focus_neighbor_bottom = _type_opt.get_path_to(_next_btn)
	_section_opt.focus_neighbor_left = _section_opt.get_path_to(_type_opt)
	_section_opt.focus_neighbor_right = _section_opt.get_path_to(_format_opt)
	_section_opt.focus_neighbor_bottom = _section_opt.get_path_to(_next_btn)
	_prev_btn.focus_neighbor_top = _prev_btn.get_path_to(_search_edit)
	_prev_btn.focus_neighbor_right = _prev_btn.get_path_to(_next_btn)
	_next_btn.focus_neighbor_left = _next_btn.get_path_to(_prev_btn)
	_next_btn.focus_neighbor_top = _next_btn.get_path_to(_color_opt)
	_next_btn.focus_neighbor_right = _next_btn.get_path_to(_deck_name_edit)
	_format_opt.focus_neighbor_left = _format_opt.get_path_to(_section_opt)
	_format_opt.focus_neighbor_bottom = _format_opt.get_path_to(_deck_name_edit)
	_format_opt.focus_neighbor_right = _format_opt.get_path_to(_inspector._card_text)
	_deck_name_edit.focus_neighbor_left = _deck_name_edit.get_path_to(_section_opt)
	_deck_name_edit.focus_neighbor_top = _deck_name_edit.get_path_to(_format_opt)
	_deck_name_edit.focus_neighbor_bottom = _deck_name_edit.get_path_to(_saved_list)
	_saved_list.focus_neighbor_top = _saved_list.get_path_to(_deck_name_edit)
	_inspector._card_text.focus_neighbor_left = _inspector._card_text.get_path_to(_format_opt)
	_localized_buttons = {"save": save_btn, "delete": _delete_btn, "export": exp_btn,
		"import": imp_btn, "test_bot": bot_btn, "test_hotseat": _hs_btn,
		"clear": _clear_btn, "prev": _prev_btn, "next": _next_btn}

	# JSON Import/Export dialog
	_json_dialog = AcceptDialog.new()
	_json_dialog.title = "Deck JSON"
	_json_dialog.min_size = Vector2i(540, 410)
	TcgThemeFactory.style_dialog(_json_dialog)
	var json_box := VBoxContainer.new()
	json_box.add_theme_constant_override("separation", 6)
	var json_btns := HBoxContainer.new()
	json_btns.add_theme_constant_override("separation", 8)
	_json_copy_btn = Button.new()
	_json_copy_btn.text = "Copy JSON"
	TcgThemeFactory.style_button(_json_copy_btn, false)
	_json_copy_btn.pressed.connect(_on_copy_json_pressed)
	json_btns.add_child(_json_copy_btn)
	_json_paste_btn = Button.new()
	_json_paste_btn.text = "Paste JSON"
	TcgThemeFactory.style_button(_json_paste_btn, false)
	_json_paste_btn.pressed.connect(_on_paste_json_pressed)
	json_btns.add_child(_json_paste_btn)
	json_box.add_child(json_btns)
	_json_edit = TextEdit.new()
	_json_edit.custom_minimum_size = Vector2(500, 270)
	_json_edit.size_flags_vertical = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_text_edit(_json_edit)
	_json_edit.text_changed.connect(_update_json_preview)
	json_box.add_child(_json_edit)
	_json_preview_lbl = Label.new()
	_json_preview_lbl.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_json_preview_lbl.add_theme_font_size_override("font_size", 11)
	_json_preview_lbl.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	json_box.add_child(_json_preview_lbl)
	_json_dialog.add_child(json_box)
	_json_dialog.confirmed.connect(_on_json_dialog_confirmed)
	_json_dialog.canceled.connect(_restore_json_opener_focus)
	add_child(_json_dialog)

	_delete_dialog = ConfirmationDialog.new()
	_delete_dialog.title = "Delete Saved Deck?"
	TcgThemeFactory.style_dialog(_delete_dialog)
	var cancel_btn := _delete_dialog.get_cancel_button()
	if cancel_btn != null:
		TcgThemeFactory.style_button(cancel_btn, false)
	_delete_dialog.confirmed.connect(func() -> void:
		delete_current_deck()
		_restore_delete_opener_focus()
	)
	_delete_dialog.canceled.connect(_restore_delete_opener_focus)
	add_child(_delete_dialog)

func bind_services(
	p_session: TcgSession,
	p_i18n: TcgI18n,
	p_assets: PackAssetLoader,
	p_cosmetics: CosmeticsManager
) -> void:
	if session != null and session.rpc_error.is_connected(_on_rpc_error):
		session.rpc_error.disconnect(_on_rpc_error)
	if session != null and session.socket_connected.is_connected(_on_socket_connected):
		session.socket_connected.disconnect(_on_socket_connected)
	if session != null and session.socket_disconnected.is_connected(_on_socket_disconnected):
		session.socket_disconnected.disconnect(_on_socket_disconnected)
	session = p_session
	if session != null:
		session.rpc_error.connect(_on_rpc_error)
		session.socket_connected.connect(_on_socket_connected)
		session.socket_disconnected.connect(_on_socket_disconnected)
	i18n = p_i18n
	if assets and assets.textures_cleared.is_connected(refresh_locale):
		assets.textures_cleared.disconnect(refresh_locale)
	assets = p_assets
	if assets:
		assets.textures_cleared.connect(refresh_locale)
	if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
		cosmetics.cosmetics_changed.disconnect(_apply_theme_from_cosmetics)
	cosmetics = p_cosmetics
	if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
		cosmetics.cosmetics_changed.connect(_apply_theme_from_cosmetics)
	_inspector.configure(i18n, assets, cosmetics)
	_apply_theme_from_cosmetics()
	refresh_locale()

func _apply_theme_from_cosmetics() -> void:
	if cosmetics != null:
		TcgThemeFactory.apply_cosmetics(cosmetics)
	if _deck_panel != null:
		_deck_panel.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(TcgThemeFactory.panel_bg(), TcgThemeFactory.border_subtle(), 8, 1, 10),
		)
	if _dtitle_lbl != null:
		_dtitle_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	if _saved_lbl != null:
		_saved_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		_saved_lbl.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	if _json_preview_lbl != null:
		_json_preview_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		_json_preview_lbl.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	if _search_edit != null:
		TcgThemeFactory.style_input(_search_edit)
	if _deck_name_edit != null:
		TcgThemeFactory.style_input(_deck_name_edit)
	for opt in [_color_opt, _type_opt, _section_opt, _format_opt]:
		if opt != null and is_instance_valid(opt):
			TcgThemeFactory.style_option(opt)
	if _saved_list != null:
		TcgThemeFactory.style_list(_saved_list)
	for bkey in _localized_buttons:
		var btn: Button = _localized_buttons[bkey]
		if btn != null and is_instance_valid(btn):
			TcgThemeFactory.style_button(btn, bkey == "save" or bkey == "test_bot")
	_refresh_status_label()
	if _pack_id != "":
		_render_deck_list()

func load_pack(pack_id: String) -> void:
	_pack_load_token += 1
	_save_in_flight = false
	_delete_in_flight = false
	if _save_btn != null:
		_save_btn.disabled = false
	_pack_id = pack_id
	_indexed_pack_id = ""
	_catalog_entries = []
	_filtered_entries = []
	_filter_dirty = true
	_deck_id = ""
	_sections = {}
	_saved_decks = []
	_saved_list.clear()
	_format_meta = {}
	_format_id = ""
	_active_section_id = "main"
	_section_opt.clear()
	_format_opt.clear()
	_update_delete_btn()
	_inspector.clear_inspection()
	_deck_name_edit.text = _tr("deck.default_name", "New Custom Deck")
	_search_timer.stop()
	_search_edit.clear()
	var pack := assets.get_pack(pack_id) if assets else {}
	var manifest := TcgUtils.as_dict(pack.get("manifest"))
	var formats := TcgUtils.as_array(manifest.get("formats")).filter(func(f): return f is Dictionary)
	for f in formats:
		var fname := i18n.resolve_text(f.get("name", f.get("formatId", ""))) if i18n else str(f.get("formatId", ""))
		_format_opt.add_item(fname)
		_format_opt.set_item_metadata(_format_opt.item_count - 1, f)
	if formats.size() > 0:
		_on_format_changed(0)
	elif pack.is_empty():
		_status_state = "loading_pack"
		_status_args = []
		_refresh_status_label()
		_render_deck_list()
	else:
		_mark_dirty()
		_render_deck_list()
	if not assets:
		_reset_catalog()
		return

	# Populate filter dropdowns from pre-indexed catalog
	_rebuild_catalog_index()
	var preload_ids: Array = []
	for entry in _catalog_entries:
		preload_ids.append(entry["cid"])
	if not preload_ids.is_empty():
		assets.queue_pack_art_preload(_pack_id, preload_ids, 6)
	var colors_set := {}
	var types_set := {}
	for entry in _catalog_entries:
		types_set[entry["type"]] = true
		for col in entry["colors"]:
			colors_set[str(col)] = true
	_color_opt.clear()
	_color_opt.add_item(_tr("deck.all_colors", "All Colors"))
	var sorted_colors := colors_set.keys()
	sorted_colors.sort()
	for c in sorted_colors:
		_color_opt.add_item(str(c))

	_type_opt.clear()
	_type_opt.add_item(_tr("deck.all_types", "All Types"))
	var sorted_types := types_set.keys()
	sorted_types.sort()
	for t in sorted_types:
		_type_opt.add_item(str(t))

	_reset_catalog()
	refresh_saved_decks()

func _tr(key: String, fallback: String) -> String:
	return i18n.tr_key(key) if i18n != null else fallback

func _refresh_status_label() -> void:
	var status_col := TcgThemeFactory.text_muted()
	_status_label.tooltip_text = ""
	match _status_state:
		"select_pack":
			_status_label.text = _tr("deck.select_pack_hint", "Select a pack in Lobby to begin")
		"dirty":
			var errors := validate_local_deck()
			_status_label.text = _tr("deck.unsaved_draft", "Unsaved draft") + (": " + errors[0] if not errors.is_empty() else "")
			_status_label.tooltip_text = "\n".join(errors)
			status_col = TcgThemeFactory.GLOW_LINK
		"unknown_section":
			_status_label.text = _tr("deck.err_unknown_section", "Unknown section: %s") % _status_args
			status_col = Color("#fca5a5")
		"section_full":
			_status_label.text = _tr("deck.err_section_full", "Section full: %s") % _status_args
			status_col = Color("#fca5a5")
		"invalid_json":
			_status_label.text = _tr("deck.err_invalid_json", "Invalid deck JSON format.")
			status_col = Color("#fca5a5")
		"pack_mismatch":
			_status_label.text = _tr("deck.err_pack_mismatch", "Import rejected: packId mismatch (%s != %s)") % _status_args
			status_col = Color("#fca5a5")
		"saved_legal":
			_status_label.text = _tr("deck.saved_status", "Saved [%s] — %s") % [_status_args[0], _tr("deck.legal", "LEGAL")]
			status_col = TcgThemeFactory.GLOW_LEGAL
		"saved_draft":
			var detail_msg := str(_status_args[0]) if not _status_args.is_empty() and str(_status_args[0]) != "" else _tr("deck.incomplete", "Incomplete")
			_status_label.text = "%s: %s" % [_tr("deck.draft", "DRAFT / INCOMPLETE"), detail_msg]
			status_col = TcgThemeFactory.GLOW_LINK
		"loaded_draft":
			_status_label.text = _tr("deck.saved_draft_status", "Saved — %s") % _tr("deck.draft", "DRAFT / INCOMPLETE")
			status_col = TcgThemeFactory.GLOW_LINK
		"deleted":
			_status_label.text = _tr("deck.deleted_status", "Deck deleted · Unsaved draft")
		"saving":
			_status_label.text = _tr("deck.saving", "Saving deck...")
		"loading_pack":
			_status_label.text = _tr("deck.loading_pack", "Loading pack catalog...")
		"retry_decks":
			_status_label.text = _tr("deck.retry_decks", "Failed to load saved decks (%s)") % (_status_args[0] if not _status_args.is_empty() else "")
			status_col = Color("#fca5a5")
		"save_failed":
			_status_label.text = _tr("deck.save_failed", "⚠ Save failed: %s") % (_status_args[0] if not _status_args.is_empty() else "")
			status_col = Color("#fca5a5")
		"delete_failed":
			_status_label.text = _tr("deck.delete_failed", "⚠ Delete failed: %s") % (_status_args[0] if not _status_args.is_empty() else "")
			status_col = Color("#fca5a5")
		"card_err":
			if _status_args.size() >= 3 and _status_args[0] is Dictionary:
				_status_label.text = _card_error(_status_args[0], str(_status_args[1]), int(_status_args[2]))
			status_col = Color("#fca5a5")
	_status_label.add_theme_color_override("font_color", status_col)

func _on_socket_connected() -> void:
	if _pack_id != "" and (_status_state == "retry_decks" or _saved_decks.is_empty()):
		refresh_saved_decks()

func _on_socket_disconnected() -> void:
	if _save_in_flight:
		_save_in_flight = false
		if _save_btn != null:
			_save_btn.disabled = false
	if _delete_in_flight:
		_delete_in_flight = false
		_update_delete_btn()

func _on_rpc_error(rpc_id: String, msg: String) -> void:
	if rpc_id == "tcg_deck_save":
		_save_in_flight = false
		if _save_btn != null:
			_save_btn.disabled = false
		_status_state = "save_failed"
		_status_args = [msg]
		_refresh_status_label()
	elif rpc_id == "tcg_deck_delete":
		_delete_in_flight = false
		_update_delete_btn()
		_status_state = "delete_failed"
		_status_args = [msg]
		_refresh_status_label()
	elif rpc_id == "tcg_deck_list":
		if session != null and session.last_error_req_id > 0 and _expected_list_req_id != 0 and session.last_error_req_id != _expected_list_req_id:
			return
		_status_state = "retry_decks"
		_status_args = [msg]
		_refresh_status_label()

func refresh_locale() -> void:
	if not i18n:
		return
	for key in _localized_buttons:
		_localized_buttons[key].text = i18n.tr_key("deck." + str(key))
		var tip_key := "deck.tooltip_" + str(key)
		var tip_txt := i18n.tr_key(tip_key)
		_localized_buttons[key].tooltip_text = tip_txt if tip_txt != tip_key else _localized_buttons[key].text
	_dtitle_lbl.text = i18n.tr_key("deck.title")
	_saved_lbl.text = i18n.tr_key("deck.saved_decks")
	_search_edit.placeholder_text = i18n.tr_key("deck.search_placeholder")
	_search_edit.tooltip_text = i18n.tr_key("deck.tooltip_search")
	_color_opt.tooltip_text = i18n.tr_key("deck.tooltip_color")
	_type_opt.tooltip_text = i18n.tr_key("deck.tooltip_type")
	_section_opt.tooltip_text = i18n.tr_key("deck.tooltip_section")
	_format_opt.tooltip_text = i18n.tr_key("deck.tooltip_format")
	_deck_name_edit.placeholder_text = i18n.tr_key("deck.name_placeholder")
	_deck_name_edit.tooltip_text = i18n.tr_key("deck.tooltip_name")
	_saved_list.tooltip_text = i18n.tr_key("deck.tooltip_saved_list")
	if _deck_name_edit.text in ["New Custom Deck", "新規カスタムデッキ", "新自定义卡组"]:
		_deck_name_edit.text = i18n.tr_key("deck.default_name")
	if _color_opt.item_count > 0:
		_color_opt.set_item_text(0, i18n.tr_key("deck.all_colors"))
	if _type_opt.item_count > 0:
		_type_opt.set_item_text(0, i18n.tr_key("deck.all_types"))
	for i in range(_format_opt.item_count):
		var meta: Variant = _format_opt.get_item_metadata(i)
		if meta is Dictionary:
			_format_opt.set_item_text(i, i18n.resolve_text(meta.get("name", meta.get("formatId", ""))))
	var rules := _rules()
	for i in range(min(_section_opt.item_count, rules.size())):
		var rule: Dictionary = rules[i]
		var sid := TcgUtils.as_string(rule.get("sectionId"), "main")
		var sec_label := i18n.resolve_text(rule.get("label", sid)) if rule.has("label") else sid
		if sec_label == "":
			sec_label = sid
		_section_opt.set_item_text(i, i18n.tr_key("deck.section_option") % [sec_label, TcgUtils.as_int(rule.get("minCards")), TcgUtils.as_int(rule.get("maxCards"), 99)])
	_refresh_status_label()
	if _delete_dialog != null:
		_delete_dialog.title = i18n.tr_key("deck.confirm_delete_title")
		var ok_btn := _delete_dialog.get_ok_button()
		if ok_btn != null:
			ok_btn.text = i18n.tr_key("deck.confirm_delete_ok")
	if _json_mode == "export":
		_json_dialog.title = i18n.tr_key("deck.export_title")
	elif _json_mode == "import":
		_json_dialog.title = i18n.tr_key("deck.import_title")
	else:
		_json_dialog.title = i18n.tr_key("deck.json_title")
	if _json_copy_btn != null:
		_json_copy_btn.text = i18n.tr_key("deck.copy_json")
		_json_copy_btn.tooltip_text = i18n.tr_key("deck.tooltip_copy_json")
	if _json_paste_btn != null:
		_json_paste_btn.text = i18n.tr_key("deck.paste_json")
		_json_paste_btn.tooltip_text = i18n.tr_key("deck.tooltip_paste_json")
	_update_json_preview()
	_inspector.refresh_locale()
	if _pack_id != "":
		_render_catalog()
		_render_deck_list()

func _on_format_changed(idx: int) -> void:
	var meta: Variant = _format_opt.get_item_metadata(idx)
	if not (meta is Dictionary):
		return
	_format_meta = meta
	_format_id = TcgUtils.as_nonempty_string(meta.get("formatId"))
	_section_opt.clear()
	_active_section_id = "main"
	for rule in _rules():
		var sid := TcgUtils.as_string(rule.get("sectionId"), "main")
		var sec_label := i18n.resolve_text(rule.get("label", sid)) if (i18n != null and rule.has("label")) else sid
		if sec_label == "":
			sec_label = sid
		_section_opt.add_item(_tr("deck.section_option", "Section: %s (%d-%d)") % [sec_label, TcgUtils.as_int(rule.get("minCards")), TcgUtils.as_int(rule.get("maxCards"), 99)])
		_section_opt.set_item_metadata(_section_opt.item_count - 1, sid)
		if _section_opt.item_count == 1:
			_active_section_id = sid
	_apply_sections(_sections)
	_mark_dirty()
	_render_deck_list()

func _rules() -> Array:
	var rules := TcgUtils.as_dict(_format_meta.get("deckRules"))
	return TcgUtils.as_array(rules.get("sections")).filter(func(r): return r is Dictionary)

func _apply_sections(source: Dictionary) -> void:
	var rules := _rules()
	_sections = {}
	var ids := source.keys() if rules.is_empty() else rules.map(func(r): return TcgUtils.as_string(r.get("sectionId"), "main"))
	for sid in ids:
		_sections[sid] = TcgUtils.as_array(source.get(sid)).filter(func(id): return TcgUtils.as_nonempty_string(id) != "")

func _select_format_by_id(id: String) -> void:
	if id == "":
		return
	for idx in range(_format_opt.item_count):
		if _format_opt.get_item_metadata(idx).get("formatId") == id:
			_format_opt.select(idx)
			_on_format_changed(idx)
			return

func _on_section_changed(idx: int) -> void:
	var sid: Variant = _section_opt.get_item_metadata(idx)
	if sid is String:
		_active_section_id = sid

func _reset_catalog() -> void:
	_filter_dirty = true
	_catalog_page = 0
	_render_catalog()

func _change_page(delta: int) -> void:
	var focus_owner: Control = get_viewport().gui_get_focus_owner() if is_inside_tree() and get_viewport() != null else null
	var was_paging_focus := focus_owner == _prev_btn or focus_owner == _next_btn
	_catalog_page += delta
	_render_catalog()
	if was_paging_focus and focus_owner != null and focus_owner.disabled:
		if focus_owner == _prev_btn and not _next_btn.disabled and _next_btn.is_visible_in_tree():
			_next_btn.grab_focus()
		elif focus_owner == _next_btn and not _prev_btn.disabled and _prev_btn.is_visible_in_tree():
			_prev_btn.grab_focus()
		elif _catalog_grid != null and _catalog_grid.get_child_count() > 0:
			var first_card := _catalog_grid.get_child(0) as Control
			if first_card != null and first_card.focus_mode != Control.FOCUS_NONE:
				first_card.grab_focus()
		elif _search_edit != null and _search_edit.is_visible_in_tree():
			_search_edit.grab_focus()

func _rebuild_catalog_index() -> void:
	_catalog_entries = []
	_indexed_pack_id = _pack_id
	_filter_dirty = true
	if _pack_id == "" or assets == null:
		return
	for card in assets.list_cards(_pack_id):
		if not (card is Dictionary):
			continue
		var cid := TcgUtils.as_nonempty_string(card.get("cardId"))
		if cid == "" or TcgUtils.as_bool(card.get("isToken")):
			continue
		_catalog_entries.append({
			"card": card,
			"cid": cid,
			"type": str(card.get("cardType", "")),
			"colors": TcgUtils.as_array(card.get("colors")),
			"search_blob": _build_search_blob(card, cid),
		})

func _build_search_blob(card: Dictionary, cid: String) -> String:
	var parts := PackedStringArray([cid.to_lower()])
	var name_val: Variant = card.get("name")
	if name_val is Dictionary:
		for k in name_val:
			parts.append(str(name_val[k]).to_lower())
	elif name_val != null:
		parts.append(str(name_val).to_lower())
	var text_val: Variant = card.get("text")
	if text_val is Dictionary:
		for k in text_val:
			parts.append(str(text_val[k]).to_lower())
	for tr in TcgUtils.as_array(card.get("traits")):
		parts.append(str(tr).to_lower())
	return "\n".join(parts)

func _update_catalog_columns() -> void:
	if _catalog_scroll == null or _catalog_grid == null:
		return
	var w := _catalog_scroll.size.x
	if w <= 0.0:
		return
	var cols := maxi(2, int(floor((w - 6.0) / 124.0)))
	if _catalog_grid.columns != cols:
		_catalog_grid.columns = cols

func _render_catalog() -> void:
	_update_catalog_columns()
	for c in _catalog_grid.get_children():
		_catalog_grid.remove_child(c)
		c.queue_free()
	if _pack_id == "" or assets == null or i18n == null or cosmetics == null:
		return
	if _indexed_pack_id != _pack_id:
		_rebuild_catalog_index()
	if _filter_dirty:
		var query := _search_edit.text.strip_edges().to_lower()
		var color_filter := "" if _color_opt.selected <= 0 else _color_opt.get_item_text(_color_opt.selected)
		var type_filter := "" if _type_opt.selected <= 0 else _type_opt.get_item_text(_type_opt.selected)
		_filtered_entries = []
		for entry in _catalog_entries:
			if type_filter != "" and entry["type"] != type_filter:
				continue
			if color_filter != "" and not (entry["colors"] as Array).has(color_filter):
				continue
			if query != "" and (entry["search_blob"] as String).find(query) < 0:
				continue
			_filtered_entries.append(entry)
		_filter_dirty = false

	var pages := maxi(1, ceili(float(_filtered_entries.size()) / CATALOG_PAGE_SIZE))
	_catalog_page = clampi(_catalog_page, 0, pages - 1)
	_prev_btn.disabled = _catalog_page == 0
	_next_btn.disabled = _catalog_page == pages - 1
	_page_label.text = "%d / %d (%d)" % [_catalog_page + 1, pages, _filtered_entries.size()]
	var scroll := _catalog_grid.get_parent() as ScrollContainer
	if scroll != null:
		scroll.scroll_vertical = 0
	var start := _catalog_page * CATALOG_PAGE_SIZE
	for entry in _filtered_entries.slice(start, start + CATALOG_PAGE_SIZE):
		var card: Dictionary = entry["card"]
		var cid: String = entry["cid"]
		var fake_entity := {
			"ref": {"entityId": "cat-" + cid},
			"cardId": cid,
			"entityKind": "card",
			"orientation": "active",
			"stats": card.get("stats", {}),
			"counters": {},
			"attachments": [],
		}
		var cv := CardView.new()
		cv.setup(_pack_id, fake_entity, i18n, assets, cosmetics, false, false, [], false, false, false)
		cv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: _inspector.inspect_card(_pack_id, e, m))
		cv.card_clicked.connect(func(e: Dictionary, m: Dictionary) -> void:
			_inspector.inspect_card(_pack_id, e, m)
			add_card_to_deck(cid)
		)
		_catalog_grid.add_child(cv)
	_wire_catalog_focus_neighbors()

func _wire_catalog_focus_neighbors() -> void:
	if _catalog_grid == null:
		return
	var cards: Array[Control] = []
	for child in _catalog_grid.get_children():
		if child is Control and child.focus_mode != Control.FOCUS_NONE:
			cards.append(child)
	var cols := maxi(1, _catalog_grid.columns)
	var top_fallback: Control = _prev_btn if not _prev_btn.disabled else (_next_btn if not _next_btn.disabled else _search_edit)
	if not cards.is_empty():
		_prev_btn.focus_neighbor_bottom = _prev_btn.get_path_to(cards[0])
		_next_btn.focus_neighbor_bottom = _next_btn.get_path_to(cards[mini(cols - 1, cards.size() - 1)])
	else:
		_prev_btn.focus_neighbor_bottom = NodePath("")
		_next_btn.focus_neighbor_bottom = NodePath("")
	for idx in range(cards.size()):
		var cur := cards[idx]
		var col := idx % cols
		var top_idx := idx - cols
		var bot_idx := idx + cols
		if col > 0:
			cur.focus_neighbor_left = cur.get_path_to(cards[idx - 1])
		else:
			cur.focus_neighbor_left = cur.get_path_to(cards[idx - 1]) if idx > 0 else NodePath("")
		if col + 1 < cols and idx + 1 < cards.size():
			cur.focus_neighbor_right = cur.get_path_to(cards[idx + 1])
		elif _deck_name_edit != null:
			cur.focus_neighbor_right = cur.get_path_to(_deck_name_edit)
		if top_idx >= 0:
			cur.focus_neighbor_top = cur.get_path_to(cards[top_idx])
		elif top_fallback != null:
			cur.focus_neighbor_top = cur.get_path_to(top_fallback)
		if bot_idx < cards.size():
			cur.focus_neighbor_bottom = cur.get_path_to(cards[bot_idx])
		elif idx + 1 < cards.size():
			cur.focus_neighbor_bottom = cur.get_path_to(cards[cards.size() - 1])
		else:
			cur.focus_neighbor_bottom = NodePath("")

func _card_error(rule: Dictionary, id: String, copies: int) -> String:
	var allowed := TcgUtils.as_array(rule.get("allowedCardTypes"))
	var meta := assets.get_card_meta(_pack_id, id) if assets else {}
	if not allowed.is_empty() and not allowed.has(meta.get("cardType")):
		return _tr("deck.err_type_not_allowed", "%s: card type not allowed") % id
	var limit := TcgUtils.as_int(rule.get("maxCopiesPerCard"), 2147483647)
	var bans := TcgUtils.as_dict(_format_meta.get("banlist"))
	limit = mini(limit, TcgUtils.as_int(bans.get(id), limit))
	if copies > limit:
		return _tr("deck.err_copy_limit", "%s: copy limit %d") % [id, limit]
	return ""

func validate_local_deck() -> Array[String]:
	var errors: Array[String] = []
	for rule in _rules():
		var sid := TcgUtils.as_string(rule.get("sectionId"), "main")
		var cards := TcgUtils.as_array(_sections.get(sid))
		var low := TcgUtils.as_int(rule.get("minCards"))
		var high := TcgUtils.as_int(rule.get("maxCards"), 2147483647)
		if cards.size() < low or cards.size() > high:
			errors.append(_tr("deck.err_section_count", "%s requires %d–%d cards") % [sid, low, high])
		var counts := {}
		for id in cards:
			counts[id] = counts.get(id, 0) + 1
		for id in counts:
			var reason := _card_error(rule, id, counts[id])
			if reason != "":
				errors.append(reason)
	return errors

func _mark_dirty() -> void:
	_revision += 1
	_status_state = "dirty"
	_status_args = []
	_refresh_status_label()

func add_card_to_deck(card_id: String, section_id: String = "") -> void:
	var sec := section_id if section_id != "" else _active_section_id
	var arr := TcgUtils.as_array(_sections.get(sec))
	var rules := _rules()
	if not rules.is_empty() and not rules.any(func(r): return TcgUtils.as_string(r.get("sectionId"), "main") == sec):
		_status_state = "unknown_section"
		_status_args = [sec]
		_refresh_status_label()
		return
	for rule in rules:
		if TcgUtils.as_string(rule.get("sectionId"), "main") != sec:
			continue
		if arr.size() >= TcgUtils.as_int(rule.get("maxCards"), 2147483647):
			_status_state = "section_full"
			_status_args = [sec]
			_refresh_status_label()
			return
		var reason := _card_error(rule, card_id, arr.count(card_id) + 1)
		if reason != "":
			_status_state = "card_err"
			_status_args = [rule.duplicate(true), card_id, arr.count(card_id) + 1]
			_refresh_status_label()
			return
	arr.append(card_id)
	_sections[sec] = arr
	_mark_dirty()
	_render_deck_list()

func remove_card_from_deck(card_id: String, section_id: String) -> void:
	if not _sections.has(section_id):
		return
	var arr: Array = _sections[section_id]
	var pos := arr.find(card_id)
	if pos >= 0:
		arr.remove_at(pos)
		_mark_dirty()
	_render_deck_list()

func export_deck_json() -> String:
	return JSON.stringify({
		"packId": _pack_id,
		"formatId": _format_id,
		"name": _deck_name_edit.text,
		"sections": _sections,
	}, "  ")

func import_deck_json(raw: String) -> bool:
	var parsed: Variant = JSON.parse_string(raw)
	_status_state = "invalid_json"
	_status_args = []
	_refresh_status_label()
	if not (parsed is Dictionary and parsed.get("sections") is Dictionary):
		return false
	var imported_pack := TcgUtils.as_nonempty_string(parsed.get("packId"))
	if _pack_id != "" and imported_pack != "" and imported_pack != _pack_id:
		_status_state = "pack_mismatch"
		_status_args = [imported_pack, _pack_id]
		_refresh_status_label()
		return false
	for cards in parsed["sections"].values():
		if not cards is Array:
			return false
		for id in cards:
			if not id is String or id.strip_edges() == "":
				return false
	_select_format_by_id(TcgUtils.as_nonempty_string(parsed.get("formatId")))
	_deck_id = ""
	_saved_list.deselect_all()
	_apply_sections(parsed["sections"])
	var imported_name := TcgUtils.as_nonempty_string(parsed.get("name"))
	if imported_name != "":
		_deck_name_edit.text = imported_name
	_mark_dirty()
	_render_deck_list()
	_update_delete_btn()
	return true

func _clear_deck() -> void:
	for k in _sections.keys():
		_sections[k] = []
	_deck_id = ""
	_update_delete_btn()
	_mark_dirty()
	_render_deck_list()

func _deck_preview(card_id: String, title: String, meta: Dictionary) -> Button:
	var preview := Button.new()
	preview.custom_minimum_size = Vector2(40, 54)
	preview.size_flags_vertical = Control.SIZE_SHRINK_CENTER
	preview.tooltip_text = title
	preview.mouse_default_cursor_shape = Control.CURSOR_POINTING_HAND
	var texture := assets.get_card_texture(_pack_id, card_id) if assets else null
	if texture == null:
		preview.text = "?"
	else:
		var image := TextureRect.new()
		image.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
		image.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
		image.texture = texture
		image.mouse_filter = Control.MOUSE_FILTER_IGNORE
		preview.add_child(image)
		image.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	var entity := {"cardId": card_id, "stats": meta.get("stats", {})}
	var inspect := _inspector.inspect_card.bind(_pack_id, entity, meta)
	preview.mouse_entered.connect(inspect)
	preview.focus_entered.connect(inspect)
	preview.pressed.connect(inspect)
	return preview

func _render_deck_list() -> void:
	var focus_owner: Control = get_viewport().gui_get_focus_owner() if is_inside_tree() and get_viewport() != null else null
	var was_in_deck_box := focus_owner != null and _deck_list_box != null and _deck_list_box.is_ancestor_of(focus_owner)
	var prev_focus_sec := str(focus_owner.get_meta("deck_sec", "")) if was_in_deck_box else ""
	var prev_focus_cid := str(focus_owner.get_meta("deck_cid", "")) if was_in_deck_box else ""
	var prev_focus_kind := str(focus_owner.get_meta("deck_kind", "")) if was_in_deck_box else ""
	var prev_focus_idx := int(focus_owner.get_meta("deck_row_idx", -1)) if was_in_deck_box else -1
	for c in _deck_list_box.get_children():
		_deck_list_box.remove_child(c)
		c.queue_free()
	var cost_bins := {0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0}
	var total := 0
	var row_btns: Array[Array] = []
	var row_counter := 0

	for sec_id in _sections.keys():
		var arr: Array = _sections[sec_id]
		total += arr.size()
		var hdr := Label.new()
		hdr.text = _tr("deck.section_header", "[%s] (%d cards)") % [str(sec_id).to_upper(), arr.size()]
		hdr.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		hdr.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LINK)
		_deck_list_box.add_child(hdr)

		var counts := {}
		for cid in arr:
			counts[cid] = int(counts.get(cid, 0)) + 1
		var keys := counts.keys()
		keys.sort()
		for cid in keys:
			var count := int(counts[cid])
			var meta := assets.get_card_meta(_pack_id, str(cid)) if assets else {}
			var cost_v := clampi(TcgUtils.as_int(meta.get("cost")), 0, 5)
			cost_bins[cost_v] = int(cost_bins[cost_v]) + count

			var row := HBoxContainer.new()
			row.add_theme_constant_override("separation", 4)
			var cname := i18n.resolve_text(meta.get("name", cid)) if i18n else str(cid)
			var title := "%s (%s)" % [cname, str(cid)]
			row.add_child(_deck_preview(str(cid), title, meta))
			var lbl := Label.new()
			lbl.text = "%dx %s" % [count, title]
			lbl.tooltip_text = title
			lbl.clip_text = true
			lbl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
			lbl.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
			lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
			row.add_child(lbl)

			var minus_btn := Button.new()
			minus_btn.text = "-"
			minus_btn.custom_minimum_size = Vector2(32, 32)
			minus_btn.tooltip_text = _tr("deck.card_remove_fmt", "Remove 1 %s") % title
			TcgThemeFactory.style_button(minus_btn, false)
			var cap_cid := str(cid)
			var cap_sec := str(sec_id)
			minus_btn.set_meta("deck_sec", cap_sec)
			minus_btn.set_meta("deck_cid", cap_cid)
			minus_btn.set_meta("deck_kind", "minus")
			minus_btn.set_meta("deck_row_idx", row_counter)
			minus_btn.pressed.connect(func() -> void: remove_card_from_deck(cap_cid, cap_sec))
			row.add_child(minus_btn)

			var plus_btn := Button.new()
			plus_btn.text = "+"
			plus_btn.custom_minimum_size = Vector2(32, 32)
			plus_btn.tooltip_text = _tr("deck.card_add_fmt", "Add 1 %s") % title
			TcgThemeFactory.style_button(plus_btn, false)
			plus_btn.set_meta("deck_sec", cap_sec)
			plus_btn.set_meta("deck_cid", cap_cid)
			plus_btn.set_meta("deck_kind", "plus")
			plus_btn.set_meta("deck_row_idx", row_counter)
			plus_btn.pressed.connect(func() -> void: add_card_to_deck(cap_cid, cap_sec))
			row.add_child(plus_btn)
			_deck_list_box.add_child(row)
			minus_btn.focus_neighbor_right = minus_btn.get_path_to(plus_btn)
			plus_btn.focus_neighbor_left = plus_btn.get_path_to(minus_btn)
			row_btns.append([minus_btn, plus_btn, cap_sec, cap_cid])
			row_counter += 1

	for ri in range(row_btns.size()):
		var cur_m: Button = row_btns[ri][0]
		var cur_p: Button = row_btns[ri][1]
		if ri > 0:
			cur_m.focus_neighbor_top = cur_m.get_path_to(row_btns[ri - 1][0])
			cur_p.focus_neighbor_top = cur_p.get_path_to(row_btns[ri - 1][1])
		elif _deck_name_edit != null:
			cur_m.focus_neighbor_top = cur_m.get_path_to(_deck_name_edit)
			cur_p.focus_neighbor_top = cur_p.get_path_to(_deck_name_edit)
		if ri + 1 < row_btns.size():
			cur_m.focus_neighbor_bottom = cur_m.get_path_to(row_btns[ri + 1][0])
			cur_p.focus_neighbor_bottom = cur_p.get_path_to(row_btns[ri + 1][1])
		elif _saved_list != null:
			cur_m.focus_neighbor_bottom = cur_m.get_path_to(_saved_list)
			cur_p.focus_neighbor_bottom = cur_p.get_path_to(_saved_list)

	if was_in_deck_box:
		var restored: Control = null
		for entry_rb in row_btns:
			if entry_rb[2] == prev_focus_sec and entry_rb[3] == prev_focus_cid:
				restored = entry_rb[1] if prev_focus_kind == "plus" else entry_rb[0]
				break
		if restored == null and not row_btns.is_empty():
			var fallback_ri := clampi(prev_focus_idx, 0, row_btns.size() - 1)
			restored = row_btns[fallback_ri][1] if prev_focus_kind == "plus" else row_btns[fallback_ri][0]
		if restored == null:
			if _deck_name_edit != null and _deck_name_edit.is_visible_in_tree():
				restored = _deck_name_edit
			elif _search_edit != null and _search_edit.is_visible_in_tree():
				restored = _search_edit
		if restored != null and restored.is_inside_tree():
			restored.grab_focus()

	_curve_label.text = _tr("deck.cost_curve", "Cost Curve (Total %d): C0:%d | C1:%d | C2:%d | C3:%d | C4:%d | C5+:%d") % [
		total, cost_bins[0], cost_bins[1], cost_bins[2], cost_bins[3], cost_bins[4], cost_bins[5]
	]

func save_current_deck() -> void:
	if session == null or _pack_id == "" or _format_id == "" or _save_in_flight:
		return
	_save_in_flight = true
	if _save_btn != null:
		_save_btn.disabled = true
	_status_state = "saving"
	_status_args = []
	_refresh_status_label()
	var payload := {
		"packId": _pack_id,
		"formatId": _format_id,
		"name": _deck_name_edit.text.strip_edges(),
		"deck": {"name": _deck_name_edit.text.strip_edges(), "sections": _sections},
	}
	if _deck_id != "":
		payload["deckId"] = _deck_id
	var token := _pack_load_token
	var revision := _revision
	session.call_rpc("tcg_deck_save", payload, func(val: Variant) -> void:
		_save_in_flight = false
		if _save_btn != null:
			_save_btn.disabled = false
		if token != _pack_load_token:
			return
		if revision != _revision:
			refresh_saved_decks()
			return
		if val is Dictionary:
			_deck_id = TcgUtils.as_nonempty_string(val.get("deckId"))
			_update_delete_btn()
			var is_legal := TcgUtils.as_bool(val.get("legal", false))
			if is_legal:
				_status_state = "saved_legal"
				_status_args = [_deck_id]
				_refresh_status_label()
			else:
				var errs := TcgUtils.as_array(val.get("validationErrors"))
				var first_msg := TcgUtils.as_string(TcgUtils.as_dict(errs[0]).get("message")) if errs.size() > 0 else ""
				_status_state = "saved_draft"
				_status_args = [first_msg]
				_refresh_status_label()
			refresh_saved_decks()
	)

func refresh_saved_decks() -> void:
	if session == null or not session.has_active_session() or _pack_id == "":
		return
	var token := _pack_load_token
	_list_token += 1
	var request := _list_token
	_expected_list_req_id = session.call_rpc_seq("tcg_deck_list", {"packId": _pack_id}, func(val: Variant) -> void:
		if token != _pack_load_token or request != _list_token or not val is Dictionary:
			return
		_saved_decks = TcgUtils.as_array(val.get("decks")).filter(func(d): return d is Dictionary)
		if _status_state == "retry_decks":
			_status_state = "dirty"
			_status_args = []
			_refresh_status_label()
		_saved_list.clear()
		for d in _saved_decks:
			if d is Dictionary:
				var tag := "✓" if TcgUtils.as_bool(d.get("legal", false)) else "✎"
				var item_label := "%s %s [%s]" % [tag, str(d.get("name", "")), str(d.get("formatId", ""))]
				var idx := _saved_list.add_item(item_label)
				_saved_list.set_item_tooltip(idx, item_label)
	)

func _on_saved_deck_selected(idx: int) -> void:
	if idx < 0 or idx >= _saved_decks.size():
		return
	var d: Dictionary = _saved_decks[idx]
	_select_format_by_id(TcgUtils.as_nonempty_string(d.get("formatId")))
	_revision += 1
	_deck_id = TcgUtils.as_nonempty_string(d.get("deckId"))
	_deck_name_edit.text = TcgUtils.as_string(d.get("name"))
	_apply_sections(TcgUtils.as_dict(TcgUtils.as_dict(d.get("deck")).get("sections")))
	var legal := TcgUtils.as_bool(d.get("legal"))
	_status_state = "saved_legal" if legal else "loaded_draft"
	_status_args = [_deck_id]
	_refresh_status_label()
	_render_deck_list()
	_update_delete_btn()

func _update_delete_btn() -> void:
	_delete_btn.disabled = _delete_in_flight or _deck_id == ""

func _open_delete_dialog() -> void:
	if _delete_in_flight or _deck_id == "":
		return
	var vp := get_viewport()
	var owner := vp.gui_get_focus_owner() if vp != null else null
	_delete_opener = owner if (owner != null and is_instance_valid(owner)) else _delete_btn
	var dname := _deck_name_edit.text.strip_edges()
	if dname == "":
		dname = _deck_id
	_delete_dialog.title = _tr("deck.confirm_delete_title", "Delete Saved Deck?")
	_delete_dialog.dialog_text = _tr("deck.confirm_delete_body", "Delete \"%s\" permanently? This cannot be undone.") % dname
	var ok_btn := _delete_dialog.get_ok_button()
	if ok_btn != null:
		ok_btn.text = _tr("deck.confirm_delete_ok", "Delete")
	_delete_dialog.popup_centered()
	call_deferred("_focus_delete_cancel")

func _focus_delete_cancel() -> void:
	if _delete_dialog == null or not _delete_dialog.visible or not _delete_dialog.is_inside_tree():
		return
	var cancel_btn := _delete_dialog.get_cancel_button()
	if cancel_btn != null and cancel_btn.is_visible_in_tree():
		cancel_btn.grab_focus()

func _restore_delete_opener_focus() -> void:
	var target: Control = _delete_opener
	_delete_opener = null
	if target != null and is_instance_valid(target) and target.is_visible_in_tree() and not (target is BaseButton and (target as BaseButton).disabled):
		target.grab_focus()
	elif _saved_list != null and _saved_list.is_visible_in_tree():
		_saved_list.grab_focus()
	elif _save_btn != null and _save_btn.is_visible_in_tree():
		_save_btn.grab_focus()

func delete_current_deck() -> void:
	if not session or _deck_id == "" or _delete_in_flight:
		return
	_delete_in_flight = true
	_update_delete_btn()
	var token := _pack_load_token
	var id := _deck_id
	session.call_rpc("tcg_deck_delete", {"packId": _pack_id, "deckId": id}, func(_val: Variant):
		_delete_in_flight = false
		if token != _pack_load_token:
			_update_delete_btn()
			return
		if id == _deck_id:
			_deck_id = ""
			_mark_dirty()
			_status_state = "deleted"
			_status_args = []
			_refresh_status_label()
			_update_delete_btn()
		refresh_saved_decks()
	)

var _json_opener: Control = null

func _capture_json_opener() -> void:
	var vp := get_viewport()
	var owner := vp.gui_get_focus_owner() if vp != null else null
	if owner != null and is_instance_valid(owner):
		_json_opener = owner

func _restore_json_opener_focus() -> void:
	var target: Control = _json_opener
	_json_opener = null
	if target != null and is_instance_valid(target) and target.is_visible_in_tree() and target.focus_mode != Control.FOCUS_NONE:
		target.grab_focus()

func _input(event: InputEvent) -> void:
	if not is_visible_in_tree():
		return
	if (_json_dialog != null and _json_dialog.visible) or (_delete_dialog != null and _delete_dialog.visible):
		return
	if not (event is InputEventKey):
		return
	var key := event as InputEventKey
	if not key.pressed or key.echo or not (key.is_command_or_control_pressed() or key.ctrl_pressed):
		return
	if key.keycode == KEY_S:
		save_current_deck()
		if get_viewport() != null:
			get_viewport().set_input_as_handled()
	elif key.keycode == KEY_F:
		if _search_edit != null and _search_edit.is_inside_tree():
			_search_edit.grab_focus()
			_search_edit.select_all()
		if get_viewport() != null:
			get_viewport().set_input_as_handled()

func _on_copy_json_pressed() -> void:
	if _json_edit == null:
		return
	_last_copied_json = _json_edit.text
	if not DisplayServer.get_name().to_lower().contains("headless"):
		DisplayServer.clipboard_set(_json_edit.text)
	if _json_preview_lbl != null:
		_json_preview_lbl.text = _tr("lobby.copied_code", "Copied!")

func _on_paste_json_pressed() -> void:
	if _json_edit == null or _json_mode != "import":
		return
	var raw := DisplayServer.clipboard_get() if not DisplayServer.get_name().to_lower().contains("headless") else _last_copied_json
	if raw == "" and _last_copied_json != "":
		raw = _last_copied_json
	_json_edit.text = raw
	_update_json_preview()

func _update_json_preview() -> void:
	if _json_preview_lbl == null or _json_edit == null:
		return
	var raw_txt := _json_edit.text.strip_edges()
	var parsed: Variant = JSON.parse_string(raw_txt) if raw_txt != "" else null
	if parsed is Dictionary and parsed.get("sections") is Dictionary:
		var sec_dict: Dictionary = parsed["sections"]
		var total_cards := 0
		for cards in sec_dict.values():
			if cards is Array:
				total_cards += cards.size()
		if _json_mode == "export":
			_json_preview_lbl.text = _tr("deck.json_preview_readonly", "Read-only export · %d cards") % total_cards
		else:
			_json_preview_lbl.text = _tr("deck.json_preview_valid", "Valid JSON · %d cards across %d sections") % [total_cards, sec_dict.size()]
		_json_preview_lbl.add_theme_color_override("font_color", Color("#86efac"))
	else:
		_json_preview_lbl.text = _tr("deck.json_preview_invalid", "Invalid JSON syntax")
		_json_preview_lbl.add_theme_color_override("font_color", Color("#fca5a5"))

func _open_export_dialog() -> void:
	_capture_json_opener()
	_json_mode = "export"
	_json_dialog.title = _tr("deck.export_title", "Export Deck JSON (Copy)")
	_json_edit.editable = false
	if _json_copy_btn != null:
		_json_copy_btn.visible = true
	if _json_paste_btn != null:
		_json_paste_btn.visible = false
	_json_edit.text = export_deck_json()
	_update_json_preview()
	_json_dialog.popup_centered()
	_json_edit.grab_focus.call_deferred()

func _open_import_dialog() -> void:
	_capture_json_opener()
	_json_mode = "import"
	_json_dialog.title = _tr("deck.import_title", "Import Deck JSON (Paste & Confirm)")
	_json_edit.editable = true
	if _json_copy_btn != null:
		_json_copy_btn.visible = true
	if _json_paste_btn != null:
		_json_paste_btn.visible = true
	_json_edit.text = ""
	_update_json_preview()
	_json_dialog.popup_centered()
	_json_edit.grab_focus.call_deferred()

func _on_json_dialog_confirmed() -> void:
	if _json_mode == "import" or _json_dialog.title.begins_with("Import"):
		import_deck_json(_json_edit.text)
	_restore_json_opener_focus()

func _launch_test(mode: String) -> void:
	if _pack_id == "" or _format_id == "":
		return
	launch_deck_match.emit(_pack_id, _format_id, _deck_id, mode, {
		"name": _deck_name_edit.text.strip_edges(), "sections": _sections.duplicate(true)})
