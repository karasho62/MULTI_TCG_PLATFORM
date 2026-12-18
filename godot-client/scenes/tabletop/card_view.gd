class_name CardView
extends PanelContainer

## High-craft reusable visual TCG card component.
## Supports external artwork (TextureRect) + color-coded programmatic card frame fallback,
## 90° smooth rest rotation, Square-Cards compact mode (Card Battle Lab inspired),
## stacked attachment sub-strip with glowing LINK aura, damage badges,
## hover inspection, click actions, and native drag-and-drop.

signal card_hovered(entity: Dictionary, meta: Dictionary)
signal card_clicked(entity: Dictionary, meta: Dictionary)
signal card_dropped_on_entity(drag_payload: Dictionary, target_entity: Dictionary)
signal drag_ended

const SIZE_STANDARD := Vector2(116, 162)
const SIZE_HAND := Vector2(124, 174)
const SIZE_SQUARE := Vector2(102, 102)
const SIZE_RESOURCE := Vector2(68, 92)

var entity: Dictionary = {}
var card_meta: Dictionary = {}
var pack_id: String = ""
var is_actionable: bool = false
var is_selected: bool = false
var is_square_mode: bool = false
var is_hand_size: bool = false
var is_compact_resource: bool = false
var drag_actions: Array = []

var _i18n: TcgI18n
var _assets: PackAssetLoader
var _cosmetics: CosmeticsManager

var _face := VBoxContainer.new()
var _art_rect: TextureRect
var _header_bar: PanelContainer
var _cost_label: Label
var _title_label: Label
var _body_label: Label
var _stats_label: Label
var _damage_badge: Label
var _attach_strip: PanelContainer
var _attach_label: Label
var _seat_chip: Label
var _badges_box: HBoxContainer
var _sleeve_overlay: PanelContainer
var _sleeve_crest: Label
var _rest_applied: bool = false
var _base_panel_style: StyleBoxFlat

const DRAG_THRESHOLD := 8.0
var _pointer_down := false
var _press_pos := Vector2.ZERO
var _drag_started := false
var _hovered := false
var _unhighlighted_border := false
var _hover_tween: Tween

func _init() -> void:
	mouse_filter = Control.MOUSE_FILTER_STOP
	focus_mode = Control.FOCUS_ALL
	clip_contents = false
	_build_visual_tree()

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if _cosmetics != null and not _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			_cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	elif what == NOTIFICATION_DRAG_END:
		_pointer_down = false
		if _drag_started:
			_drag_started = false
			drag_ended.emit()
	elif what == NOTIFICATION_EXIT_TREE or (what == NOTIFICATION_VISIBILITY_CHANGED and not is_visible_in_tree()):
		if what == NOTIFICATION_EXIT_TREE:
			if _cosmetics != null and _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
				_cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
			_pointer_down = false
			if _drag_started:
				_drag_started = false
				drag_ended.emit()
		_hovered = false
		if _hover_tween != null and _hover_tween.is_valid():
			_hover_tween.kill()
		_hover_tween = null
		scale = Vector2.ONE
		z_index = 0

