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
	_root.add_child(_opponents_box)

	# Center status bar (Turn Direction CW/CCW, Combat banner, drop hint)
	_center_strip = HBoxContainer.new()
	_center_strip.alignment = BoxContainer.ALIGNMENT_CENTER
	_center_strip.add_theme_constant_override("separation", 12)
	_direction_badge = Label.new()
	_direction_badge.add_theme_font_size_override("font_size", 12)
	_direction_badge.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_center_strip.add_child(_direction_badge)
	_root.add_child(_center_strip)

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
	mate_v.add_child(_teammate_hand_row)
	_teammate_hand_panel.add_child(mate_v)
	_root.add_child(_teammate_hand_panel)

	# Inline Action Choice / Target Selection Bar
	_action_bar = HBoxContainer.new()
	_action_bar.visible = false
	_action_bar.alignment = BoxContainer.ALIGNMENT_CENTER
	_action_bar.add_theme_constant_override("separation", 8)
	_root.add_child(_action_bar)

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

	var viewer: Dictionary = projection.get("viewer", {"kind": "spectator"})
	var viewer_seat: int = int(viewer.get("seatIndex", 0)) if str(viewer.get("kind", "")) == "seat" else 0
	var seats: Array = projection.get("seats", [])
	var teams: Array = projection.get("teams", [])
	var topology: Dictionary = projection.get("topology", {})
	var layout_mode: String = str(topology.get("layoutMode", "1v1"))
	var turn: Dictionary = projection.get("turn", {})
	var dir: String = str(turn.get("turnDirection", "clockwise"))

	var viewer_team_id := _team_id_of_seat(seats, viewer_seat)
	var dir_icon := "↻ CW" if dir == "clockwise" else "↺ CCW"
	var combat: Variant = projection.get("combat")
	var combat_text := ""
	if combat is Dictionary:
		combat_text = "  |  ⚔ COMBAT [%s]" % str(combat.get("stage", "")).to_upper()
	_direction_badge.text = "TURN %d · %s · %s · %s%s" % [
		int(projection.get("turnNumber", 1)),
		str(projection.get("phase", "")).to_upper(),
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
			selected_ids[str(r.get("entityId", ""))] = true

	var highlight_candidate_ids := _merged_highlight_ids()

	# Render opposing teams (top row)
	for t in teams:
		var t_id := str(t.get("teamId", ""))
		if t_id == viewer_team_id:
			continue
		var opp_panel := _build_team_side_panel(
			projection, t, true, is_multi_team, selected_ids, highlight_candidate_ids, mat
		)
		_opponents_box.add_child(opp_panel)

	# Render viewer's team (bottom side)
	var own_team: Dictionary = {}
	for t in teams:
		if str(t.get("teamId", "")) == viewer_team_id:
			own_team = t
			break
	if not own_team.is_empty():
		var own_panel := _build_team_side_panel(
			projection, own_team, false, is_multi_team, selected_ids, highlight_candidate_ids, mat
		)
		_player_box.add_child(own_panel)

	# Render Teammate Hand Strip (2v2 CR 12-3 teammate hand visibility!)
	var show_mate := false
	if is_multi_team and str(viewer.get("kind", "")) == "seat":
		for z in projection.get("zones", []):
			if str(z.get("zoneId", "")) == "hand":
				var z_seat := int(z.get("ownerSeat", -1))
				if z_seat != viewer_seat and _team_id_of_seat(seats, z_seat) == viewer_team_id:
					var ents: Array = z.get("entities", [])
					if ents.size() > 0 and not bool(ents[0].get("hidden", true)):
						show_mate = true
						var title_lbl := _teammate_hand_panel.find_child("MateTitle", true, false) as Label
						if title_lbl:
							title_lbl.text = "%s (P%d — %d)" % [_i18n.tr_key("table.teammate_hand"), z_seat + 1, ents.size()]
						for ent in ents:
							var cv := CardView.new()
							cv.setup(str(projection.get("packId", "")), ent, _i18n, _assets, _cosmetics, false, false, [], false, false, true)
							cv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: entity_hovered.emit(e, m))
							_teammate_hand_row.add_child(cv)
	_teammate_hand_panel.visible = show_mate

	# Render own hand
	if str(viewer.get("kind", "")) == "seat":
		for z in projection.get("zones", []):
			if str(z.get("zoneId", "")) == "hand" and int(z.get("ownerSeat", -1)) == viewer_seat:
				for ent in z.get("entities", []):
					var ref_id := str(ent.get("ref", {}).get("entityId", ""))
					var acts: Array = _current_legal_by_source.get(ref_id, [])
					var can_act := acts.size() > 0 or highlight_candidate_ids.has(ref_id)
					var cv := CardView.new()
					cv.setup(
						str(projection.get("packId", "")),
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

func _merged_highlight_ids() -> Dictionary:
	var merged := _last_highlight_ids.duplicate()
	if not _pending_targeted_action.is_empty():
		for t_ref in _pending_targeted_action.get("validTargetRefs", []):
			if t_ref is Dictionary:
				merged[str(t_ref.get("entityId", ""))] = true
	elif not _pending_attack_source.is_empty():
		var sid := str(_pending_attack_source.get("entityId", ""))
		for act in _current_legal_by_source.get(sid, []):
			if act is Dictionary and str(act.get("intentKind", "")) == "attack":
				for t_ref in act.get("validTargetRefs", []):
					if t_ref is Dictionary:
						merged[str(t_ref.get("entityId", ""))] = true
	return merged

func _build_team_side_panel(
	projection: Dictionary,
	team: Dictionary,
	is_opponent: bool,
	show_seat_chips: bool,
	selected_ids: Dictionary,
	highlight_candidate_ids: Dictionary,
	mat: Dictionary
) -> PanelContainer:
	var t_id := str(team.get("teamId", ""))
	var t_seats: Array = team.get("seats", [])
	var seats_arr: Array = projection.get("seats", [])
	var all_eliminated := true
	for s_idx in t_seats:
		if int(s_idx) < seats_arr.size() and not bool(seats_arr[int(s_idx)].get("eliminated", false)):
			all_eliminated = false

	var panel := PanelContainer.new()
	panel.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	var border_col: Color = TcgThemeFactory.GLOW_ATTACK if (is_opponent and _can_attack_team(t_id)) else mat["border"]
	panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(mat["zone"], border_col, 8, 2 if is_opponent and _can_attack_team(t_id) else 1, 8),
	)
	if all_eliminated:
		panel.modulate = Color(0.45, 0.45, 0.50, 0.7)

	var vbox := VBoxContainer.new()
	vbox.add_theme_constant_override("separation", 6)
	panel.add_child(vbox)

	# Team Header (Shield count, Base HP, Seat statuses, Attack Team target button!)
	var header := HBoxContainer.new()
	header.add_theme_constant_override("separation", 10)
	var shield_zone := _find_zone(projection, "shields", "", t_id)
	var base_zone := _find_zone(projection, "base", "", t_id)
	if base_zone.is_empty():
		base_zone = _find_zone(projection, "bastion", "", t_id)
	var sh_count := int(shield_zone.get("count", 0))
	var base_ents: Array = base_zone.get("entities", [])
	var base_hp_txt := "No Base"
	if base_ents.size() > 0:
		var b_ent: Dictionary = base_ents[0]
		var max_hp := int(b_ent.get("stats", {}).get("hp", 3))
		var b_dmg := int(b_ent.get("counters", {}).get("damage", 0))
		base_hp_txt = "Base %d/%d" % [max(0, max_hp - b_dmg), max_hp]

	var name_lbl := Label.new()
	var seat_tags := PackedStringArray()
	for s_idx in t_seats:
		var tag := "P%d" % (int(s_idx) + 1)
		if int(s_idx) == int(team.get("leaderSeat", -1)) and t_seats.size() > 1:
			tag += "★"
		seat_tags.append(tag)
	name_lbl.text = "%s (%s)  |  🛡 Shields: %d  |  🏰 %s%s" % [
		t_id.to_upper(),
		", ".join(seat_tags),
		sh_count,
		base_hp_txt,
		"  [ELIMINATED]" if all_eliminated else "",
	]
	name_lbl.add_theme_font_size_override("font_size", 12)
	name_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	header.add_child(name_lbl)

	var sp := Control.new()
	sp.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	header.add_child(sp)

	if is_opponent and not all_eliminated:
		var target_btn := Button.new()
		target_btn.text = "⚔ Attack Shield/Base"
		TcgThemeFactory.style_button(target_btn, true)
		target_btn.visible = _can_attack_team(t_id)
		target_btn.pressed.connect(func() -> void: team_target_clicked.emit(t_id))
		header.add_child(target_btn)

	vbox.add_child(header)

	# Battle Area (team units + Base card)
	var battle_zone := _find_zone(projection, "battle", "", t_id)
	if battle_zone.is_empty():
		battle_zone = _find_zone(projection, "battlefield", "", t_id)
	var battle_row := HBoxContainer.new()
	battle_row.add_theme_constant_override("separation", 6)
	battle_row.custom_minimum_size = Vector2(0, 110 if _cosmetics.square_cards_mode else 166)

	# Show Base card at left of battle area
	if base_ents.size() > 0:
		var bv := CardView.new()
		var b_ref_id := str(base_ents[0].get("ref", {}).get("entityId", ""))
		var b_acts: Array = _current_legal_by_source.get(b_ref_id, [])
		bv.setup(
			str(projection.get("packId", "")),
			base_ents[0],
			_i18n,
			_assets,
			_cosmetics,
			b_acts.size() > 0,
			selected_ids.has(b_ref_id),
			b_acts,
			false,
			false,
			false,
		)
		bv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: entity_hovered.emit(e, m))
		bv.card_clicked.connect(_on_board_card_clicked)
		battle_row.add_child(bv)

	for u in battle_zone.get("entities", []):
		var ref_id := str(u.get("ref", {}).get("entityId", ""))
		var u_acts: Array = _current_legal_by_source.get(ref_id, [])
		var can_act := u_acts.size() > 0 or highlight_candidate_ids.has(ref_id)
		var uv := CardView.new()
		uv.setup(
			str(projection.get("packId", "")),
			u,
			_i18n,
			_assets,
			_cosmetics,
			can_act,
			selected_ids.has(ref_id),
			u_acts,
			false,
			false,
			show_seat_chips,
		)
		uv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: entity_hovered.emit(e, m))
		uv.card_clicked.connect(_on_board_card_clicked)
		uv.card_dropped_on_entity.connect(_on_card_dropped_on_entity)
		battle_row.add_child(uv)
	vbox.add_child(battle_row)

	# Per-seat Resource & Pile summary bar
	var trays := HBoxContainer.new()
	trays.add_theme_constant_override("separation", 12)
	for s_idx in t_seats:
		var seat_i := int(s_idx)
		var res_z := _find_zone(projection, "resources", str(seat_i), "")
		if res_z.is_empty():
			res_z = _find_zone(projection, "mana", str(seat_i), "")
		var deck_z := _find_zone(projection, "deck", str(seat_i), "")
		var trash_z := _find_zone(projection, "trash", str(seat_i), "")
		if trash_z.is_empty():
			trash_z = _find_zone(projection, "grave", str(seat_i), "")
		var hand_z := _find_zone(projection, "hand", str(seat_i), "")

		var active_res := 0
		var ex_res := 0
		for r in res_z.get("entities", []):
			if str(r.get("orientation", "")) == "active":
				active_res += 1
			if str(r.get("entityKind", "")) == "token":
				ex_res += 1

		var tray_lbl := Label.new()
		tray_lbl.text = "P%d: 💎 %d/%d (EX:%d) · 🃏 Hand:%d · 📚 Deck:%d · 🗑 Trash:%d" % [
			seat_i + 1,
			active_res,
			int(res_z.get("count", 0)),
			ex_res,
			int(hand_z.get("count", 0)),
			int(deck_z.get("count", 0)),
			int(trash_z.get("count", 0)),
		]
		tray_lbl.add_theme_font_size_override("font_size", 11)
		tray_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		trays.add_child(tray_lbl)
	vbox.add_child(trays)

	return panel

