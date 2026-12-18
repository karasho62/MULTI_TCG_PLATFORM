class_name PromptOverlay
extends PanelContainer

## Generic server-driven interactive prompt panel handling:
## - choose_option (setup first/direction/redraw, Burst accept/decline, modal effects)
## - select_entities (target picking, blockers, discard, hand-limit, deck search)
## - pay_cost (manual resource override)
## Zero game-specific forms hardcoded!

signal option_chosen(prompt_id: String, option_id: String, payload: Dictionary)
signal entities_submitted(prompt_id: String, selected_refs: Array, prompt_kind: String)
signal prompt_cancelled(prompt_id: String)
signal selection_changed
signal candidate_hovered(entity: Dictionary, meta: Dictionary)

var _last_i18n: TcgI18n
var _last_projection: Dictionary
var _last_assets: PackAssetLoader
var _last_smart_auto_pay := true
var _cosmetics: CosmeticsManager = null
var _clear_btn: Button
var _cancel_btn: Button
var _hint_label: Label
var _candidates: Array = []
var _allow_manual := true
var _selection_edited := false
var _min_n := 0
var _max_n := 0
var _scroll: ScrollContainer
var _title: Label
var _options_box: VBoxContainer
var _submit_btn: Button
var _prompt: Dictionary = {}
var _selected_refs: Array = []
var _pre_prompt_focus: Control = null

func _init() -> void:
	visible = false
	custom_minimum_size = Vector2(320, 0)
	add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color(0.08, 0.12, 0.21, 0.96), TcgThemeFactory.BORDER_ACCENT, 10, 2, 14),
	)
	var v := VBoxContainer.new()
	v.add_theme_constant_override("separation", 8)
	add_child(v)

	_title = Label.new()
	_title.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_title.add_theme_font_size_override("font_size", 14)
	_title.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	v.add_child(_title)

	_hint_label = Label.new()
	_hint_label.add_theme_font_size_override("font_size", 11)
	_hint_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	v.add_child(_hint_label)

	_scroll = ScrollContainer.new()
	_scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	_scroll.follow_focus = true
	v.add_child(_scroll)
	_options_box = VBoxContainer.new()
	_options_box.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_options_box.add_theme_constant_override("separation", 6)
	_scroll.add_child(_options_box)

	var footer := HBoxContainer.new()
	v.add_child(footer)

	_submit_btn = Button.new()
	_submit_btn.text = "Confirm Selection"
	_submit_btn.tooltip_text = "Submit prompt selection"
	_submit_btn.visible = false
	TcgThemeFactory.style_button(_submit_btn, true)
	_submit_btn.pressed.connect(func() -> void:
		if visible and _submit_btn.visible and not _submit_btn.disabled:
			entities_submitted.emit(TcgUtils.as_nonempty_string(_prompt.get("promptId")), get_selected_refs(), TcgUtils.as_string(_prompt.get("kind")))
	)
	footer.add_child(_submit_btn)
	_clear_btn = Button.new()
	_clear_btn.text = "Clear"
	_clear_btn.visible = false
	TcgThemeFactory.style_button(_clear_btn, false)
	_clear_btn.pressed.connect(func() -> void:
		if not visible or not _allow_manual:
			return
		_selection_edited = true
		_selected_refs = []
		_sync_checkboxes()
		_update_submit_state()
		selection_changed.emit()
	)
	footer.add_child(_clear_btn)
	_cancel_btn = Button.new()
	_cancel_btn.tooltip_text = "Cancel prompt"
	TcgThemeFactory.style_button(_cancel_btn, false)
	_cancel_btn.pressed.connect(func() -> void:
		if visible and _cancel_btn.visible:
			prompt_cancelled.emit(TcgUtils.as_nonempty_string(_prompt.get("promptId")))
	)
	footer.add_child(_cancel_btn)
	_apply_theme()

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if _cosmetics != null and not _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			_cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	elif what == NOTIFICATION_EXIT_TREE:
		if _cosmetics != null and _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			_cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)

