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
var _main_split: BoxContainer
var _inspector: InspectorPanel
var _inspector_toggle_btn: Button
var _inspector_collapsed: bool = false
var _pre_drawer_focus: Control = null
var _spectator_fade_tween: Tween = null
var _prompt_overlay: PromptOverlay
var _arrow: TargetingArrow
var _fx_bus: AnimationAudioBus
var _series_banner: PanelContainer
var _series_label: Label
var _wait_banner: PanelContainer
var _wait_label: Label
var _socket_banner_state: String = ""
var _pending_hotseat_seat: int = -1
var _last_projection: Dictionary = {}
var _pre_prompt_card_ref_key: String = ""
var _rematch_in_flight: bool = false
var _rematch_seq: int = 0
var _last_intent_rev: int = -1
var _last_intent_key: String = ""
var _last_intent_sent_msec: int = 0

const INTENT_DEBOUNCE_MSEC := 350

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _notification(what: int) -> void:
	if what == NOTIFICATION_RESIZED:
		_sync_responsive_layout()
	elif what == NOTIFICATION_ENTER_TREE:
		if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	elif what == NOTIFICATION_EXIT_TREE or (what == NOTIFICATION_VISIBILITY_CHANGED and not is_visible_in_tree()):
		if _arrow != null:
			_arrow.clear_arrow()
		if _spectator_fade_tween != null and _spectator_fade_tween.is_valid():
			_spectator_fade_tween.kill()
		_spectator_fade_tween = null
		if _surface != null:
			_surface.modulate.a = 1.0
		if what == NOTIFICATION_EXIT_TREE and cosmetics != null and cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)

