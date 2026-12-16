class_name ReplayPlayerScene
extends Control

## Visual Replay Player: loads deterministic ReplayFrame timelines from Nakama
## (`tcg_replay_list` + `tcg_replay_frames`) OR directly from local frame bundles
## and renders them inside the exact same CardTableSurface with Play/Pause,
## Speed toggle (1x / 2x), Rewind/Next stepping, HSlider scrubber, and Perspective switch.

var session: TcgSession
var i18n: TcgI18n
var assets: PackAssetLoader
var cosmetics: CosmeticsManager

var _replay_list: ItemList
var _viewer_opt: OptionButton
var _play_btn: Button
var _speed_btn: Button
var _step_back_btn: Button
var _step_fwd_btn: Button
var _scrubber: HSlider
var _status_label: Label
var _action_label: Label
var _surface: CardTableSurface
var _inspector: InspectorPanel

var _list_req_token := 0
var _frames_req_token := 0
var _replays: Array = []
var _active_replay_id: String = ""
var _frames: Array = []
var _current_index: int = 0
var _playing: bool = false
var _playback_speed: float = 1.0
var _accum: float = 0.0

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _build_ui() -> void:
	var root := HBoxContainer.new()
	root.set_anchors_preset(Control.PRESET_FULL_RECT)
	root.add_theme_constant_override("separation", 8)
	add_child(root)

	# Left sidebar: saved replays list
	var left_panel := PanelContainer.new()
	left_panel.custom_minimum_size = Vector2(260, 0)
	left_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL, TcgThemeFactory.BORDER_SUBTLE, 8, 1, 10),
	)
	var left_v := VBoxContainer.new()
	left_v.add_theme_constant_override("separation", 8)
	var title := Label.new()
	title.text = "MATCH REPLAYS"
	title.add_theme_font_size_override("font_size", 12)
	title.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	left_v.add_child(title)

	var refresh_btn := Button.new()
	refresh_btn.text = "Refresh Server Replays"
	TcgThemeFactory.style_button(refresh_btn, false)
	refresh_btn.pressed.connect(refresh_replays)
	left_v.add_child(refresh_btn)

	_replay_list = ItemList.new()
	_replay_list.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_replay_list.item_selected.connect(_on_replay_selected)
	left_v.add_child(_replay_list)

	var viewer_lbl := Label.new()
	viewer_lbl.text = "Perspective"
	viewer_lbl.add_theme_font_size_override("font_size", 11)
	viewer_lbl.add_theme_color_override("font_color", TcgThemeFactory.TEXT_MUTED)
	left_v.add_child(viewer_lbl)

	_viewer_opt = OptionButton.new()
	_rebuild_viewer_options(4)
	_viewer_opt.item_selected.connect(func(_idx: int) -> void:
		if _active_replay_id != "":
			_fetch_replay_frames(_active_replay_id)
	)
	left_v.add_child(_viewer_opt)

	left_panel.add_child(left_v)
	root.add_child(left_panel)

	# Center: Board replay surface + transport controls
	var center_v := VBoxContainer.new()
	center_v.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	center_v.size_flags_vertical = Control.SIZE_EXPAND_FILL
	center_v.add_theme_constant_override("separation", 6)
	root.add_child(center_v)

	var controls := PanelContainer.new()
	controls.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL_ELEVATED, TcgThemeFactory.BORDER_SUBTLE, 8, 1, 8),
	)
	var ctrl_v := VBoxContainer.new()
	ctrl_v.add_theme_constant_override("separation", 6)
	var row := HBoxContainer.new()
	row.add_theme_constant_override("separation", 6)

	_step_back_btn = Button.new()
	_step_back_btn.text = "◀ Rewind"
	TcgThemeFactory.style_button(_step_back_btn, false)
	_step_back_btn.pressed.connect(step_back)
	row.add_child(_step_back_btn)

	_play_btn = Button.new()
	_play_btn.text = "Play"
	TcgThemeFactory.style_button(_play_btn, true)
	_play_btn.pressed.connect(toggle_play)
	row.add_child(_play_btn)

	_step_fwd_btn = Button.new()
	_step_fwd_btn.text = "Next ▶"
	TcgThemeFactory.style_button(_step_fwd_btn, false)
	_step_fwd_btn.pressed.connect(step_forward)
	row.add_child(_step_fwd_btn)

	_speed_btn = Button.new()
	_speed_btn.text = "1.0x"
	TcgThemeFactory.style_button(_speed_btn, false)
	_speed_btn.pressed.connect(_toggle_speed)
	row.add_child(_speed_btn)

	_status_label = Label.new()
	_status_label.text = "Step 0 / 0"
	_status_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	row.add_child(_status_label)

	var sp := Control.new()
	sp.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(sp)

	_action_label = Label.new()
	_action_label.text = "Select a replay to inspect"
	_action_label.add_theme_color_override("font_color", Color("#93c5fd"))
	row.add_child(_action_label)

	ctrl_v.add_child(row)

	_scrubber = HSlider.new()
	_scrubber.min_value = 0
	_scrubber.max_value = 0
	_scrubber.step = 1
	_scrubber.value_changed.connect(func(v: float) -> void: seek_step(int(v)))
	ctrl_v.add_child(_scrubber)
	controls.add_child(ctrl_v)
	center_v.add_child(controls)

	_surface = CardTableSurface.new()
	_surface.entity_hovered.connect(_on_entity_hovered)
	_surface.entity_clicked.connect(_on_entity_hovered)
	center_v.add_child(_surface)

	# Right: Card Inspector
	_inspector = InspectorPanel.new()
	_inspector.set_read_only(true)
	root.add_child(_inspector)

