class_name CardTableSurface
extends BoardSurface

## Responsive server-driven declarative playmat supporting:
## - 1v1 Standard (top opponent / bottom active player)
## - 2v2 Team Battle (shared Team Battle Area w/ seat color chips, shared Team Shields & Base,
##   collapsible Teammate Hand Strip for team-visible zones)
## - 3-4P FFA Ring (3-4P Free-For-All with CW/CCW direction badge & eliminated dimout)
## Supports drag-and-drop play to zones/units, click-to-attack teams/units, and Smart Auto-Pay!

var _bg: PanelContainer
var _root: VBoxContainer
var _opponents_box: HBoxContainer
var _center_strip: HBoxContainer
var _player_box: VBoxContainer
var _teammate_hand_panel: PanelContainer
var _teammate_hand_row: HBoxContainer
var _action_bar: HBoxContainer
var _hand_row: HBoxContainer
var _direction_badge: Label

var _current_projection: Dictionary = {}
var _current_legal_by_source: Dictionary = {}
var _pending_attack_source: Dictionary = {}
var _pending_targeted_action: Dictionary = {}
var _interaction_locked := false
var _prompt_active: bool = false
var _last_selected_refs: Array = []
var _last_highlight_ids: Dictionary = {}
var _i18n: TcgI18n
var _assets: PackAssetLoader
var _cosmetics: CosmeticsManager

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_layout()

func set_interaction_locked(locked: bool) -> void:
	_interaction_locked = locked
	if locked:
		_clear_pending_selections()
	visible = not locked

func clear_board() -> void:
	_current_projection = {}
	_current_legal_by_source.clear()
	_last_selected_refs.clear()
	_last_highlight_ids.clear()
	_prompt_active = false
	_clear_pending_selections()
	_direction_badge.text = ""
	_teammate_hand_panel.visible = false
	for box in [_opponents_box, _player_box, _hand_row, _teammate_hand_row]:
		_clear_children(box)

func _scroll_row(row: Control) -> ScrollContainer:
	var scroll := ScrollContainer.new()
	scroll.vertical_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_AUTO
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.follow_focus = true
	scroll.add_child(row)
	return scroll

func _build_layout() -> void:
	_bg = PanelContainer.new()
	_bg.set_anchors_preset(Control.PRESET_FULL_RECT)
	add_child(_bg)

	var scroll := ScrollContainer.new()
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_bg.add_child(scroll)

	_root = VBoxContainer.new()
	_root.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_root.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_root.add_theme_constant_override("separation", 8)
	scroll.add_child(_root)

	# Top opponents row (1 opponent in 1v1, opposing team in 2v2, 2-3 opponents in FFA Ring)
	_opponents_box = HBoxContainer.new()
	_opponents_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_opponents_box.add_theme_constant_override("separation", 8)
	_root.add_child(_scroll_row(_opponents_box))

	# Center status bar (Turn Direction CW/CCW, Combat banner, drop hint)
	_center_strip = HBoxContainer.new()
	_center_strip.alignment = BoxContainer.ALIGNMENT_CENTER
	_center_strip.add_theme_constant_override("separation", 12)
	_direction_badge = Label.new()
	_direction_badge.add_theme_font_size_override("font_size", 12)
	_direction_badge.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_center_strip.add_child(_direction_badge)
	_root.add_child(_scroll_row(_center_strip))

	# Allied / Active player board
	_player_box = VBoxContainer.new()
	_player_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_player_box.add_theme_constant_override("separation", 6)
	_root.add_child(_player_box)

	# Collapsible Teammate Hand Strip (shown in 2v2 Team Battle when teammate hand is visible)
	_teammate_hand_panel = PanelContainer.new()
	_teammate_hand_panel.visible = false
	var mate_v := VBoxContainer.new()
	var mate_title := Label.new()
	mate_title.name = "MateTitle"
	mate_title.add_theme_font_size_override("font_size", 11)
	mate_title.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LINK)
	mate_v.add_child(mate_title)
	_teammate_hand_row = HBoxContainer.new()
	_teammate_hand_row.add_theme_constant_override("separation", 6)
	mate_v.add_child(_scroll_row(_teammate_hand_row))
	_teammate_hand_panel.add_child(mate_v)
	_root.add_child(_teammate_hand_panel)

	# Inline Action Choice / Target Selection Bar
	_action_bar = HBoxContainer.new()
	_action_bar.visible = false
	_action_bar.alignment = BoxContainer.ALIGNMENT_CENTER
	_action_bar.add_theme_constant_override("separation", 8)
	_root.add_child(_scroll_row(_action_bar))

	# Own hand fan strip
	var hand_panel := PanelContainer.new()
	hand_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#0c1422"), TcgThemeFactory.BORDER_SUBTLE, 8, 1, 6),
	)
	var hand_scroll := ScrollContainer.new()
	hand_scroll.custom_minimum_size = Vector2(0, 188)
	hand_scroll.vertical_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_hand_row = HBoxContainer.new()
	_hand_row.add_theme_constant_override("separation", 6)
	hand_scroll.add_child(_hand_row)
	hand_panel.add_child(hand_scroll)
	_root.add_child(hand_panel)

