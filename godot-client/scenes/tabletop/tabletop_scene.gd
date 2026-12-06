class_name TabletopScene
extends Control

## Orchestrates the live playable tabletop:
## TcgSession <-> Pluggable BoardSurface (CardTableSurface) <-> InspectorPanel
## <-> PromptOverlay <-> TargetingArrow <-> AnimationAudioBus.

signal back_to_lobby

var session: TcgSession
var i18n: TcgI18n
var assets: PackAssetLoader
var cosmetics: CosmeticsManager

var _surface: CardTableSurface
var _inspector: InspectorPanel
var _prompt_overlay: PromptOverlay
var _arrow: TargetingArrow
var _fx_bus: AnimationAudioBus
var _series_banner: PanelContainer
var _series_label: Label
var _last_projection: Dictionary = {}

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _build_ui() -> void:
	var hbox := HBoxContainer.new()
	hbox.set_anchors_preset(Control.PRESET_FULL_RECT)
	hbox.add_theme_constant_override("separation", 8)
	add_child(hbox)

	var left_col := VBoxContainer.new()
	left_col.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	left_col.size_flags_vertical = Control.SIZE_EXPAND_FILL
	left_col.add_theme_constant_override("separation", 6)
	hbox.add_child(left_col)

	# Optional Multi-Table Team Series banner (2on2 / 3on3 live score & spectate jump)
	_series_banner = PanelContainer.new()
	_series_banner.visible = false
	_series_banner.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#1e293b"), TcgThemeFactory.GLOW_LINK, 6, 1, 6),
	)
	_series_label = Label.new()
	_series_label.add_theme_color_override("font_color", Color("#fde68a"))
	_series_banner.add_child(_series_label)
	left_col.add_child(_series_banner)

	_surface = CardTableSurface.new()
	_surface.entity_hovered.connect(_on_entity_hovered)
	_surface.entity_clicked.connect(_on_entity_clicked)
	_surface.action_triggered.connect(_submit_intent)
	_surface.team_target_clicked.connect(func(tid: String) -> void: _surface.trigger_attack_against_team(tid))
	left_col.add_child(_surface)

	_prompt_overlay = PromptOverlay.new()
	_prompt_overlay.option_chosen.connect(_on_prompt_option)
	_prompt_overlay.entities_submitted.connect(_on_prompt_entities)
	_prompt_overlay.candidate_hovered.connect(_on_entity_hovered)
	left_col.add_child(_prompt_overlay)

	_inspector = InspectorPanel.new()
	_inspector.end_phase_pressed.connect(_on_end_phase)
	_inspector.pass_pressed.connect(func() -> void: _submit_intent({"kind": "pass"}))
	_inspector.concede_pressed.connect(_on_concede)
	_inspector.hotseat_seat_selected.connect(func(s: int) -> void:
		if session != null:
			session.request_sync(s)
	)
	_inspector.quick_action_triggered.connect(_submit_intent)
	_inspector.action_target_selection_requested.connect(_surface.begin_action_target_selection)
	_inspector.square_mode_toggled.connect(func(on: bool) -> void:
		if cosmetics != null:
			cosmetics.set_square_cards(on)
			_rerender()
	)
	_inspector.rematch_pressed.connect(_on_rematch)
	hbox.add_child(_inspector)

	_arrow = TargetingArrow.new()
	add_child(_arrow)

	_fx_bus = AnimationAudioBus.new()
	add_child(_fx_bus)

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
	_fx_bus.cosmetics = cosmetics
	_inspector.configure(i18n, assets, cosmetics)

	session.projection_received.connect(apply_projection)
	session.clocks_received.connect(func(c: Dictionary) -> void: _inspector.update_clocks(c))
	session.receipt_received.connect(_on_receipt)
	session.replay_saved.connect(func(info: Dictionary) -> void:
		_inspector.append_log("Replay saved: %s" % str(info.get("replayId", "")))
		_fx_bus.show_banner("MATCH FINISHED — REPLAY SAVED", TcgThemeFactory.GLOW_LINK)
	)