func bind_cosmetics(p_cosmetics: CosmeticsManager) -> void:
	if _cosmetics != null and _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
		_cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
	_cosmetics = p_cosmetics
	if _cosmetics != null and not _cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
		_cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	_on_cosmetics_changed()

func _on_cosmetics_changed() -> void:
	if _cosmetics != null:
		TcgThemeFactory.apply_cosmetics(_cosmetics)
	_apply_theme()

func _apply_theme() -> void:
	add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color(TcgThemeFactory.panel_bg(), 0.96), TcgThemeFactory.BORDER_ACCENT, 10, 2, 14),
	)
	if _title != null:
		_title.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(14))
	if _hint_label != null:
		_hint_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		_hint_label.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	if _submit_btn != null:
		TcgThemeFactory.style_button(_submit_btn, true)
	if _clear_btn != null:
		TcgThemeFactory.style_button(_clear_btn, false)
	if _cancel_btn != null:
		TcgThemeFactory.style_button(_cancel_btn, false)
	if _scroll != null and _options_box != null:
		var vp_h := get_viewport().get_visible_rect().size.y if get_viewport() != null else 900.0
		var max_scroll_h := minf(220.0 * maxf(1.0, TcgThemeFactory.ui_scale), maxf(96.0, vp_h * 0.35))
		var row_h := 44.0 * maxf(1.0, TcgThemeFactory.ui_scale)
		_scroll.custom_minimum_size.y = minf(max_scroll_h, row_h * _options_box.get_child_count())

func _tr(key: String, fallback: String) -> String:
	return _last_i18n.tr_key(key) if _last_i18n != null else fallback

func refresh_locale() -> void:
	_apply_theme()
	if _last_i18n != null:
		_submit_btn.tooltip_text = _last_i18n.tr_key("table.tooltip_prompt_submit")
		_cancel_btn.tooltip_text = _last_i18n.tr_key("table.tooltip_prompt_cancel")
		if _clear_btn != null:
			_clear_btn.text = _last_i18n.tr_key("prompt.clear_selection")
		if not visible:
			_submit_btn.text = _last_i18n.tr_key("prompt.confirm_default")
			_cancel_btn.text = _last_i18n.tr_key("table.cancel")
		else:
			show_prompt(_prompt, _last_i18n, _selected_refs, _last_projection, _last_assets, _last_smart_auto_pay)

