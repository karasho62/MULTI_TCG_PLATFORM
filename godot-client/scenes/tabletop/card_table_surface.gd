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
var _shared_panel: PanelContainer
var _shared_box: VBoxContainer
var _player_box: VBoxContainer
var _teammate_hand_panel: PanelContainer
var _teammate_hand_row: HBoxContainer
var _action_bar: HFlowContainer
var _root_scroll: ScrollContainer
var _hand_panel: PanelContainer
var _hand_scroll: ScrollContainer
var _hand_row: HBoxContainer
var _restoring_focus: bool = false
var _last_input_was_pointer: bool = false
var _direction_badge: Label

var _current_projection: Dictionary = {}
var _current_legal_by_source: Dictionary = {}
var _pending_attack_source: Dictionary = {}
var _pending_targeted_action: Dictionary = {}
var _interaction_locked := false
var _prompt_active: bool = false
var spectator_focus_seat: int = -1
var _last_selected_refs: Array = []
var _last_highlight_ids: Dictionary = {}
var _i18n: TcgI18n
var _assets: PackAssetLoader
var _cosmetics: CosmeticsManager
var render_count: int = 0
var _last_rendered_revision: int = -1
var _last_rendered_match_id: String = ""
var _last_rendered_viewer_key: String = ""
var _card_views_by_key: Dictionary = {}
var _pending_drop_actions: bool = false
var _targeting_active: bool = false
var _rebuild_deferred_during_drag: bool = false
var _inspector_focus_target: Control = null
var _surface_focus_controls: Array[Control] = []

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_layout()

func _notification(what: int) -> void:
	if what == NOTIFICATION_EXIT_TREE or (what == NOTIFICATION_VISIBILITY_CHANGED and not is_visible_in_tree()):
		_clear_pending_selections()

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
	_card_views_by_key.clear()
	_surface_focus_controls.clear()
	_last_rendered_revision = -1
	_last_rendered_match_id = ""
	_last_rendered_viewer_key = ""
	_prompt_active = false
	spectator_focus_seat = -1
	_rebuild_deferred_during_drag = false
	_clear_pending_selections()
	_direction_badge.text = ""
	_teammate_hand_panel.visible = false
	_shared_panel.visible = false
	_hand_panel.visible = false
	for box in [_opponents_box, _shared_box, _player_box, _hand_row, _teammate_hand_row]:
		_clear_children(box)

func _scroll_row(row: Control) -> ScrollContainer:
	var scroll := ScrollContainer.new()
	scroll.vertical_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_AUTO
	scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	scroll.follow_focus = true
	scroll.add_child(row)
	scroll.gui_input.connect(func(ev: InputEvent) -> void:
		if ev is InputEventMouseButton and ev.pressed and (ev.button_index == MOUSE_BUTTON_WHEEL_UP or ev.button_index == MOUSE_BUTTON_WHEEL_DOWN):
			var content_w := row.get_combined_minimum_size().x
			if content_w > scroll.size.x + 1.0:
				var step := 48
				var delta := step if ev.button_index == MOUSE_BUTTON_WHEEL_DOWN else -step
				scroll.scroll_horizontal = clampi(scroll.scroll_horizontal + delta, 0, int(maxf(0.0, content_w - scroll.size.x)))
				scroll.accept_event()
	)
	return scroll

func _build_layout() -> void:
	_bg = PanelContainer.new()
	_bg.set_anchors_preset(Control.PRESET_FULL_RECT)
	add_child(_bg)

	_root_scroll = ScrollContainer.new()
	_root_scroll.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_root_scroll.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_root_scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_bg.add_child(_root_scroll)

	_root = VBoxContainer.new()
	_root.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_root.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_root.add_theme_constant_override("separation", 8)
	_root_scroll.add_child(_root)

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
	_direction_badge.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	_direction_badge.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_center_strip.add_child(_direction_badge)
	_root.add_child(_scroll_row(_center_strip))

	# Dedicated shared public field band (ownerScope == "shared")
	_shared_panel = PanelContainer.new()
	_shared_panel.visible = false
	_shared_box = VBoxContainer.new()
	_shared_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_shared_box.add_theme_constant_override("separation", 6)
	_shared_panel.add_child(_shared_box)
	_root.add_child(_shared_panel)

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
	mate_title.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	mate_title.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LINK)
	mate_v.add_child(mate_title)
	_teammate_hand_row = HBoxContainer.new()
	_teammate_hand_row.add_theme_constant_override("separation", 6)
	mate_v.add_child(_scroll_row(_teammate_hand_row))
	_teammate_hand_panel.add_child(mate_v)
	_root.add_child(_teammate_hand_panel)

	# Inline Action Choice / Target Selection Bar
	_action_bar = HFlowContainer.new()
	_action_bar.visible = false
	_action_bar.alignment = FlowContainer.ALIGNMENT_CENTER
	_action_bar.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_action_bar.add_theme_constant_override("h_separation", 8)
	_action_bar.add_theme_constant_override("v_separation", 6)
	_root.add_child(_action_bar)

	# Own hand fan strip
	_hand_panel = PanelContainer.new()
	_hand_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#0c1422"), TcgThemeFactory.BORDER_SUBTLE, 8, 1, 6),
	)
	_hand_scroll = ScrollContainer.new()
	_hand_scroll.custom_minimum_size = Vector2(0, 184)
	_hand_scroll.vertical_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_hand_scroll.follow_focus = true
	_hand_row = HBoxContainer.new()
	_hand_row.add_theme_constant_override("separation", 6)
	_hand_scroll.add_child(_hand_row)
	_hand_panel.add_child(_hand_scroll)
	_root.add_child(_hand_panel)

func get_card_view(ref_key: String) -> CardView:
	return _card_views_by_key.get(ref_key) as CardView

func set_spectator_focus_seat(seat_index: int) -> void:
	if spectator_focus_seat == seat_index:
		return
	spectator_focus_seat = seat_index
	_clear_pending_selections()
	if not _current_projection.is_empty() and _i18n != null and _assets != null and _cosmetics != null:
		render_projection(
			_current_projection,
			_i18n,
			_assets,
			_cosmetics,
			_last_selected_refs,
			_last_highlight_ids,
			_prompt_active
		)