func render_projection(
	projection: Dictionary,
	i18n: TcgI18n,
	assets: PackAssetLoader,
	cosmetics: CosmeticsManager,
	selected_refs: Array,
	highlight_candidate_ids: Dictionary,
	prompt_active: bool = false
) -> void:
	if projection.is_empty():
		clear_board()
		return
	_current_projection = projection
	_i18n = i18n
	_assets = assets
	_cosmetics = cosmetics
	_prompt_active = prompt_active
	_last_selected_refs = selected_refs.duplicate()
	_last_highlight_ids = highlight_candidate_ids.duplicate()
	_clear_pending_selections()

	_index_legal_actions(projection)
	_rebuild_board_ui()

func _rebuild_board_ui() -> void:
	if _current_projection.is_empty() or _cosmetics == null or _i18n == null or _assets == null:
		return
	var projection := _current_projection
	var mat := _cosmetics.get_playmat()
	_bg.add_theme_stylebox_override("panel", TcgThemeFactory.make_panel_style(mat["bg"], mat["border"], 8, 1, 8))

	var viewer := TcgUtils.as_dict(projection.get("viewer"))
	var viewer_seat: int = TcgUtils.as_int(viewer.get("seatIndex", 0)) if TcgUtils.as_string(viewer.get("kind", "")) == "seat" else 0
	var teams := TcgUtils.projection_teams(projection)
	var topology := TcgUtils.as_dict(projection.get("topology", {}))
	var field_specs := _field_specs(topology)
	var layout_mode: String = TcgUtils.as_string(topology.get("layoutMode", "1v1"))
	var turn := TcgUtils.as_dict(projection.get("turn", {}))
	var dir: String = TcgUtils.as_string(turn.get("turnDirection", "clockwise"))

	var viewer_team_id := TcgUtils.team_id_of_seat(teams, viewer_seat)
	var dir_icon := "↻ CW" if dir == "clockwise" else "↺ CCW"
	var combat: Variant = projection.get("combat")
	var combat_text := ""
	if combat is Dictionary:
		combat_text = "  |  ⚔ COMBAT [%s]" % TcgUtils.as_string(combat.get("stage", "")).to_upper()
	_direction_badge.text = "TURN %d · %s · %s · %s%s" % [
		TcgUtils.as_int(projection.get("turnNumber", 1)),
		TcgUtils.as_string(projection.get("phase", "")).to_upper(),
		layout_mode.to_upper(),
		dir_icon,
		combat_text,
	]

	_clear_children(_opponents_box)
	_clear_children(_player_box)
	_clear_children(_teammate_hand_row)
	_clear_children(_hand_row)

	var is_multi_team := layout_mode == "team_2v2"
	var selected_ids := {}
	for r in _last_selected_refs:
		if r is Dictionary:
			selected_ids[TcgUtils.ref_key(r)] = true

	var highlight_candidate_ids := _merged_highlight_ids()

	# Render opposing teams (top row)
	for t in teams:
		if not t is Dictionary:
			continue
		var t_id := TcgUtils.as_string(t.get("teamId", ""))
		if t_id == viewer_team_id:
			continue
		var opp_panel := _build_team_side_panel(
			projection, t, true, is_multi_team, selected_ids, highlight_candidate_ids, mat, field_specs
		)
		opp_panel.custom_minimum_size.x = 380
		_opponents_box.add_child(opp_panel)

	# Render viewer's team (bottom side)
	var own_team: Dictionary = {}
	for t in teams:
		if not t is Dictionary:
			continue
		if TcgUtils.as_string(t.get("teamId", "")) == viewer_team_id:
			own_team = t
			break
	if not own_team.is_empty():
		var own_panel := _build_team_side_panel(
			projection, own_team, false, is_multi_team, selected_ids, highlight_candidate_ids, mat, field_specs
		)
		_player_box.add_child(own_panel)

	# Render Teammate Hand Strip (team-visible hand zones)
	var show_mate := false
	var show_hands := not field_specs.has("hand") and TcgUtils.as_string(viewer.get("kind")) == "seat"
	if is_multi_team and show_hands:
		for z in TcgUtils.as_array(projection.get("zones", [])):
			if not z is Dictionary:
				continue
			if TcgUtils.as_string(z.get("zoneId", "")) == "hand" and not TcgUtils.is_zone_concealed(projection, z):
				var z_seat := TcgUtils.as_int(z.get("ownerSeat"), -1)
				if z_seat != viewer_seat and TcgUtils.team_id_of_seat(teams, z_seat) == viewer_team_id:
					var ents := TcgUtils.as_array(z.get("entities", []))
					if ents.size() > 0 and not TcgUtils.is_entity_hidden(ents[0]):
						show_mate = true
						var title_lbl := _teammate_hand_panel.find_child("MateTitle", true, false) as Label
						if title_lbl:
							title_lbl.text = "%s (P%d — %d)" % [_i18n.tr_key("table.teammate_hand"), z_seat + 1, ents.size()]
						for ent in ents:
							if not ent is Dictionary:
								continue
							var cv := CardView.new()
							cv.setup(TcgUtils.as_string(projection.get("packId", "")), ent, _i18n, _assets, _cosmetics, false, false, [], false, false, true)
							cv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: entity_hovered.emit(e, m))
							_teammate_hand_row.add_child(cv)
	_teammate_hand_panel.visible = show_mate

	# Render own hand
	if show_hands:
		for z in TcgUtils.as_array(projection.get("zones", [])):
			if not z is Dictionary:
				continue
			if TcgUtils.as_string(z.get("zoneId", "")) == "hand" and TcgUtils.as_int(z.get("ownerSeat"), -1) == viewer_seat:
				if TcgUtils.is_zone_concealed(projection, z):
					continue
				for ent in TcgUtils.as_array(z.get("entities", [])):
					if not ent is Dictionary:
						continue
					var ref_id := TcgUtils.ref_key(ent.get("ref"))
					var acts: Array = _current_legal_by_source.get(ref_id, [])
					var can_act := acts.size() > 0 or _is_highlighted(ent.get("ref"), highlight_candidate_ids)
					var cv := CardView.new()
					cv.setup(
						TcgUtils.as_string(projection.get("packId", "")),
						ent,
						_i18n,
						_assets,
						_cosmetics,
						can_act,
						selected_ids.has(ref_id),
						acts,
						true,
						false,
						false,
					)
					cv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: entity_hovered.emit(e, m))
					cv.card_clicked.connect(_on_hand_card_clicked)
					_hand_row.add_child(cv)