func _sync_responsive_layout() -> void:
	if _main_split == null or _inspector == null:
		return
	var compact := size.x > 0.0 and size.x <= 800.0
	_main_split.vertical = compact
	if compact:
		_inspector.custom_minimum_size = Vector2(0, 240)
		_inspector.size_flags_horizontal = Control.SIZE_EXPAND_FILL
		_inspector.size_flags_vertical = Control.SIZE_FILL
	else:
		_inspector.custom_minimum_size = Vector2(roundi(330.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
		_inspector.size_flags_horizontal = Control.SIZE_FILL
		_inspector.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_inspector.visible = not _inspector_collapsed
	if _inspector_toggle_btn != null:
		_inspector_toggle_btn.visible = _inspector_collapsed or (size.x > 0.0 and size.x <= 1024.0)

func _input(event: InputEvent) -> void:
	if _arrow != null and _arrow.active:
		if event is InputEventMouseMotion:
			_arrow.update_target((event as InputEventMouseMotion).global_position)
		elif event.is_action_pressed("ui_cancel") and not event.is_echo():
			var art_dlg: AcceptDialog = _inspector._art_dialog if _inspector != null else null
			if not TcgUtils.should_bypass_scene_shortcuts(get_viewport(), [art_dlg], true):
				_surface._cancel_selection()
				_arrow.clear_arrow()
				if get_viewport() != null:
					get_viewport().set_input_as_handled()
		return
	if not is_visible_in_tree():
		return
	if event is InputEventKey:
		var key := event as InputEventKey
		if not key.pressed or key.echo or key.ctrl_pressed or key.meta_pressed or key.alt_pressed:
			return
		if _prompt_overlay != null and _prompt_overlay.visible:
			return
		var art_dlg: AcceptDialog = _inspector._art_dialog if _inspector != null else null
		if TcgUtils.should_bypass_scene_shortcuts(get_viewport(), [art_dlg]):
			return
		if key.keycode == KEY_F1:
			toggle_inspector_drawer()
			if get_viewport() != null:
				get_viewport().set_input_as_handled()
		elif key.keycode == KEY_BRACKETLEFT:
			if cycle_spectator_seat(-1) and get_viewport() != null:
				get_viewport().set_input_as_handled()
		elif key.keycode == KEY_BRACKETRIGHT:
			if cycle_spectator_seat(1) and get_viewport() != null:
				get_viewport().set_input_as_handled()

func _build_ui() -> void:
	_main_split = BoxContainer.new()
	_main_split.vertical = false
	_main_split.set_anchors_preset(Control.PRESET_FULL_RECT)
	_main_split.add_theme_constant_override("separation", 8)
	add_child(_main_split)

	var left_col := VBoxContainer.new()
	left_col.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	left_col.size_flags_vertical = Control.SIZE_EXPAND_FILL
	left_col.add_theme_constant_override("separation", 6)
	_main_split.add_child(left_col)

	var tools_row := HBoxContainer.new()
	tools_row.alignment = BoxContainer.ALIGNMENT_END
	_inspector_toggle_btn = Button.new()
	_inspector_toggle_btn.text = "Toggle Inspector Panel"
	_inspector_toggle_btn.tooltip_text = "Toggle Inspector Panel (F1)"
	_inspector_toggle_btn.visible = false
	TcgThemeFactory.style_button(_inspector_toggle_btn, false)
	_inspector_toggle_btn.pressed.connect(toggle_inspector_drawer)
	tools_row.add_child(_inspector_toggle_btn)
	left_col.add_child(tools_row)

	# Optional Multi-Table Team Series banner (2on2 / 3on3 live score & spectate jump)
	_series_banner = PanelContainer.new()
	_series_banner.visible = false
	_series_banner.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#1e293b"), TcgThemeFactory.GLOW_LINK, 6, 1, 6),
	)
	_series_label = Label.new()
	_series_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_series_label.add_theme_color_override("font_color", Color("#fde68a"))
	_series_banner.add_child(_series_label)
	left_col.add_child(_series_banner)

	_wait_banner = PanelContainer.new()
	_wait_banner.visible = false
	_wait_banner.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color("#111b2e"), TcgThemeFactory.BORDER_SUBTLE, 6, 1, 6),
	)
	_wait_label = Label.new()
	_wait_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_wait_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_wait_label.add_theme_color_override("font_color", Color("#93c5fd"))
	_wait_banner.add_child(_wait_label)
	left_col.add_child(_wait_banner)

	_surface = CardTableSurface.new()
	_surface.entity_hovered.connect(_on_entity_hovered)
	_surface.entity_clicked.connect(_on_entity_clicked)
	_surface.action_triggered.connect(_submit_intent)
	_surface.team_target_clicked.connect(func(tid: String) -> void: _surface.trigger_attack_against_team(tid))
	left_col.add_child(_surface)

	_prompt_overlay = PromptOverlay.new()
	_prompt_overlay.option_chosen.connect(_on_prompt_option)
	_prompt_overlay.entities_submitted.connect(_on_prompt_entities)
	_prompt_overlay.selection_changed.connect(_rerender)
	_prompt_overlay.prompt_cancelled.connect(func(pid: String) -> void:
		_submit_intent({"kind": "prompt_response", "promptId": pid, "cancelled": true})
	)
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
	_inspector.spectator_seat_selected.connect(_on_spectator_seat_selected)
	_main_split.add_child(_inspector)

	_arrow = TargetingArrow.new()
	add_child(_arrow)
	_surface.targeting_started.connect(_arrow.begin_arrow)
	_surface.targeting_moved.connect(_arrow.update_target)
	_surface.targeting_ended.connect(_arrow.clear_arrow)

	_fx_bus = AnimationAudioBus.new()
	add_child(_fx_bus)

