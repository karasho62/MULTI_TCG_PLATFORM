class_name DeckLabScene
extends Control

## Universal Multi-TCG Deck Lab driven purely by ClientPack metadata:
## - Search across EN / JA / ZH names, card IDs, traits, and rules text
## - Filter by Card Type & Faction Color
## - Multi-section deck builder (Main / Resource / Sideboard / etc.) driven by format.deckRules
## - Live Cost/Level curve histogram + live legal/draft validation
## - Save to Nakama (`tcg_deck_save`), Load/Delete saved decks, Export/Import JSON
## - One-click "Test vs Bot" / "Test Hotseat" launch straight into Tabletop!

signal launch_deck_match(pack_id: String, format_id: String, deck_id: String, mode: String)

var session: TcgSession
var i18n: TcgI18n
var assets: PackAssetLoader
var cosmetics: CosmeticsManager

var _pack_id: String = ""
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
var _catalog_grid: GridContainer
var _deck_list_box: VBoxContainer
var _saved_list: ItemList
var _curve_label: Label
var _status_label: Label
var _json_dialog: AcceptDialog
var _json_edit: TextEdit
var _inspector: InspectorPanel

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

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
	_search_edit.text_changed.connect(func(_t: String) -> void: _render_catalog())
	filter_bar.add_child(_search_edit)

	_color_opt = OptionButton.new()
	_color_opt.add_item("All Colors")
	_color_opt.item_selected.connect(func(_i: int) -> void: _render_catalog())
	filter_bar.add_child(_color_opt)

	_type_opt = OptionButton.new()
	_type_opt.add_item("All Types")
	_type_opt.item_selected.connect(func(_i: int) -> void: _render_catalog())
	filter_bar.add_child(_type_opt)

	_section_opt = OptionButton.new()
	_section_opt.item_selected.connect(_on_section_changed)
	filter_bar.add_child(_section_opt)

	left_v.add_child(filter_bar)

	var scroll := ScrollContainer.new()
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_catalog_grid = GridContainer.new()
	_catalog_grid.columns = 5
	_catalog_grid.add_theme_constant_override("h_separation", 8)
	_catalog_grid.add_theme_constant_override("v_separation", 8)
	scroll.add_child(_catalog_grid)
	left_v.add_child(scroll)

	# Middle: Current Deck List + Curve + Actions
	var deck_panel := PanelContainer.new()
	deck_panel.custom_minimum_size = Vector2(310, 0)
	deck_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 8, 1, 10),
	)
	var dv := VBoxContainer.new()
	dv.add_theme_constant_override("separation", 8)
	deck_panel.add_child(dv)
	root.add_child(deck_panel)

	var dtitle := Label.new()
	dtitle.text = "DECK BUILDER"
	dtitle.add_theme_font_size_override("font_size", 12)
	dtitle.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	dv.add_child(dtitle)

	_format_opt = OptionButton.new()
	_format_opt.item_selected.connect(_on_format_changed)
	dv.add_child(_format_opt)

	_deck_name_edit = LineEdit.new()
	_deck_name_edit.text = "New Custom Deck"
	_deck_name_edit.placeholder_text = "Deck Name"
	dv.add_child(_deck_name_edit)

	_status_label = Label.new()
	_status_label.text = "Select a pack in Lobby to begin"
	_status_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_status_label.add_theme_font_size_override("font_size", 11)
	_status_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	dv.add_child(_status_label)

	_curve_label = Label.new()
	_curve_label.add_theme_font_size_override("font_size", 11)
	_curve_label.add_theme_color_override("font_color", Color("#93c5fd"))
	dv.add_child(_curve_label)

	var dscroll := ScrollContainer.new()
	dscroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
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
	TcgThemeFactory.style_button(save_btn, true)
	save_btn.pressed.connect(save_current_deck)
	save_row.add_child(save_btn)

	var clear_btn := Button.new()
	clear_btn.text = "Clear"
	TcgThemeFactory.style_button(clear_btn, false)
	clear_btn.pressed.connect(_clear_deck)
	save_row.add_child(clear_btn)
	dv.add_child(save_row)

	var io_row := HBoxContainer.new()
	io_row.add_theme_constant_override("separation", 6)
	var exp_btn := Button.new()
	exp_btn.text = "Export JSON"
	exp_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(exp_btn, false)
	exp_btn.pressed.connect(_open_export_dialog)
	io_row.add_child(exp_btn)

	var imp_btn := Button.new()
	imp_btn.text = "Import JSON"
	imp_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(imp_btn, false)
	imp_btn.pressed.connect(_open_import_dialog)
	io_row.add_child(imp_btn)
	dv.add_child(io_row)

	var play_row := HBoxContainer.new()
	play_row.add_theme_constant_override("separation", 6)
	var bot_btn := Button.new()
	bot_btn.text = "Test vs Bot"
	bot_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(bot_btn, true)
	bot_btn.pressed.connect(func() -> void: _launch_test("bot"))
	play_row.add_child(bot_btn)

	var hs_btn := Button.new()
	hs_btn.text = "Test Hotseat"
	hs_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(hs_btn, false)
	hs_btn.pressed.connect(func() -> void: _launch_test("hotseat"))
	play_row.add_child(hs_btn)
	dv.add_child(play_row)

	var saved_lbl := Label.new()
	saved_lbl.text = "SAVED DECKS"
	saved_lbl.add_theme_font_size_override("font_size", 11)
	saved_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	dv.add_child(saved_lbl)

	_saved_list = ItemList.new()
	_saved_list.custom_minimum_size = Vector2(0, 95)
	_saved_list.item_selected.connect(_on_saved_deck_selected)
	dv.add_child(_saved_list)

	# Right: Card Inspector
	_inspector = InspectorPanel.new()
	root.add_child(_inspector)

	# JSON Import/Export dialog
	_json_dialog = AcceptDialog.new()
	_json_dialog.title = "Deck JSON"
	_json_dialog.min_size = Vector2i(520, 360)
	_json_edit = TextEdit.new()
	_json_edit.custom_minimum_size = Vector2(480, 280)
	_json_dialog.add_child(_json_edit)
	_json_dialog.confirmed.connect(_on_json_dialog_confirmed)
	add_child(_json_dialog)