func _build_visual_tree() -> void:
	_face.add_theme_constant_override("separation", 3)
	_face.mouse_filter = Control.MOUSE_FILTER_IGNORE
	add_child(_face)

	# Header bar (Faction color + Cost/Lv + Seat ownership chip)
	_header_bar = PanelContainer.new()
	_header_bar.mouse_filter = Control.MOUSE_FILTER_IGNORE
	var hbox := HBoxContainer.new()
	hbox.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_cost_label = Label.new()
	_cost_label.clip_text = true
	_cost_label.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_cost_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_cost_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_cost_label.add_theme_color_override("font_color", Color.WHITE)
	hbox.add_child(_cost_label)

	_seat_chip = Label.new()
	_seat_chip.clip_text = true
	_seat_chip.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_seat_chip.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
	_seat_chip.add_theme_color_override("font_color", Color("#fef08a"))
	hbox.add_child(_seat_chip)
	_header_bar.add_child(hbox)
	_face.add_child(_header_bar)

	# Artwork frame
	var art_wrap := PanelContainer.new()
	art_wrap.size_flags_vertical = Control.SIZE_EXPAND_FILL
	art_wrap.mouse_filter = Control.MOUSE_FILTER_IGNORE
	art_wrap.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#0c1422"), Color("#1e2f4a"), 4, 1, 2),
	)
	_art_rect = TextureRect.new()
	_art_rect.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
	_art_rect.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_COVERED
	_art_rect.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_art_rect.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_art_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
	art_wrap.add_child(_art_rect)

	_body_label = Label.new()
	_body_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_body_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_body_label.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	_body_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
	_body_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	_body_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	art_wrap.add_child(_body_label)
	_face.add_child(art_wrap)

	# Card Title
	_title_label = Label.new()
	_title_label.clip_text = true
	_title_label.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_title_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_title_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_title_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	_title_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_face.add_child(_title_label)

	# Badges strip (LINK, Blocker, First Strike, Breach, Repair...)
	_badges_box = HBoxContainer.new()
	_badges_box.alignment = BoxContainer.ALIGNMENT_CENTER
	_badges_box.add_theme_constant_override("separation", 3)
	_badges_box.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_face.add_child(_badges_box)

	# Footer stats (AP / HP + Damage)
	var foot := HBoxContainer.new()
	foot.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_stats_label = Label.new()
	_stats_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_stats_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	_stats_label.add_theme_color_override("font_color", Color("#e2e8f0"))
	foot.add_child(_stats_label)

	_damage_badge = Label.new()
	_damage_badge.clip_text = true
	_damage_badge.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_damage_badge.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	_damage_badge.add_theme_color_override("font_color", Color("#fca5a5"))
	foot.add_child(_damage_badge)
	_face.add_child(foot)

	# Attachment sub-strip
	_attach_strip = PanelContainer.new()
	_attach_strip.visible = false
	_attach_strip.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_attach_label = Label.new()
	_attach_label.clip_text = true
	_attach_label.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_attach_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
	_attach_label.add_theme_color_override("font_color", Color("#fde68a"))
	_attach_strip.add_child(_attach_label)
	_face.add_child(_attach_strip)

	# Face-down sleeve overlay
	_sleeve_overlay = PanelContainer.new()
	_sleeve_overlay.visible = false
	_sleeve_overlay.set_anchors_preset(Control.PRESET_FULL_RECT)
	_sleeve_overlay.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_sleeve_crest = Label.new()
	_sleeve_crest.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_sleeve_crest.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	_sleeve_crest.add_theme_font_size_override("font_size", 28)
	_sleeve_overlay.add_child(_sleeve_crest)
	add_child(_sleeve_overlay)

	mouse_entered.connect(_on_hover_enter)
	mouse_exited.connect(_on_hover_exit)
	focus_entered.connect(_on_focus_enter)
	focus_exited.connect(_on_focus_exit)

