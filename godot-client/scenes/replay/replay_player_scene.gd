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
var _replay_search_edit: LineEdit
var _pack_filter_opt: OptionButton
var _outcome_filter_opt: OptionButton
var _delete_replay_btn: Button
var _delete_dialog: ConfirmationDialog
var _viewer_opt: OptionButton
var _play_btn: Button
var _speed_btn: Button
var _step_back_btn: Button
var _step_fwd_btn: Button
var _scrubber: HSlider
var _status_label: Label
var _action_icon_lbl: Label
var _action_label: Label
var _surface: CardTableSurface
var _inspector: InspectorPanel
var _title_lbl: Label
var _left_panel: PanelContainer
var _controls_panel: PanelContainer
var _refresh_btn: Button
var _retry_chunk_btn: Button
var _viewer_lbl: Label
var _action_state := "select_prompt"
var _action_arg: Variant = null
var _viewer_seat_count := 4

const REPLAY_CHUNK_SIZE := 50
const MAX_REPLAY_BATCH_DELETE := 25
const MAX_BOOKMARKS_PER_REPLAY := 64

var bookmarks_path: String = "user://replay_bookmarks.cfg"
var _bookmark_steps: Array[int] = []
var _bookmark_btn: Button
var _prev_bm_btn: Button
var _next_bm_btn: Button
var _export_json_btn: Button
var _import_json_btn: Button
var _json_dialog: AcceptDialog
var _json_edit: TextEdit
var _json_copy_btn: Button
var _json_paste_btn: Button
var _json_preview_lbl: Label
var _json_mode: String = ""
var _json_opener: Control = null
var _last_copied_json: String = ""

var _list_req_token := 0
var _load_seq := 0
var _expected_list_req_id := 0
var _expected_frames_req_id := 0
var _expected_delete_req_id := 0
var _next_chunk_start := -1
var _refresh_in_flight := false
var _delete_in_flight := false
var _chunk_topology: Dictionary = {}
var _replays: Array = []
var _filtered_replays: Array = []
var _last_rebuilt_replays: Array = []
var _known_pack_ids: Dictionary = {}
var _pending_delete_id: String = ""
var _pending_delete_ids: Array[String] = []
var _active_replay_id: String = ""
var _frames: Array = []
var _current_index: int = 0
var _total_frames: int = 0
var _loading_chunks: bool = false
var use_delta_encode: bool = false
var _playing: bool = false
var _playback_speed: float = 1.0
var _accum: float = 0.0
var _pending_scrub_render: bool = false
var _render_count: int = 0

func _init() -> void:
	size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_flags_vertical = Control.SIZE_EXPAND_FILL
	_build_ui()

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if session != null and not session.rpc_error.is_connected(_on_rpc_error):
			session.rpc_error.connect(_on_rpc_error)
		if session != null and not session.socket_disconnected.is_connected(_on_socket_disconnected):
			session.socket_disconnected.connect(_on_socket_disconnected)
		if assets != null and not assets.textures_cleared.is_connected(refresh_locale):
			assets.textures_cleared.connect(refresh_locale)
		if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
			cosmetics.cosmetics_changed.connect(_apply_theme_from_cosmetics)
	elif what == NOTIFICATION_EXIT_TREE:
		_load_seq += 1
		_pending_scrub_render = false
		pause_playback()
		if session != null and session.rpc_error.is_connected(_on_rpc_error):
			session.rpc_error.disconnect(_on_rpc_error)
		if session != null and session.socket_disconnected.is_connected(_on_socket_disconnected):
			session.socket_disconnected.disconnect(_on_socket_disconnected)
		if assets != null and assets.textures_cleared.is_connected(refresh_locale):
			assets.textures_cleared.disconnect(refresh_locale)
		if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
			cosmetics.cosmetics_changed.disconnect(_apply_theme_from_cosmetics)