func bind_services(
	p_session: TcgSession,
	p_i18n: TcgI18n,
	p_assets: PackAssetLoader,
	p_cosmetics: CosmeticsManager
) -> void:
	if session != null:
		if session.match_changed.is_connected(_on_session_match_changed):
			session.match_changed.disconnect(_on_session_match_changed)
		if session.hotseat_switch_pending.is_connected(_on_hotseat_switch_pending):
			session.hotseat_switch_pending.disconnect(_on_hotseat_switch_pending)
		if session.hotseat_seat_confirmed.is_connected(_on_hotseat_seat_confirmed):
			session.hotseat_seat_confirmed.disconnect(_on_hotseat_seat_confirmed)
		if session.ws_error.is_connected(_on_session_ws_error):
			session.ws_error.disconnect(_on_session_ws_error)
		if session.rpc_error.is_connected(_on_session_rpc_error):
			session.rpc_error.disconnect(_on_session_rpc_error)
		if session.projection_received.is_connected(apply_projection):
			session.projection_received.disconnect(apply_projection)
		if session.clocks_received.is_connected(_on_clocks_received):
			session.clocks_received.disconnect(_on_clocks_received)
		if session.receipt_received.is_connected(_on_receipt):
			session.receipt_received.disconnect(_on_receipt)
		if session.replay_saved.is_connected(_on_replay_saved):
			session.replay_saved.disconnect(_on_replay_saved)
		if session.session_refreshed.is_connected(_on_session_refreshed):
			session.session_refreshed.disconnect(_on_session_refreshed)
		if session.socket_connected.is_connected(_on_socket_connected):
			session.socket_connected.disconnect(_on_socket_connected)
		if session.socket_disconnected.is_connected(_on_socket_disconnected):
			session.socket_disconnected.disconnect(_on_socket_disconnected)
	session = p_session
	i18n = p_i18n
	if assets and assets.textures_cleared.is_connected(refresh_locale):
		assets.textures_cleared.disconnect(refresh_locale)
	assets = p_assets
	if assets:
		assets.textures_cleared.connect(refresh_locale)
	if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
		cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
	cosmetics = p_cosmetics
	if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
		cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	_fx_bus.cosmetics = cosmetics
	_inspector.configure(i18n, assets, cosmetics)
	_prompt_overlay.bind_cosmetics(cosmetics)

	if session != null:
		session.match_changed.connect(_on_session_match_changed)
		session.hotseat_switch_pending.connect(_on_hotseat_switch_pending)
		session.hotseat_seat_confirmed.connect(_on_hotseat_seat_confirmed)
		session.ws_error.connect(_on_session_ws_error)
		session.rpc_error.connect(_on_session_rpc_error)
		session.projection_received.connect(apply_projection)
		session.clocks_received.connect(_on_clocks_received)
		session.receipt_received.connect(_on_receipt)
		session.replay_saved.connect(_on_replay_saved)
		session.session_refreshed.connect(_on_session_refreshed)
		session.socket_connected.connect(_on_socket_connected)
		session.socket_disconnected.connect(_on_socket_disconnected)
		if session.active_match_id != "":
			if not session.last_projection.is_empty():
				apply_projection(session.last_projection)
			if not session.last_clocks.is_empty():
				_on_clocks_received(session.last_clocks)

func _tr(key: String, fallback: String) -> String:
	return i18n.tr_key(key) if i18n != null else fallback

func _on_session_refreshed(_uid: String, _uname: String) -> void:
	_inspector.append_log(_tr("table.log_token_refreshed", "Session token refreshed"))

func _on_socket_connected() -> void:
	_socket_banner_state = ""
	_rematch_in_flight = false
	_rematch_seq = 0
	_last_intent_rev = -1
	_last_intent_key = ""
	_last_intent_sent_msec = 0
	_inspector.append_log(_tr("table.log_socket_connected", "Socket connected"))
	_update_waiting_banner()
	if not _last_projection.is_empty():
		_rerender()

func _on_cosmetics_changed() -> void:
	if cosmetics != null:
		TcgThemeFactory.apply_cosmetics(cosmetics)
	if _inspector_toggle_btn != null:
		TcgThemeFactory.style_button(_inspector_toggle_btn, _inspector_collapsed)
	_sync_responsive_layout()
	_inspector.refresh_locale()
	_prompt_overlay.refresh_locale()
	_rerender()