func restore_card_focus(ref_key: String) -> bool:
	if _prompt_active:
		return false
	_restoring_focus = true
	var cv := get_card_view(ref_key)
	var ok := false
	if cv != null and cv.is_visible_in_tree():
		cv.grab_focus()
		ok = true
	else:
		ok = _focus_fallback_control()
	_restoring_focus = false
	return ok

func _input(event: InputEvent) -> void:
	if event is InputEventMouseButton:
		_last_input_was_pointer = true
	elif event is InputEventKey or event is InputEventJoypadButton or event is InputEventJoypadMotion:
		_last_input_was_pointer = false

func _on_surface_ctrl_focused(ctrl: Control) -> void:
	if not _restoring_focus and not _last_input_was_pointer and _root_scroll != null and is_instance_valid(ctrl):
		_root_scroll.ensure_control_visible(ctrl)

func _unhandled_input(event: InputEvent) -> void:
	if not is_visible_in_tree() or _prompt_active or _interaction_locked:
		return
	if event.is_action_pressed("ui_cancel") and not event.is_echo():
		if not _pending_targeted_action.is_empty() or not _pending_attack_source.is_empty() or _pending_drop_actions:
			_cancel_selection()
			var vp := get_viewport()
			if vp != null:
				vp.set_input_as_handled()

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
	var rev := TcgUtils.as_int(projection.get("revision"), -1)
	var mid := TcgUtils.as_string(projection.get("matchId", ""))
	var viewer := TcgUtils.as_dict(projection.get("viewer"))
	var viewer_key := "%s:%s:%d:%d:%d" % [
		TcgUtils.as_string(viewer.get("kind", "")),
		str(viewer.get("seatIndex", "")),
		spectator_focus_seat,
		1 if TcgThemeFactory.high_contrast else 0,
		int(round(TcgThemeFactory.ui_scale * 100.0)),
	]
	var same_rev_sync := (
		not prompt_active
		and not _prompt_active
		and rev >= 0
		and rev == _last_rendered_revision
		and mid == _last_rendered_match_id
		and viewer_key == _last_rendered_viewer_key
	)
	var want_hand_h := 112.0 if (cosmetics != null and cosmetics.square_cards_mode) else 184.0
	var same_prompt_selection_sync := (
		prompt_active
		and _prompt_active
		and rev >= 0
		and rev == _last_rendered_revision
		and mid == _last_rendered_match_id
		and viewer_key == _last_rendered_viewer_key
		and not _card_views_by_key.is_empty()
		and not _has_active_drag()
		and _hand_scroll != null
		and is_equal_approx(_hand_scroll.custom_minimum_size.y, want_hand_h)
	)
	_last_rendered_revision = rev
	_last_rendered_match_id = mid
	_last_rendered_viewer_key = viewer_key
	_current_projection = projection
	_i18n = i18n
	_assets = assets
	_cosmetics = cosmetics
	_prompt_active = prompt_active
	_last_selected_refs = selected_refs.duplicate()
	_last_highlight_ids = highlight_candidate_ids.duplicate()
	_index_legal_actions(projection)
	if not same_rev_sync and not same_prompt_selection_sync:
		_clear_pending_selections()
	elif not _pending_targeted_action.is_empty():
		var src_key := TcgUtils.ref_key(_pending_targeted_action.get("sourceRef"))
		var kind := TcgUtils.as_string(_pending_targeted_action.get("intentKind", ""))
		var still_legal := false
		for act in _current_legal_by_source.get(src_key, []):
			if act is Dictionary and TcgUtils.as_string(act.get("intentKind", "")) == kind:
				_pending_targeted_action = act
				still_legal = true
				break
		if not still_legal:
			_clear_pending_selections()
	if same_prompt_selection_sync:
		_update_card_selection_states(selected_refs, highlight_candidate_ids)
		return
	if same_rev_sync and _has_active_drag():
		_rebuild_deferred_during_drag = true
		return
	_rebuild_deferred_during_drag = false
	_rebuild_board_ui()

func _update_card_selection_states(selected_refs: Array, highlight_candidate_ids: Dictionary) -> void:
	var selected_ids := {}
	for r in selected_refs:
		var rk := TcgUtils.ref_key(r)
		if rk != "":
			selected_ids[rk] = true
	var pack_id := TcgUtils.as_string(_current_projection.get("packId", ""))
	for key in _card_views_by_key.keys():
		var cv := _card_views_by_key[key] as CardView
		if cv == null or not is_instance_valid(cv):
			continue
		var hid := TcgUtils.is_entity_hidden(cv.entity)
		var is_hand := cv._face.visible and cv.custom_minimum_size == CardView.SIZE_HAND
		var acts: Array = [] if _prompt_active else _current_legal_by_source.get(key, [])
		var can_act := not hid and (acts.size() > 0 or _is_highlighted(cv.entity.get("ref"), highlight_candidate_ids))
		var sel := not hid and selected_ids.has(key)
		var show_chip := cv._seat_chip.text != ""
		cv.setup(pack_id, cv.entity, _i18n, _assets, _cosmetics, can_act, sel, acts, is_hand, cv.is_compact_resource, show_chip)
	_apply_inspector_focus_target()

func _has_active_drag() -> bool:
	var vp := get_viewport()
	if vp != null and vp.gui_is_dragging():
		return true
	for cv_v in _card_views_by_key.values():
		if cv_v is CardView and (cv_v as CardView)._drag_started:
			return true
	return false

func _on_card_drag_ended() -> void:
	if _rebuild_deferred_during_drag:
		_rebuild_deferred_during_drag = false
		_rebuild_board_ui()

func get_primary_focus_control() -> Control:
	for cv_v in _card_views_by_key.values():
		var cv := cv_v as CardView
		if cv != null and is_instance_valid(cv) and cv.is_visible_in_tree() and cv.is_actionable:
			return cv
	for cv_v in _card_views_by_key.values():
		var cv := cv_v as CardView
		if cv != null and is_instance_valid(cv) and cv.is_visible_in_tree():
			return cv
	return null