func show_prompt(
	prompt: Dictionary,
	i18n: TcgI18n,
	selected_refs: Array = [],
	projection: Dictionary = {},
	assets: PackAssetLoader = null,
	smart_auto_pay: bool = true
) -> void:
	var pid := TcgUtils.as_nonempty_string(prompt.get("promptId"))
	var kind := TcgUtils.as_string(prompt.get("kind"))
	var same: bool = pid != "" and pid == _prompt.get("promptId") and kind == _prompt.get("kind")
	var initial := _selected_refs if same and selected_refs.is_empty() else selected_refs
	_last_i18n = i18n
	_last_projection = projection
	_last_assets = assets
	_last_smart_auto_pay = smart_auto_pay
	_prompt = prompt
	_selected_refs = []
	_candidates = []
	_hint_label.visible = false
	_submit_btn.visible = false
	if _clear_btn != null:
		_clear_btn.visible = false
	_cancel_btn.visible = TcgUtils.as_bool(prompt.get("cancelable"))
	if not same:
		_selection_edited = false
		_scroll.scroll_vertical = 0
	var was_visible := visible
	var focus_idx_before := -1
	if was_visible and is_inside_tree():
		var vp0 := get_viewport()
		var owner0 := vp0.gui_get_focus_owner() if vp0 != null else null
		if owner0 != null and is_instance_valid(owner0) and is_ancestor_of(owner0):
			focus_idx_before = maxi(0, owner0.get_index()) if _options_box.is_ancestor_of(owner0) else -2
	for c in _options_box.get_children():
		_options_box.remove_child(c)
		c.queue_free()

	if prompt.is_empty():
		_title.text = ""
		_hint_label.text = ""
		visible = false
		if was_visible:
			var restore: Control = _pre_prompt_focus
			_pre_prompt_focus = null
			if restore != null and is_instance_valid(restore) and restore.is_inside_tree() and restore.is_visible_in_tree() and restore.focus_mode != Control.FOCUS_NONE and not (restore is BaseButton and (restore as BaseButton).disabled):
				restore.grab_focus()
		return

	if not was_visible and is_inside_tree():
		var vp := get_viewport()
		var owner := vp.gui_get_focus_owner() if vp != null else null
		if owner != null and is_instance_valid(owner) and not is_ancestor_of(owner):
			_pre_prompt_focus = owner
	visible = true
	_title.text = i18n.resolve_text(prompt.get("label", prompt.get("title", i18n.tr_key("prompt.choose_action"))))
	_cancel_btn.text = i18n.tr_key("table.cancel")
	_cancel_btn.tooltip_text = i18n.tr_key("table.tooltip_prompt_cancel")
	_submit_btn.tooltip_text = i18n.tr_key("table.tooltip_prompt_submit")

	if kind == "choose_option":
		for opt in TcgUtils.as_array(prompt.get("options", [])):
			if not (opt is Dictionary):
				continue
			var btn := Button.new()
			btn.text = i18n.resolve_text(opt.get("label", opt.get("id", "")))
			btn.clip_text = true
			btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
			btn.tooltip_text = btn.text
			TcgThemeFactory.style_button(btn, true)
			var opt_id := TcgUtils.as_string(opt.get("id", ""))
			var payload := TcgUtils.as_dict(opt.get("payload"))
			btn.pressed.connect(func() -> void: option_chosen.emit(pid, opt_id, payload))
			_options_box.add_child(btn)
	elif kind == "select_entities" or kind == "pay_cost":
		var is_pay := kind == "pay_cost"
		_min_n = TcgUtils.as_int(prompt.get("amount", 1)) if is_pay else TcgUtils.as_int(prompt.get("min", prompt.get("minSelect", 0)))
		_max_n = TcgUtils.as_int(prompt.get("amount", 1)) if is_pay else TcgUtils.as_int(prompt.get("max", prompt.get("maxSelect", 1)))
		var is_ordered := TcgUtils.as_bool(prompt.get("ordered", false))
		_candidates = TcgUtils.as_array(prompt.get("poolRefs" if is_pay else "candidateRefs"))
		_allow_manual = not is_pay or TcgUtils.as_bool(prompt.get("allowManualOverride"), true)
		if _allow_manual:
			for ref in initial:
				if _position(_candidates, ref) >= 0:
					_toggle_ref(ref, true, _max_n)
		if is_pay and (not _allow_manual or (smart_auto_pay and _selected_refs.is_empty() and not _selection_edited)):
			for ref in TcgUtils.as_array(prompt.get("suggestedRefs")):
				if _position(_candidates, ref) >= 0:
					_toggle_ref(ref, true, _max_n)

		_hint_label.visible = true
		var cand_meta_map := TcgUtils.as_dict(prompt.get("candidateMeta"))
		var pack_id := TcgUtils.as_string(projection.get("packId", ""))
		var cand_idx := 0

		for cand in _candidates:
			if TcgUtils.ref_id(cand) == "":
				continue
			cand_idx += 1
			var cid := TcgUtils.as_string(cand.get("entityId", ""))
			var c_meta := TcgUtils.as_dict(cand_meta_map.get(cid))
			var proj_hit := TcgUtils.find_projection_entity(projection, cand)
			var zone_ent := TcgUtils.as_dict(proj_hit.get("entity", {}))

			var raw_label: Variant = c_meta.get("label")
			var resolved_label := ""
			if raw_label is String:
				resolved_label = TcgUtils.as_nonempty_string(raw_label)
			elif raw_label is Dictionary and not raw_label.is_empty():
				resolved_label = i18n.resolve_text(raw_label)
			var meta_identifies_card := TcgUtils.as_nonempty_string(c_meta.get("cardId")) != "" or resolved_label != ""
			var has_visible_meta := meta_identifies_card and not TcgUtils.as_bool(c_meta.get("hidden"))
			var concealed_attachment := TcgUtils.as_bool(proj_hit.get("isAttachment")) and TcgUtils.is_entity_hidden(zone_ent)
			var hidden := TcgUtils.as_bool(c_meta.get("hidden")) or concealed_attachment or (not has_visible_meta and (TcgUtils.is_entity_hidden(c_meta) or TcgUtils.is_entity_hidden(zone_ent)))

			var card_id := TcgUtils.as_nonempty_string(c_meta.get("cardId"))
			if card_id == "":
				card_id = TcgUtils.as_nonempty_string(zone_ent.get("cardId"))
			var zone_id := TcgUtils.as_nonempty_string(c_meta.get("zoneId"))
			if zone_id == "":
				zone_id = TcgUtils.as_nonempty_string(zone_ent.get("zoneId"))
			if zone_id == "":
				zone_id = TcgUtils.as_nonempty_string(proj_hit.get("zoneId"))
			var orientation := TcgUtils.as_nonempty_string(c_meta.get("orientation"))
			if orientation == "":
				orientation = TcgUtils.as_nonempty_string(zone_ent.get("orientation"))
			var stats := TcgUtils.as_dict(c_meta.get("stats"))
			if stats.is_empty():
				stats = TcgUtils.as_dict(zone_ent.get("stats"))
			if hidden:
				card_id = ""
				stats = {}
				orientation = "face_down"
			var card_meta: Dictionary = assets.get_card_meta(pack_id, card_id) if (assets != null and card_id != "") else {}

			var display_name := cid
			if hidden:
				display_name = i18n.tr_key("common.face_down_card")
			elif resolved_label != "":
				display_name = resolved_label
			elif not card_meta.is_empty() and card_meta.has("name"):
				display_name = i18n.resolve_text(card_meta["name"])
			elif card_id != "":
				display_name = card_id

			var order_prefix := ("#%d " % cand_idx) if is_ordered else ""
			var zone_prefix := ("[%s] " % zone_id.to_upper()) if zone_id != "" else ""
			var stats_suffix := ""
			if stats.has("ap") and stats.has("hp"):
				stats_suffix = " (AP %d / HP %d)" % [TcgUtils.as_int(stats["ap"]), TcgUtils.as_int(stats["hp"])]
			elif stats.has("hp"):
				stats_suffix = " (HP %d)" % TcgUtils.as_int(stats["hp"])
			elif stats.has("apBonus") or stats.has("hpBonus"):
				stats_suffix = " (+%d / +%d)" % [TcgUtils.as_int(stats.get("apBonus", 0)), TcgUtils.as_int(stats.get("hpBonus", 0))]
			var orient_suffix := (" · %s" % orientation) if (orientation == "rested" or orientation == "face_down") else ""

			var cb := CheckBox.new()
			cb.text = "%s%s%s%s%s" % [order_prefix, zone_prefix, display_name, stats_suffix, orient_suffix]
			cb.clip_text = true
			cb.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
			TcgThemeFactory.style_check(cb)
			cb.set_meta("ref", cand)
			cb.set_meta("base_text", cb.text)
			cb.disabled = not _allow_manual or _max_n <= 0
			var captured_ref: Dictionary = cand
			var hover_entity: Dictionary
			if not zone_ent.is_empty() and not TcgUtils.is_entity_hidden(zone_ent):
				hover_entity = zone_ent.duplicate()
			else:
				hover_entity = {
					"ref": captured_ref,
					"cardId": card_id,
					"zoneId": zone_id,
					"ownerSeat": TcgUtils.as_int(c_meta.get("ownerSeat", 0)),
					"orientation": "" if (not hidden and orientation == "face_down") else orientation,
					"stats": stats,
				}
			var hover_meta: Dictionary = card_meta.duplicate() if not card_meta.is_empty() else {
				"cardId": card_id,
				"name": display_name,
			}
			if hidden:
				hover_entity = {"ref": cand, "hidden": true, "orientation": "face_down"}
				hover_meta = {}
			cb.mouse_entered.connect(func() -> void: candidate_hovered.emit(hover_entity, hover_meta))
			cb.focus_entered.connect(func() -> void: candidate_hovered.emit(hover_entity, hover_meta))
			cb.toggled.connect(func(on: bool) -> void: _change_selection(captured_ref, on))
			_options_box.add_child(cb)

		_submit_btn.visible = true
		if _clear_btn != null:
			_clear_btn.visible = _allow_manual and _max_n > 1
		_sync_checkboxes()
		_update_submit_state()
	_apply_theme()
	_sync_focus_trap()
	if not same and is_inside_tree():
		call_deferred("_focus_default_control", pid)
	elif same and focus_idx_before >= 0 and is_inside_tree():
		call_deferred("_restore_option_focus", pid, focus_idx_before)