func _build_ui() -> void:
	var root := HBoxContainer.new()
	root.set_anchors_preset(Control.PRESET_FULL_RECT)
	root.add_theme_constant_override("separation", 8)
	add_child(root)

	# Left sidebar: saved replays list
	var left_panel := PanelContainer.new()
	left_panel.custom_minimum_size = Vector2(roundi(240.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	left_panel.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(TcgThemeFactory.panel_bg(), TcgThemeFactory.border_subtle(), 8, 1, 10),
	)
	_left_panel = left_panel
	var left_v := VBoxContainer.new()
	left_v.add_theme_constant_override("separation", 8)
	var title := Label.new()
	title.text = "MATCH REPLAYS"
	title.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	title.add_theme_color_override("font_color", TcgThemeFactory.BORDER_ACCENT)
	_title_lbl = title
	left_v.add_child(title)

	var refresh_btn := Button.new()
	refresh_btn.text = "Refresh Server Replays"
	refresh_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	refresh_btn.clip_text = true
	refresh_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(refresh_btn, false)
	refresh_btn.pressed.connect(refresh_replays)
	_refresh_btn = refresh_btn
	left_v.add_child(refresh_btn)

	_retry_chunk_btn = Button.new()
	_retry_chunk_btn.text = "Retry Missing Frames"
	_retry_chunk_btn.visible = false
	_retry_chunk_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_retry_chunk_btn.clip_text = true
	_retry_chunk_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_retry_chunk_btn, true)
	_retry_chunk_btn.pressed.connect(_retry_failed_chunks)
	left_v.add_child(_retry_chunk_btn)

	_replay_search_edit = LineEdit.new()
	_replay_search_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_replay_search_edit.placeholder_text = "Filter replays by pack, format, winner, or ID..."
	TcgThemeFactory.style_input(_replay_search_edit)
	_replay_search_edit.text_changed.connect(func(_t: String) -> void: _rebuild_replay_list())
	left_v.add_child(_replay_search_edit)

	_pack_filter_opt = OptionButton.new()
	_pack_filter_opt.clip_text = true
	_pack_filter_opt.fit_to_longest_item = false
	_pack_filter_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_pack_filter_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_pack_filter_opt)
	_pack_filter_opt.add_item("All Packs")
	_pack_filter_opt.set_item_metadata(0, "")
	_pack_filter_opt.select(0)
	_pack_filter_opt.item_selected.connect(func(_idx: int) -> void:
		_rebuild_replay_list()
		if session != null and session.has_active_session():
			refresh_replays()
	)
	left_v.add_child(_pack_filter_opt)

	_outcome_filter_opt = OptionButton.new()
	_outcome_filter_opt.clip_text = true
	_outcome_filter_opt.fit_to_longest_item = false
	_outcome_filter_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_outcome_filter_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_outcome_filter_opt)
	for out_pair in [
		["", "All Outcomes"],
		["win", "Wins"],
		["loss", "Losses"],
		["draw", "Draws"],
	]:
		_outcome_filter_opt.add_item(out_pair[1])
		_outcome_filter_opt.set_item_metadata(_outcome_filter_opt.item_count - 1, out_pair[0])
	_outcome_filter_opt.select(0)
	_outcome_filter_opt.item_selected.connect(func(_idx: int) -> void:
		if session != null and session.has_active_session():
			refresh_replays()
	)
	left_v.add_child(_outcome_filter_opt)

	_replay_list = ItemList.new()
	_replay_list.select_mode = ItemList.SELECT_MULTI
	_replay_list.size_flags_vertical = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_list(_replay_list)
	_replay_list.item_selected.connect(_on_replay_selected)
	_replay_list.multi_selected.connect(_on_replay_multi_selected)
	_replay_list.item_activated.connect(func(idx: int) -> void:
		_on_replay_selected(idx)
		if _play_btn != null and _play_btn.is_inside_tree():
			_play_btn.grab_focus()
	)
	left_v.add_child(_replay_list)

	var viewer_lbl := Label.new()
	viewer_lbl.text = "Perspective"
	viewer_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	viewer_lbl.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	_viewer_lbl = viewer_lbl
	left_v.add_child(viewer_lbl)

	_viewer_opt = OptionButton.new()
	_viewer_opt.clip_text = true
	_viewer_opt.fit_to_longest_item = false
	_viewer_opt.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_viewer_opt.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	TcgThemeFactory.style_option(_viewer_opt)
	_rebuild_viewer_options(4)
	_viewer_opt.item_selected.connect(func(_idx: int) -> void:
		if _active_replay_id != "":
			_fetch_replay_frames(_active_replay_id)
	)
	left_v.add_child(_viewer_opt)

	_delete_replay_btn = Button.new()
	_delete_replay_btn.text = "Delete Replay"
	_delete_replay_btn.disabled = true
	_delete_replay_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_delete_replay_btn.clip_text = true
	_delete_replay_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_delete_replay_btn, false)
	_delete_replay_btn.pressed.connect(_prompt_delete_replay)
	left_v.add_child(_delete_replay_btn)

	var json_row := HBoxContainer.new()
	json_row.add_theme_constant_override("separation", 6)
	_export_json_btn = Button.new()
	_export_json_btn.text = "Export JSON"
	_export_json_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_export_json_btn.clip_text = true
	_export_json_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_export_json_btn, false)
	_export_json_btn.pressed.connect(func() -> void: _open_json_dialog("export"))
	json_row.add_child(_export_json_btn)

	_import_json_btn = Button.new()
	_import_json_btn.text = "Import JSON"
	_import_json_btn.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_import_json_btn.clip_text = true
	_import_json_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	TcgThemeFactory.style_button(_import_json_btn, false)
	_import_json_btn.pressed.connect(func() -> void: _open_json_dialog("import"))
	json_row.add_child(_import_json_btn)
	left_v.add_child(json_row)

	_build_json_dialog()

	_delete_dialog = ConfirmationDialog.new()
	_delete_dialog.title = "Delete Replay?"
	TcgThemeFactory.style_dialog(_delete_dialog)
	var cancel_btn := _delete_dialog.get_cancel_button()
	if cancel_btn != null:
		TcgThemeFactory.style_button(cancel_btn, false)
	_delete_dialog.confirmed.connect(_on_delete_replay_confirmed)
	_delete_dialog.canceled.connect(func() -> void:
		_pending_delete_id = ""
		_pending_delete_ids.clear()
		if _delete_replay_btn != null and _delete_replay_btn.is_visible_in_tree() and not _delete_replay_btn.disabled:
			_delete_replay_btn.grab_focus()
		elif _replay_list != null and _replay_list.item_count > 0:
			_replay_list.grab_focus()
	)
	add_child(_delete_dialog)

	var left_chain: Array[Control] = [_refresh_btn, _replay_search_edit, _pack_filter_opt, _outcome_filter_opt, _replay_list, _viewer_opt, _delete_replay_btn, _export_json_btn]
	for li in range(left_chain.size()):
		if li > 0:
			left_chain[li].focus_neighbor_top = left_chain[li].get_path_to(left_chain[li - 1])
		if li + 1 < left_chain.size():
			left_chain[li].focus_neighbor_bottom = left_chain[li].get_path_to(left_chain[li + 1])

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
		TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL_ELEVATED, TcgThemeFactory.border_subtle(), 8, 1, 8),
	)
	_controls_panel = controls
	var ctrl_v := VBoxContainer.new()
	ctrl_v.add_theme_constant_override("separation", 6)
	var row := HBoxContainer.new()
	row.add_theme_constant_override("separation", 6)

	_step_back_btn = Button.new()
	_step_back_btn.text = "◀ Rewind"
	_step_back_btn.clip_text = true
	_step_back_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_step_back_btn.custom_minimum_size = Vector2(roundi(104.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	TcgThemeFactory.style_button(_step_back_btn, false)
	_step_back_btn.pressed.connect(step_back)
	row.add_child(_step_back_btn)

	_play_btn = Button.new()
	_play_btn.text = "Play"
	_play_btn.clip_text = true
	_play_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_play_btn.custom_minimum_size = Vector2(roundi(88.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	TcgThemeFactory.style_button(_play_btn, true)
	_play_btn.pressed.connect(toggle_play)
	row.add_child(_play_btn)

	_step_fwd_btn = Button.new()
	_step_fwd_btn.text = "Next ▶"
	_step_fwd_btn.clip_text = true
	_step_fwd_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_step_fwd_btn.custom_minimum_size = Vector2(roundi(96.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	TcgThemeFactory.style_button(_step_fwd_btn, false)
	_step_fwd_btn.pressed.connect(step_forward)
	row.add_child(_step_fwd_btn)

	_speed_btn = Button.new()
	_speed_btn.text = "1.0x"
	_speed_btn.clip_text = true
	_speed_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_speed_btn.custom_minimum_size = Vector2(roundi(64.0 * maxf(1.0, TcgThemeFactory.ui_scale)), 0)
	TcgThemeFactory.style_button(_speed_btn, false)
	_speed_btn.pressed.connect(_toggle_speed)
	row.add_child(_speed_btn)

	_status_label = Label.new()
	_status_label.text = "Step 0 / 0"
	_status_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_status_label.clip_text = true
	_status_label.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_status_label.add_theme_color_override("font_color", TcgThemeFactory.TEXT_PRIMARY)
	row.add_child(_status_label)

	ctrl_v.add_child(row)

	var scale_bm := maxf(1.0, TcgThemeFactory.ui_scale)
	var bm_row := HBoxContainer.new()
	bm_row.add_theme_constant_override("separation", 6)
	_prev_bm_btn = Button.new()
	_prev_bm_btn.text = "◀ Bookmark"
	_prev_bm_btn.clip_text = true
	_prev_bm_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_prev_bm_btn.custom_minimum_size = Vector2(roundi(88.0 * scale_bm), 0)
	TcgThemeFactory.style_button(_prev_bm_btn, false)
	_prev_bm_btn.pressed.connect(func() -> void: jump_bookmark(-1))
	bm_row.add_child(_prev_bm_btn)

	_bookmark_btn = Button.new()
	_bookmark_btn.text = "Bookmark Step"
	_bookmark_btn.clip_text = true
	_bookmark_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_bookmark_btn.custom_minimum_size = Vector2(roundi(124.0 * scale_bm), 0)
	TcgThemeFactory.style_button(_bookmark_btn, false)
	_bookmark_btn.pressed.connect(func() -> void: toggle_bookmark_step())
	bm_row.add_child(_bookmark_btn)

	_next_bm_btn = Button.new()
	_next_bm_btn.text = "Bookmark ▶"
	_next_bm_btn.clip_text = true
	_next_bm_btn.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_next_bm_btn.custom_minimum_size = Vector2(roundi(88.0 * scale_bm), 0)
	TcgThemeFactory.style_button(_next_bm_btn, false)
	_next_bm_btn.pressed.connect(func() -> void: jump_bookmark(1))
	bm_row.add_child(_next_bm_btn)

	var bm_spacer := Control.new()
	bm_spacer.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	bm_spacer.mouse_filter = Control.MOUSE_FILTER_IGNORE
	bm_row.add_child(bm_spacer)
	ctrl_v.add_child(bm_row)

	var action_row := HBoxContainer.new()
	action_row.add_theme_constant_override("separation", 6)
	_action_icon_lbl = Label.new()
	_action_icon_lbl.text = ""
	_action_icon_lbl.visible = false
	_action_icon_lbl.add_theme_color_override("font_color", Color("#93c5fd"))
	action_row.add_child(_action_icon_lbl)

	_action_label = Label.new()
	_action_label.text = "Select a replay to inspect"
	_action_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_LEFT
	_action_label.clip_text = true
	_action_label.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_action_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_action_label.max_lines_visible = 2
	_action_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_action_label.tooltip_text = _action_label.text
	_action_label.add_theme_color_override("font_color", Color("#93c5fd"))
	action_row.add_child(_action_label)
	ctrl_v.add_child(action_row)

	_scrubber = HSlider.new()
	_scrubber.min_value = 0
	_scrubber.max_value = 0
	_scrubber.step = 1
	_scrubber.rounded = true
	_scrubber.scrollable = true
	_scrubber.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_scrubber.focus_mode = Control.FOCUS_ALL
	TcgThemeFactory.style_slider(_scrubber)
	_scrubber.value_changed.connect(_on_scrubber_changed)
	ctrl_v.add_child(_scrubber)
	controls.add_child(ctrl_v)
	center_v.add_child(controls)
	_replay_list.focus_neighbor_right = _replay_list.get_path_to(_step_back_btn)
	_viewer_opt.focus_neighbor_right = _viewer_opt.get_path_to(_scrubber)
	_export_json_btn.focus_neighbor_right = _export_json_btn.get_path_to(_import_json_btn)
	_import_json_btn.focus_neighbor_left = _import_json_btn.get_path_to(_export_json_btn)
	_import_json_btn.focus_neighbor_top = _import_json_btn.get_path_to(_delete_replay_btn)
	_import_json_btn.focus_neighbor_right = _import_json_btn.get_path_to(_scrubber)
	_step_back_btn.focus_neighbor_left = _step_back_btn.get_path_to(_replay_list)
	_step_back_btn.focus_neighbor_bottom = _step_back_btn.get_path_to(_prev_bm_btn)
	_play_btn.focus_neighbor_bottom = _play_btn.get_path_to(_bookmark_btn)
	_step_fwd_btn.focus_neighbor_bottom = _step_fwd_btn.get_path_to(_next_bm_btn)
	_speed_btn.focus_neighbor_bottom = _speed_btn.get_path_to(_next_bm_btn)
	_prev_bm_btn.focus_neighbor_top = _prev_bm_btn.get_path_to(_step_back_btn)
	_prev_bm_btn.focus_neighbor_left = _prev_bm_btn.get_path_to(_replay_list)
	_prev_bm_btn.focus_neighbor_right = _prev_bm_btn.get_path_to(_bookmark_btn)
	_prev_bm_btn.focus_neighbor_bottom = _prev_bm_btn.get_path_to(_scrubber)
	_bookmark_btn.focus_neighbor_top = _bookmark_btn.get_path_to(_play_btn)
	_bookmark_btn.focus_neighbor_left = _bookmark_btn.get_path_to(_prev_bm_btn)
	_bookmark_btn.focus_neighbor_right = _bookmark_btn.get_path_to(_next_bm_btn)
	_bookmark_btn.focus_neighbor_bottom = _bookmark_btn.get_path_to(_scrubber)
	_next_bm_btn.focus_neighbor_top = _next_bm_btn.get_path_to(_step_fwd_btn)
	_next_bm_btn.focus_neighbor_left = _next_bm_btn.get_path_to(_bookmark_btn)
	_next_bm_btn.focus_neighbor_bottom = _next_bm_btn.get_path_to(_scrubber)
	_scrubber.focus_neighbor_top = _scrubber.get_path_to(_bookmark_btn)
	_scrubber.focus_neighbor_left = _scrubber.get_path_to(_viewer_opt)
	_update_transport_controls()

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
	if session and session.socket_disconnected.is_connected(_on_socket_disconnected):
		session.socket_disconnected.disconnect(_on_socket_disconnected)
	session = p_session
	if session:
		session.rpc_error.connect(_on_rpc_error)
		session.socket_disconnected.connect(_on_socket_disconnected)
	i18n = p_i18n
	if assets and assets.textures_cleared.is_connected(refresh_locale):
		assets.textures_cleared.disconnect(refresh_locale)
	assets = p_assets
	if assets:
		assets.textures_cleared.connect(refresh_locale)
	if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
		cosmetics.cosmetics_changed.disconnect(_apply_theme_from_cosmetics)
	cosmetics = p_cosmetics
	if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_apply_theme_from_cosmetics):
		cosmetics.cosmetics_changed.connect(_apply_theme_from_cosmetics)
	_inspector.configure(i18n, assets, cosmetics)
	_apply_theme_from_cosmetics()
	refresh_locale()

func _apply_theme_from_cosmetics() -> void:
	if cosmetics != null:
		TcgThemeFactory.apply_cosmetics(cosmetics)
	var scale_x := maxf(1.0, TcgThemeFactory.ui_scale)
	if _left_panel != null:
		_left_panel.custom_minimum_size = Vector2(roundi(240.0 * scale_x), 0)
		_left_panel.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(TcgThemeFactory.panel_bg(), TcgThemeFactory.border_subtle(), 8, 1, 10),
		)
	if _controls_panel != null:
		_controls_panel.add_theme_stylebox_override(
			"panel",
			TcgThemeFactory.make_panel_style(TcgThemeFactory.BG_PANEL_ELEVATED, TcgThemeFactory.border_subtle(), 8, 1, 8),
		)
	if _title_lbl != null:
		_title_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(12))
	if _viewer_lbl != null:
		_viewer_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
		_viewer_lbl.add_theme_color_override("font_color", TcgThemeFactory.text_muted())
	if _step_back_btn != null:
		_step_back_btn.custom_minimum_size = Vector2(roundi(104.0 * scale_x), 0)
		TcgThemeFactory.style_button(_step_back_btn, false)
	if _play_btn != null:
		_play_btn.custom_minimum_size = Vector2(roundi(88.0 * scale_x), 0)
		TcgThemeFactory.style_button(_play_btn, true)
	if _step_fwd_btn != null:
		_step_fwd_btn.custom_minimum_size = Vector2(roundi(96.0 * scale_x), 0)
		TcgThemeFactory.style_button(_step_fwd_btn, false)
	if _speed_btn != null:
		_speed_btn.custom_minimum_size = Vector2(roundi(64.0 * scale_x), 0)
		TcgThemeFactory.style_button(_speed_btn, false)
	if _refresh_btn != null:
		TcgThemeFactory.style_button(_refresh_btn, false)
	if _retry_chunk_btn != null:
		TcgThemeFactory.style_button(_retry_chunk_btn, true)
	if _delete_replay_btn != null:
		TcgThemeFactory.style_button(_delete_replay_btn, false)
	if _export_json_btn != null:
		TcgThemeFactory.style_button(_export_json_btn, false)
	if _import_json_btn != null:
		TcgThemeFactory.style_button(_import_json_btn, false)
	if _prev_bm_btn != null:
		_prev_bm_btn.custom_minimum_size = Vector2(roundi(88.0 * scale_x), 0)
		TcgThemeFactory.style_button(_prev_bm_btn, false)
	if _bookmark_btn != null:
		_bookmark_btn.custom_minimum_size = Vector2(roundi(124.0 * scale_x), 0)
		TcgThemeFactory.style_button(_bookmark_btn, false)
	if _next_bm_btn != null:
		_next_bm_btn.custom_minimum_size = Vector2(roundi(88.0 * scale_x), 0)
		TcgThemeFactory.style_button(_next_bm_btn, false)
	if _json_dialog != null:
		TcgThemeFactory.style_dialog(_json_dialog)
	if _json_edit != null:
		TcgThemeFactory.style_text_edit(_json_edit)
	if _json_copy_btn != null:
		TcgThemeFactory.style_button(_json_copy_btn, false)
	if _json_paste_btn != null:
		TcgThemeFactory.style_button(_json_paste_btn, false)
	if _json_preview_lbl != null:
		_json_preview_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	if _replay_search_edit != null:
		TcgThemeFactory.style_input(_replay_search_edit)
	for opt in [_pack_filter_opt, _outcome_filter_opt, _viewer_opt]:
		if opt != null and is_instance_valid(opt):
			TcgThemeFactory.style_option(opt)
	if _replay_list != null:
		TcgThemeFactory.style_list(_replay_list)
	if _scrubber != null:
		TcgThemeFactory.style_slider(_scrubber)
	_sync_retry_chunk_neighbors()

func _sync_retry_chunk_neighbors() -> void:
	if _refresh_btn == null or _replay_search_edit == null or _retry_chunk_btn == null:
		return
	if _retry_chunk_btn.visible:
		_refresh_btn.focus_neighbor_bottom = _refresh_btn.get_path_to(_retry_chunk_btn)
		_retry_chunk_btn.focus_neighbor_top = _retry_chunk_btn.get_path_to(_refresh_btn)
		_retry_chunk_btn.focus_neighbor_bottom = _retry_chunk_btn.get_path_to(_replay_search_edit)
		_replay_search_edit.focus_neighbor_top = _replay_search_edit.get_path_to(_retry_chunk_btn)
	else:
		_refresh_btn.focus_neighbor_bottom = _refresh_btn.get_path_to(_replay_search_edit)
		_replay_search_edit.focus_neighbor_top = _replay_search_edit.get_path_to(_refresh_btn)
		_retry_chunk_btn.focus_neighbor_top = NodePath("")
		_retry_chunk_btn.focus_neighbor_bottom = NodePath("")

func _tr(key: String, fallback: String) -> String:
	return i18n.tr_key(key) if i18n != null else fallback

func _refresh_action_label() -> void:
	var action_col := Color("#93c5fd")
	var icon_txt := ""
	match _action_state:
		"select_prompt":
			_action_label.text = _tr("replay.select_prompt", "Select a replay to inspect")
		"no_frames":
			_action_label.text = _tr("replay.no_frames", "No replay frames available")
		"loading":
			_action_label.text = _tr("replay.loading", "Loading replay frames...")
		"loading_list":
			_action_label.text = _tr("replay.loading_list", "Loading replay list...")
		"error":
			_action_label.text = _tr("replay.error_fmt", "Replay error: %s") % str(_action_arg)
			icon_txt = "⚠"
			action_col = Color("#fca5a5")
		"err_invalid_list":
			_action_label.text = _tr("replay.error_fmt", "Replay error: %s") % _tr("replay.err_invalid_list", "Invalid replay list")
			icon_txt = "⚠"
			action_col = Color("#fca5a5")
		"err_invalid_frames":
			_action_label.text = _tr("replay.error_fmt", "Replay error: %s") % _tr("replay.err_invalid_frames", "Invalid frames")
			icon_txt = "⚠"
			action_col = Color("#fca5a5")
		"deleted":
			_action_label.text = _tr("replay.deleted", "Deleted replay %s") % str(_action_arg)
			icon_txt = "✓"
			action_col = Color("#86efac")
		"delete_not_owned":
			_action_label.text = _tr("replay.delete_not_owned", "Cannot delete replay (not found or not owned)")
			icon_txt = "⚠"
			action_col = Color("#fde68a")
		"batch_limit":
			_action_label.text = _tr("replay.batch_limit", "Select up to 25 replays per batch delete")
			icon_txt = "⚠"
			action_col = Color("#fde68a")
		"batch_deleted":
			var counts: Array = _action_arg if _action_arg is Array else [0, 0]
			var skipped := TcgUtils.as_int(counts[1])
			_action_label.text = _tr("replay.batch_deleted_fmt", "Deleted %d replays (%d skipped)") % [TcgUtils.as_int(counts[0]), skipped]
			icon_txt = "✓" if skipped == 0 else "⚠"
			action_col = Color("#86efac") if skipped == 0 else Color("#fde68a")
		_:
			_action_label.text = str(_action_arg) if _action_arg != null else ""
	if _action_icon_lbl != null:
		_action_icon_lbl.text = icon_txt
		_action_icon_lbl.visible = icon_txt != ""
		_action_icon_lbl.add_theme_color_override("font_color", action_col)
	_action_label.add_theme_color_override("font_color", action_col)
	_action_label.tooltip_text = ("%s %s" % [icon_txt, _action_label.text]) if icon_txt != "" else _action_label.text

func _selected_pack_filter() -> String:
	if _pack_filter_opt == null or _pack_filter_opt.selected < 0:
		return ""
	return str(_pack_filter_opt.get_item_metadata(_pack_filter_opt.selected))

func _selected_outcome_filter() -> String:
	if _outcome_filter_opt == null or _outcome_filter_opt.selected < 0:
		return ""
	return str(_outcome_filter_opt.get_item_metadata(_outcome_filter_opt.selected))

func _sync_outcome_filter_locales() -> void:
	if _outcome_filter_opt == null or i18n == null:
		return
	var key_by_val := {"": "replay.outcome_all", "win": "replay.outcome_win", "loss": "replay.outcome_loss", "draw": "replay.outcome_draw"}
	for i in range(_outcome_filter_opt.item_count):
		var meta := str(_outcome_filter_opt.get_item_metadata(i))
		if key_by_val.has(meta):
			_outcome_filter_opt.set_item_text(i, i18n.tr_key(key_by_val[meta]))

func _sync_pack_filter_options() -> void:
	if _pack_filter_opt == null:
		return
	var prev_pack := _selected_pack_filter()
	for r in _replays:
		if r is Dictionary:
			var pid := TcgUtils.as_nonempty_string(r.get("packId"))
			if pid != "":
				_known_pack_ids[pid] = true
	var pack_ids := _known_pack_ids.keys()
	pack_ids.sort()
	_pack_filter_opt.clear()
	_pack_filter_opt.add_item(_tr("replay.all_packs", "All Packs"))
	_pack_filter_opt.set_item_metadata(0, "")
	var sel_idx := 0
	for pid in pack_ids:
		_pack_filter_opt.add_item(str(pid))
		_pack_filter_opt.set_item_metadata(_pack_filter_opt.item_count - 1, str(pid))
		if str(pid) == prev_pack:
			sel_idx = _pack_filter_opt.item_count - 1
	_pack_filter_opt.select(sel_idx)

func _rebuild_replay_list() -> void:
	_last_rebuilt_replays = _replays.duplicate()
	var prev_sel_ids := {}
	var prev_sel := _replay_list.get_selected_items()
	for si in prev_sel:
		if si >= 0 and si < _filtered_replays.size():
			var sid := TcgUtils.as_nonempty_string(TcgUtils.as_dict(_filtered_replays[si]).get("replayId"))
			if sid != "":
				prev_sel_ids[sid] = true
	var query := _replay_search_edit.text.strip_edges().to_lower() if _replay_search_edit != null else ""
	var pack_filter := _selected_pack_filter()
	_filtered_replays = []
	_replay_list.clear()
	var restored_any := false
	for r in _replays:
		if not (r is Dictionary):
			continue
		var pid := TcgUtils.as_string(r.get("packId", ""))
		if pack_filter != "" and pid != pack_filter:
			continue
		var rid := TcgUtils.as_string(r.get("replayId", ""))
		var fid := TcgUtils.as_string(r.get("formatId", ""))
		var winner := TcgUtils.as_string(r.get("winner", r.get("winnerTeam", "")))
		if query != "":
			var blob := ("%s %s %s %s" % [rid, pid, fid, winner]).to_lower()
			if not blob.contains(query):
				continue
		_filtered_replays.append(r)
		var label := _tr("replay.list_item", "%s · %s (%d steps)") % [
			pid,
			fid,
			TcgUtils.as_int(r.get("actionCount", 0)),
		]
		var item_idx := _replay_list.add_item(label)
		_replay_list.set_item_tooltip(item_idx, label)
		if rid != "" and prev_sel_ids.has(rid):
			_replay_list.select(item_idx, false)
			restored_any = true
	if not restored_any and not prev_sel.is_empty() and prev_sel[0] < _replay_list.item_count:
		_replay_list.select(prev_sel[0])
	_update_delete_button()

func _selected_replay_ids() -> Array[String]:
	var ids: Array[String] = []
	var seen := {}
	if _replay_list != null:
		for si in _replay_list.get_selected_items():
			if si >= 0 and si < _filtered_replays.size():
				var rid := TcgUtils.as_nonempty_string(TcgUtils.as_dict(_filtered_replays[si]).get("replayId"))
				if rid != "" and not seen.has(rid):
					seen[rid] = true
					ids.append(rid)
	if ids.is_empty() and _active_replay_id != "":
		ids.append(_active_replay_id)
	return ids

func _update_delete_button() -> void:
	if _delete_replay_btn == null:
		return
	var ids := _selected_replay_ids()
	_delete_replay_btn.disabled = _delete_in_flight or ids.is_empty()
	if ids.size() > 1:
		_delete_replay_btn.text = _tr("replay.delete_batch_fmt", "Delete %d Replays") % ids.size()
	else:
		_delete_replay_btn.text = _tr("replay.delete", "Delete Replay")

func _safe_grab_focus(ctrl: Control) -> void:
	if ctrl != null and is_instance_valid(ctrl) and ctrl.is_inside_tree() and ctrl.is_visible_in_tree():
		ctrl.grab_focus()

func _restore_post_delete_focus() -> void:
	if _delete_replay_btn != null and not _delete_replay_btn.disabled and _delete_replay_btn.is_visible_in_tree():
		_safe_grab_focus.call_deferred(_delete_replay_btn)
	elif _replay_list != null and _replay_list.item_count > 0 and _replay_list.is_visible_in_tree():
		_safe_grab_focus.call_deferred(_replay_list)
	elif _refresh_btn != null and _refresh_btn.is_visible_in_tree():
		_safe_grab_focus.call_deferred(_refresh_btn)

func _prompt_delete_replay() -> void:
	var ids := _selected_replay_ids()
	if ids.is_empty() or _delete_in_flight or _delete_dialog == null:
		return
	if ids.size() > MAX_REPLAY_BATCH_DELETE:
		_action_state = "batch_limit"
		_action_arg = null
		_refresh_action_label()
		return
	_pending_delete_ids = ids
	_pending_delete_id = ids[0]
	_delete_dialog.title = _tr("replay.confirm_delete_title", "Delete Replay?")
	if ids.size() > 1:
		_delete_dialog.dialog_text = _tr("replay.confirm_delete_batch_body", "Permanently delete %d selected replays?") % ids.size()
	else:
		_delete_dialog.dialog_text = _tr("replay.confirm_delete_body", "Permanently delete replay '%s'?") % _pending_delete_id
	var ok_btn := _delete_dialog.get_ok_button()
	if ok_btn != null:
		ok_btn.text = _tr("replay.confirm_delete_ok", "Delete")
	_delete_dialog.popup_centered()
	var cancel_btn := _delete_dialog.get_cancel_button()
	if cancel_btn != null:
		cancel_btn.grab_focus.call_deferred()

func _on_delete_replay_confirmed() -> void:
	var ids: Array[String] = _pending_delete_ids.duplicate()
	if ids.is_empty():
		ids = _selected_replay_ids()
	var target_id := _pending_delete_id if _pending_delete_id != "" else (ids[0] if not ids.is_empty() else _active_replay_id)
	_pending_delete_id = ""
	_pending_delete_ids.clear()
	if ids.is_empty() or session == null:
		return
	var prev_first_idx := 0
	if _replay_list != null and not _replay_list.get_selected_items().is_empty():
		prev_first_idx = int(_replay_list.get_selected_items()[0])
	_delete_in_flight = true
	_update_delete_button()
	if ids.size() > 1:
		_expected_delete_req_id = session.call_rpc_seq("tcg_replay_delete", {"replayIds": ids}, func(val: Variant) -> void:
			_delete_in_flight = false
			var res := TcgUtils.as_dict(val)
			var deleted_ids := TcgUtils.as_array(res.get("deletedIds"))
			var missing_ids := TcgUtils.as_array(res.get("missingIds"))
			var del_set := {}
			for d in deleted_ids:
				del_set[str(d)] = true
			if not del_set.is_empty():
				_replays = _replays.filter(func(r): return not del_set.has(TcgUtils.as_string(TcgUtils.as_dict(r).get("replayId"))))
			if del_set.has(_active_replay_id):
				_active_replay_id = ""
				_clear_replay_view_state("batch_deleted", [deleted_ids.size(), missing_ids.size()])
			else:
				_action_state = "batch_deleted"
				_action_arg = [deleted_ids.size(), missing_ids.size()]
				_refresh_action_label()
			_rebuild_replay_list()
			if _replay_list != null and _replay_list.get_selected_items().is_empty() and _replay_list.item_count > 0:
				_replay_list.select(clampi(prev_first_idx, 0, _replay_list.item_count - 1))
			_update_delete_button()
			_restore_post_delete_focus()
		)
		return
	_expected_delete_req_id = session.call_rpc_seq("tcg_replay_delete", {"replayId": target_id}, func(val: Variant) -> void:
		_delete_in_flight = false
		var deleted := TcgUtils.as_bool(TcgUtils.as_dict(val).get("deleted", false))
		if deleted:
			_replays = _replays.filter(func(r): return TcgUtils.as_string(TcgUtils.as_dict(r).get("replayId")) != target_id)
			if _active_replay_id == target_id:
				_active_replay_id = ""
				_clear_replay_view_state("deleted", target_id)
			else:
				_action_state = "deleted"
				_action_arg = target_id
				_refresh_action_label()
			_rebuild_replay_list()
			if _replay_list != null and _replay_list.get_selected_items().is_empty() and _replay_list.item_count > 0:
				_replay_list.select(clampi(prev_first_idx, 0, _replay_list.item_count - 1))
		else:
			_action_state = "delete_not_owned"
			_action_arg = null
			_refresh_action_label()
		_update_delete_button()
		_restore_post_delete_focus()
	)

func refresh_locale() -> void:
	if i18n == null:
		return
	_title_lbl.text = i18n.tr_key("replay.title")
	_refresh_btn.text = i18n.tr_key("replay.refresh")
	if _replay_search_edit != null:
		_replay_search_edit.placeholder_text = i18n.tr_key("replay.search_placeholder")
		_replay_search_edit.tooltip_text = i18n.tr_key("replay.tooltip_search")
	if _pack_filter_opt != null:
		_pack_filter_opt.tooltip_text = i18n.tr_key("replay.tooltip_pack_filter")
	if _outcome_filter_opt != null:
		_outcome_filter_opt.tooltip_text = i18n.tr_key("replay.tooltip_outcome_filter")
	if _viewer_opt != null:
		_viewer_opt.tooltip_text = i18n.tr_key("replay.tooltip_viewer")
	if _delete_replay_btn != null:
		_delete_replay_btn.text = i18n.tr_key("replay.delete")
		_delete_replay_btn.tooltip_text = i18n.tr_key("replay.tooltip_delete")
	if _export_json_btn != null:
		_export_json_btn.text = i18n.tr_key("replay.export_json")
		_export_json_btn.tooltip_text = i18n.tr_key("replay.export_json")
	if _import_json_btn != null:
		_import_json_btn.text = i18n.tr_key("replay.import_json")
		_import_json_btn.tooltip_text = i18n.tr_key("replay.import_json")
	if _prev_bm_btn != null:
		_prev_bm_btn.text = i18n.tr_key("replay.bookmark_prev")
		_prev_bm_btn.tooltip_text = i18n.tr_key("replay.bookmark_prev")
	if _next_bm_btn != null:
		_next_bm_btn.text = i18n.tr_key("replay.bookmark_next")
		_next_bm_btn.tooltip_text = i18n.tr_key("replay.bookmark_next")
	if _json_dialog != null:
		_json_dialog.title = i18n.tr_key("replay.json_title")
	if _json_copy_btn != null:
		_json_copy_btn.text = i18n.tr_key("deck.copy_json")
	if _json_paste_btn != null:
		_json_paste_btn.text = i18n.tr_key("deck.paste_json")
	if _delete_dialog != null:
		_delete_dialog.title = i18n.tr_key("replay.confirm_delete_title")
		var ok_btn := _delete_dialog.get_ok_button()
		if ok_btn != null:
			ok_btn.text = i18n.tr_key("replay.confirm_delete_ok")
	if _retry_chunk_btn != null:
		_retry_chunk_btn.text = i18n.tr_key("replay.retry_chunks")
		_retry_chunk_btn.tooltip_text = i18n.tr_key("replay.retry_chunks")
	_viewer_lbl.text = i18n.tr_key("replay.perspective")
	_step_back_btn.text = i18n.tr_key("replay.step_back")
	_step_back_btn.tooltip_text = i18n.tr_key("replay.tooltip_step_back")
	_step_fwd_btn.text = i18n.tr_key("replay.step_fwd")
	_step_fwd_btn.tooltip_text = i18n.tr_key("replay.tooltip_step_fwd")
	_play_btn.text = i18n.tr_key("replay.pause") if _playing else i18n.tr_key("replay.play")
	_play_btn.tooltip_text = i18n.tr_key("replay.tooltip_play")
	if _speed_btn != null:
		_speed_btn.tooltip_text = i18n.tr_key("replay.speed_tooltip")
	if _scrubber != null:
		_scrubber.tooltip_text = i18n.tr_key("replay.tooltip_scrubber")
	_apply_theme_from_cosmetics()
	_sync_pack_filter_options()
	_sync_outcome_filter_locales()
	_rebuild_viewer_options(_viewer_seat_count)
	_rebuild_replay_list()
	_inspector.refresh_locale()
	if _frames.size() > 0:
		_render_current_frame()
	else:
		_update_status_label()
		_refresh_action_label()
	_update_bookmark_controls()
	_update_json_preview()

func _on_rpc_error(id: String, msg: String) -> void:
	if id == "tcg_replay_list":
		if session != null and session.last_error_req_id > 0 and _expected_list_req_id != 0 and session.last_error_req_id != _expected_list_req_id:
			return
		_refresh_in_flight = false
		_refresh_btn.disabled = false
		_list_req_token += 1
		_replays = []
		_replay_list.clear()
		_active_replay_id = ""
		_clear_replay_view_state("error", msg)
	elif id == "tcg_replay_frames":
		if session != null and session.last_error_req_id > 0 and _expected_frames_req_id != 0 and session.last_error_req_id != _expected_frames_req_id:
			return
		if _frames.is_empty() or not _loading_chunks:
			_clear_replay_view_state("error", msg)
		else:
			_loading_chunks = false
			_load_seq += 1
			_action_state = "error"
			_action_arg = msg
			if _retry_chunk_btn != null:
				_retry_chunk_btn.visible = _next_chunk_start > 0 and _active_replay_id != ""
				_sync_retry_chunk_neighbors()
			_refresh_action_label()
			_update_status_label()
			_update_transport_controls()
	elif id == "tcg_replay_delete":
		if session != null and session.last_error_req_id > 0 and _expected_delete_req_id != 0 and session.last_error_req_id != _expected_delete_req_id:
			return
		_delete_in_flight = false
		_action_state = "error"
		_action_arg = msg
		_refresh_action_label()
		_update_delete_button()
		_restore_post_delete_focus()

func _rebuild_viewer_options(count: int) -> void:
	_viewer_seat_count = maxi(count, 0)
	var previous := _viewer_opt.selected
	_viewer_opt.clear()
	_viewer_opt.add_item(_tr("replay.spectator", "Spectator (Hidden Hands)"), 0)
	for seat in range(_viewer_seat_count):
		_viewer_opt.add_item(_tr("replay.seat_label", "Seat P%d") % (seat + 1), seat + 1)
	_viewer_opt.select(previous if previous >= 0 and previous < _viewer_opt.item_count else 0)

func refresh_replays() -> void:
	if session == null or not session.has_active_session():
		return
	_refresh_in_flight = true
	_refresh_btn.disabled = true
	if _frames.is_empty():
		_action_state = "loading_list"
		_action_arg = null
		_refresh_action_label()
	_list_req_token += 1
	var token := _list_req_token
	var req_payload: Dictionary = {}
	var filter_pack := _selected_pack_filter()
	if filter_pack != "":
		req_payload["packId"] = filter_pack
	var filter_outcome := _selected_outcome_filter()
	if filter_outcome != "":
		req_payload["outcome"] = filter_outcome
	_expected_list_req_id = session.call_rpc_seq("tcg_replay_list", req_payload, func(val: Variant) -> void:
		if token != _list_req_token:
			return
		_refresh_in_flight = false
		_refresh_btn.disabled = false
		if not TcgUtils.as_dict(val).get("replays") is Array:
			_on_rpc_error("tcg_replay_list", _tr("replay.err_invalid_list", "Invalid replay list"))
			return
		_replays = val["replays"].filter(func(r): return r is Dictionary)
		_sync_pack_filter_options()
		_rebuild_replay_list()
		if _frames.is_empty() and _action_state == "loading_list":
			_action_state = "select_prompt"
			_refresh_action_label()
	)

func _on_replay_multi_selected(idx: int, selected: bool) -> void:
	_update_delete_button()
	if selected and _replay_list != null and _replay_list.get_selected_items().size() == 1:
		_on_replay_selected(idx)

func _on_replay_selected(idx: int) -> void:
	if _last_rebuilt_replays != _replays:
		_rebuild_replay_list()
	if idx < 0 or idx >= _filtered_replays.size():
		return
	var entry := TcgUtils.as_dict(_filtered_replays[idx])
	_active_replay_id = TcgUtils.as_string(entry.get("replayId"))
	_update_delete_button()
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
	_clear_replay_view_state("loading")
	_chunk_topology = {}
	_loading_chunks = true
	var seq := _load_seq
	_fetch_replay_chunk(replay_id, viewer_seat, 0, seq)

func _retry_failed_chunks() -> void:
	if session == null or _active_replay_id == "" or _next_chunk_start <= 0 or _loading_chunks:
		return
	if _retry_chunk_btn != null:
		_retry_chunk_btn.visible = false
		_sync_retry_chunk_neighbors()
	_loading_chunks = true
	_load_seq += 1
	var seq := _load_seq
	var viewer_seat := _viewer_opt.selected - 1
	_fetch_replay_chunk(_active_replay_id, viewer_seat, _next_chunk_start, seq)

func _on_socket_disconnected() -> void:
	_refresh_in_flight = false
	if _refresh_btn != null:
		_refresh_btn.disabled = false
	if _loading_chunks:
		_loading_chunks = false
		_load_seq += 1
		if _next_chunk_start > 0:
			_action_state = "error"
			_action_arg = "disconnected"
			if _retry_chunk_btn != null:
				_retry_chunk_btn.visible = true
				_sync_retry_chunk_neighbors()
			_refresh_action_label()
			_update_status_label()
			_update_transport_controls()

func _fetch_replay_chunk(replay_id: String, viewer_seat: int, start_step: int, seq: int) -> void:
	_next_chunk_start = start_step
	var payload := {
		"replayId": replay_id,
		"viewerKind": "spectator" if viewer_seat < 0 else "seat",
		"viewerSeat": viewer_seat,
		"startStep": start_step,
		"maxFrames": REPLAY_CHUNK_SIZE,
		"includeLegalActions": false,
		"compactTopology": true,
	}
	if use_delta_encode:
		payload["deltaEncode"] = true
	_expected_frames_req_id = session.call_rpc_seq(
		"tcg_replay_frames",
		payload,
		func(val: Variant) -> void:
			if seq != _load_seq:
				return
			if not (val is Dictionary and val.get("frames") is Array):
				if start_step > 0 and not _frames.is_empty():
					_loading_chunks = false
					_load_seq += 1
					_action_state = "err_invalid_frames"
					_action_arg = ""
					if _retry_chunk_btn != null:
						_retry_chunk_btn.visible = _next_chunk_start > 0 and _active_replay_id != ""
						_sync_retry_chunk_neighbors()
					_refresh_action_label()
					_update_status_label()
					_update_transport_controls()
				else:
					_clear_replay_view_state("err_invalid_frames")
				return
			if start_step == 0:
				_rebuild_viewer_options(TcgUtils.as_int(val.get("seatCount"), 4))
			var chunk_topo := TcgUtils.as_dict(val.get("topology"))
			if not chunk_topo.is_empty():
				_chunk_topology = chunk_topo
			var expand_input: Dictionary = val
			if val.get("topology") == null and not _chunk_topology.is_empty():
				expand_input = val.duplicate()
				expand_input["topology"] = _chunk_topology
			var expanded: Array = TcgUtils.expand_replay_chunk(expand_input)
			var chunk_frames: Array = []
			for f in expanded:
				if f is Dictionary and f.get("projection") is Dictionary:
					chunk_frames.append(f)
			var was_empty := _frames.is_empty()
			_frames.append_array(chunk_frames)
			var next_start: Variant = val.get("nextStartStep")
			var total_frames := TcgUtils.as_int(val.get("totalFrames"), -1)
			var is_truncated := TcgUtils.as_bool(val.get("truncated")) if val.has("truncated") else (total_frames > 0 and (next_start is int or next_start is float) and int(next_start) < total_frames)
			var has_more := is_truncated and (next_start is int or next_start is float) and int(next_start) > start_step
			_total_frames = maxi(_total_frames, maxi(total_frames, _frames.size()))
			_loading_chunks = has_more
			_next_chunk_start = int(next_start) if has_more else -1
			if _retry_chunk_btn != null and not has_more:
				_retry_chunk_btn.visible = false
				_sync_retry_chunk_neighbors()
			if _frames.is_empty() and not has_more:
				_clear_replay_view_state("no_frames")
				return
			if not _frames.is_empty():
				_scrubber.max_value = _frames.size() - 1
				if was_empty:
					_current_index = 0
					_scrubber.set_value_no_signal(0)
					_load_bookmarks_for_active()
					_render_current_frame()
				else:
					_update_status_label()
					_update_transport_controls()
					_update_bookmark_controls()
			if has_more:
				_fetch_replay_chunk(replay_id, viewer_seat, int(next_start), seq)
	)

func pause_playback() -> void:
	_playing = false
	_accum = 0.0
	if i18n:
		_play_btn.text = i18n.tr_key("replay.play")

func _clear_replay_view_state(state: String, arg: Variant = null) -> void:
	_action_state = state
	_action_arg = arg
	_load_seq += 1
	_expected_frames_req_id = -1
	_next_chunk_start = -1
	if _retry_chunk_btn != null:
		_retry_chunk_btn.visible = false
		_sync_retry_chunk_neighbors()
	_chunk_topology = {}
	_total_frames = 0
	_loading_chunks = false
	_pending_scrub_render = false
	pause_playback()
	_frames = []
	_bookmark_steps.clear()
	_current_index = 0
	_scrubber.max_value = 0
	_update_status_label()
	_update_transport_controls()
	_update_bookmark_controls()
	_refresh_action_label()
	_surface.clear_board()
	_inspector.clear_inspection()

func _clear_replay_view(message: String) -> void:
	_clear_replay_view_state("raw", message)

func load_frames(frames: Array) -> void:
	_clear_replay_view_state("no_frames")
	_frames = frames.filter(func(f): return f is Dictionary and f.get("projection") is Dictionary)
	if _frames.is_empty():
		return
	var first_topo := TcgUtils.as_dict(TcgUtils.as_dict((_frames[0] as Dictionary).get("projection")).get("topology"))
	if not first_topo.is_empty():
		_chunk_topology = first_topo
	_total_frames = _frames.size()
	_scrubber.max_value = _frames.size() - 1
	_scrubber.set_value_no_signal(0)
	_load_bookmarks_for_active()
	_render_current_frame()
	_update_bookmark_controls()
	_update_transport_controls()

func export_replay_json() -> String:
	var bundle := {
		"schema": "tcg-replay-export-1",
		"replayId": _bookmark_key(),
		"topology": _chunk_topology,
		"frames": _frames,
	}
	return JSON.stringify(bundle, "  ")

func _parse_replay_json_frames(raw: String) -> Dictionary:
	var parsed: Variant = JSON.parse_string(raw)
	if parsed is Array:
		var valid: Array = (parsed as Array).filter(func(f): return f is Dictionary and f.get("projection") is Dictionary)
		return {"replayId": "__local__", "topology": {}, "frames": valid}
	if parsed is Dictionary:
		var d := parsed as Dictionary
		var frames: Array = TcgUtils.expand_replay_chunk(d)
		var valid: Array = frames.filter(func(f): return f is Dictionary and f.get("projection") is Dictionary)
		var rid := TcgUtils.as_nonempty_string(d.get("replayId"))
		var topo := TcgUtils.as_dict(d.get("topology"))
		return {"replayId": rid if rid != "" else "__local__", "topology": topo, "frames": valid}
	return {"replayId": "__local__", "topology": {}, "frames": []}

func import_replay_json(raw: String) -> bool:
	var parsed := _parse_replay_json_frames(raw)
	var frames: Array = parsed["frames"]
	if frames.is_empty():
		_clear_replay_view_state("err_invalid_frames")
		return false
	var next_id := str(parsed["replayId"])
	_active_replay_id = "" if next_id == "__local__" else next_id
	_update_delete_button()
	load_frames(frames)
	var topo := TcgUtils.as_dict(parsed["topology"])
	if not topo.is_empty():
		_chunk_topology = topo
	return true

func _build_json_dialog() -> void:
	_json_dialog = AcceptDialog.new()
	_json_dialog.title = "Replay JSON"
	_json_dialog.min_size = Vector2i(620, 440)
	TcgThemeFactory.style_dialog(_json_dialog)
	var vb := VBoxContainer.new()
	vb.add_theme_constant_override("separation", 8)
	var bar := HBoxContainer.new()
	bar.add_theme_constant_override("separation", 8)
	_json_copy_btn = Button.new()
	_json_copy_btn.text = "Copy JSON"
	TcgThemeFactory.style_button(_json_copy_btn, false)
	_json_copy_btn.pressed.connect(func() -> void:
		if _json_edit != null:
			DisplayServer.clipboard_set(_json_edit.text)
			_last_copied_json = _json_edit.text
	)
	bar.add_child(_json_copy_btn)
	_json_paste_btn = Button.new()
	_json_paste_btn.text = "Paste JSON"
	TcgThemeFactory.style_button(_json_paste_btn, false)
	_json_paste_btn.pressed.connect(func() -> void:
		if _json_edit != null and _json_edit.editable:
			var clip := DisplayServer.clipboard_get()
			if clip != "":
				_json_edit.text = clip
				_update_json_preview()
	)
	bar.add_child(_json_paste_btn)
	_json_preview_lbl = Label.new()
	_json_preview_lbl.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_json_preview_lbl.clip_text = true
	_json_preview_lbl.text_overrun_behavior = TextServer.OVERRUN_TRIM_ELLIPSIS
	_json_preview_lbl.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(11))
	bar.add_child(_json_preview_lbl)
	vb.add_child(bar)

	_json_edit = TextEdit.new()
	_json_edit.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_json_edit.size_flags_vertical = Control.SIZE_EXPAND_FILL
	_json_edit.custom_minimum_size = Vector2(580, 320)
	TcgThemeFactory.style_text_edit(_json_edit)
	_json_edit.text_changed.connect(_update_json_preview)
	vb.add_child(_json_edit)
	_json_dialog.add_child(vb)
	_json_dialog.confirmed.connect(func() -> void:
		if _json_mode == "import" and _json_edit != null:
			import_replay_json(_json_edit.text)
		_restore_json_opener_focus()
	)
	_json_dialog.canceled.connect(_restore_json_opener_focus)
	add_child(_json_dialog)

func _update_json_preview() -> void:
	if _json_preview_lbl == null:
		return
	if _json_mode == "export":
		_json_preview_lbl.text = "%s · %d" % [_tr("replay.export_json", "Export JSON"), _frames.size()]
		_json_preview_lbl.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LEGAL)
		return
	if _json_mode == "import" and _json_edit != null:
		var parsed := _parse_replay_json_frames(_json_edit.text)
		var count: int = (parsed["frames"] as Array).size()
		if count > 0:
			_json_preview_lbl.text = "✓ %s · %d" % [_tr("replay.import_json", "Import JSON"), count]
			_json_preview_lbl.add_theme_color_override("font_color", TcgThemeFactory.GLOW_LEGAL)
		else:
			_json_preview_lbl.text = _tr("deck.json_preview_invalid", "Invalid JSON syntax")
			_json_preview_lbl.add_theme_color_override("font_color", Color("#fca5a5"))
	else:
		_json_preview_lbl.text = ""

func _restore_json_opener_focus() -> void:
	var target: Control = _json_opener
	_json_opener = null
	if target != null and is_instance_valid(target) and target.is_visible_in_tree() and target.focus_mode != Control.FOCUS_NONE:
		if not (target is BaseButton and (target as BaseButton).disabled):
			target.grab_focus()
			return
	if _replay_list != null and _replay_list.is_visible_in_tree():
		_replay_list.grab_focus()

func _open_json_dialog(mode: String) -> void:
	var vp := get_viewport()
	var owner := vp.gui_get_focus_owner() if vp != null else null
	_json_opener = owner if (owner != null and is_instance_valid(owner)) else (_export_json_btn if mode == "export" else _import_json_btn)
	_json_mode = mode
	TcgThemeFactory.style_dialog(_json_dialog)
	TcgThemeFactory.style_text_edit(_json_edit)
	_json_dialog.title = _tr("replay.json_title", "Replay JSON")
	_json_edit.editable = (mode == "import")
	_json_paste_btn.visible = (mode == "import")
	_json_edit.text = export_replay_json() if mode == "export" else ""
	_update_json_preview()
	if is_inside_tree():
		_json_dialog.popup_centered()
		if mode == "import":
			_json_edit.grab_focus.call_deferred()
		else:
			_json_copy_btn.grab_focus.call_deferred()

func _bookmark_key() -> String:
	return _active_replay_id if _active_replay_id != "" else "__local__"

func _load_bookmarks_for_active() -> void:
	_bookmark_steps.clear()
	if bookmarks_path == "":
		return
	var cfg := ConfigFile.new()
	if cfg.load(bookmarks_path) != OK:
		return
	var raw: Variant = cfg.get_value("bookmarks", _bookmark_key(), [])
	if raw is Array:
		var seen: Dictionary = {}
		for v in raw:
			var step_idx := TcgUtils.as_int(v, -1)
			if step_idx >= 0 and step_idx < _frames.size() and not seen.has(step_idx) and _bookmark_steps.size() < MAX_BOOKMARKS_PER_REPLAY:
				seen[step_idx] = true
				_bookmark_steps.append(step_idx)
		_bookmark_steps.sort()

func _save_bookmarks_for_active() -> void:
	if bookmarks_path == "":
		return
	var cfg := ConfigFile.new()
	cfg.load(bookmarks_path)
	var out: Array[int] = _bookmark_steps.duplicate()
	cfg.set_value("bookmarks", _bookmark_key(), out)
	cfg.save(bookmarks_path)

func toggle_bookmark_step(step_idx: int = -1) -> bool:
	if _frames.is_empty():
		return false
	var target: int = _current_index if step_idx < 0 else clampi(step_idx, 0, _frames.size() - 1)
	var added := false
	if _bookmark_steps.has(target):
		_bookmark_steps.erase(target)
	else:
		while _bookmark_steps.size() >= MAX_BOOKMARKS_PER_REPLAY:
			_bookmark_steps.pop_front()
		_bookmark_steps.append(target)
		_bookmark_steps.sort()
		added = true
	_save_bookmarks_for_active()
	_update_bookmark_controls()
	_update_status_label()
	return added

func jump_bookmark(direction: int) -> void:
	if _frames.is_empty() or _bookmark_steps.is_empty():
		return
	var valid: Array[int] = []
	for s in _bookmark_steps:
		if s >= 0 and s < _frames.size():
			valid.append(s)
	if valid.is_empty():
		return
	var target: int = valid[0]
	if direction > 0:
		for s in valid:
			if s > _current_index:
				target = s
				break
	else:
		target = valid[valid.size() - 1]
		for i in range(valid.size() - 1, -1, -1):
			if valid[i] < _current_index:
				target = valid[i]
				break
	seek_step(target)

func _update_bookmark_controls() -> void:
	var empty := _frames.is_empty()
	if _bookmark_btn != null:
		_bookmark_btn.disabled = empty
		var marked := not empty and _bookmark_steps.has(_current_index)
		var label_txt := _tr("replay.bookmark_remove", "Remove Bookmark") if marked else _tr("replay.bookmark_add", "Bookmark Step")
		_bookmark_btn.text = label_txt
		_bookmark_btn.tooltip_text = label_txt
		TcgThemeFactory.style_button(_bookmark_btn, marked)
	var has_marks := not empty and not _bookmark_steps.is_empty()
	if _prev_bm_btn != null:
		_prev_bm_btn.disabled = not has_marks
	if _next_bm_btn != null:
		_next_bm_btn.disabled = not has_marks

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
	var target := clampi(idx, 0, _frames.size() - 1)
	if target == _current_index and not _pending_scrub_render:
		return
	_pending_scrub_render = false
	_current_index = target
	_scrubber.set_value_no_signal(_current_index)
	_render_current_frame()

func _on_scrubber_changed(val: float) -> void:
	if _frames.is_empty():
		return
	var target := clampi(int(val), 0, _frames.size() - 1)
	if target == _current_index and not _pending_scrub_render:
		return
	_current_index = target
	_scrubber.set_value_no_signal(_current_index)
	_update_status_label()
	_update_transport_controls()
	_pending_scrub_render = true

func _update_status_label() -> void:
	var bm_mark := " ★" if (not _frames.is_empty() and _bookmark_steps.has(_current_index)) else ""
	if _frames.is_empty():
		_status_label.text = _tr("replay.step_empty", "Step 0 / 0")
		if _scrubber != null:
			_scrubber.tooltip_text = _tr("replay.tooltip_scrubber", "Scrub timeline")
	elif _loading_chunks and _total_frames > _frames.size():
		_status_label.text = (_tr("replay.step_loading", "Step %d / %d (loading %d/%d…)") % [_current_index, max(0, _frames.size() - 1), _frames.size(), _total_frames]) + bm_mark
		if _scrubber != null:
			_scrubber.tooltip_text = _tr("replay.tooltip_scrubber_step_fmt", "Scrub timeline (Step %d / %d)") % [_current_index + 1, _frames.size()]
	else:
		_status_label.text = (_tr("replay.step_fmt", "Step %d / %d") % [_current_index, max(0, _frames.size() - 1)]) + bm_mark
		if _scrubber != null:
			_scrubber.tooltip_text = _tr("replay.tooltip_scrubber_step_fmt", "Scrub timeline (Step %d / %d)") % [_current_index + 1, _frames.size()]

func _update_transport_controls() -> void:
	var empty := _frames.is_empty()
	_play_btn.disabled = empty
	_step_back_btn.disabled = empty or _current_index <= 0
	_step_fwd_btn.disabled = empty or _current_index >= _frames.size() - 1
	_scrubber.editable = not empty
	if _export_json_btn != null:
		_export_json_btn.disabled = empty
	_update_bookmark_controls()

func _input(event: InputEvent) -> void:
	var vp := get_viewport()
	if vp == null:
		return
	var focus_owner := vp.gui_get_focus_owner()
	if focus_owner in [_play_btn, _step_back_btn, _step_fwd_btn, _speed_btn]:
		_handle_shortcut_key(event)

func _unhandled_input(event: InputEvent) -> void:
	_handle_shortcut_key(event)

func _handle_shortcut_key(event: InputEvent) -> void:
	if not is_visible_in_tree() or _frames.is_empty():
		return
	var vp := get_viewport()
	var open_popups: Array = [_viewer_opt, _pack_filter_opt, _outcome_filter_opt, _delete_dialog, _json_dialog, _inspector._art_dialog if _inspector != null else null]
	if TcgUtils.should_bypass_scene_shortcuts(vp, open_popups):
		return
	if vp != null:
		var focus_owner := vp.gui_get_focus_owner()
		if focus_owner != null and event is InputEventKey and focus_owner is Range and (event as InputEventKey).keycode in [KEY_LEFT, KEY_RIGHT, KEY_HOME, KEY_END]:
			return
	if event is InputEventJoypadButton:
		var jb := event as InputEventJoypadButton
		if not jb.pressed:
			return
		match jb.button_index:
			JOY_BUTTON_Y:
				toggle_play()
			JOY_BUTTON_X:
				if Input.is_key_pressed(KEY_SHIFT):
					seek_step(_current_index - 10)
				else:
					step_back()
			JOY_BUTTON_B:
				if Input.is_key_pressed(KEY_SHIFT):
					seek_step(_current_index + 10)
				else:
					step_forward()
			_:
				return
		if vp != null:
			vp.set_input_as_handled()
		return
	if not (event is InputEventKey):
		return
	var key := event as InputEventKey
	if not key.pressed or key.echo or key.ctrl_pressed or key.meta_pressed or key.alt_pressed:
		return
	match key.keycode:
		KEY_SPACE, KEY_K:
			toggle_play()
		KEY_B:
			toggle_bookmark_step()
		KEY_BRACKETLEFT:
			jump_bookmark(-1)
		KEY_BRACKETRIGHT:
			jump_bookmark(1)
		KEY_LEFT:
			if key.shift_pressed:
				seek_step(_current_index - 10)
			else:
				step_back()
		KEY_RIGHT:
			if key.shift_pressed:
				seek_step(_current_index + 10)
			else:
				step_forward()
		KEY_PAGEUP, KEY_J:
			seek_step(_current_index - 10)
		KEY_PAGEDOWN, KEY_L:
			seek_step(_current_index + 10)
		KEY_HOME:
			seek_step(0)
		KEY_END:
			seek_step(_frames.size() - 1)
		_:
			return
	if vp != null:
		vp.set_input_as_handled()

func toggle_play() -> void:
	if _frames.is_empty():
		return
	_playing = not _playing
	_accum = 0.0
	_play_btn.text = i18n.tr_key("replay.pause" if _playing else "replay.play") if i18n != null else ("Pause" if _playing else "Play")

func _toggle_speed() -> void:
	_playback_speed = 2.0 if _playback_speed < 1.5 else 1.0
	_speed_btn.text = "%.1fx" % _playback_speed
	_speed_btn.tooltip_text = _tr("replay.speed_tooltip", "Cycle replay speed (1.0x / 2.0x)")

func _process(delta: float) -> void:
	if not is_visible_in_tree():
		if _playing:
			pause_playback()
		return
	if _pending_scrub_render:
		_pending_scrub_render = false
		_render_current_frame()
	if not _playing or _frames.is_empty():
		return
	_accum += delta * _playback_speed
	if _accum >= 0.9:
		_accum = 0.0
		if _current_index + 1 < _frames.size():
			step_forward()
		elif not _loading_chunks:
			_playing = false
			_play_btn.text = i18n.tr_key("replay.play") if i18n != null else "Play"

func _render_current_frame() -> void:
	if _frames.is_empty() or i18n == null or assets == null or cosmetics == null:
		return
	var vp := get_viewport()
	var focused_card := vp.gui_get_focus_owner() as CardView if vp != null else null
	var focus_key := ""
	if focused_card != null and _surface.is_ancestor_of(focused_card):
		focus_key = TcgUtils.ref_key(focused_card.entity.get("ref"))
	_render_count += 1
	var frame: Dictionary = _frames[_current_index]
	var proj := TcgUtils.as_dict(frame.get("projection"))
	_update_status_label()
	_update_transport_controls()
	if _action_icon_lbl != null:
		_action_icon_lbl.visible = false
		_action_icon_lbl.text = ""
	var act: Variant = frame.get("action")
	var action_col := Color("#93c5fd")
	if act is Dictionary:
		if act.get("terminate") is Dictionary:
			var term := TcgUtils.as_dict(act.get("terminate"))
			var reason := TcgUtils.as_nonempty_string(term.get("reason"))
			_action_label.text = (_tr("replay.terminated_reason", "Match Terminated (%s)") % reason) if reason != "" else _tr("replay.terminated", "Match Terminated")
			action_col = Color("#fde68a")
		else:
			var seat_idx := TcgUtils.as_int(act.get("seatIndex", 0), -1)
			var intent: Variant = act.get("intent")
			var kind := "CONCEDE" if TcgUtils.as_bool(act.get("concede", false)) else (TcgUtils.as_string(intent.get("kind", "action")) if intent is Dictionary else "action")
			_action_label.text = (_tr("replay.system_action", "System -> %s") % kind) if seat_idx < 0 else (_tr("replay.seat_action", "P%d -> %s") % [seat_idx + 1, kind])
	else:
		_action_label.text = _tr("replay.initial_state", "Initial Match State")
	_action_label.add_theme_color_override("font_color", action_col)
	_action_label.tooltip_text = _action_label.text

	_surface.render_projection(proj, i18n, assets, cosmetics, [], {})
	_inspector.update_match_state(proj, false, 0)
	if focus_key != "":
		var restored := _surface.get_card_view(focus_key)
		if restored != null and restored.is_visible_in_tree():
			restored.grab_focus()

func _on_entity_hovered(entity: Dictionary, meta: Dictionary) -> void:
	if _frames.is_empty():
		return
	var proj := TcgUtils.as_dict(_frames[_current_index].get("projection"))
	_inspector.inspect_card(TcgUtils.as_string(proj.get("packId", "")), entity, meta)