func _is_highlighted(ref: Variant, ids: Dictionary) -> bool:
	var rk := TcgUtils.ref_key(ref)
	var eid := TcgUtils.ref_id(ref)
	return (rk != "" and ids.has(rk)) or (eid != "" and ids.has(eid))

func _merged_highlight_ids() -> Dictionary:
	var merged := _last_highlight_ids.duplicate()
	for act in _pending_actions():
		for ref in TcgUtils.as_array(act.get("validTargetRefs")):
			var rk := TcgUtils.ref_key(ref)
			if rk != "":
				merged[rk] = true
	return merged

func _build_team_side_panel(
	projection: Dictionary,
	team: Dictionary,
	is_opponent: bool,
	show_seat_chips: bool,
	selected_ids: Dictionary,
	highlight_candidate_ids: Dictionary,
	mat: Dictionary,
	field_specs: Dictionary
) -> PanelContainer:
	var t_id := TcgUtils.as_string(team.get("teamId", ""))
	var t_seats := TcgUtils.as_array(team.get("seats", []))
	var seats_arr := TcgUtils.as_array(projection.get("seats", []))
	var all_eliminated := true
	for s_idx in t_seats:
		var idx := TcgUtils.as_int(s_idx, -1)
		if idx >= 0 and idx < seats_arr.size() and not TcgUtils.as_bool(TcgUtils.as_dict(seats_arr[idx]).get("eliminated")):
			all_eliminated = false
			break

	var panel := PanelContainer.new()
	panel.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	var can_target := is_opponent and _can_attack_team(t_id)
	var border_col: Color = TcgThemeFactory.GLOW_ATTACK if can_target else mat["border"]
	panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(mat["zone"], border_col, 8, 2 if can_target else 1, 8),
	)
	if all_eliminated:
		panel.modulate = Color(0.45, 0.45, 0.50, 0.7)

	var vbox := VBoxContainer.new()
	vbox.add_theme_constant_override("separation", 6)
	panel.add_child(vbox)

	# Team Header (Shield count, Base HP, Seat statuses, Attack Team target button!)
	var header := HBoxContainer.new()
	header.add_theme_constant_override("separation", 10)
	# When teams are omitted, shared zones may be keyed by seat alone.
	var owner_seat := ""
	if TcgUtils.as_array(projection.get("teams")).is_empty() and t_seats.size() == 1:
		owner_seat = TcgUtils.as_string(t_seats[0])
	var shield_zone := _find_zone(projection, "shields", owner_seat, t_id)
	var base_zone := {} if field_specs.has("base") else _find_zone(projection, "base", owner_seat, t_id)
	if base_zone.is_empty() and not field_specs.has("bastion"):
		base_zone = _find_zone(projection, "bastion", owner_seat, t_id)
	var sh_count := TcgUtils.as_int(shield_zone.get("count", 0))
	var base_hidden := TcgUtils.is_zone_concealed(projection, base_zone)
	var base_ents := [] if base_hidden else TcgUtils.as_array(base_zone.get("entities")).filter(func(e: Variant) -> bool: return e is Dictionary)
	var base_hp_txt := "No Base" if base_ents.is_empty() and not base_hidden else "Base"
	if base_ents.size() > 0 and not TcgUtils.is_entity_hidden(base_ents[0]):
		var b_ent: Dictionary = base_ents[0]
		var max_hp := TcgUtils.as_int(TcgUtils.as_dict(b_ent.get("stats", {})).get("hp", 3))
		var b_dmg := TcgUtils.as_int(TcgUtils.as_dict(b_ent.get("counters", {})).get("damage", 0))
		base_hp_txt = "Base %d/%d" % [max(0, max_hp - b_dmg), max_hp]

	var name_lbl := Label.new()
	var seat_tags := PackedStringArray()
	for s_idx in t_seats:
		var tag := "P%d" % (TcgUtils.as_int(s_idx) + 1)
		if TcgUtils.as_int(s_idx) == TcgUtils.as_int(team.get("leaderSeat", -1)) and t_seats.size() > 1:
			tag += "★"
		seat_tags.append(tag)
	var specs := TcgUtils.as_array(TcgUtils.as_dict(projection.get("topology")).get("cardZones"))
	var show_shields := specs.is_empty() or not shield_zone.is_empty() or specs.any(func(z): return z is Dictionary and z.get("anchor") == "shields")
	var show_base := specs.is_empty() or not base_zone.is_empty() or specs.any(func(z): return z is Dictionary and z.get("anchor") == "base")
	name_lbl.text = "%s (%s)" % [t_id.to_upper(), ", ".join(seat_tags)]
	if show_shields:
		name_lbl.text += "  |  🛡 Shields: %d" % sh_count
	if show_base:
		name_lbl.text += "  |  🏰 " + base_hp_txt
	if all_eliminated:
		name_lbl.text += "  [ELIMINATED]"
	name_lbl.add_theme_font_size_override("font_size", 12)
	name_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	header.add_child(name_lbl)

	var sp := Control.new()
	sp.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	header.add_child(sp)

	if is_opponent and not all_eliminated:
		var target_btn := Button.new()
		target_btn.text = "⚔ Attack Shield/Base" if show_shields and show_base else _i18n.tr_key("table.target_team")
		TcgThemeFactory.style_button(target_btn, true)
		target_btn.visible = can_target
		target_btn.pressed.connect(func() -> void: team_target_clicked.emit(t_id))
		header.add_child(target_btn)

	vbox.add_child(_scroll_row(header))

	# Keep named rows side by side so the hand stays in view at desktop height.
	var fields := HBoxContainer.new()
	fields.add_theme_constant_override("separation", 8)
	var rows := _field_rows(projection, team, field_specs)
	if rows.is_empty():
		rows.append({"label": "", "entities": []})
	for row in rows:
		var group := HBoxContainer.new()
		group.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		if row.label != "":
			var heading := Label.new()
			heading.text = row.label
			heading.custom_minimum_size.x = 84
			heading.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
			heading.max_lines_visible = 3
			heading.tooltip_text = row.label
			heading.add_theme_font_size_override("font_size", 12)
			heading.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
			group.add_child(heading)
		var strip := HBoxContainer.new()
		strip.add_theme_constant_override("separation", 6)
		strip.custom_minimum_size.y = 110 if _cosmetics.square_cards_mode else 166
		if fields.get_child_count() == 0 and not base_ents.is_empty():
			strip.add_child(_field_card(base_ents[0], selected_ids, highlight_candidate_ids, false))
		for entity in row.entities:
			if entity is Dictionary:
				strip.add_child(_field_card(entity, selected_ids, highlight_candidate_ids, show_seat_chips))
		group.add_child(_scroll_row(strip))
		fields.add_child(group)
	vbox.add_child(fields)

	# Per-seat Resource & Pile summary bar
	var trays := HBoxContainer.new()
	trays.add_theme_constant_override("separation", 12)
	for s_idx in t_seats:
		var seat_i := TcgUtils.as_int(s_idx)
		var res_z := _find_zone(projection, "resources", TcgUtils.as_string(seat_i), "")
		if res_z.is_empty():
			res_z = _find_zone(projection, "mana", TcgUtils.as_string(seat_i), "")
		var deck_z := _find_zone(projection, "deck", TcgUtils.as_string(seat_i), "")
		var trash_z := _find_zone(projection, "trash", TcgUtils.as_string(seat_i), "")
		if trash_z.is_empty():
			trash_z = _find_zone(projection, "grave", TcgUtils.as_string(seat_i), "")
		var hand_z := {} if field_specs.has("hand") else _find_zone(projection, "hand", TcgUtils.as_string(seat_i), "")

		var active_res := 0
		var ex_res := 0
		var resources := [] if TcgUtils.is_zone_concealed(projection, res_z) else TcgUtils.as_array(res_z.get("entities"))
		for r in resources:
			if not r is Dictionary or TcgUtils.is_entity_hidden(r):
				continue
			if TcgUtils.as_string(r.get("orientation", "")) == "active":
				active_res += 1
			if TcgUtils.as_string(r.get("entityKind", "")) == "token":
				ex_res += 1

		var tray_lbl := Label.new()
		tray_lbl.text = "P%d: 💎 %d/%d (EX:%d) · 🃏 Hand:%d · 📚 Deck:%d · 🗑 Trash:%d" % [
			seat_i + 1,
			active_res,
			TcgUtils.as_int(res_z.get("count", 0)),
			ex_res,
			TcgUtils.as_int(hand_z.get("count", 0)),
			TcgUtils.as_int(deck_z.get("count", 0)),
			TcgUtils.as_int(trash_z.get("count", 0)),
		]
		tray_lbl.add_theme_font_size_override("font_size", 11)
		tray_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		trays.add_child(tray_lbl)
	if t_seats.size() == 1 and not show_shields and not show_base:
		header.add_child(trays)
	else:
		vbox.add_child(_scroll_row(trays))

	return panel