func set_inspector_focus_target(target: Control) -> void:
	_inspector_focus_target = target
	_apply_inspector_focus_target()

func _apply_inspector_focus_target() -> void:
	var np := NodePath("")
	var target := _inspector_focus_target
	var all_ctrls: Array[Control] = []
	for cv_v in _card_views_by_key.values():
		if cv_v is Control:
			all_ctrls.append(cv_v)
	for extra in _surface_focus_controls:
		if extra is Control:
			all_ctrls.append(extra)
	if _action_bar != null:
		for child in _action_bar.get_children():
			if child is Button:
				all_ctrls.append(child)
	for ctrl in all_ctrls:
		if ctrl == null or not is_instance_valid(ctrl):
			continue
		if target != null and is_instance_valid(target) and ctrl.is_inside_tree() and target.is_inside_tree():
			ctrl.focus_neighbor_right = ctrl.get_path_to(target)
		else:
			ctrl.focus_neighbor_right = np

func _rebuild_board_ui() -> void:
	if _current_projection.is_empty() or _cosmetics == null or _i18n == null or _assets == null:
		return
	_rebuild_deferred_during_drag = false
	var vp := get_viewport()
	var cur_focus := vp.gui_get_focus_owner() if vp != null else null
	var focus_was_inside := cur_focus != null and is_instance_valid(cur_focus) and is_ancestor_of(cur_focus)
	var focus_ref_key := ""
	if focus_was_inside and cur_focus is CardView:
		focus_ref_key = TcgUtils.ref_key((cur_focus as CardView).entity.get("ref"))
	render_count += 1
	_card_views_by_key.clear()
	_surface_focus_controls.clear()
	if _hand_scroll != null:
		_hand_scroll.custom_minimum_size.y = 112 if _cosmetics.square_cards_mode else 184
	var projection := _current_projection
	var mat := _cosmetics.get_playmat()
	_bg.add_theme_stylebox_override("panel", TcgThemeFactory.make_panel_style(mat["bg"], mat["border"], 8, 1, 8))

	var viewer := TcgUtils.as_dict(projection.get("viewer"))
	var viewer_kind := TcgUtils.as_string(viewer.get("kind", ""))
	var teams := TcgUtils.projection_teams(projection)
	var viewer_seat: int = 0
	if viewer_kind == "seat":
		viewer_seat = TcgUtils.as_int(viewer.get("seatIndex", 0))
	else:
		var candidate_seat := spectator_focus_seat if spectator_focus_seat >= 0 else 0
		if TcgUtils.team_id_of_seat(teams, candidate_seat) != "":
			viewer_seat = candidate_seat
		elif not teams.is_empty():
			var first_seats := TcgUtils.as_array(TcgUtils.as_dict(teams[0]).get("seats", []))
			if not first_seats.is_empty():
				viewer_seat = TcgUtils.as_int(first_seats[0], 0)
	var topology := TcgUtils.as_dict(projection.get("topology", {}))
	var field_specs := _field_specs(topology)
	var layout_mode: String = TcgUtils.as_string(topology.get("layoutMode", "1v1"))
	var turn := TcgUtils.as_dict(projection.get("turn", {}))
	var dir: String = TcgUtils.as_string(turn.get("turnDirection", "clockwise"))

	var viewer_team_id := TcgUtils.team_id_of_seat(teams, viewer_seat)
	var dir_icon := (_i18n.tr_key("table.dir_cw") if dir == "clockwise" else _i18n.tr_key("table.dir_ccw")) if _i18n != null else ("↻ CW" if dir == "clockwise" else "↺ CCW")
	var combat: Variant = projection.get("combat")
	var combat_text := ""
	if combat is Dictionary:
		var stage := TcgUtils.as_string(combat.get("stage", "")).to_upper()
		combat_text = "  |  " + (_i18n.tr_key("table.combat_stage") % stage if _i18n != null else ("⚔ COMBAT [%s]" % stage))
	_direction_badge.text = (_i18n.tr_key("table.board_banner") if _i18n != null else "TURN %d · %s · %s · %s%s") % [
		TcgUtils.as_int(projection.get("turnNumber", 1)),
		TcgUtils.as_string(projection.get("phase", "")).to_upper(),
		layout_mode.to_upper(),
		dir_icon,
		combat_text,
	]

	_clear_children(_opponents_box)
	_clear_children(_shared_box)
	_clear_children(_player_box)
	_clear_children(_teammate_hand_row)
	_clear_children(_hand_row)

	var is_multi_team := layout_mode == "team_2v2"
	var selected_ids := {}
	for r in _last_selected_refs:
		if r is Dictionary:
			selected_ids[TcgUtils.ref_key(r)] = true

	var highlight_candidate_ids := _merged_highlight_ids()

	var own_idx := -1
	var own_team: Dictionary = {}
	for ti in range(teams.size()):
		var t: Variant = teams[ti]
		if t is Dictionary and TcgUtils.as_string(t.get("teamId", "")) == viewer_team_id:
			own_idx = ti
			own_team = t
			break

	# Render opposing teams (top row) in clockwise seat/ring order after viewer's team
	var opp_teams: Array = []
	if own_idx >= 0:
		for off in range(1, teams.size()):
			var t_rot: Variant = teams[(own_idx + off) % teams.size()]
			if t_rot is Dictionary:
				opp_teams.append(t_rot)
	else:
		for t in teams:
			if t is Dictionary and TcgUtils.as_string(t.get("teamId", "")) != viewer_team_id:
				opp_teams.append(t)
	for t in opp_teams:
		var opp_panel := _build_team_side_panel(
			projection, t, true, is_multi_team, selected_ids, highlight_candidate_ids, mat, field_specs, teams.size()
		)
		opp_panel.custom_minimum_size.x = 380 if opp_teams.size() <= 1 else 0
		_opponents_box.add_child(opp_panel)

	# Render dedicated shared public field band (ownerScope == "shared")
	var shared_rows := _shared_field_rows(projection, field_specs)
	if not shared_rows.is_empty():
		_shared_panel.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(mat["zone"], mat["border"], 8, 1, 8),
		)
		for row in shared_rows:
			_shared_box.add_child(_build_field_row_group(row, [], selected_ids, highlight_candidate_ids, is_multi_team or teams.size() > 2))
	_shared_panel.visible = not shared_rows.is_empty()

	# Render viewer's team (bottom side)
	if not own_team.is_empty():
		var own_panel := _build_team_side_panel(
			projection, own_team, false, is_multi_team, selected_ids, highlight_candidate_ids, mat, field_specs, teams.size()
		)
		_player_box.add_child(own_panel)

	# Render Teammate Hand Strip (team-visible hand zones)
	var show_mate := false
	var mate_summaries: PackedStringArray = []
	var show_hands := not field_specs.has("hand") and viewer_kind == "seat"
	if is_multi_team and show_hands:
		for z in TcgUtils.as_array(projection.get("zones", [])):
			if not z is Dictionary:
				continue
			if TcgUtils.as_string(z.get("zoneId", "")) == "hand" and not TcgUtils.is_zone_concealed(projection, z):
				var z_seat := TcgUtils.as_int(z.get("ownerSeat"), -1)
				if z_seat != viewer_seat and TcgUtils.team_id_of_seat(teams, z_seat) == viewer_team_id:
					var ents := TcgUtils.as_array(z.get("entities", []))
					var any_visible := ents.any(func(e: Variant) -> bool: return e is Dictionary and not TcgUtils.is_entity_hidden(e))
					if any_visible:
						show_mate = true
						mate_summaries.append("P%d — %d" % [z_seat + 1, ents.size()])
						for ent in ents:
							if not ent is Dictionary:
								continue
							var is_hid := TcgUtils.is_entity_hidden(ent)
							var ref_id := TcgUtils.ref_key(ent.get("ref"))
							var cv := CardView.new()
							cv.setup(
								TcgUtils.as_string(projection.get("packId", "")),
								ent,
								_i18n,
								_assets,
								_cosmetics,
								not is_hid and _is_highlighted(ent.get("ref"), highlight_candidate_ids),
								not is_hid and selected_ids.has(ref_id),
								[],
								false,
								false,
								true,
							)
							cv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void: entity_hovered.emit(e, m))
							cv.card_clicked.connect(_on_board_card_clicked)
							cv.drag_ended.connect(_on_card_drag_ended)
							if ref_id != "":
								_card_views_by_key[ref_id] = cv
							_teammate_hand_row.add_child(cv)
	var title_lbl := _teammate_hand_panel.find_child("MateTitle", true, false) as Label
	if title_lbl and not mate_summaries.is_empty():
		var mate_hdr := _i18n.tr_key("table.teammate_hand") if _i18n != null else "Teammate Hand"
		title_lbl.text = "%s (%s)" % [mate_hdr, ", ".join(mate_summaries)]
	_teammate_hand_panel.visible = show_mate
	_hand_panel.visible = show_hands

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
					cv.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void:
						if not _restoring_focus:
							entity_hovered.emit(e, m)
					)
					cv.card_clicked.connect(_on_hand_card_clicked)
					cv.card_dropped_on_entity.connect(_on_card_dropped_on_entity)
					cv.drag_ended.connect(_on_card_drag_ended)
					cv.focus_entered.connect(func() -> void:
						_on_surface_ctrl_focused(cv)
						if _targeting_active and cv.is_actionable:
							targeting_moved.emit(cv.get_global_rect().get_center())
					)
					if ref_id != "":
						_card_views_by_key[ref_id] = cv
					_hand_row.add_child(cv)
	if not _prompt_active:
		if focus_ref_key != "" and _card_views_by_key.has(focus_ref_key):
			var next_cv := _card_views_by_key[focus_ref_key] as Control
			if next_cv != null and next_cv.is_visible_in_tree():
				_restoring_focus = true
				next_cv.grab_focus()
				_restoring_focus = false
		elif focus_was_inside:
			_restoring_focus = true
			_focus_fallback_control()
			_restoring_focus = false
	_apply_inspector_focus_target()