func _restore_option_focus(expected_pid: String, opt_idx: int) -> void:
	if not visible or not is_inside_tree() or not is_visible_in_tree():
		return
	if TcgUtils.as_nonempty_string(_prompt.get("promptId")) != expected_pid:
		return
	var focusables := _collect_focusables()
	if focusables.is_empty():
		return
	var opts := _options_box.get_children()
	if not opts.is_empty():
		var clamped_idx := clampi(opt_idx, 0, opts.size() - 1)
		var ctrl := opts[clamped_idx] as Control
		if ctrl != null and ctrl.visible and ctrl.focus_mode != Control.FOCUS_NONE and not (ctrl is BaseButton and (ctrl as BaseButton).disabled):
			ctrl.grab_focus()
			return
	focusables[0].grab_focus()

func _collect_focusables() -> Array[Control]:
	var out: Array[Control] = []
	for child in _options_box.get_children():
		var ctrl := child as Control
		if ctrl != null and ctrl.visible and ctrl.focus_mode != Control.FOCUS_NONE:
			if not (ctrl is BaseButton and (ctrl as BaseButton).disabled):
				out.append(ctrl)
	for btn in [_submit_btn, _clear_btn, _cancel_btn]:
		if btn != null and btn.visible and btn.focus_mode != Control.FOCUS_NONE and not btn.disabled:
			out.append(btn)
	return out