func bind_services(
	p_session: TcgSession,
	p_i18n: TcgI18n,
	p_assets: PackAssetLoader,
	p_cosmetics: CosmeticsManager
) -> void:
	session = p_session
	i18n = p_i18n
	assets = p_assets
	cosmetics = p_cosmetics
	_inspector.configure(i18n, assets, cosmetics)

func load_pack(pack_id: String) -> void:
	_pack_id = pack_id
	_deck_id = ""
	if assets == null:
		return
	var pack := assets.get_pack(pack_id)
	if pack.is_empty():
		return
	var manifest: Dictionary = pack.get("manifest", {})
	var formats: Array = manifest.get("formats", [])
	_format_opt.clear()
	for f in formats:
		var fname := i18n.resolve_text(f.get("name", f.get("formatId", ""))) if i18n else str(f.get("formatId", ""))
		_format_opt.add_item(fname)
		_format_opt.set_item_metadata(_format_opt.item_count - 1, f)
	if formats.size() > 0:
		_on_format_changed(0)

	# Populate filter dropdowns from catalog
	var colors_set := {}
	var types_set := {}
	for card in assets.list_cards(pack_id):
		if card is Dictionary:
			types_set[str(card.get("cardType", ""))] = true
			for col in card.get("colors", []):
				colors_set[str(col)] = true
	_color_opt.clear()
	_color_opt.add_item("All Colors")
	var sorted_colors := colors_set.keys()
	sorted_colors.sort()
	for c in sorted_colors:
		_color_opt.add_item(str(c))

	_type_opt.clear()
	_type_opt.add_item("All Types")
	var sorted_types := types_set.keys()
	sorted_types.sort()
	for t in sorted_types:
		_type_opt.add_item(str(t))

	_render_catalog()
	refresh_saved_decks()

func refresh_locale() -> void:
	_inspector.refresh_locale()
	if _pack_id != "":
		_render_catalog()
		_render_deck_list()