func _focus_fallback_control() -> bool:
	for cv_v in _card_views_by_key.values():
		var cv := cv_v as CardView
		if cv != null and cv.is_visible_in_tree() and cv.is_actionable:
			cv.grab_focus()
			return true
	for cv_v in _card_views_by_key.values():
		var cv := cv_v as CardView
		if cv != null and cv.is_visible_in_tree():
			cv.grab_focus()
			return true
	if _action_bar != null and _action_bar.visible:
		for child in _action_bar.get_children():
			if child is Button and child.visible and not (child as Button).disabled:
				(child as Control).grab_focus()
				return true
	for extra in _surface_focus_controls:
		if extra != null and is_instance_valid(extra) and extra.is_visible_in_tree() and extra.focus_mode != Control.FOCUS_NONE:
			extra.grab_focus()
			return true
	return false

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

func _is_team_eliminated(projection: Dictionary, team_seats: Array) -> bool:
	var seats_by_idx := {}
	for seat in TcgUtils.as_array(projection.get("seats", [])):
		if seat is Dictionary and seat.has("seatIndex"):
			seats_by_idx[TcgUtils.as_int(seat.get("seatIndex"), -1)] = seat
	for s_idx in team_seats:
		var idx := TcgUtils.as_int(s_idx, -1)
		if seats_by_idx.has(idx) and not TcgUtils.as_bool(TcgUtils.as_dict(seats_by_idx[idx]).get("eliminated")):
			return false
	return true

