class_name InspectorPanel
extends PanelContainer

## High-craft right-side Card Inspector, Turn/Phase/Clock HUD, Hotseat Seat Switcher,
## Quick Action Buttons, and Match Log.

signal end_phase_pressed
signal pass_pressed
signal concede_pressed
signal hotseat_seat_selected(seat_index: int)
signal quick_action_triggered(intent: Dictionary)
signal action_target_selection_requested(action: Dictionary)
signal square_mode_toggled(enabled: bool)
signal rematch_pressed

var _i18n: TcgI18n
var _assets: PackAssetLoader
var _cosmetics: CosmeticsManager

var _art_preview: TextureRect
var _card_name: Label
var _card_meta_line: Label
var _card_text: RichTextLabel
var _phase_label: Label
var _clock_label: Label
var _hotseat_box: HBoxContainer
var _quick_actions_box: VBoxContainer
var _log_box: RichTextLabel
var _end_btn: Button
var _pass_btn: Button
var _concede_btn: Button
var _rematch_btn: Button
var _square_toggle: CheckButton

func _init() -> void:
	custom_minimum_size = Vector2(330, 0)
	add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 8, 1, 10),
	)
	_build_ui()

func _build_ui() -> void:
	var vbox := VBoxContainer.new()
	vbox.add_theme_constant_override("separation", 8)
	add_child(vbox)

	# Match HUD & Clocks
	var hud_panel := PanelContainer.new()
	hud_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL_ELEVATED, TcgThemeFactory.BORDER_ACCENT, 6, 1, 8),
	)
	var hud_v := VBoxContainer.new()
	hud_v.add_theme_constant_override("separation", 4)
	_phase_label = Label.new()
	_phase_label.add_theme_font_size_override("font_size", 13)
	_phase_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	_phase_label.text = "WAITING FOR MATCH"
	hud_v.add_child(_phase_label)

	_clock_label = Label.new()
	_clock_label.add_theme_font_size_override("font_size", 11)
	_clock_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	_clock_label.text = "Clocks: --"
	hud_v.add_child(_clock_label)

	_hotseat_box = HBoxContainer.new()
	_hotseat_box.visible = false
	_hotseat_box.add_theme_constant_override("separation", 4)
	hud_v.add_child(_hotseat_box)
	hud_panel.add_child(hud_v)
	vbox.add_child(hud_panel)

	# Card Inspector
	var insp_title := Label.new()
	insp_title.text = "CARD INSPECTOR"
	insp_title.add_theme_font_size_override("font_size", 11)
	insp_title.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	vbox.add_child(insp_title)

	var art_box := PanelContainer.new()
	art_box.custom_minimum_size = Vector2(0, 175)
	art_box.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#0a101c"), TcgThemeFactory.BORDER_SUBTLE, 6, 1, 4),
	)
	_art_preview = TextureRect.new()
	_art_preview.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
	_art_preview.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
	_art_preview.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_art_preview.size_flags_vertical = Control.SIZE_EXPAND_FILL
	art_box.add_child(_art_preview)
	vbox.add_child(art_box)

	_card_name = Label.new()
	_card_name.add_theme_font_size_override("font_size", 15)
	_card_name.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	_card_name.text = "Hover any card to inspect"
	vbox.add_child(_card_name)

	_card_meta_line = Label.new()
	_card_meta_line.add_theme_font_size_override("font_size", 11)
	_card_meta_line.add_theme_color_override("font_color", Color("#93c5fd"))
	vbox.add_child(_card_meta_line)

	_card_text = RichTextLabel.new()
	_card_text.custom_minimum_size = Vector2(0, 88)
	_card_text.fit_content = false
	_card_text.bbcode_enabled = true
	_card_text.add_theme_font_size_override("normal_font_size", 12)
	vbox.add_child(_card_text)

	# Legal Quick Actions list (supports 1-click plays/activations without hunting menus)
	var act_scroll := ScrollContainer.new()
	act_scroll.custom_minimum_size = Vector2(0, 120)
	act_scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_quick_actions_box = VBoxContainer.new()
	_quick_actions_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_quick_actions_box.add_theme_constant_override("separation", 4)
	act_scroll.add_child(_quick_actions_box)
	vbox.add_child(act_scroll)

	# Display Toggle (Square Cards Mode)
	_square_toggle = CheckButton.new()
	_square_toggle.text = "Square Cards View"
	_square_toggle.toggled.connect(func(on: bool) -> void: square_mode_toggled.emit(on))
	vbox.add_child(_square_toggle)

	# Primary Controls
	var ctrl_row := HBoxContainer.new()
	ctrl_row.add_theme_constant_override("separation", 6)
	_end_btn = Button.new()
	_end_btn.text = "End Phase"
	_end_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(_end_btn, true)
	_end_btn.pressed.connect(func() -> void: end_phase_pressed.emit())
	ctrl_row.add_child(_end_btn)

	_pass_btn = Button.new()
	_pass_btn.text = "Pass"
	_pass_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(_pass_btn, false)
	_pass_btn.pressed.connect(func() -> void: pass_pressed.emit())
	ctrl_row.add_child(_pass_btn)
	vbox.add_child(ctrl_row)

	var ctrl_row2 := HBoxContainer.new()
	ctrl_row2.add_theme_constant_override("separation", 6)
	_concede_btn = Button.new()
	_concede_btn.text = "Concede"
	_concede_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(_concede_btn, false)
	_concede_btn.pressed.connect(func() -> void: concede_pressed.emit())
	ctrl_row2.add_child(_concede_btn)

	_rematch_btn = Button.new()
	_rematch_btn.text = "Rematch"
	_rematch_btn.visible = false
	_rematch_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_button(_rematch_btn, true)
	_rematch_btn.pressed.connect(func() -> void: rematch_pressed.emit())
	ctrl_row2.add_child(_rematch_btn)
	vbox.add_child(ctrl_row2)

	# Match Log
	_log_box = RichTextLabel.new()
	_log_box.custom_minimum_size = Vector2(0, 100)
	_log_box.scroll_following = true
	_log_box.add_theme_font_size_override("normal_font_size", 11)
	vbox.add_child(_log_box)