func _field_specs(topology: Dictionary) -> Dictionary:
	var fields := {}
	var fallback := {"battle": {}, "battlefield": {}}
	for spec in TcgUtils.as_array(topology.get("cardZones")):
		if not spec is Dictionary:
			continue
		if spec.get("anchor") in ["front_row", "back_row"]:
			fields[spec.get("zoneId")] = spec
		elif fallback.has(spec.get("zoneId")):
			fallback[spec.zoneId] = spec
	return fallback if fields.is_empty() else fields

func _field_rows(projection: Dictionary, team: Dictionary, fields: Dictionary) -> Array:
	var rows := []
	# JSON numbers arrive as floats. Array.has() distinguishes them from ints.
	var seats := TcgUtils.as_array(team.get("seats")).map(func(idx): return TcgUtils.as_int(idx, -2))
	for id in fields:
		var spec: Dictionary = fields[id]
		if spec.get("visibility", "public") != "public":
			continue
		for zone in TcgUtils.as_array(projection.get("zones")):
			if not zone is Dictionary or zone.get("zoneId") != id or zone.get("visibility", "public") != "public":
				continue
			var owner := TcgUtils.as_int(zone.get("ownerSeat"), -1)
			var scope := TcgUtils.as_string(zone.get("ownerScope", spec.get("owner", "seat" if owner >= 0 else "team")))
			if scope == "seat":
				if not seats.has(owner):
					continue
			elif scope != "team" or zone.get("teamId") != team.get("teamId"):
				continue
			var label := _i18n.resolve_text(spec.get("label", ""))
			if scope == "seat" and seats.size() > 1:
				label = "P%d · %s" % [owner + 1, label]
			rows.append({"label": label, "entities": TcgUtils.as_array(zone.get("entities"))})
	return rows