func _team_base_info(projection: Dictionary, owner_seat: String, team_id: String, field_specs: Dictionary) -> Dictionary:
	var base_zone := {} if field_specs.has("base") else _find_anchored_zone(projection, "base", ["base", "bastion"], owner_seat, team_id)
	var base_hidden := TcgUtils.is_zone_concealed(projection, base_zone)
	var base_ents := [] if base_hidden else TcgUtils.as_array(base_zone.get("entities")).filter(func(e: Variant) -> bool: return e is Dictionary)
	var no_base_lbl := _i18n.tr_key("table.no_base") if _i18n != null else "No Base"
	var base_lbl := _i18n.tr_key("table.base_label") if _i18n != null else "Base"
	var base_hp_txt := no_base_lbl if base_ents.is_empty() and not base_hidden else base_lbl
	if base_ents.size() > 0 and not TcgUtils.is_entity_hidden(base_ents[0]):
		var b_ent: Dictionary = base_ents[0]
		var max_hp := TcgUtils.as_int(TcgUtils.as_dict(b_ent.get("stats", {})).get("hp", 3))
		var b_dmg := TcgUtils.as_int(TcgUtils.as_dict(b_ent.get("counters", {})).get("damage", 0))
		base_hp_txt = (_i18n.tr_key("table.base_hp") if _i18n != null else "Base %d/%d") % [max(0, max_hp - b_dmg), max_hp]
	return {"zone": base_zone, "entities": base_ents, "hp_text": base_hp_txt}

func _build_team_header(
	projection: Dictionary,
	team: Dictionary,
	owner_seat: String,
	base_info: Dictionary,
	is_opponent: bool,
	all_eliminated: bool,
	can_target: bool
) -> Dictionary:
	var t_id := TcgUtils.as_string(team.get("teamId", ""))
	var t_seats := TcgUtils.as_array(team.get("seats", []))
	var shield_zone := _find_anchored_zone(projection, "shields", ["shields"], owner_seat, t_id)
	var base_zone: Dictionary = base_info["zone"]
	var sh_count := TcgUtils.as_int(shield_zone.get("count", 0))

	var seat_tags := PackedStringArray()
	for s_idx in t_seats:
		var tag := "P%d" % (TcgUtils.as_int(s_idx) + 1)
		if TcgUtils.as_int(s_idx) == TcgUtils.as_int(team.get("leaderSeat", -1)) and t_seats.size() > 1:
			tag += "★"
		seat_tags.append(tag)

	var specs := TcgUtils.as_array(TcgUtils.as_dict(projection.get("topology")).get("cardZones"))
	var show_shields := specs.is_empty() or not shield_zone.is_empty() or specs.any(func(z): return z is Dictionary and z.get("anchor") == "shields")
	var show_base := specs.is_empty() or not base_zone.is_empty() or specs.any(func(z): return z is Dictionary and z.get("anchor") == "base")

	var turn := TcgUtils.as_dict(projection.get("turn"))
	var active_seat := TcgUtils.as_int(turn.get("activeSeatIndex"), -1)
	var is_active_turn := false
	for s_idx in t_seats:
		if TcgUtils.as_int(s_idx, -1) == active_seat:
			is_active_turn = true
			break

	var name_lbl := Label.new()
	var turn_prefix := (_i18n.tr_key("table.active_turn_prefix") if _i18n != null else "▶ ") if is_active_turn else ""
	name_lbl.text = "%s%s (%s)" % [turn_prefix, t_id.to_upper(), ", ".join(seat_tags)]
	if show_shields:
		name_lbl.text += "  |  " + ((_i18n.tr_key("table.shields_count") if _i18n != null else "🛡 Shields: %d") % sh_count)
	if show_base:
		name_lbl.text += "  |  🏰 " + str(base_info["hp_text"])
	if can_target and not all_eliminated:
		name_lbl.text += "  ⚔"
	if all_eliminated:
		name_lbl.text += "  " + (_i18n.tr_key("table.eliminated_tag") if _i18n != null else "[ELIMINATED]")
	name_lbl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	name_lbl.clip_text = true
	name_lbl.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	name_lbl.tooltip_text = name_lbl.text
	name_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	name_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	name_lbl.focus_mode = Control.FOCUS_ALL
	name_lbl.focus_entered.connect(func() -> void:
		name_lbl.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
		_on_surface_ctrl_focused(name_lbl)
	)
	name_lbl.focus_exited.connect(func() -> void:
		name_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	)
	_surface_focus_controls.append(name_lbl)

	var header := HBoxContainer.new()
	header.add_theme_constant_override("separation", 10)
	header.add_child(name_lbl)
	var sp := Control.new()
	sp.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	header.add_child(sp)
	if is_opponent and not all_eliminated:
		var target_btn := Button.new()
		if _i18n != null:
			target_btn.text = _i18n.tr_key("table.attack_shield_base") if show_shields and show_base else _i18n.tr_key("table.target_team")
		else:
			target_btn.text = "⚔ Attack Shield/Base" if show_shields and show_base else "Target team"
		target_btn.clip_text = true
		target_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
		TcgThemeFactory.style_button(target_btn, true)
		target_btn.visible = can_target
		target_btn.pressed.connect(func() -> void: team_target_clicked.emit(t_id))
		target_btn.focus_entered.connect(func() -> void:
			if _targeting_active:
				targeting_moved.emit(target_btn.get_global_rect().get_center())
		)
		_surface_focus_controls.append(target_btn)
		header.add_child(target_btn)
	return {"header": header, "show_shields": show_shields, "show_base": show_base}

func _build_team_fields(
	projection: Dictionary,
	team: Dictionary,
	field_specs: Dictionary,
	base_ents: Array,
	is_opponent: bool,
	show_seat_chips: bool,
	team_count: int,
	selected_ids: Dictionary,
	highlight_candidate_ids: Dictionary
) -> BoxContainer:
	var rows := _field_rows(projection, team, field_specs)
	if rows.is_empty():
		rows.append({"label": "", "entities": []})
	var stack_vertical := rows.size() > 1 and ((is_opponent and (team_count > 2 or show_seat_chips)) or rows.size() > 2)
	var fields: BoxContainer = VBoxContainer.new() if stack_vertical else HBoxContainer.new()
	fields.add_theme_constant_override("separation", 6 if stack_vertical else 8)
	var compact_heading := is_opponent and (team_count > 2 or show_seat_chips)
	for row in rows:
		var leading: Array = base_ents.slice(0, 1) if fields.get_child_count() == 0 and not base_ents.is_empty() else []
		fields.add_child(_build_field_row_group(row, leading, selected_ids, highlight_candidate_ids, show_seat_chips, compact_heading))
	return fields