func _on_socket_disconnected() -> void:
	var reconnecting := session != null and session._can_reconnect()
	_socket_banner_state = "reconnecting" if reconnecting else "exhausted"
	if not reconnecting:
		_rematch_in_flight = false
		_rematch_seq = 0
	if _arrow != null:
		_arrow.clear_arrow()
	_last_intent_rev = -1
	_last_intent_key = ""
	_last_intent_sent_msec = 0
	var msg := _tr("table.log_socket_reconnecting", "Socket disconnected — reconnecting...") if reconnecting else _tr("table.log_socket_disconnected", "Socket disconnected")
	_inspector.append_log(msg)
	_fx_bus.show_banner(msg, Color("#fbbf24") if reconnecting else TcgThemeFactory.GLOW_ATTACK)
	_update_waiting_banner()

func _on_session_match_changed(_id: String, _spectate: bool, _hotseat: bool) -> void:
	reset_for_match()

func _on_hotseat_seat_confirmed(_seat: int) -> void:
	_pending_hotseat_seat = -1
	_set_locked(false)
	_update_waiting_banner()

func _on_session_ws_error(code: int, message: String) -> void:
	if _pending_hotseat_seat >= 0:
		_pending_hotseat_seat = -1
		_set_locked(false)
	if code == ERR_CANT_CONNECT and message == "Reconnect attempts exhausted":
		_socket_banner_state = "exhausted"
	_update_waiting_banner()
	var msg := _tr("table.log_ws_error", "[WS Error] %d: %s") % [code, message]
	_inspector.append_log(msg)
	_fx_bus.show_banner(msg, TcgThemeFactory.GLOW_ATTACK)

func _on_session_rpc_error(method: String, err: String) -> void:
	var req_id := session.last_error_req_id if session != null else 0
	if method == "tcg_room_rematch" and _rematch_in_flight and (_rematch_seq <= 0 or req_id <= 0 or req_id == _rematch_seq):
		_rematch_in_flight = false
		_rematch_seq = 0
		if err != "":
			var banner := _tr("table.banner_rpc_error", "⚠ Server error: %s") % err
			_inspector.append_log(_tr("table.log_ws_error", "[WS Error] %d: %s") % [0, err])
			_fx_bus.show_banner(banner, TcgThemeFactory.GLOW_ATTACK)
	elif err != "":
		var banner := _tr("table.banner_rpc_error", "⚠ Server error: %s") % err
		_inspector.append_log(_tr("table.log_ws_error", "[WS Error] %d: %s") % [0, err])
		_fx_bus.show_banner(banner, TcgThemeFactory.GLOW_ATTACK)

func _on_clocks_received(c: Dictionary) -> void:
	_inspector.update_clocks(c)

func _on_replay_saved(info: Dictionary) -> void:
	_inspector.append_log(_tr("table.log_replay_saved", "Replay saved: %s") % TcgUtils.as_string(info.get("replayId", "")))
	_fx_bus.show_banner(_tr("table.banner_replay_saved", "MATCH FINISHED — REPLAY SAVED"), TcgThemeFactory.GLOW_LINK)

func set_series_banner(text: String) -> void:
	_series_label.text = text
	_series_banner.visible = text != ""

func _set_locked(locked: bool) -> void:
	if locked and _arrow != null:
		_arrow.clear_arrow()
	_inspector.set_interaction_locked(locked)
	_surface.set_interaction_locked(locked)