func _sync_focus_trap() -> void:
	var focusables := _collect_focusables()
	var n := focusables.size()
	if n == 0:
		return
	for i in n:
		var cur := focusables[i]
		var prev_ctrl := focusables[(i - 1 + n) % n]
		var next_ctrl := focusables[(i + 1) % n]
		var np_prev := cur.get_path_to(prev_ctrl)
		var np_next := cur.get_path_to(next_ctrl)
		cur.focus_previous = np_prev
		cur.focus_next = np_next
		cur.focus_neighbor_top = np_prev
		cur.focus_neighbor_bottom = np_next
		cur.focus_neighbor_left = cur.get_path_to(_submit_btn) if cur == _cancel_btn and focusables.has(_submit_btn) else NodePath("")
		cur.focus_neighbor_right = cur.get_path_to(_cancel_btn) if cur == _submit_btn and focusables.has(_cancel_btn) else NodePath("")

func _focus_default_control(expected_pid: String) -> void:
	if not visible or not is_inside_tree() or not is_visible_in_tree():
		return
	if TcgUtils.as_nonempty_string(_prompt.get("promptId")) != expected_pid:
		return
	var focusables := _collect_focusables()
	if not focusables.is_empty():
		focusables[0].grab_focus()

func _input(event: InputEvent) -> void:
	if not visible or not is_visible_in_tree():
		return
	var vp := get_viewport()
	if event.is_action_pressed("ui_focus_next") or event.is_action_pressed("ui_focus_prev"):
		var owner := vp.gui_get_focus_owner() if vp != null else null
		if owner == null or not is_ancestor_of(owner):
			var focusables := _collect_focusables()
			if not focusables.is_empty():
				var idx := focusables.size() - 1 if event.is_action_pressed("ui_focus_prev") else 0
				focusables[idx].grab_focus()
				if vp != null:
					vp.set_input_as_handled()
		return
	if not _cancel_btn.visible:
		return
	var is_cancel := event.is_action_pressed("ui_cancel") and not event.is_echo()
	if not is_cancel and event is InputEventKey:
		var key := event as InputEventKey
		is_cancel = key.pressed and not key.echo and key.keycode == KEY_ESCAPE
	if is_cancel:
		prompt_cancelled.emit(TcgUtils.as_nonempty_string(_prompt.get("promptId")))
		if vp != null:
			vp.set_input_as_handled()