func _build_seat_trays(projection: Dictionary, team_seats: Array, field_specs: Dictionary) -> HBoxContainer:
	var trays := HBoxContainer.new()
	trays.add_theme_constant_override("separation", 12)
	for s_idx in team_seats:
		var seat_i := TcgUtils.as_int(s_idx)
		var seat_s := TcgUtils.as_string(seat_i)
		var res_z := _find_anchored_zone(projection, "resources", ["resources", "mana"], seat_s, "")
		var deck_z := _find_anchored_zone(projection, "deck", ["deck"], seat_s, "")
		var trash_z := _find_anchored_zone(projection, "trash", ["trash", "grave"], seat_s, "")
		var hand_z := {} if field_specs.has("hand") else _find_anchored_zone(projection, "hand", ["hand"], seat_s, "")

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
		var ex_txt := (_i18n.tr_key("table.ex_count") if _i18n != null else "EX:%d") % ex_res
		var parts := PackedStringArray([
			"P%d: 💎 %d/%d (%s)" % [seat_i + 1, active_res, TcgUtils.as_int(res_z.get("count", 0)), ex_txt],
		])
		if not field_specs.has("hand"):
			parts.append((_i18n.tr_key("table.hand_count") if _i18n != null else "🃏 Hand:%d") % TcgUtils.as_int(hand_z.get("count", 0)))
		parts.append((_i18n.tr_key("table.deck_count") if _i18n != null else "📚 Deck:%d") % TcgUtils.as_int(deck_z.get("count", 0)))
		parts.append((_i18n.tr_key("table.trash_count") if _i18n != null else "🗑 Trash:%d") % TcgUtils.as_int(trash_z.get("count", 0)))
		tray_lbl.text = " · ".join(parts)
		tray_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		tray_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		tray_lbl.focus_mode = Control.FOCUS_ALL
		tray_lbl.focus_entered.connect(func() -> void:
			tray_lbl.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
			_on_surface_ctrl_focused(tray_lbl)
		)
		tray_lbl.focus_exited.connect(func() -> void:
			tray_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		)
		_surface_focus_controls.append(tray_lbl)
		trays.add_child(tray_lbl)
	return trays

func _build_team_side_panel(
	projection: Dictionary,
	team: Dictionary,
	is_opponent: bool,
	show_seat_chips: bool,
	selected_ids: Dictionary,
	highlight_candidate_ids: Dictionary,
	mat: Dictionary,
	field_specs: Dictionary,
	team_count: int = 2
) -> PanelContainer:
	var t_id := TcgUtils.as_string(team.get("teamId", ""))
	var t_seats := TcgUtils.as_array(team.get("seats", []))
	var all_eliminated := _is_team_eliminated(projection, t_seats)
	var can_target := is_opponent and _can_attack_team(t_id)

	var panel := PanelContainer.new()
	panel.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	panel.clip_contents = true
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

	var owner_seat := TcgUtils.as_string(TcgUtils.as_int(t_seats[0])) if t_seats.size() == 1 else ""
	var base_info := _team_base_info(projection, owner_seat, t_id, field_specs)
	var hdr_info := _build_team_header(projection, team, owner_seat, base_info, is_opponent, all_eliminated, can_target)
	var header: HBoxContainer = hdr_info["header"]
	vbox.add_child(_scroll_row(header))
	vbox.add_child(_build_team_fields(projection, team, field_specs, base_info["entities"], is_opponent, show_seat_chips, team_count, selected_ids, highlight_candidate_ids))

	var trays := _build_seat_trays(projection, t_seats, field_specs)
	if t_seats.size() == 1 and not bool(hdr_info["show_shields"]) and not bool(hdr_info["show_base"]):
		header.add_child(trays)
	else:
		vbox.add_child(_scroll_row(trays))
	return panel

func _build_field_row_group(
	row: Dictionary,
	leading_entities: Array,
	selected_ids: Dictionary,
	highlight_candidate_ids: Dictionary,
	show_seat_chips: bool,
	compact_heading: bool = false
) -> HBoxContainer:
	var group := HBoxContainer.new()
	group.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	if row.label != "":
		var heading := Label.new()
		heading.text = row.label
		heading.custom_minimum_size.x = 64 if compact_heading else 84
		heading.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		heading.max_lines_visible = 3
		heading.tooltip_text = row.label
		heading.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
		heading.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
		group.add_child(heading)
	var strip := HBoxContainer.new()
	strip.add_theme_constant_override("separation", 6)
	strip.custom_minimum_size.y = 112 if _cosmetics.square_cards_mode else 172
	for lead in leading_entities:
		if lead is Dictionary:
			strip.add_child(_field_card(lead, selected_ids, highlight_candidate_ids, false))
	for entity in row.entities:
		if entity is Dictionary:
			strip.add_child(_field_card(entity, selected_ids, highlight_candidate_ids, show_seat_chips))
	if strip.get_child_count() == 0:
		var empty_txt := _i18n.tr_key("table.zone_empty") if _i18n != null else "(Empty)"
		var empty_btn := Button.new()
		empty_btn.text = empty_txt
		empty_btn.custom_minimum_size = Vector2(96, 48)
		empty_btn.tooltip_text = ("%s: %s" % [row.label, empty_txt]) if row.label != "" else empty_txt
		TcgThemeFactory.style_button(empty_btn, false)
		empty_btn.focus_entered.connect(func() -> void: _on_surface_ctrl_focused(empty_btn))
		_surface_focus_controls.append(empty_btn)
		strip.add_child(empty_btn)
	group.add_child(_scroll_row(strip))
	return group