func _index_legal_actions(projection: Dictionary) -> void:
	_current_legal_by_source.clear()
	var legal: Variant = projection.get("legalActions")
	if not (legal is Dictionary):
		return
	for act in legal.get("actions", []):
		if act is Dictionary and act.has("sourceRef"):
			var sid := str(act["sourceRef"].get("entityId", ""))
			if not _current_legal_by_source.has(sid):
				_current_legal_by_source[sid] = []
			_current_legal_by_source[sid].append(act)

func _can_attack_team(team_id: String) -> bool:
	if not _pending_targeted_action.is_empty():
		var t_teams: Variant = _pending_targeted_action.get("validTargetTeams", [])
		return t_teams is Array and (t_teams as Array).has(team_id)
	if not _pending_attack_source.is_empty():
		var sid := str(_pending_attack_source.get("entityId", ""))
		for act in _current_legal_by_source.get(sid, []):
			if act is Dictionary and str(act.get("intentKind", "")) == "attack":
				var teams: Array = act.get("validTargetTeams", [])
				if teams.has(team_id):
					return true
		return false
	var legal: Variant = _current_projection.get("legalActions")
	if not (legal is Dictionary):
		return false
	for act in legal.get("actions", []):
		if act is Dictionary and str(act.get("intentKind", "")) == "attack":
			var teams: Array = act.get("validTargetTeams", [])
			if teams.has(team_id):
				return true
	return false