func setup(
	p_pack_id: String,
	p_entity: Dictionary,
	p_i18n: TcgI18n,
	p_assets: PackAssetLoader,
	p_cosmetics: CosmeticsManager,
	p_actionable: bool = false,
	p_selected: bool = false,
	p_drag_actions: Array = [],
	p_hand_size: bool = false,
	p_resource_size: bool = false,
	p_show_seat_chip: bool = false
) -> void:
	if _hover_tween != null and _hover_tween.is_valid():
		_hover_tween.kill()
	_hover_tween = null
	scale = Vector2.ONE
	z_index = 0
	_pointer_down = false
	_drag_started = false
	pack_id = p_pack_id
	entity = p_entity
	_i18n = p_i18n
	_assets = p_assets
	if _cosmetics != null and _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
		_cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
	_cosmetics = p_cosmetics
	if _cosmetics != null:
		_cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	is_actionable = p_actionable
	is_selected = p_selected
	drag_actions = p_drag_actions
	is_compact_resource = p_resource_size
	is_hand_size = p_hand_size and not p_resource_size
	is_square_mode = p_cosmetics.square_cards_mode and not p_hand_size and not p_resource_size

	var base_size := SIZE_STANDARD
	if p_resource_size:
		base_size = SIZE_RESOURCE
	elif is_square_mode:
		base_size = SIZE_SQUARE
	elif p_hand_size:
		base_size = SIZE_HAND
	custom_minimum_size = base_size * clampf(TcgThemeFactory.ui_scale, 1.0, 1.2)

	var is_hidden := TcgUtils.is_entity_hidden(entity)
	_face.visible = not is_hidden
	_sleeve_overlay.visible = is_hidden
	if is_hidden:
		_art_rect.texture = null
		_cost_label.text = ""
		_seat_chip.text = ""
		_title_label.text = ""
		_body_label.text = ""
		_stats_label.text = ""
		_damage_badge.text = ""
		_attach_label.text = ""
		_attach_strip.visible = false
		for c in _badges_box.get_children():
			_badges_box.remove_child(c)
			c.queue_free()
		modulate = Color.WHITE
		pivot_offset = custom_minimum_size * 0.5
		rotation_degrees = 0.0
		_rest_applied = false
		card_meta = {}
		drag_actions = []
		var slv := _cosmetics.get_sleeve()
		var sleeve_border: Color = slv["border"]
		if is_selected:
			sleeve_border = TcgThemeFactory.BORDER_ACCENT
		elif is_actionable:
			sleeve_border = TcgThemeFactory.GLOW_LEGAL
		_sleeve_overlay.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(slv["bg"], sleeve_border, 8, 3 if is_selected else 2, 4),
		)
		_sleeve_crest.text = TcgUtils.as_string(slv["crest"])
		_sleeve_crest.add_theme_color_override("font_color", slv["border"])
		_unhighlighted_border = false
		_base_panel_style = TcgThemeFactory.make_panel_style(slv["bg"], slv["border"], 8, 1, 2)
		add_theme_stylebox_override("panel", _base_panel_style)
		tooltip_text = _i18n.tr_key("common.face_down_card") if _i18n != null else "Face-Down Card"
		_apply_scaled_fonts()
		if has_focus():
			_apply_focus_ring()
		return

	var card_id := TcgUtils.as_string(entity.get("cardId", ""))
	card_meta = _assets.get_card_meta(pack_id, card_id)
	var colors := TcgUtils.as_array(card_meta.get("colors"))
	var primary_key := TcgUtils.as_string(colors[0]).to_lower() if colors.size() > 0 else "colorless"
	var primary_color: Color = TcgThemeFactory.faction_color(primary_key)

	var has_link := false
	for b in TcgUtils.as_array(entity.get("badges", [])):
		if b is Dictionary and TcgUtils.as_string(b.get("id", "")) == "link":
			has_link = true

	var border_col := TcgThemeFactory.border_subtle()
	var border_w := 1
	_unhighlighted_border = false
	var state_markers: PackedStringArray = []
	if is_selected:
		border_col = TcgThemeFactory.BORDER_ACCENT
		border_w = 3
		state_markers.append(_i18n.tr_key("table.state_selected") if _i18n != null else "[Selected]")
	elif is_actionable:
		border_col = TcgThemeFactory.GLOW_LEGAL
		border_w = 2
		state_markers.append(_i18n.tr_key("table.state_actionable") if _i18n != null else "[Actionable]")
	elif has_link:
		border_col = TcgThemeFactory.GLOW_LINK
		border_w = 2
	else:
		_unhighlighted_border = true
	for act_v in drag_actions:
		if act_v is Dictionary and "attack" in TcgUtils.as_string(act_v.get("actionKind", "")).to_lower():
			state_markers.append(_i18n.tr_key("table.state_attack") if _i18n != null else "[Targetable]")
			break

	_base_panel_style = TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL_ELEVATED, border_col, 8, border_w, 4)
	add_theme_stylebox_override("panel", _base_panel_style)
	var hdr_bg := Color("#111827") if primary_key == "black" else primary_color.darkened(0.25)
	_header_bar.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(hdr_bg, primary_color, 4, 1, 3),
	)
	var hdr_fg := TcgThemeFactory.contrast_text_for_bg(hdr_bg)
	_cost_label.add_theme_color_override("font_color", hdr_fg)
	var chip_col := Color("#1e293b") if hdr_fg != Color.WHITE else (Color.WHITE if hdr_bg.get_luminance() > 0.35 else Color("#fef08a"))
	_seat_chip.add_theme_color_override("font_color", chip_col)

	var lv: Variant = card_meta.get("level")
	var cost: Variant = card_meta.get("cost")
	if p_resource_size:
		_cost_label.text = "EX" if card_id.begins_with("EX") else "RES"
	elif lv != null and TcgUtils.as_int(lv) > 0:
		_cost_label.text = "L%d · C%d" % [TcgUtils.as_int(lv), TcgUtils.as_int(cost if cost != null else 0)]
	elif cost != null:
		_cost_label.text = "C%d" % TcgUtils.as_int(cost)
	else:
		_cost_label.text = TcgUtils.as_string(card_meta.get("cardType", entity.get("entityKind", ""))).to_upper()

	_seat_chip.text = "P%d" % (TcgUtils.as_int(entity.get("controllerSeat", 0)) + 1) if p_show_seat_chip else ""
	var state_glyph := "★ " if is_selected else ("▶ " if is_actionable else ("⚡ " if has_link else ""))
	_title_label.text = state_glyph + _i18n.resolve_text(card_meta.get("name", card_id))

	var tex := _assets.get_card_texture(pack_id, card_id)
	if tex != null:
		_art_rect.texture = tex
		_art_rect.visible = true
		_body_label.visible = false
	else:
		_art_rect.texture = null
		_art_rect.visible = false
		_body_label.visible = not is_square_mode
		var card_type := TcgUtils.as_string(card_meta.get("cardType", entity.get("entityKind", ""))).to_upper()
		_body_label.text = card_type if p_resource_size else "%s\n%s" % [card_type, card_id]

	# Badges
	for c in _badges_box.get_children():
		_badges_box.remove_child(c)
		c.queue_free()
	var badges := TcgUtils.as_array(entity.get("badges", []))
	var max_badges := 2 if is_square_mode else 3
	var badge_texts: PackedStringArray = []
	for i in range(badges.size()):
		var b_all := TcgUtils.as_dict(badges[i])
		var b_lbl := _i18n.resolve_text(b_all.get("label", ""))
		if b_lbl != "":
			badge_texts.append(b_lbl)
		if i < max_badges:
			var pill := Label.new()
			var tone := TcgUtils.as_string(b_all.get("tone", "neutral"))
			var tone_glyph := "🔗 " if tone == "link" else (
				"🛡 " if tone == "shield" else (
					"◆ " if tone == "accent" else ""
				)
			)
			pill.text = tone_glyph + b_lbl
			pill.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
			var col := TcgThemeFactory.GLOW_LINK if tone == "link" else (
				TcgThemeFactory.GLOW_SHIELD if tone == "shield" else (
					TcgThemeFactory.GLOW_LEGAL if tone == "accent" else Color("#fbbf24")
				)
			)
			pill.add_theme_color_override("font_color", col)
			_badges_box.add_child(pill)
	var tip_parts: PackedStringArray = [_title_label.text]
	if _cost_label.text != "":
		tip_parts.append(_cost_label.text)
	for sm in state_markers:
		tip_parts.append(sm)
	if not badge_texts.is_empty():
		tip_parts.append("[" + ", ".join(badge_texts) + "]")
	tooltip_text = " · ".join(tip_parts)

	# Stats + Damage
	var stats := TcgUtils.as_dict(entity.get("stats", {}))
	var counters := TcgUtils.as_dict(entity.get("counters", {}))
	var dmg := TcgUtils.as_int(counters.get("damage", 0))
	if stats.has("ap") and stats.has("hp"):
		var rem_hp: int = maxi(0, TcgUtils.as_int(stats["hp"]) - dmg)
		_stats_label.text = "⚔%d  ♥%d/%d" % [TcgUtils.as_int(stats["ap"]), rem_hp, TcgUtils.as_int(stats["hp"])]
	elif stats.has("hp"):
		var rem_b: int = maxi(0, TcgUtils.as_int(stats["hp"]) - dmg)
		_stats_label.text = "🛡 %d/%d" % [rem_b, TcgUtils.as_int(stats["hp"])]
	elif stats.has("apBonus") or stats.has("hpBonus"):
		_stats_label.text = "+%d / +%d" % [TcgUtils.as_int(stats.get("apBonus", 0)), TcgUtils.as_int(stats.get("hpBonus", 0))]
	else:
		var keys: Array = stats.keys()
		keys.sort()
		var parts: Array[String] = []
		for k in keys:
			var v: Variant = stats[k]
			if v is int or v is float or (v is String and str(v) != ""):
				parts.append("%s:%s" % [str(k), str(int(v)) if v is float and is_zero_approx(v - roundf(v)) else str(v)])
				if parts.size() >= 2:
					break
		_stats_label.text = " · ".join(parts)
	_damage_badge.text = "-%d" % dmg if dmg > 0 else ""
	_stats_label.get_parent().visible = _stats_label.text != "" or _damage_badge.text != ""

	# Attachment strip
	var attachments := TcgUtils.as_array(entity.get("attachments", []))
	if attachments.size() > 0:
		var first_att := TcgUtils.as_dict(attachments[0])
		var att_text := _i18n.tr_key("common.face_down_card") if _i18n != null else "Face-Down Card"
		if not TcgUtils.is_entity_hidden(first_att):
			var att_id := TcgUtils.as_string(first_att.get("cardId", ""))
			var att_meta := _assets.get_card_meta(pack_id, att_id)
			att_text = _i18n.resolve_text(att_meta.get("name", att_id))
		_attach_strip.visible = true
		_attach_strip.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(
				Color("#2b2110") if has_link else Color("#18253a"),
				TcgThemeFactory.GLOW_LINK if has_link else TcgThemeFactory.BORDER_SUBTLE,
				4,
				1,
				2,
			),
		)
		_attach_label.text = ("⚡ " if has_link else "＋ ") + att_text
		if attachments.size() > 1:
			_attach_label.text += " (+%d)" % (attachments.size() - 1)
	else:
		_attach_strip.visible = false

	# Rest orientation visual feedback (tilted cleanly without breaking container layout)
	var rested := TcgUtils.as_string(entity.get("orientation", "active")) == "rested"
	modulate = Color(0.72, 0.78, 0.88, 0.92) if rested else Color.WHITE
	pivot_offset = custom_minimum_size * 0.5
	rotation_degrees = 14.0 if rested else 0.0
	_rest_applied = rested
	_apply_scaled_fonts()
	if has_focus():
		_apply_focus_ring()