func toggle_board_candidate(ref: Dictionary) -> bool:
	if not visible or not _allow_manual or _max_n <= 0 or _position(_candidates, ref) < 0:
		return false
	_change_selection(ref, _position(_selected_refs, ref) < 0)
	return true

func _change_selection(ref: Dictionary, on: bool) -> void:
	if _allow_manual and _max_n > 0:
		_selection_edited = true
		_toggle_ref(ref, on, _max_n)
		_sync_checkboxes()
		_update_submit_state()
		selection_changed.emit()

func get_selected_refs() -> Array:
	return _selected_refs.duplicate()

func get_candidate_id_map() -> Dictionary:
	var result := {}
	for cand in _candidates:
		var key := TcgUtils.ref_key(cand)
		if key != "":
			result[key] = true
	return result

func _sync_checkboxes() -> void:
	for c in _options_box.get_children():
		if c is CheckBox:
			var pos := _position(_selected_refs, c.get_meta("ref"))
			c.set_pressed_no_signal(pos >= 0)
			c.text = c.get_meta("base_text")
			if pos >= 0 and TcgUtils.as_bool(_prompt.get("ordered")):
				c.text += _tr("prompt.order_tag", " [Order #%d]") % (pos + 1)
			c.tooltip_text = c.text

func _position(refs: Array, ref: Variant) -> int:
	for i in refs.size():
		if TcgUtils.same_entity_ref(refs[i], ref):
			return i
	return -1

func _toggle_ref(ref: Dictionary, on: bool, max_n: int) -> void:
	var next: Array = []
	for r in _selected_refs:
		if not TcgUtils.same_entity_ref(r, ref):
			next.append(r)
	if on and max_n > 0:
		while next.size() >= max_n:
			next.pop_front()
		next.append(ref)
	_selected_refs = next

func _update_submit_state() -> void:
	var n := _selected_refs.size()
	var hint := _tr("prompt.selected_count", "Selected %d / %d..%d") % [n, _min_n, _max_n]
	if TcgUtils.as_string(_prompt.get("kind")) == "pay_cost" and not _selection_edited and n > 0:
		hint += _tr("prompt.auto_suggested_tag", " (Auto-suggested)")
	_hint_label.text = hint
	if _clear_btn != null:
		_clear_btn.text = _tr("prompt.clear_selection", "Clear")
		_clear_btn.disabled = n == 0
	_submit_btn.disabled = n < _min_n or n > _max_n
	_submit_btn.tooltip_text = _tr("table.tooltip_prompt_submit", "Submit prompt selection")
	if _min_n == 0 and n == 0:
		_submit_btn.text = _tr("prompt.confirm_skip", "Confirm (0 — Skip)")
	else:
		_submit_btn.text = _tr("prompt.confirm_count", "Confirm (%d / %d..%d)") % [n, _min_n, _max_n]
	_sync_focus_trap()