func bind_services(
	p_session: TcgSession,
	p_i18n: TcgI18n,
	p_assets: PackAssetLoader,
	p_cosmetics: CosmeticsManager
) -> void:
	if session and session.rpc_error.is_connected(_on_rpc_error):
		session.rpc_error.disconnect(_on_rpc_error)
	session = p_session
	if session:
		session.rpc_error.connect(_on_rpc_error)
	i18n = p_i18n
	assets = p_assets
	cosmetics = p_cosmetics
	_inspector.configure(i18n, assets, cosmetics)
	refresh_locale()

func refresh_locale() -> void:
	if i18n == null:
		return
	_step_back_btn.text = i18n.tr_key("replay.step_back")
	_step_fwd_btn.text = i18n.tr_key("replay.step_fwd")
	_play_btn.text = i18n.tr_key("replay.pause") if _playing else i18n.tr_key("replay.play")
	_inspector.refresh_locale()
	if _frames.size() > 0:
		_render_current_frame()

func _on_rpc_error(id: String, msg: String) -> void:
	if id == "tcg_replay_list":
		_list_req_token += 1
		_replays = []
		_replay_list.clear()
		_active_replay_id = ""
	if id in ["tcg_replay_list", "tcg_replay_frames"]:
		_clear_replay_view("Replay error: " + msg)

func _rebuild_viewer_options(count: int) -> void:
	var previous := _viewer_opt.selected
	_viewer_opt.clear()
	_viewer_opt.add_item("Spectator (Hidden Hands)", 0)
	for seat in range(maxi(count, 0)):
		_viewer_opt.add_item("Seat P%d" % (seat + 1), seat + 1)
	_viewer_opt.select(previous if previous >= 0 and previous < _viewer_opt.item_count else 0)

func refresh_replays() -> void:
	if session == null or session.auth_token == "":
		return
	_list_req_token += 1
	var token := _list_req_token
	session.call_rpc("tcg_replay_list", {}, func(val: Variant) -> void:
		if token != _list_req_token:
			return
		if not TcgUtils.as_dict(val).get("replays") is Array:
			_on_rpc_error("tcg_replay_list", "Invalid replay list")
			return
		_replays = val["replays"].filter(func(r): return r is Dictionary)
		_replay_list.clear()
		for r in _replays:
			if r is Dictionary:
				var label := "%s · %s (%d steps)" % [
					TcgUtils.as_string(r.get("packId", "")),
					TcgUtils.as_string(r.get("formatId", "")),
					TcgUtils.as_int(r.get("actionCount", 0)),
				]
				_replay_list.add_item(label)
	)

func _on_replay_selected(idx: int) -> void:
	if idx < 0 or idx >= _replays.size():
		return
	var entry := TcgUtils.as_dict(_replays[idx])
	_active_replay_id = TcgUtils.as_string(entry.get("replayId", ""))
	if _active_replay_id == "":
		return
	var summary_seats := TcgUtils.as_int(entry.get("seatCount"), 0)
	if summary_seats <= 0:
		summary_seats = TcgUtils.as_array(entry.get("participants")).size()
	if summary_seats > 0:
		_rebuild_viewer_options(summary_seats)
	else:
		_viewer_opt.select(0)
	_fetch_replay_frames(_active_replay_id)