func _field_card(entity: Dictionary, selected: Dictionary, highlighted: Dictionary, show_seat: bool) -> CardView:
	var ref_id := TcgUtils.ref_key(entity.get("ref"))
	var actions: Array = _current_legal_by_source.get(ref_id, [])
	var card := CardView.new()
	card.setup(
		TcgUtils.as_string(_current_projection.get("packId")), entity, _i18n, _assets, _cosmetics,
		not actions.is_empty() or _is_highlighted(entity.get("ref"), highlighted),
		selected.has(ref_id), actions, false, false, show_seat,
	)
	card.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: entity_hovered.emit(e, m))
	card.card_clicked.connect(_on_board_card_clicked)
	card.card_dropped_on_entity.connect(_on_card_dropped_on_entity)
	return card

func _index_legal_actions(projection: Dictionary) -> void:
	_current_legal_by_source.clear()
	if _prompt_active or TcgUtils.as_dict(projection.get("viewer")).get("kind") == "spectator":
		return
	var legal := TcgUtils.as_dict(projection.get("legalActions"))
	for act in TcgUtils.as_array(legal.get("actions")):
		if not act is Dictionary:
			continue
		var key := TcgUtils.ref_key(act.get("sourceRef"))
		if key == "":
			continue
		if not _current_legal_by_source.has(key):
			_current_legal_by_source[key] = []
		_current_legal_by_source[key].append(act)