func _apply_focus_ring() -> void:
	if _base_panel_style == null:
		return
	var focus_sb := _base_panel_style.duplicate() as StyleBoxFlat
	focus_sb.border_color = Color("#fde047") if TcgThemeFactory.high_contrast else Color("#f8fafc")
	focus_sb.set_border_width_all(maxi(2, focus_sb.border_width_left))
	add_theme_stylebox_override("panel", focus_sb)

func _apply_scaled_fonts() -> void:
	if _cost_label != null:
		_cost_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	if _seat_chip != null:
		_seat_chip.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
	if _body_label != null:
		_body_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
	if _title_label != null:
		_title_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	if _stats_label != null:
		_stats_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	if _damage_badge != null:
		_damage_badge.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	if _attach_label != null:
		_attach_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(10))
	if _badges_box != null:
		var pill_font := TcgThemeFactory.scaled_font(10)
		for child in _badges_box.get_children():
			if child is Label:
				(child as Label).add_theme_font_size_override("font_size", pill_font)

func _on_hover_enter() -> void:
	_hovered = true
	z_index = 10
	if not TcgUtils.is_entity_hidden(entity):
		card_hovered.emit(entity, card_meta)
	_scale_to(Vector2(1.06, 1.06))

func _on_hover_exit() -> void:
	_hovered = false
	if not has_focus():
		z_index = 0
		_scale_to(Vector2.ONE)