func reset_for_match() -> void:
	_pending_hotseat_seat = -1
	_socket_banner_state = ""
	_inspector_collapsed = false
	_pre_drawer_focus = null
	_sync_responsive_layout()
	_last_projection = {}
	_pre_prompt_card_ref_key = ""
	_rematch_in_flight = false
	_rematch_seq = 0
	_last_intent_rev = -1
	_last_intent_key = ""
	_last_intent_sent_msec = 0
	if _arrow != null:
		_arrow.clear_arrow()
	_surface.clear_board()
	_inspector.reset_match()
	_prompt_overlay.show_prompt({}, i18n)
	_set_locked(false)
	set_series_banner("")
	_wait_banner.visible = false
	var vp := get_viewport()
	var owner := vp.gui_get_focus_owner() if vp != null else null
	if owner != null and is_ancestor_of(owner):
		var fallback := _inspector.get_primary_focus_control()
		if fallback != null and fallback.is_visible_in_tree():
			fallback.grab_focus()
		else:
			owner.release_focus()

func _on_hotseat_switch_pending(target_seat: int) -> void:
	_pending_hotseat_seat = target_seat
	_set_locked(true)
	_last_projection = {}
	_pre_prompt_card_ref_key = ""
	if _arrow != null:
		_arrow.clear_arrow()
	_inspector.clear_inspection()
	_surface.clear_board()
	_prompt_overlay.show_prompt({}, i18n)
	_update_waiting_banner()

func apply_projection(projection: Dictionary) -> void:
	if session != null and session.is_hotseat_mode and session.pending_hotseat_seat >= 0:
		_on_hotseat_switch_pending(session.pending_hotseat_seat)
		return
	_pending_hotseat_seat = -1
	_last_intent_rev = -1
	_last_intent_key = ""
	_last_intent_sent_msec = 0
	if projection.is_empty():
		reset_for_match()
		return
	_set_locked(false)
	var had_prev := not _last_projection.is_empty()
	var prev_turn := TcgUtils.as_int(_last_projection.get("turnNumber", 0))
	_last_projection = projection
	var next_turn := TcgUtils.as_int(projection.get("turnNumber", 0))
	if had_prev and prev_turn >= 0 and next_turn > prev_turn:
		_fx_bus.show_banner(_tr("table.banner_turn", "TURN %d") % next_turn, TcgThemeFactory.BORDER_ACCENT)
		_fx_bus.play_turn_chime()

	var legal := TcgUtils.as_dict(projection.get("legalActions"))
	var prompt := TcgUtils.as_dict(legal.get("prompt"))
	if TcgUtils.as_dict(projection.get("viewer")).get("kind") == "spectator":
		prompt = {}
	if not prompt.is_empty() and _arrow != null:
		_arrow.clear_arrow()
	var was_prompt_visible := _prompt_overlay.visible
	if not was_prompt_visible and not prompt.is_empty():
		_fx_bus.play_prompt_cue()
	if not was_prompt_visible and not prompt.is_empty():
		var vp := get_viewport()
		var owner := vp.gui_get_focus_owner() if vp != null else null
		if owner is CardView and _surface.is_ancestor_of(owner):
			_pre_prompt_card_ref_key = TcgUtils.ref_key((owner as CardView).entity.get("ref"))
		else:
			_pre_prompt_card_ref_key = ""
	_prompt_overlay.show_prompt(prompt, i18n, [], _last_projection, assets, cosmetics.smart_auto_pay if cosmetics != null else true)
	_rerender()
	if was_prompt_visible and not _prompt_overlay.visible:
		var restore_key := _pre_prompt_card_ref_key
		_pre_prompt_card_ref_key = ""
		var restored := false
		if restore_key != "":
			restored = _surface.restore_card_focus(restore_key)
		if not restored:
			var vp_after := get_viewport()
			var owner_after := vp_after.gui_get_focus_owner() if vp_after != null else null
			var focus_valid := owner_after != null and is_instance_valid(owner_after) and owner_after.is_visible_in_tree() and is_ancestor_of(owner_after)
			if not focus_valid:
				var fallback := _surface.get_primary_focus_control()
				if fallback == null:
					fallback = _inspector.get_primary_focus_control()
				if fallback != null and fallback.is_visible_in_tree():
					fallback.grab_focus()