func _pending_actions() -> Array:
	if not _pending_targeted_action.is_empty():
		return [_pending_targeted_action]
	if _pending_attack_source.is_empty():
		return []
	var actions: Array = _current_legal_by_source.get(TcgUtils.ref_key(_pending_attack_source), [])
	return actions.filter(func(act: Dictionary) -> bool: return act.get("intentKind") == "attack")

func _team_actions(team_id: String) -> Array:
	if _prompt_active or _interaction_locked:
		return []
	var choices := _pending_actions()
	if _pending_targeted_action.is_empty() and _pending_attack_source.is_empty():
		for actions in _current_legal_by_source.values():
			for act in actions:
				if act.get("intentKind") == "attack":
					choices.append(act)
	return choices.filter(func(act: Dictionary) -> bool:
		return TcgUtils.as_array(act.get("validTargetTeams")).has(team_id)
	)

func _can_attack_team(team_id: String) -> bool:
	return not _team_actions(team_id).is_empty()

func _clear_action_bar() -> void:
	if _action_bar == null:
		return
	_clear_children(_action_bar)
	_action_bar.visible = false

func _clear_pending_selections() -> void:
	_pending_attack_source = {}
	_pending_targeted_action = {}
	_clear_action_bar()

func _add_action_button(label: String, callback: Callable, primary: bool = true) -> void:
	var button := Button.new()
	button.text = label
	TcgThemeFactory.style_button(button, primary)
	button.pressed.connect(callback)
	_action_bar.add_child(button)

func _cancel_selection() -> void:
	_clear_pending_selections()
	_rebuild_board_ui()

func _add_cancel() -> void:
	_add_action_button(_i18n.tr_key("table.cancel") if _i18n else "Cancel", _cancel_selection, false)

func _submit_target(act: Dictionary, field: String, value: Variant) -> void:
	if _interaction_locked or _prompt_active:
		return
	var intent := _build_intent(act)
	intent[field] = value
	_clear_pending_selections()
	action_triggered.emit(intent)