func _on_focus_enter() -> void:
	z_index = 10
	_apply_focus_ring()
	if not TcgUtils.is_entity_hidden(entity):
		card_hovered.emit(entity, card_meta)
	_scale_to(Vector2(1.06, 1.06))

func _on_focus_exit() -> void:
	if _base_panel_style != null:
		add_theme_stylebox_override("panel", _base_panel_style)
	if _hovered:
		z_index = 10
		_scale_to(Vector2(1.06, 1.06))
	else:
		z_index = 0
		_scale_to(Vector2.ONE)

func _on_cosmetics_changed() -> void:
	if _cosmetics != null and _cosmetics.reduced_motion:
		if _hover_tween != null and _hover_tween.is_valid():
			_hover_tween.kill()
		_hover_tween = null
		scale = Vector2.ONE
	if _cosmetics != null:
		TcgThemeFactory.apply_cosmetics(_cosmetics)
	_apply_scaled_fonts()
	if _base_panel_style != null:
		if _unhighlighted_border and not TcgUtils.is_entity_hidden(entity):
			_base_panel_style.border_color = TcgThemeFactory.border_subtle()
		if has_focus():
			_apply_focus_ring()
		else:
			add_theme_stylebox_override("panel", _base_panel_style)

func _scale_to(target: Vector2) -> void:
	if _hover_tween != null and _hover_tween.is_valid():
		_hover_tween.kill()
	_hover_tween = null
	if _cosmetics != null and _cosmetics.reduced_motion:
		scale = Vector2.ONE
		return
	if is_inside_tree():
		_hover_tween = create_tween()
		_hover_tween.tween_property(self, "scale", target, 0.10)