func _field_specs(topology: Dictionary) -> Dictionary:
	var fields := {}
	var fallback := {"battle": {}, "battlefield": {}}
	for spec in TcgUtils.as_array(topology.get("cardZones")):
		if not spec is Dictionary:
			continue
		var zid := TcgUtils.as_nonempty_string(spec.get("zoneId"))
		if zid == "":
			continue
		var vis := TcgUtils.as_nonempty_string(spec.get("visibility"))
		if not (vis in ["", "public"]):
			continue
		if spec.get("anchor") in ["front_row", "back_row"]:
			fields[zid] = spec
		elif fallback.has(zid):
			fallback[zid] = spec
	return fallback if fields.is_empty() else fields

func _field_rows(projection: Dictionary, team: Dictionary, fields: Dictionary) -> Array:
	var rows := []
	# JSON numbers arrive as floats. Array.has() distinguishes them from ints.
	var seats := TcgUtils.as_array(team.get("seats")).map(func(idx): return TcgUtils.as_int(idx, -2))
	for id in fields:
		var spec: Dictionary = fields[id]
		var spec_vis := TcgUtils.as_nonempty_string(spec.get("visibility"))
		if not (spec_vis in ["", "public"]):
			continue
		for zone in TcgUtils.as_array(projection.get("zones")):
			if not zone is Dictionary or TcgUtils.as_nonempty_string(zone.get("zoneId")) != id:
				continue
			var zone_vis := TcgUtils.as_nonempty_string(zone.get("visibility"))
			if not (zone_vis in ["", "public"]):
				continue
			var owner := TcgUtils.as_int(zone.get("ownerSeat"), -1)
			var scope := TcgUtils.as_nonempty_string(zone.get("ownerScope"))
			if scope == "":
				scope = TcgUtils.as_nonempty_string(spec.get("owner"))
			if scope == "":
				scope = "seat" if owner >= 0 else "team"
			if scope == "shared":
				continue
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

func _shared_field_rows(projection: Dictionary, fields: Dictionary) -> Array:
	var rows := []
	for id in fields:
		var spec: Dictionary = fields[id]
		var spec_vis := TcgUtils.as_nonempty_string(spec.get("visibility"))
		if not (spec_vis in ["", "public"]):
			continue
		for zone in TcgUtils.as_array(projection.get("zones")):
			if not zone is Dictionary or TcgUtils.as_nonempty_string(zone.get("zoneId")) != id:
				continue
			var zone_vis := TcgUtils.as_nonempty_string(zone.get("visibility"))
			if not (zone_vis in ["", "public"]):
				continue
			var owner := TcgUtils.as_int(zone.get("ownerSeat"), -1)
			var scope := TcgUtils.as_nonempty_string(zone.get("ownerScope"))
			if scope == "":
				scope = TcgUtils.as_nonempty_string(spec.get("owner"))
			if scope == "":
				scope = "shared" if owner < 0 and TcgUtils.as_nonempty_string(zone.get("teamId")) == "" else ("seat" if owner >= 0 else "team")
			if scope != "shared":
				continue
			var label := _i18n.resolve_text(spec.get("label", id))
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
	card.card_hovered.connect(func(e: Dictionary, m: Dictionary) -> void:
		if not _restoring_focus:
			entity_hovered.emit(e, m)
	)
	card.card_clicked.connect(_on_board_card_clicked)
	card.card_dropped_on_entity.connect(_on_card_dropped_on_entity)
	card.drag_ended.connect(_on_card_drag_ended)
	card.focus_entered.connect(func() -> void:
		_on_surface_ctrl_focused(card)
		if _targeting_active and card.is_actionable:
			targeting_moved.emit(card.get_global_rect().get_center())
	)
	if ref_id != "":
		_card_views_by_key[ref_id] = card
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
	_pending_drop_actions = false
	if _targeting_active:
		_targeting_active = false
		targeting_ended.emit()
	_clear_action_bar()

func _add_action_button(label: String, callback: Callable, primary: bool = true) -> void:
	var button := Button.new()
	button.text = label
	button.clip_text = true
	button.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	button.tooltip_text = label
	button.custom_minimum_size = Vector2(clampf(float(label.length()) * 9.0 + 28.0, 92.0, 260.0), 0.0)
	TcgThemeFactory.style_button(button, primary)
	button.pressed.connect(callback)
	button.focus_entered.connect(func() -> void:
		if _targeting_active:
			targeting_moved.emit(button.get_global_rect().get_center())
	)
	_action_bar.add_child(button)
	if _inspector_focus_target != null and is_instance_valid(_inspector_focus_target) and is_inside_tree() and _inspector_focus_target.is_inside_tree():
		button.focus_neighbor_right = button.get_path_to(_inspector_focus_target)

func _focus_first_action_button() -> void:
	if _action_bar == null or not _action_bar.visible or not _action_bar.is_visible_in_tree():
		return
	for child in _action_bar.get_children():
		if child is Button and child.visible and not (child as Button).disabled:
			(child as Control).grab_focus()
			return