func begin_action_target_selection(act: Dictionary) -> void:
	if _prompt_active or _interaction_locked:
		return
	_clear_pending_selections()
	if act.get("intentKind") == "attack":
		_pending_attack_source = TcgUtils.as_dict(act.get("sourceRef"))
	_pending_targeted_action = act
	_action_bar.visible = true

	var act_label := _i18n.resolve_text(act.get("label", act.get("intentKind", "Action"))) if _i18n else TcgUtils.as_string(act.get("intentKind", "Action"))
	var hint := Label.new()
	hint.text = "Select target for: %s" % act_label
	hint.add_theme_font_size_override("font_size", 12)
	hint.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_action_bar.add_child(hint)

	for tid in TcgUtils.as_array(act.get("validTargetTeams")):
		var team := TcgUtils.as_string(tid)
		_add_action_button("Target %s" % team.to_upper(), _submit_target.bind(act, "targetTeamId", team))
	for seat in TcgUtils.as_array(act.get("validTargetSeats")):
		var idx := TcgUtils.as_int(seat)
		_add_action_button("Target P%d" % (idx + 1), _submit_target.bind(act, "targetSeat", idx))
	_add_cancel()
	_rebuild_board_ui()

func _show_action_bar_choices(acts: Array) -> void:
	_clear_pending_selections()
	_action_bar.visible = true
	for act in acts:
		var kind := TcgUtils.as_string(act.get("intentKind"))
		var label := _i18n.resolve_text(act.get("label", kind)) if _i18n else kind
		_add_action_button(label, _execute_or_select_action.bind(act))
	_add_cancel()

func _execute_or_select_action(act: Dictionary) -> void:
	if _prompt_active or _interaction_locked:
		return
	if TcgUtils.is_targeted_action(act):
		begin_action_target_selection(act)
	else:
		_clear_pending_selections()
		action_triggered.emit(_build_intent(act))

func _on_hand_card_clicked(entity: Dictionary, meta: Dictionary) -> void:
	_on_board_card_clicked(entity, meta)

func _on_board_card_clicked(entity: Dictionary, meta: Dictionary) -> void:
	entity_clicked.emit(entity, meta)
	if _prompt_active or _interaction_locked:
		return
	var ref := TcgUtils.as_dict(entity.get("ref"))
	if not _pending_targeted_action.is_empty() or not _pending_attack_source.is_empty():
		if not _try_entity_target(_pending_actions(), ref):
			_cancel_selection()
		return
	var acts: Array = _current_legal_by_source.get(TcgUtils.ref_key(ref), [])
	if acts.is_empty():
		_clear_action_bar()
	elif acts.size() == 1:
		_execute_or_select_action(acts[0])
	else:
		_show_action_bar_choices(acts)

func _try_entity_target(actions: Array, ref: Dictionary) -> bool:
	for act in actions:
		for target in TcgUtils.as_array(act.get("validTargetRefs")):
			if TcgUtils.same_entity_ref(target, ref):
				_submit_target(act, "targetRef", ref)
				return true
	return false

func _on_card_dropped_on_entity(drag_payload: Dictionary, target_entity: Dictionary) -> void:
	if _prompt_active or _interaction_locked:
		return
	var source := TcgUtils.as_dict(drag_payload.get("entity"))
	var key := TcgUtils.ref_key(source.get("ref"))
	_try_entity_target(_current_legal_by_source.get(key, []), TcgUtils.as_dict(target_entity.get("ref")))

func trigger_attack_against_team(team_id: String) -> void:
	var choices := _team_actions(team_id)
	if choices.size() == 1:
		_submit_target(choices[0], "targetTeamId", team_id)
	elif choices.size() > 1:
		_clear_pending_selections()
		_action_bar.visible = true
		for act in choices:
			var source := TcgUtils.ref_id(act.get("sourceRef"))
			_add_action_button("Attack %s with %s" % [team_id, source], _submit_target.bind(act, "targetTeamId", team_id))
		_add_cancel()

func _build_intent(act: Dictionary) -> Dictionary:
	return TcgUtils.build_action_intent(act, _cosmetics.smart_auto_pay if _cosmetics != null else true)

func _find_zone(projection: Dictionary, zone_id: String, seat_str: String, team_id: String) -> Dictionary:
	for z in TcgUtils.as_array(projection.get("zones", [])):
		if not z is Dictionary:
			continue
		if TcgUtils.as_string(z.get("zoneId", "")) != zone_id:
			continue
		if team_id != "" and TcgUtils.as_string(z.get("teamId", "")) == team_id:
			return z
		if seat_str != "" and (team_id == "" or not z.has("teamId")) and TcgUtils.as_int(z.get("ownerSeat"), -1) == TcgUtils.as_int(seat_str, -2):
			return z
	return {}

func _clear_children(container: Node) -> void:
	for c in container.get_children():
		container.remove_child(c)
		c.queue_free()