func _is_targeted_action(act: Dictionary) -> bool:
	var refs: Variant = act.get("validTargetRefs")
	if refs is Array and not (refs as Array).is_empty():
		return true
	var teams: Variant = act.get("validTargetTeams")
	if teams is Array and not (teams as Array).is_empty():
		return true
	var seats: Variant = act.get("validTargetSeats")
	if seats is Array and not (seats as Array).is_empty():
		return true
	return false

func _clear_action_bar() -> void:
	if _action_bar == null:
		return
	_clear_children(_action_bar)
	_action_bar.visible = false

func _clear_pending_selections() -> void:
	_pending_attack_source = {}
	_pending_targeted_action = {}
	_clear_action_bar()

func begin_action_target_selection(act: Dictionary) -> void:
	if _prompt_active:
		return
	_pending_attack_source = {}
	_pending_targeted_action = act
	_clear_action_bar()
	_action_bar.visible = true

	var act_label := _i18n.resolve_text(act.get("label", act.get("intentKind", "Action"))) if _i18n else str(act.get("intentKind", "Action"))
	var hint := Label.new()
	hint.text = "Select target for: %s" % act_label
	hint.add_theme_font_size_override("font_size", 12)
	hint.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_action_bar.add_child(hint)

	var teams: Variant = act.get("validTargetTeams", [])
	if teams is Array:
		for tid in teams:
			var t_str := str(tid)
			var t_btn := Button.new()
			t_btn.text = "Target %s" % t_str.to_upper()
			TcgThemeFactory.style_button(t_btn, true)
			t_btn.pressed.connect(func() -> void:
				var intent := _build_intent(act)
				intent["targetTeamId"] = t_str
				_clear_pending_selections()
				action_triggered.emit(intent)
			)
			_action_bar.add_child(t_btn)

	var cancel_btn := Button.new()
	cancel_btn.text = "Cancel"
	TcgThemeFactory.style_button(cancel_btn, false)
	cancel_btn.pressed.connect(func() -> void:
		_clear_pending_selections()
		_rebuild_board_ui()
	)
	_action_bar.add_child(cancel_btn)
	_rebuild_board_ui()

