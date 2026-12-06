class_name PromptOverlay
extends PanelContainer

## Generic server-driven interactive prompt panel handling:
## - choose_option (setup first/direction/redraw, Burst accept/decline, modal effects)
## - select_entities (target picking, blockers, discard, hand-limit, deck search)
## - pay_cost (manual resource override)
## Zero game-specific forms hardcoded!

signal option_chosen(prompt_id: String, option_id: String)
signal entities_submitted(prompt_id: String, selected_refs: Array)
signal candidate_hovered(entity: Dictionary, meta: Dictionary)

var _title: Label
var _options_box: VBoxContainer
var _submit_btn: Button
var _prompt: Dictionary = {}
var _selected_refs: Array = []

func _init() -> void:
	visible = false
	custom_minimum_size = Vector2(460, 0)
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

	_options_box = VBoxContainer.new()
	_options_box.add_theme_constant_override("separation", 6)
	v.add_child(_options_box)

	_submit_btn = Button.new()
	_submit_btn.text = "Confirm Selection"
	_submit_btn.visible = false
	TcgThemeFactory.style_button(_submit_btn, true)
	_submit_btn.pressed.connect(func() -> void:
		entities_submitted.emit(str(_prompt.get("promptId", "")), _selected_refs.duplicate())
	)
	v.add_child(_submit_btn)

func show_prompt(
	prompt: Dictionary,
	i18n: TcgI18n,
	selected_refs: Array = [],
	projection: Dictionary = {},
	assets: PackAssetLoader = null
) -> void:
	_prompt = prompt
	_selected_refs = selected_refs.duplicate()
	for c in _options_box.get_children():
		_options_box.remove_child(c)
		c.queue_free()

	if prompt.is_empty():
		visible = false
		return

	visible = true
	_title.text = i18n.resolve_text(prompt.get("label", prompt.get("title", "Choose an action")))
	var kind := str(prompt.get("kind", ""))

	if kind == "choose_option":
		_submit_btn.visible = false
		for opt in prompt.get("options", []):
			if not (opt is Dictionary):
				continue
			var btn := Button.new()
			btn.text = i18n.resolve_text(opt.get("label", opt.get("id", "")))
			TcgThemeFactory.style_button(btn, true)
			var opt_id := str(opt.get("id", ""))
			var pid := str(prompt.get("promptId", ""))
			btn.pressed.connect(func() -> void: option_chosen.emit(pid, opt_id))
			_options_box.add_child(btn)
	elif kind == "select_entities" or kind == "pay_cost":
		var is_pay := kind == "pay_cost"
		var min_n := int(prompt.get("amount", 1)) if is_pay else int(prompt.get("min", prompt.get("minSelect", 0)))
		var max_n := int(prompt.get("amount", 1)) if is_pay else int(prompt.get("max", prompt.get("maxSelect", 1)))
		var is_ordered := bool(prompt.get("ordered", false))
		var candidates: Array = prompt.get("poolRefs", []) if is_pay else prompt.get("candidateRefs", [])
		if is_pay and _selected_refs.is_empty() and prompt.get("suggestedRefs") is Array:
			_selected_refs = (prompt.get("suggestedRefs") as Array).duplicate()

		var hint := Label.new()
		hint.text = "Selected %d / %d..%d — click highlighted cards on board/hand or toggle below:" % [_selected_refs.size(), min_n, max_n]
		hint.add_theme_font_size_override("font_size", 11)
		hint.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		_options_box.add_child(hint)

		var cand_meta_map: Dictionary = prompt.get("candidateMeta") if prompt.get("candidateMeta") is Dictionary else {}
		var pack_id := str(projection.get("packId", ""))
		var cand_idx := 0

		for cand in candidates:
			if not (cand is Dictionary):
				continue
			cand_idx += 1
			var cid := str(cand.get("entityId", ""))
			var c_meta: Dictionary = cand_meta_map[cid] if (cand_meta_map.has(cid) and cand_meta_map[cid] is Dictionary) else {}
			var proj_hit := _find_projection_entity(projection, cid)
			var zone_ent: Dictionary = proj_hit.get("entity", {})

			var card_id := str(c_meta.get("cardId", zone_ent.get("cardId", "")))
			var zone_id := str(c_meta.get("zoneId", zone_ent.get("zoneId", proj_hit.get("zoneId", ""))))
			var orientation := str(c_meta.get("orientation", zone_ent.get("orientation", "")))
			var stats: Dictionary = c_meta.get("stats", {}) if (c_meta.get("stats") is Dictionary and not (c_meta.get("stats") as Dictionary).is_empty()) else (zone_ent.get("stats", {}) if zone_ent.get("stats") is Dictionary else {})
			var card_meta: Dictionary = assets.get_card_meta(pack_id, card_id) if (assets != null and card_id != "") else {}

			var display_name := cid
			if c_meta.has("label"):
				display_name = i18n.resolve_text(c_meta["label"])
			elif not card_meta.is_empty() and card_meta.has("name"):
				display_name = i18n.resolve_text(card_meta["name"])
			elif card_id != "":
				display_name = card_id

			var order_prefix := ("#%d " % cand_idx) if is_ordered else ""
			var zone_prefix := ("[%s] " % zone_id.to_upper()) if zone_id != "" else ""
			var stats_suffix := ""
			if stats.has("ap") and stats.has("hp"):
				stats_suffix = " (AP %d / HP %d)" % [int(stats["ap"]), int(stats["hp"])]
			elif stats.has("hp"):
				stats_suffix = " (HP %d)" % int(stats["hp"])
			elif stats.has("apBonus") or stats.has("hpBonus"):
				stats_suffix = " (+%d / +%d)" % [int(stats.get("apBonus", 0)), int(stats.get("hpBonus", 0))]
			var orient_suffix := (" · %s" % orientation) if (orientation == "rested" or orientation == "face_down") else ""

			var cb := CheckBox.new()
			cb.text = "%s%s%s%s%s" % [order_prefix, zone_prefix, display_name, stats_suffix, orient_suffix]
			cb.set_meta("entity_id", cid)
			cb.button_pressed = _has_ref(_selected_refs, cid)
			var captured_ref: Dictionary = cand
			var hover_entity: Dictionary = zone_ent.duplicate() if not zone_ent.is_empty() else {
				"ref": captured_ref,
				"cardId": card_id,
				"zoneId": zone_id,
				"ownerSeat": int(c_meta.get("ownerSeat", 0)),
				"orientation": orientation,
				"stats": stats,
			}
			var hover_meta: Dictionary = card_meta.duplicate() if not card_meta.is_empty() else {
				"cardId": card_id,
				"name": display_name,
			}
			cb.mouse_entered.connect(func() -> void: candidate_hovered.emit(hover_entity, hover_meta))
			cb.focus_entered.connect(func() -> void: candidate_hovered.emit(hover_entity, hover_meta))
			cb.toggled.connect(func(on: bool) -> void:
				_toggle_ref(captured_ref, on, max_n)
				_sync_checkboxes()
				_update_submit_state(min_n, max_n)
			)
			_options_box.add_child(cb)

		_submit_btn.visible = true
		_update_submit_state(min_n, max_n)