func toggle_inspector_drawer() -> void:
	if _inspector == null:
		return
	var vp := get_viewport()
	var owner := vp.gui_get_focus_owner() if vp != null else null
	_inspector_collapsed = not _inspector_collapsed
	_sync_responsive_layout()
	if _inspector_toggle_btn != null:
		TcgThemeFactory.style_button(_inspector_toggle_btn, _inspector_collapsed)
	if _inspector_collapsed:
		if owner != null and is_instance_valid(owner) and _inspector.is_ancestor_of(owner):
			_pre_drawer_focus = owner
			var surf_ctrl := _surface.get_primary_focus_control() if _surface != null else null
			if surf_ctrl != null and surf_ctrl.is_visible_in_tree():
				surf_ctrl.grab_focus()
			elif _inspector_toggle_btn != null and _inspector_toggle_btn.is_visible_in_tree():
				_inspector_toggle_btn.grab_focus()
	else:
		var restore: Control = _pre_drawer_focus
		_pre_drawer_focus = null
		if restore != null and is_instance_valid(restore) and restore.is_visible_in_tree() and restore.focus_mode != Control.FOCUS_NONE:
			restore.grab_focus()
		else:
			var insp_ctrl := _inspector.get_primary_focus_control()
			if insp_ctrl != null and insp_ctrl.is_visible_in_tree():
				insp_ctrl.grab_focus()

func cycle_spectator_seat(delta: int) -> bool:
	if _last_projection.is_empty():
		return false
	if TcgUtils.as_dict(_last_projection.get("viewer")).get("kind") == "seat":
		return false
	var seats := TcgUtils.as_array(_last_projection.get("seats"))
	if seats.size() <= 1:
		return false
	var indices: Array[int] = []
	for s in seats:
		if s is Dictionary:
			indices.append(TcgUtils.as_int((s as Dictionary).get("seatIndex", 0)))
	if indices.size() <= 1:
		return false
	indices.sort()
	var cur := _surface.spectator_focus_seat if _surface != null and _surface.spectator_focus_seat >= 0 else indices[0]
	var cur_pos := indices.find(cur)
	if cur_pos < 0:
		cur_pos = 0
	var next_pos := posmod(cur_pos + delta, indices.size())
	_on_spectator_seat_selected(indices[next_pos])
	return true

func _on_spectator_seat_selected(seat_index: int) -> void:
	if _last_projection.is_empty():
		return
	if TcgUtils.as_dict(_last_projection.get("viewer")).get("kind") == "seat":
		return
	_surface.set_spectator_focus_seat(seat_index)
	var is_hotseat := session.is_hotseat_mode if session != null else false
	var hotseat_seat := session.hotseat_view_seat if session != null else 0
	var can_rematch := session != null and session.active_room_code != ""
	_inspector.update_match_state(_last_projection, is_hotseat, hotseat_seat, can_rematch, _surface.spectator_focus_seat)
	_sync_cross_panel_focus()
	if _spectator_fade_tween != null and _spectator_fade_tween.is_valid():
		_spectator_fade_tween.kill()
	_spectator_fade_tween = null
	if is_inside_tree() and (cosmetics == null or not cosmetics.reduced_motion):
		_surface.modulate.a = 0.72
		_spectator_fade_tween = create_tween()
		_spectator_fade_tween.tween_property(_surface, "modulate:a", 1.0, 0.12)
	else:
		_surface.modulate.a = 1.0
	var msg := _tr("table.viewing_seat_fmt", "Viewing Seat P%d") % (_surface.spectator_focus_seat + 1)
	_inspector.append_log(msg)
	_fx_bus.show_banner(msg, TcgThemeFactory.GLOW_SHIELD)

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
	var can_rematch := session != null and session.active_room_code != ""
	_inspector.update_match_state(_last_projection, is_hotseat, hotseat_seat, can_rematch, _surface.spectator_focus_seat)
	_sync_cross_panel_focus()
	_update_waiting_banner()