func _begin_attack_selection(source_entity: Dictionary) -> void:
	_pending_targeted_action = {}
	_pending_attack_source = source_entity.get("ref", {})
	_clear_action_bar()
	_action_bar.visible = true

	var hint := Label.new()
	hint.text = "Select attack target (enemy unit or Attack Shield/Base)"
	hint.add_theme_font_size_override("font_size", 12)
	hint.add_theme_color_override("font_color", TcgThemeFactory.GLOW_ATTACK)
	_action_bar.add_child(hint)

	var cancel_btn := Button.new()
	cancel_btn.text = "Cancel"
	TcgThemeFactory.style_button(cancel_btn, false)
	cancel_btn.pressed.connect(func() -> void:
		_clear_pending_selections()
		_rebuild_board_ui()
	)
	_action_bar.add_child(cancel_btn)
	_rebuild_board_ui()

func _show_action_bar_choices(acts: Array, source_entity: Dictionary) -> void:
	_clear_pending_selections()
	_action_bar.visible = true
	for act in acts:
		if not (act is Dictionary):
			continue
		var btn := Button.new()
		var ik := str(act.get("intentKind", ""))
		btn.text = _i18n.resolve_text(act.get("label", ik)) if _i18n else ik
		TcgThemeFactory.style_button(btn, true)
		var captured_act: Dictionary = act
		btn.pressed.connect(func() -> void:
			_execute_or_select_action(captured_act, source_entity)
		)
		_action_bar.add_child(btn)

	var cancel_btn := Button.new()
	cancel_btn.text = "Cancel"
	TcgThemeFactory.style_button(cancel_btn, false)
	cancel_btn.pressed.connect(func() -> void:
		_clear_pending_selections()
		_rebuild_board_ui()
	)
	_action_bar.add_child(cancel_btn)