func apply_projection(projection: Dictionary) -> void:
	var prev_turn := int(_last_projection.get("turnNumber", 0))
	_last_projection = projection
	var next_turn := int(projection.get("turnNumber", 0))
	if prev_turn > 0 and next_turn > prev_turn:
		_fx_bus.show_banner("TURN %d" % next_turn, TcgThemeFactory.BORDER_ACCENT)
		_fx_bus.play_tone(640.0, 0.08)

	var legal: Variant = projection.get("legalActions")
	var prompt: Dictionary = legal.get("prompt", {}) if (legal is Dictionary and legal.get("prompt") is Dictionary) else {}
	_prompt_overlay.show_prompt(prompt, i18n, [], _last_projection, assets)
	_rerender()

func _rerender() -> void:
	if _last_projection.is_empty():
		return
	var is_hotseat := session.is_hotseat_mode if session != null else false
	var hotseat_seat := session.hotseat_view_seat if session != null else 0
	_surface.render_projection(
		_last_projection,
		i18n,
		assets,
		cosmetics,
		_prompt_overlay.get_selected_refs(),
		_prompt_overlay.get_candidate_id_map(),
		_prompt_overlay.visible,
	)
	_inspector.update_match_state(_last_projection, is_hotseat, hotseat_seat)

func refresh_locale() -> void:
	_inspector.refresh_locale()
	_rerender()

func _on_entity_hovered(entity: Dictionary, meta: Dictionary) -> void:
	_inspector.inspect_card(str(_last_projection.get("packId", "")), entity, meta)

func _on_entity_clicked(entity: Dictionary, meta: Dictionary) -> void:
	_inspector.inspect_card(str(_last_projection.get("packId", "")), entity, meta)
	if entity.has("ref") and _prompt_overlay.toggle_board_candidate(entity["ref"]):
		_rerender()

func _submit_intent(intent: Dictionary) -> void:
	if session == null or _last_projection.is_empty():
		return
	_fx_bus.play_tone(480.0, 0.05)
	session.send_intent(int(_last_projection.get("revision", 0)), intent, false)

func _on_prompt_option(prompt_id: String, option_id: String) -> void:
	_submit_intent({"kind": "prompt_response", "promptId": prompt_id, "optionId": option_id})

func _on_prompt_entities(prompt_id: String, selected_refs: Array) -> void:
	_submit_intent({"kind": "prompt_response", "promptId": prompt_id, "selectedRefs": selected_refs})

func _on_end_phase() -> void:
	var legal: Variant = _last_projection.get("legalActions")
	if legal is Dictionary:
		for act in legal.get("actions", []):
			if act is Dictionary:
				var k := str(act.get("intentKind", ""))
				if k == "end_main" or k == "end_turn":
					_submit_intent({"kind": k})
					return

func _on_concede() -> void:
	if session == null or _last_projection.is_empty():
		return
	session.send_intent(int(_last_projection.get("revision", 0)), {}, true)

func _on_rematch() -> void:
	if session == null or session.active_room_code == "":
		return
	session.call_rpc("tcg_room_rematch", {"roomCode": session.active_room_code}, func(val: Variant) -> void:
		if val is Dictionary and val.has("matchId"):
			session.join_match(str(val["matchId"]), false, session.is_hotseat_mode)
	)

func _on_receipt(receipt: Dictionary) -> void:
	if str(receipt.get("result", "")) == "rejected":
		var msg := "%s: %s" % [str(receipt.get("code", "")), str(receipt.get("message", ""))]
		_inspector.append_log("[Rejected] " + msg)
		_fx_bus.show_banner(msg, TcgThemeFactory.GLOW_ATTACK)
	else:
		_inspector.append_log("Action accepted (rev %d)" % int(receipt.get("revision", 0)))