func _sync_cross_panel_focus() -> void:
	var surf_ctrl := _surface.get_primary_focus_control()
	var insp_ctrl := _inspector.get_primary_focus_control()
	_surface.set_inspector_focus_target(insp_ctrl)
	_inspector.set_surface_focus_target(surf_ctrl)

func _update_waiting_banner() -> void:
	if _socket_banner_state == "reconnecting" and session != null and session._can_reconnect():
		_wait_banner.visible = true
		var attempt := mini(session.max_reconnect_attempts, session._reconnect_attempts + 1)
		_wait_label.text = _tr("lobby.reconnecting_attempt_fmt", "↻ Reconnecting (%d/%d)...") % [attempt, session.max_reconnect_attempts]
		return
	if _socket_banner_state == "exhausted":
		_wait_banner.visible = true
		_wait_label.text = _tr("lobby.disconnected_exhausted", "⚠ Disconnected (reconnect exhausted)")
		return
	if _pending_hotseat_seat >= 0:
		_wait_banner.visible = true
		var seat_num := _pending_hotseat_seat + 1
		if i18n != null:
			_wait_label.text = i18n.tr_key("table.pass_device") % seat_num
		else:
			_wait_label.text = "Pass device to P%d — loading seat view…" % seat_num
		return
	if _last_projection.is_empty():
		_wait_banner.visible = false
		return
	var is_seat := TcgUtils.as_string(TcgUtils.as_dict(_last_projection.get("viewer")).get("kind")) == "seat"
	var is_game_over := _last_projection.get("gameOver") is Dictionary
	var legal := TcgUtils.as_dict(_last_projection.get("legalActions"))
	var has_prompt := not TcgUtils.as_dict(legal.get("prompt")).is_empty()
	var has_actions := not TcgUtils.as_array(legal.get("actions")).is_empty()
	var waiting := is_seat and not is_game_over and not has_prompt and not has_actions
	_wait_banner.visible = waiting
	if waiting:
		_wait_label.text = _tr("table.waiting_opponent", "Waiting for opponent / bot…")

func refresh_locale() -> void:
	if _inspector_toggle_btn != null:
		var lbl := _tr("table.inspector_toggle", "Toggle Inspector Panel")
		_inspector_toggle_btn.text = lbl
		_inspector_toggle_btn.tooltip_text = "%s (F1)" % lbl
		TcgThemeFactory.style_button(_inspector_toggle_btn, _inspector_collapsed)
	_inspector.refresh_locale()
	_prompt_overlay.refresh_locale()
	_update_waiting_banner()
	_rerender()

func _on_entity_hovered(entity: Dictionary, meta: Dictionary) -> void:
	_inspector.inspect_card(TcgUtils.as_string(_last_projection.get("packId", "")), entity, meta)

func _on_entity_clicked(entity: Dictionary, meta: Dictionary) -> void:
	_inspector.inspect_card(TcgUtils.as_string(_last_projection.get("packId", "")), entity, meta)
	_prompt_overlay.toggle_board_candidate(TcgUtils.as_dict(entity.get("ref")))

func _submit_intent(intent: Dictionary) -> void:
	if TcgUtils.as_dict(_last_projection.get("viewer")).get("kind") == "spectator":
		return
	if session == null or session.is_spectating or _last_projection.is_empty():
		return
	var rev := TcgUtils.as_int(_last_projection.get("revision", 0))
	var key := JSON.stringify(intent)
	var now := Time.get_ticks_msec()
	if rev == _last_intent_rev and key == _last_intent_key and now - _last_intent_sent_msec < INTENT_DEBOUNCE_MSEC:
		return
	_last_intent_rev = rev
	_last_intent_key = key
	_last_intent_sent_msec = now
	if TcgUtils.as_string(intent.get("kind")) == "attack":
		_fx_bus.play_attack_cue()
	else:
		_fx_bus.play_tone(480.0, 0.05)
	session.send_intent(rev, intent, false)