func _execute_or_select_action(act: Dictionary, source_entity: Dictionary) -> void:
	if str(act.get("intentKind", "")) == "attack":
		_begin_attack_selection(source_entity)
	elif _is_targeted_action(act):
		begin_action_target_selection(act)
	else:
		_clear_pending_selections()
		action_triggered.emit(_build_intent(act))

func _on_hand_card_clicked(entity: Dictionary, meta: Dictionary) -> void:
	entity_clicked.emit(entity, meta)
	if _prompt_active:
		return
	var ref_id := str(entity.get("ref", {}).get("entityId", ""))
	if not _pending_targeted_action.is_empty():
		for t_ref in _pending_targeted_action.get("validTargetRefs", []):
			if t_ref is Dictionary and str(t_ref.get("entityId", "")) == ref_id:
				var intent := _build_intent(_pending_targeted_action)
				intent["targetRef"] = entity["ref"]
				_clear_pending_selections()
				action_triggered.emit(intent)
				return
		_clear_pending_selections()
		_rebuild_board_ui()

	var acts: Array = _current_legal_by_source.get(ref_id, [])
	if acts.size() == 1:
		var act: Dictionary = acts[0]
		if _is_targeted_action(act):
			begin_action_target_selection(act)
		else:
			_clear_pending_selections()
			action_triggered.emit(_build_intent(act))
	elif acts.size() >= 2:
		_show_action_bar_choices(acts, entity)