func configure(i18n: TcgI18n, assets: PackAssetLoader, cosmetics: CosmeticsManager) -> void:
	_i18n = i18n
	_assets = assets
	_cosmetics = cosmetics
	_square_toggle.set_pressed_no_signal(cosmetics.square_cards_mode)
	refresh_locale()

func refresh_locale() -> void:
	if _i18n == null:
		return
	_end_btn.text = _i18n.tr_key("table.end_phase")
	_pass_btn.text = _i18n.tr_key("table.pass")
	_concede_btn.text = _i18n.tr_key("table.concede")
	_square_toggle.text = _i18n.tr_key("table.square_cards")

func inspect_card(pack_id: String, entity: Dictionary, meta: Dictionary) -> void:
	if _i18n == null or _assets == null:
		return
	var card_id := str(entity.get("cardId", meta.get("cardId", "")))
	_art_preview.texture = _assets.get_card_texture(pack_id, card_id)
	_card_name.text = _i18n.resolve_text(meta.get("name", card_id))

	var colors: Array = meta.get("colors", [])
	var traits: Array = meta.get("traits", [])
	_card_meta_line.text = "%s · %s · Lv.%d / Cost %d · [%s]" % [
		card_id,
		str(meta.get("cardType", "")).to_upper(),
		int(meta.get("level", 0)),
		int(meta.get("cost", 0)),
		", ".join(traits.map(func(x: Variant) -> String: return str(x))) if traits.size() > 0 else ", ".join(colors.map(func(x: Variant) -> String: return str(x))),
	]

	var body := _i18n.resolve_text(meta.get("text", ""))
	var stats: Dictionary = entity.get("stats", {})
	var stat_summary := ""
	if stats.has("ap") and stats.has("hp"):
		var dmg := int(entity.get("counters", {}).get("damage", 0))
		stat_summary = "\n[b]Current Stats:[/b] AP %d / HP %d (Damage: %d)" % [int(stats["ap"]), int(stats["hp"]), dmg]
	var atts: Array = entity.get("attachments", [])
	if atts.size() > 0:
		var att_id := str(atts[0].get("cardId", ""))
		var att_meta := _assets.get_card_meta(pack_id, att_id)
		stat_summary += "\n[color=#fde68a][b]Attached:[/b] %s[/color]" % _i18n.resolve_text(att_meta.get("name", att_id))
	_card_text.text = body + stat_summary