func _cancel_selection() -> void:
	var ret_key := TcgUtils.ref_key(_pending_targeted_action.get("sourceRef")) if not _pending_targeted_action.is_empty() else TcgUtils.ref_key(_pending_attack_source)
	_clear_pending_selections()
	_rebuild_board_ui()
	if ret_key != "" and _card_views_by_key.has(ret_key):
		var src := _card_views_by_key[ret_key] as Control
		if src != null and src.is_visible_in_tree():
			_restoring_focus = true
			src.grab_focus()
			_restoring_focus = false
			return
	_restoring_focus = true
	_focus_fallback_control()
	_restoring_focus = false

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
	hint.text = (_i18n.tr_key("table.select_target_for") if _i18n != null else "Select target for: %s") % act_label
	hint.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	hint.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_action_bar.add_child(hint)

	for tid in TcgUtils.as_array(act.get("validTargetTeams")):
		var team := TcgUtils.as_string(tid)
		_add_action_button((_i18n.tr_key("table.target_team_named") if _i18n != null else "Target %s") % team.to_upper(), _submit_target.bind(act, "targetTeamId", team))
	for seat in TcgUtils.as_array(act.get("validTargetSeats")):
		var idx := TcgUtils.as_int(seat)
		_add_action_button((_i18n.tr_key("table.target_seat_named") if _i18n != null else "Target P%d") % (idx + 1), _submit_target.bind(act, "targetSeat", idx))
	_add_cancel()
	var source_key := TcgUtils.ref_key(act.get("sourceRef"))
	var source_card: Control = _card_views_by_key.get(source_key) as Control if source_key != "" else null
	if source_card != null and is_instance_valid(source_card):
		var col := TcgThemeFactory.GLOW_ATTACK if act.get("intentKind") == "attack" else TcgThemeFactory.BORDER_ACCENT
		_targeting_active = true
		targeting_started.emit(source_card.get_global_rect().get_center(), col)
	_rebuild_board_ui()
	if _targeting_active and source_key != "":
		var rebuilt_card: Control = _card_views_by_key.get(source_key) as Control
		if rebuilt_card != null and is_instance_valid(rebuilt_card):
			var col2 := TcgThemeFactory.GLOW_ATTACK if act.get("intentKind") == "attack" else TcgThemeFactory.BORDER_ACCENT
			targeting_started.emit(rebuilt_card.get_global_rect().get_center(), col2)
	if is_inside_tree():
		_focus_first_action_button.call_deferred()

func _show_action_bar_choices(acts: Array) -> void:
	_clear_pending_selections()
	_action_bar.visible = true
	for act in acts:
		var kind := TcgUtils.as_string(act.get("intentKind"))
		var label := _i18n.resolve_text(act.get("label", kind)) if _i18n else kind
		_add_action_button(label, _execute_or_select_action.bind(act))
	_add_cancel()
	if is_inside_tree():
		_focus_first_action_button.call_deferred()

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
	if _pending_drop_actions:
		_clear_pending_selections()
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

func _matching_entity_target_actions(actions: Array, ref: Dictionary) -> Array:
	var matches: Array = []
	for act in actions:
		if not act is Dictionary:
			continue
		for target in TcgUtils.as_array(act.get("validTargetRefs")):
			if TcgUtils.same_entity_ref(target, ref):
				matches.append(act)
				break
	return matches

func _on_card_dropped_on_entity(drag_payload: Dictionary, target_entity: Dictionary) -> void:
	if _prompt_active or _interaction_locked:
		return
	var source := TcgUtils.as_dict(drag_payload.get("entity"))
	var key := TcgUtils.ref_key(source.get("ref"))
	var target_ref := TcgUtils.as_dict(target_entity.get("ref"))
	var matches := _matching_entity_target_actions(_current_legal_by_source.get(key, []), target_ref)
	if matches.size() == 1:
		_submit_target(matches[0], "targetRef", target_ref)
	elif matches.size() > 1:
		_clear_pending_selections()
		_pending_drop_actions = true
		_action_bar.visible = true
		for act in matches:
			var kind := TcgUtils.as_string(act.get("intentKind"))
			var label := _i18n.resolve_text(act.get("label", kind)) if _i18n else kind
			_add_action_button(label, _submit_target.bind(act, "targetRef", target_ref))
		var hint := Label.new()
		hint.text = _i18n.tr_key("table.choose_action") if _i18n != null and _i18n.tr_key("table.choose_action") != "table.choose_action" else "Choose action:"
		hint.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		hint.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		_action_bar.add_child(hint)
		_add_cancel()
		if is_inside_tree():
			_focus_first_action_button.call_deferred()

func trigger_attack_against_team(team_id: String) -> void:
	var choices := _team_actions(team_id)
	if choices.size() == 1:
		_submit_target(choices[0], "targetTeamId", team_id)
	elif choices.size() > 1:
		_clear_pending_selections()
		_action_bar.visible = true
		for act in choices:
			var source := TcgUtils.ref_id(act.get("sourceRef"))
			_add_action_button((_i18n.tr_key("table.attack_with") if _i18n != null else "Attack %s with %s") % [team_id, source], _submit_target.bind(act, "targetTeamId", team_id))
		_add_cancel()
		if is_inside_tree():
			_focus_first_action_button.call_deferred()

func _build_intent(act: Dictionary) -> Dictionary:
	return TcgUtils.build_action_intent(act, _cosmetics.smart_auto_pay if _cosmetics != null else true)

func _find_anchored_zone(projection: Dictionary, anchor: String, fallback_ids: Array[String], seat_str: String, team_id: String) -> Dictionary:
	var candidate_ids: Array[String] = []
	for spec in TcgUtils.as_array(TcgUtils.as_dict(projection.get("topology")).get("cardZones")):
		if not spec is Dictionary:
			continue
		if TcgUtils.as_string(spec.get("anchor", "")) == anchor:
			var zid := TcgUtils.as_nonempty_string(spec.get("zoneId"))
			if zid != "" and not candidate_ids.has(zid):
				candidate_ids.append(zid)
	for zid in candidate_ids:
		var found := _find_zone(projection, zid, seat_str, team_id)
		if not found.is_empty():
			return found
	for fid in fallback_ids:
		if not candidate_ids.has(fid):
			var found := _find_zone(projection, fid, seat_str, team_id)
			if not found.is_empty():
				return found
	return {}

func _find_zone(projection: Dictionary, zone_id: String, seat_str: String, team_id: String) -> Dictionary:
	for z in TcgUtils.as_array(projection.get("zones", [])):
		if not z is Dictionary:
			continue
		if TcgUtils.as_string(z.get("zoneId", "")) != zone_id:
			continue
		var z_team := TcgUtils.as_nonempty_string(z.get("teamId"))
		var z_seat := TcgUtils.as_int(z.get("ownerSeat"), -1)
		if team_id != "" and z_team == team_id and (seat_str == "" or z_seat < 0 or z_seat == TcgUtils.as_int(seat_str, -2)):
			return z
		if seat_str != "" and (team_id == "" or z_team == "") and z_seat == TcgUtils.as_int(seat_str, -2):
			return z
	return {}

func _clear_children(container: Node) -> void:
	for c in container.get_children():
		container.remove_child(c)
		c.queue_free()