func toggle_board_candidate(ref: Dictionary) -> bool:
	var kind := str(_prompt.get("kind", ""))
	if not visible or (kind != "select_entities" and kind != "pay_cost"):
		return false
	var cid := str(ref.get("entityId", ""))
	var candidates: Array = _prompt.get("poolRefs", []) if kind == "pay_cost" else _prompt.get("candidateRefs", [])
	var valid := false
	for cand in candidates:
		if cand is Dictionary and str(cand.get("entityId", "")) == cid:
			valid = true
			break
	if not valid:
		return false
	var is_pay := kind == "pay_cost"
	var max_n := int(_prompt.get("amount", 1)) if is_pay else int(_prompt.get("max", _prompt.get("maxSelect", 1)))
	var min_n := int(_prompt.get("amount", 1)) if is_pay else int(_prompt.get("min", _prompt.get("minSelect", 0)))
	var currently := _has_ref(_selected_refs, cid)
	_toggle_ref(ref, not currently, max_n)
	_sync_checkboxes()
	_update_submit_state(min_n, max_n)
	return true

func get_selected_refs() -> Array:
	return _selected_refs.duplicate()

func get_candidate_id_map() -> Dictionary:
	var m: Dictionary = {}
	var kind := str(_prompt.get("kind", ""))
	if visible and (kind == "select_entities" or kind == "pay_cost"):
		var candidates: Array = _prompt.get("poolRefs", []) if kind == "pay_cost" else _prompt.get("candidateRefs", [])
		for cand in candidates:
			if cand is Dictionary:
				m[str(cand.get("entityId", ""))] = true
	return m

func _find_projection_entity(projection: Dictionary, cid: String) -> Dictionary:
	for z in projection.get("zones", []):
		if not (z is Dictionary):
			continue
		var z_id := str(z.get("zoneId", ""))
		for ent in z.get("entities", []):
			if ent is Dictionary:
				if str(ent.get("ref", {}).get("entityId", "")) == cid:
					return {"entity": ent, "zoneId": z_id}
				for att in ent.get("attachments", []):
					if att is Dictionary and str(att.get("ref", {}).get("entityId", "")) == cid:
						return {"entity": att, "zoneId": z_id}
	return {}

func _sync_checkboxes() -> void:
	for c in _options_box.get_children():
		if c is CheckBox and c.has_meta("entity_id"):
			var eid := str(c.get_meta("entity_id"))
			(c as CheckBox).set_pressed_no_signal(_has_ref(_selected_refs, eid))

func _has_ref(arr: Array, entity_id: String) -> bool:
	for r in arr:
		if r is Dictionary and str(r.get("entityId", "")) == entity_id:
			return true
	return false

func _toggle_ref(ref: Dictionary, on: bool, max_n: int) -> void:
	var eid := str(ref.get("entityId", ""))
	var next: Array = []
	for r in _selected_refs:
		if str(r.get("entityId", "")) != eid:
			next.append(r)
	if on:
		while next.size() >= max_n and next.size() > 0:
			next.pop_front()
		next.append(ref)
	_selected_refs = next

func _update_submit_state(min_n: int, max_n: int) -> void:
	var n := _selected_refs.size()
	_submit_btn.disabled = n < min_n or n > max_n
	if min_n == 0 and n == 0:
		_submit_btn.text = "Confirm (0 — Skip)"
	else:
		_submit_btn.text = "Confirm (%d / %d..%d)" % [n, min_n, max_n]