func _gui_input(event: InputEvent) -> void:
	if event.is_action_pressed("ui_accept"):
		accept_event()
		if TcgUtils.is_entity_hidden(entity):
			card_clicked.emit(_hidden_target(), {})
		else:
			card_clicked.emit(entity, card_meta)
		return
	if not event is InputEventMouseButton or event.button_index != MOUSE_BUTTON_LEFT:
		return
	if event.pressed:
		_pointer_down = true
		_drag_started = false
		_press_pos = event.position
		return
	var clicked := _pointer_down and not _drag_started
	_pointer_down = false
	if clicked and _press_pos.distance_to(event.position) <= DRAG_THRESHOLD and Rect2(Vector2.ZERO, size).has_point(event.position):
		if TcgUtils.is_entity_hidden(entity):
			card_clicked.emit(_hidden_target(), {})
		else:
			card_clicked.emit(entity, card_meta)

func _hidden_target() -> Dictionary:
	return {"ref": TcgUtils.as_dict(entity.get("ref")), "hidden": true, "orientation": "face_down"}

func _get_drag_data(_at_position: Vector2) -> Variant:
	if drag_actions.is_empty() or TcgUtils.is_entity_hidden(entity):
		return null
	_drag_started = true
	_pointer_down = false
	var preview := Label.new()
	preview.text = "🎴 " + _title_label.text
	preview.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	set_drag_preview(preview)
	return {"entity": entity, "actions": drag_actions}

func _can_drop_data(_at_position: Vector2, data: Variant) -> bool:
	if not (data is Dictionary) or not data.has("actions"):
		return false
	var my_ref: Variant = entity.get("ref")
	if not (my_ref is Dictionary):
		return false
	for act in TcgUtils.as_array(data.get("actions")):
		if act is Dictionary:
			for ref in TcgUtils.as_array(act.get("validTargetRefs", [])):
				if TcgUtils.same_entity_ref(ref, my_ref):
					return true
	return false

func _drop_data(_at_position: Vector2, data: Variant) -> void:
	if data is Dictionary:
		card_dropped_on_entity.emit(data, _hidden_target() if TcgUtils.is_entity_hidden(entity) else entity)