func update_match_state(projection: Dictionary, is_hotseat: bool, hotseat_seat: int) -> void:
	var game_over: Variant = projection.get("gameOver")
	if game_over is Dictionary:
		_phase_label.text = "MATCH OVER · %s" % str(game_over.get("reason", "")).to_upper()
		_rematch_btn.visible = true
	else:
		_phase_label.text = "Turn %d · %s · Active: %s" % [
			int(projection.get("turnNumber", 1)),
			str(projection.get("phase", "")).to_upper(),
			str(projection.get("turn", {}).get("activeSeats", [])),
		]
		_rematch_btn.visible = false

	# Hotseat Seat Switcher (P1..P4)
	for c in _hotseat_box.get_children():
		c.queue_free()
	var seats: Array = projection.get("seats", [])
	_hotseat_box.visible = is_hotseat and seats.size() > 1
	if _hotseat_box.visible:
		for s in seats:
			var idx := int(s.get("seatIndex", 0))
			var btn := Button.new()
			btn.text = "P%d" % (idx + 1)
			TcgThemeFactory.style_button(btn, idx == hotseat_seat)
			btn.pressed.connect(func() -> void: hotseat_seat_selected.emit(idx))
			_hotseat_box.add_child(btn)

	# Quick legal actions
	for c in _quick_actions_box.get_children():
		c.queue_free()
	var legal: Variant = projection.get("legalActions")
	var can_end := false
	var can_pass := false
	if legal is Dictionary:
		for act in legal.get("actions", []):
			if not (act is Dictionary):
				continue
			var ik := str(act.get("intentKind", ""))
			if ik == "end_main" or ik == "end_turn":
				can_end = true
				continue
			if ik == "pass":
				can_pass = true
				continue
			var btn := Button.new()
			btn.text = _i18n.resolve_text(act.get("label", ik)) if _i18n else ik
			btn.alignment = HORIZONTAL_ALIGNMENT_LEFT
			TcgThemeFactory.style_button(btn, false)
			var captured: Dictionary = act
			btn.pressed.connect(func() -> void:
				var target_refs: Array = captured.get("validTargetRefs", []) if captured.get("validTargetRefs") is Array else []
				var target_teams: Array = captured.get("validTargetTeams", []) if captured.get("validTargetTeams") is Array else []
				if target_refs.size() > 1 or target_teams.size() > 1:
					action_target_selection_requested.emit(captured)
					return
				var intent: Dictionary = {"kind": str(captured.get("intentKind", ""))}
				if captured.has("payload") and captured["payload"] is Dictionary:
					for k in captured["payload"]:
						intent[k] = captured["payload"][k]
				if captured.has("sourceRef"):
					intent["sourceRef"] = captured["sourceRef"]
				if target_refs.size() > 0:
					intent["targetRef"] = target_refs[0]
				elif target_teams.size() > 0:
					intent["targetTeamId"] = target_teams[0]
				if captured.has("requiresCost") and captured["requiresCost"] is Dictionary:
					intent["paymentRefs"] = captured["requiresCost"].get("suggestedRefs", [])
				quick_action_triggered.emit(intent)
			)
			_quick_actions_box.add_child(btn)
	_end_btn.disabled = not can_end
	_pass_btn.disabled = not can_pass

func update_clocks(clocks: Dictionary) -> void:
	var parts := PackedStringArray()
	for s in clocks.get("seats", []):
		if s is Dictionary:
			var idx := int(s.get("seatIndex", 0)) + 1
			var turn_s := int(s.get("turnRemainingMs", 0)) / 1000
			var dec_s := int(s.get("decisionRemainingMs", 0)) / 1000
			var conn := "●" if bool(s.get("connected", false)) else "○"
			parts.append("%sP%d %ds/%ds" % [conn, idx, turn_s, dec_s])
	_clock_label.text = "  |  ".join(parts)

func append_log(line: String) -> void:
	_log_box.append_text(line + "\n")