func _on_prompt_option(prompt_id: String, option_id: String, payload: Dictionary = {}) -> void:
	var intent := {"kind": "prompt_response", "promptId": prompt_id, "optionId": option_id}
	intent.merge(payload, false)
	_submit_intent(intent)

func _on_prompt_entities(prompt_id: String, selected_refs: Array, prompt_kind: String = "select_entities") -> void:
	var intent := {"kind": "prompt_response", "promptId": prompt_id}
	intent["paymentRefs" if prompt_kind == "pay_cost" else "selectedRefs"] = selected_refs
	_submit_intent(intent)

func _on_end_phase() -> void:
	var legal: Variant = _last_projection.get("legalActions")
	if legal is Dictionary:
		for act in TcgUtils.as_array(legal.get("actions", [])):
			if act is Dictionary:
				var k := TcgUtils.as_string(act.get("intentKind", ""))
				if k == "end_main" or k == "end_turn":
					_submit_intent(TcgUtils.build_action_intent(act, cosmetics.smart_auto_pay if cosmetics != null else true))
					return

func _on_concede() -> void:
	if session == null or session.is_spectating or _last_projection.is_empty():
		return
	if _socket_banner_state in ["reconnecting", "exhausted"]:
		var off := _tr("table.banner_offline", "⚠ Offline — reconnect to continue")
		_inspector.append_log(off)
		_fx_bus.show_banner(off, TcgThemeFactory.GLOW_ATTACK)
		return
	var legal := TcgUtils.as_dict(_last_projection.get("legalActions"))
	if TcgUtils.as_dict(_last_projection.get("viewer")).get("kind") != "seat":
		return
	if _last_projection.get("gameOver") is Dictionary or not _last_projection.get("legalActions") is Dictionary:
		return
	if TcgUtils.as_bool(legal.get("canConcede"), true):
		session.send_intent(TcgUtils.as_int(_last_projection.get("revision")), {}, true)

func _on_rematch() -> void:
	if session == null or session.active_room_code == "" or _rematch_in_flight:
		return
	if _socket_banner_state in ["reconnecting", "exhausted"]:
		var off := _tr("table.banner_offline", "⚠ Offline — reconnect to continue")
		_inspector.append_log(off)
		_fx_bus.show_banner(off, TcgThemeFactory.GLOW_ATTACK)
		return
	_rematch_in_flight = true
	var my_session := session
	_rematch_seq = my_session.call_rpc_seq("tcg_room_rematch", {"roomCode": my_session.active_room_code}, func(val: Variant) -> void:
		if session != my_session:
			return
		_rematch_in_flight = false
		_rematch_seq = 0
		var mid := TcgUtils.as_nonempty_string(TcgUtils.as_dict(val).get("matchId"))
		if mid != "":
			my_session.join_match(mid, false, my_session.is_hotseat_mode)
	)

func _on_receipt(receipt: Dictionary) -> void:
	var result := TcgUtils.as_string(receipt.get("result"))
	if result == "rejected":
		_last_intent_rev = -1
		_last_intent_key = ""
		_last_intent_sent_msec = 0
		var msg := "%s: %s" % [TcgUtils.as_string(receipt.get("code", "")), TcgUtils.as_string(receipt.get("message", ""))]
		_inspector.append_log(_tr("table.log_rejected", "[Rejected] %s") % msg)
		_fx_bus.show_banner(_tr("table.banner_rejected", "⚠ Rejected: %s") % msg, TcgThemeFactory.GLOW_ATTACK)
		if receipt.get("code") == "STALE_REVISION" and session != null:
			session.request_sync()
	elif result == "accepted":
		_inspector.append_log(_tr("table.log_accepted", "Action accepted (rev %d)") % TcgUtils.as_int(receipt.get("revision", 0)))
	else:
		_inspector.append_log(_tr("table.log_unknown_receipt", "[Warning] Unknown receipt result: %s") % result)