func _on_format_changed(idx: int) -> void:
	var meta: Variant = _format_opt.get_item_metadata(idx)
	if not (meta is Dictionary):
		return
	_format_meta = meta
	_format_id = str(meta.get("formatId", ""))
	_section_opt.clear()
	var deck_rules: Variant = meta.get("deckRules", {})
	var rules: Array = deck_rules.get("sections", []) if deck_rules is Dictionary else []
	for r in rules:
		if not (r is Dictionary):
			continue
		var sid := str(r.get("sectionId", "main"))
		_section_opt.add_item("Section: %s (%d-%d)" % [sid, int(r.get("minCards", 0)), int(r.get("maxCards", 99))])
		_section_opt.set_item_metadata(_section_opt.item_count - 1, sid)
		if not _sections.has(sid):
			_sections[sid] = []
	if rules.size() > 0 and rules[0] is Dictionary:
		_active_section_id = str(rules[0].get("sectionId", "main"))
	_render_deck_list()

func _on_section_changed(idx: int) -> void:
	var sid: Variant = _section_opt.get_item_metadata(idx)
	if sid is String:
		_active_section_id = sid

func _render_catalog() -> void:
	for c in _catalog_grid.get_children():
		c.queue_free()
	if _pack_id == "" or assets == null or i18n == null or cosmetics == null:
		return
	var query := _search_edit.text.strip_edges().to_lower()
	var color_filter := "" if _color_opt.selected <= 0 else _color_opt.get_item_text(_color_opt.selected)
	var type_filter := "" if _type_opt.selected <= 0 else _type_opt.get_item_text(_type_opt.selected)

	for card in assets.list_cards(_pack_id):
		if not (card is Dictionary):
			continue
		if bool(card.get("isToken", false)):
			continue
		if type_filter != "" and str(card.get("cardType", "")) != type_filter:
			continue
		if color_filter != "":
			var cols: Array = card.get("colors", [])
			if not cols.has(color_filter):
				continue
		if query != "" and not _matches_query(card, query):
			continue

		var cid := str(card.get("cardId", ""))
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

func _matches_query(card: Dictionary, query: String) -> bool:
	if str(card.get("cardId", "")).to_lower().find(query) >= 0:
		return true
	var name_val: Variant = card.get("name")
	if name_val is Dictionary:
		for k in name_val:
			if str(name_val[k]).to_lower().find(query) >= 0:
				return true
	elif str(name_val).to_lower().find(query) >= 0:
		return true
	var text_val: Variant = card.get("text")
	if text_val is Dictionary:
		for k in text_val:
			if str(text_val[k]).to_lower().find(query) >= 0:
				return true
	for tr in card.get("traits", []):
		if str(tr).to_lower().find(query) >= 0:
			return true
	return false

func add_card_to_deck(card_id: String, section_id: String = "") -> void:
	var sec := section_id if section_id != "" else _active_section_id
	if not _sections.has(sec):
		_sections[sec] = []
	var arr: Array = _sections[sec]
	arr.append(card_id)
	_render_deck_list()

func remove_card_from_deck(card_id: String, section_id: String) -> void:
	if not _sections.has(section_id):
		return
	var arr: Array = _sections[section_id]
	var pos := arr.find(card_id)
	if pos >= 0:
		arr.remove_at(pos)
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
	if not (parsed is Dictionary) or not (parsed.get("sections") is Dictionary):
		return false
	if parsed.has("name"):
		_deck_name_edit.text = str(parsed["name"])
	_sections = {}
	var raw_sec: Dictionary = parsed["sections"]
	for k in raw_sec:
		if raw_sec[k] is Array:
			_sections[str(k)] = raw_sec[k].duplicate()
	_render_deck_list()
	return true

func _clear_deck() -> void:
	for k in _sections.keys():
		_sections[k] = []
	_deck_id = ""
	_render_deck_list()

