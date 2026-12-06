class_name PromptOverlay
extends PanelContainer

## Generic server-driven interactive prompt panel handling:
## - choose_option (setup first/direction/redraw, Burst accept/decline, modal effects)
## - select_entities (target picking, blockers, discard, hand-limit, deck search)
## - pay_cost (manual resource override)
## Zero game-specific forms hardcoded!

signal option_chosen(prompt_id: String, option_id: String)
signal entities_submitted(prompt_id: String, selected_refs: Array)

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

func show_prompt(prompt: Dictionary, i18n: TcgI18n, selected_refs: Array = []) -> void:
	_prompt = prompt
	_selected_refs = selected_refs.duplicate()
	for c in _options_box.get_children():
		c.queue_free()

	if prompt.is_empty():
		visible = false
		return

	visible = true
	_title.text = i18n.resolve_text(prompt.get("label", "Choose an action"))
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
	elif kind == "select_entities":
		var min_n := int(prompt.get("min", 0))
		var max_n := int(prompt.get("max", 1))
		var hint := Label.new()
		hint.text = "Selected %d / %d..%d — click highlighted cards on board/hand or toggle below:" % [_selected_refs.size(), min_n, max_n]
		hint.add_theme_font_size_override("font_size", 11)
		hint.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
		_options_box.add_child(hint)

		for cand in prompt.get("candidateRefs", []):
			if not (cand is Dictionary):
				continue
			var cid := str(cand.get("entityId", ""))
			var cb := CheckBox.new()
			cb.text = cid
			cb.button_pressed = _has_ref(_selected_refs, cid)
			var captured_ref: Dictionary = cand
			cb.toggled.connect(func(on: bool) -> void:
				_toggle_ref(captured_ref, on, max_n)
				_update_submit_state(min_n, max_n)
			)
			_options_box.add_child(cb)

		_submit_btn.visible = true
		_update_submit_state(min_n, max_n)

func toggle_board_candidate(ref: Dictionary) -> bool:
	if not visible or str(_prompt.get("kind", "")) != "select_entities":
		return false
	var cid := str(ref.get("entityId", ""))
	var valid := false
	for cand in _prompt.get("candidateRefs", []):
		if cand is Dictionary and str(cand.get("entityId", "")) == cid:
			valid = true
			break
	if not valid:
		return false
	var max_n := int(_prompt.get("max", 1))
	var min_n := int(_prompt.get("min", 0))
	var currently := _has_ref(_selected_refs, cid)
	_toggle_ref(ref, not currently, max_n)
	_update_submit_state(min_n, max_n)
	return true

func get_selected_refs() -> Array:
	return _selected_refs.duplicate()

func get_candidate_id_map() -> Dictionary:
	var m: Dictionary = {}
	if visible and str(_prompt.get("kind", "")) == "select_entities":
		for cand in _prompt.get("candidateRefs", []):
			if cand is Dictionary:
				m[str(cand.get("entityId", ""))] = true
	return m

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
	_submit_btn.text = "Confirm (%d / %d..%d)" % [n, min_n, max_n]