func _fetch_replay_frames(replay_id: String) -> void:
	if session == null:
		return
	var viewer_seat := _viewer_opt.selected - 1 # Index zero is the spectator.
	_clear_replay_view("Loading replay frames...")
	var token := _frames_req_token
	session.call_rpc(
		"tcg_replay_frames",
		{"replayId": replay_id, "viewerSeat": viewer_seat},
		func(val: Variant) -> void:
			if token != _frames_req_token:
				return
			if not (val is Dictionary and val.get("frames") is Array):
				_clear_replay_view("Replay error: Invalid frames")
				return
			_rebuild_viewer_options(TcgUtils.as_int(val.get("seatCount"), 4))
			load_frames(val["frames"])
	)

func pause_playback() -> void:
	_playing = false
	_accum = 0.0
	if i18n:
		_play_btn.text = i18n.tr_key("replay.play")

func _clear_replay_view(message: String) -> void:
	_frames_req_token += 1
	pause_playback()
	_frames = []
	_current_index = 0
	_scrubber.max_value = 0
	_status_label.text = "Step 0 / 0"
	_action_label.text = message
	_surface.clear_board()
	_inspector.clear_inspection()

func load_frames(frames: Array) -> void:
	_clear_replay_view("No replay frames available")
	_frames = frames.filter(func(f): return f is Dictionary and f.get("projection") is Dictionary)
	if _frames.is_empty():
		return
	_scrubber.max_value = _frames.size() - 1
	_scrubber.set_value_no_signal(0)
	_render_current_frame()

func step_forward() -> void:
	if _frames.is_empty():
		return
	seek_step(min(_frames.size() - 1, _current_index + 1))

func step_back() -> void:
	if _frames.is_empty():
		return
	seek_step(max(0, _current_index - 1))

func seek_step(idx: int) -> void:
	if _frames.is_empty():
		return
	_current_index = clampi(idx, 0, _frames.size() - 1)
	_scrubber.set_value_no_signal(_current_index)
	_render_current_frame()

func toggle_play() -> void:
	if _frames.is_empty():
		return
	_playing = not _playing
	_accum = 0.0
	if i18n != null:
		_play_btn.text = i18n.tr_key("replay.pause") if _playing else i18n.tr_key("replay.play")

func _toggle_speed() -> void:
	_playback_speed = 2.0 if _playback_speed < 1.5 else 1.0
	_speed_btn.text = "%.1fx" % _playback_speed

func _process(delta: float) -> void:
	if not is_visible_in_tree():
		if _playing:
			pause_playback()
		return
	if not _playing or _frames.is_empty():
		return
	_accum += delta * _playback_speed
	if _accum >= 0.9:
		_accum = 0.0
		if _current_index + 1 < _frames.size():
			step_forward()
		else:
			_playing = false
			if i18n != null:
				_play_btn.text = i18n.tr_key("replay.play")

func _render_current_frame() -> void:
	if _frames.is_empty() or i18n == null or assets == null or cosmetics == null:
		return
	var frame: Dictionary = _frames[_current_index]
	var proj := TcgUtils.as_dict(frame.get("projection"))
	_status_label.text = "Step %d / %d" % [_current_index, max(0, _frames.size() - 1)]
	var act: Variant = frame.get("action")
	if act is Dictionary:
		var intent: Variant = act.get("intent")
		var kind := "CONCEDE" if TcgUtils.as_bool(act.get("concede", false)) else (TcgUtils.as_string(intent.get("kind", "action")) if intent is Dictionary else "action")
		_action_label.text = "P%d -> %s" % [TcgUtils.as_int(act.get("seatIndex", 0)) + 1, kind]
	else:
		_action_label.text = "Initial Match State"

	_surface.render_projection(proj, i18n, assets, cosmetics, [], {})
	_inspector.update_match_state(proj, false, 0)

func _on_entity_hovered(entity: Dictionary, meta: Dictionary) -> void:
	if _frames.is_empty():
		return
	var proj := TcgUtils.as_dict(_frames[_current_index].get("projection"))
	_inspector.inspect_card(TcgUtils.as_string(proj.get("packId", "")), entity, meta)