func _render_deck_list() -> void:
	for c in _deck_list_box.get_children():
		c.queue_free()
	var cost_bins := {0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0}
	var total := 0

	for sec_id in _sections.keys():
		var arr: Array = _sections[sec_id]
		total += arr.size()
		var hdr := Label.new()
		hdr.text = "[%s] (%d cards)" % [str(sec_id).to_upper(), arr.size()]
		hdr.add_theme_font_size_override("font_size", 11)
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
			var cost_v := clampi(int(meta.get("cost", 0)), 0, 5)
			cost_bins[cost_v] = int(cost_bins[cost_v]) + count

			var row := HBoxContainer.new()
			row.add_theme_constant_override("separation", 4)
			var lbl := Label.new()
			var cname := i18n.resolve_text(meta.get("name", cid)) if i18n else str(cid)
			lbl.text = "%dx %s (%s)" % [count, cname, str(cid)]
			lbl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
			lbl.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
			lbl.add_theme_font_size_override("font_size", 11)
			row.add_child(lbl)

			var minus_btn := Button.new()
			minus_btn.text = "-"
			var cap_cid := str(cid)
			var cap_sec := str(sec_id)
			minus_btn.pressed.connect(func() -> void: remove_card_from_deck(cap_cid, cap_sec))
			row.add_child(minus_btn)

			var plus_btn := Button.new()
			plus_btn.text = "+"
			plus_btn.pressed.connect(func() -> void: add_card_to_deck(cap_cid, cap_sec))
			row.add_child(plus_btn)
			_deck_list_box.add_child(row)

	_curve_label.text = "Cost Curve (Total %d): C0:%d | C1:%d | C2:%d | C3:%d | C4:%d | C5+:%d" % [
		total, cost_bins[0], cost_bins[1], cost_bins[2], cost_bins[3], cost_bins[4], cost_bins[5]
	]

func save_current_deck() -> void:
	if session == null or _pack_id == "" or _format_id == "":
		return
	var payload := {
		"packId": _pack_id,
		"formatId": _format_id,
		"name": _deck_name_edit.text.strip_edges(),
		"deck": {"name": _deck_name_edit.text.strip_edges(), "sections": _sections},
	}
	if _deck_id != "":
		payload["deckId"] = _deck_id
	session.call_rpc("tcg_deck_save", payload, func(val: Variant) -> void:
		if val is Dictionary:
			_deck_id = str(val.get("deckId", ""))
			var is_legal := bool(val.get("legal", false))
			if is_legal:
				_status_label.text = "Saved [%s] — LEGAL" % _deck_id
				_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LEGAL)
			else:
				var errs: Array = val.get("validationErrors", [])
				var first_msg := str(errs[0].get("message", "Incomplete")) if errs.size() > 0 else "Incomplete"
				_status_label.text = "Saved as DRAFT: %s" % first_msg
				_status_label.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LINK)
			refresh_saved_decks()
	)

func refresh_saved_decks() -> void:
	if session == null or session.auth_token == "" or _pack_id == "":
		return
	session.call_rpc("tcg_deck_list", {"packId": _pack_id}, func(val: Variant) -> void:
		if not (val is Dictionary):
			return
		_saved_decks = val.get("decks", [])
		_saved_list.clear()
		for d in _saved_decks:
			if d is Dictionary:
				var tag := "✓" if bool(d.get("legal", false)) else "✎"
				_saved_list.add_item("%s %s [%s]" % [tag, str(d.get("name", "")), str(d.get("formatId", ""))])
	)

func _on_saved_deck_selected(idx: int) -> void:
	if idx < 0 or idx >= _saved_decks.size():
		return
	var d: Dictionary = _saved_decks[idx]
	_deck_id = str(d.get("deckId", ""))
	_deck_name_edit.text = str(d.get("name", ""))
	var deck_obj: Dictionary = d.get("deck", {})
	var secs: Variant = deck_obj.get("sections")
	if secs is Dictionary:
		_sections = {}
		for k in secs:
			_sections[str(k)] = secs[k].duplicate()
	_render_deck_list()

func _open_export_dialog() -> void:
	_json_dialog.title = "Export Deck JSON (Copy)"
	_json_edit.text = export_deck_json()
	_json_dialog.popup_centered()

func _open_import_dialog() -> void:
	_json_dialog.title = "Import Deck JSON (Paste & Confirm)"
	_json_edit.text = ""
	_json_dialog.popup_centered()

func _on_json_dialog_confirmed() -> void:
	if _json_dialog.title.begins_with("Import"):
		if import_deck_json(_json_edit.text):
			_status_label.text = "Imported deck JSON successfully."
		else:
			_status_label.text = "Invalid deck JSON format."

func _launch_test(mode: String) -> void:
	if _pack_id == "" or _format_id == "":
		return
	launch_deck_match.emit(_pack_id, _format_id, _deck_id, mode)