func _on_board_card_clicked(entity: Dictionary, meta: Dictionary) -> void:
	entity_clicked.emit(entity, meta)
	if _prompt_active:
		return
	var ref_id := str(entity.get("ref", {}).get("entityId", ""))
	if not _pending_targeted_action.is_empty():
		for t_ref in _pending_targeted_action.get("validTargetRefs", []):
			if t_ref is Dictionary and str(t_ref.get("entityId", "")) == ref_id:
				var intent := _build_intent(_pending_targeted_action)
				intent["targetRef"] = entity["ref"]
				_clear_pending_selections()
				action_triggered.emit(intent)
				return
		_pending_targeted_action = {}
	elif not _pending_attack_source.is_empty():
		var atk_acts: Array = _current_legal_by_source.get(str(_pending_attack_source.get("entityId", "")), [])
		for act in atk_acts:
			if act is Dictionary and str(act.get("intentKind", "")) == "attack":
				for t_ref in act.get("validTargetRefs", []):
					if t_ref is Dictionary and str(t_ref.get("entityId", "")) == ref_id:
						var intent := _build_intent(act)
						intent["targetRef"] = entity["ref"]
						_clear_pending_selections()
						action_triggered.emit(intent)
						return
		_pending_attack_source = {}

	var acts: Array = _current_legal_by_source.get(ref_id, [])
	if acts.is_empty():
		_clear_action_bar()
		_rebuild_board_ui()
		return
	if acts.size() == 1:
		_execute_or_select_action(acts[0], entity)
	else:
		_show_action_bar_choices(acts, entity)

func _on_card_dropped_on_entity(drag_payload: Dictionary, target_entity: Dictionary) -> void:
	if _prompt_active:
		return
	var target_ref: Dictionary = target_entity.get("ref", {})
	var target_id := str(target_ref.get("entityId", ""))
	for act in drag_payload.get("actions", []):
		if act is Dictionary:
			for ref in act.get("validTargetRefs", []):
				if str(ref.get("entityId", "")) == target_id:
					var intent := _build_intent(act)
					intent["targetRef"] = target_ref
					_clear_pending_selections()
					action_triggered.emit(intent)
					return

func trigger_attack_against_team(team_id: String) -> void:
	if _prompt_active:
		return
	if not _pending_targeted_action.is_empty():
		var t_teams: Variant = _pending_targeted_action.get("validTargetTeams", [])
		if t_teams is Array and (t_teams as Array).has(team_id):
			var intent := _build_intent(_pending_targeted_action)
			intent["targetTeamId"] = team_id
			_clear_pending_selections()
			action_triggered.emit(intent)
			return
	var legal: Variant = _current_projection.get("legalActions")
	if not (legal is Dictionary):
		return
	var chosen_source_id := str(_pending_attack_source.get("entityId", ""))
	var candidates: Array = _current_legal_by_source.get(chosen_source_id, []) if chosen_source_id != "" else legal.get("actions", [])
	for act in candidates:
		if act is Dictionary and str(act.get("intentKind", "")) == "attack":
			var teams: Array = act.get("validTargetTeams", [])
			if teams.has(team_id):
				var intent := _build_intent(act)
				intent["targetTeamId"] = team_id
				_clear_pending_selections()
				action_triggered.emit(intent)
				return

func _build_intent(act: Dictionary) -> Dictionary:
	var intent: Dictionary = {"kind": str(act.get("intentKind", ""))}
	if act.has("payload") and act["payload"] is Dictionary:
		for k in act["payload"]:
			intent[k] = act["payload"][k]
	if act.has("sourceRef"):
		intent["sourceRef"] = act["sourceRef"]
	if act.has("requiresCost") and act["requiresCost"] is Dictionary:
		intent["paymentRefs"] = act["requiresCost"].get("suggestedRefs", [])
	return intent

func _find_zone(projection: Dictionary, zone_id: String, seat_str: String, team_id: String) -> Dictionary:
	for z in projection.get("zones", []):
		if str(z.get("zoneId", "")) != zone_id:
			continue
		if team_id != "" and str(z.get("teamId", "")) == team_id:
			return z
		if seat_str != "" and str(z.get("ownerSeat", "")) == seat_str:
			return z
	return {}

func _clear_children(container: Node) -> void:
	for c in container.get_children():
		container.remove_child(c)
		c.queue_free()

func _team_id_of_seat(seats: Array, seat_idx: int) -> String:
	for s in seats:
		if int(s.get("seatIndex", -1)) == seat_idx:
			return str(s.get("teamId", "seat-%d" % seat_idx))
	return "seat-%d" % seat_idx
