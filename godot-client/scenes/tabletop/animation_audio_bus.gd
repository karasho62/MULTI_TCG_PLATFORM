class_name AnimationAudioBus
extends Control

## Non-blocking Tween toast banners (Burst / Link / Turn Start / Damage) +
## lightweight procedural tabletop SFX with mute toggle.

const MAX_BANNER_QUEUE := 6
const MAX_SFX_PLAYERS := 3

var cosmetics: CosmeticsManager:
	set(val):
		if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
		cosmetics = val
		if cosmetics != null:
			cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
var _banner_tween: Tween
var _banner: PanelContainer
var _banner_label: Label
var _sfx_player: AudioStreamPlayer
var _sfx_pool: Array[AudioStreamPlayer] = []
var _sfx_cursor: int = 0
var _banner_queue: Array[Dictionary] = []
var _banner_active: bool = false
var last_cue: Dictionary = {}
var cue_count: int = 0

func _init() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	set_anchors_preset(Control.PRESET_FULL_RECT)
	z_index = 100

	_banner = PanelContainer.new()
	_banner.visible = false
	_banner.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_banner.anchor_left = 0.15
	_banner.anchor_right = 0.85
	_banner.anchor_top = 0.38
	_banner.anchor_bottom = 0.56
	_banner.grow_vertical = Control.GROW_DIRECTION_BOTH
	_banner.custom_minimum_size = Vector2(0, roundi(56.0 * maxf(1.0, TcgThemeFactory.ui_scale)))
	_banner_label = Label.new()
	_banner_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_banner_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_banner_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_banner_label.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	_banner_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(22))
	_banner_label.add_theme_color_override("font_color", Color.WHITE)
	_banner.add_child(_banner_label)
	add_child(_banner)

	for _i in range(MAX_SFX_PLAYERS):
		var player := AudioStreamPlayer.new()
		add_child(player)
		_sfx_pool.append(player)
	_sfx_player = _sfx_pool[0]

func _notification(what: int) -> void:
	if what == NOTIFICATION_ENTER_TREE:
		if cosmetics != null and not cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			cosmetics.cosmetics_changed.connect(_on_cosmetics_changed)
	elif what == NOTIFICATION_EXIT_TREE:
		if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
	if what == NOTIFICATION_EXIT_TREE or (what == NOTIFICATION_VISIBILITY_CHANGED and not is_visible_in_tree()):
		if _banner_tween != null and _banner_tween.is_valid():
			_banner_tween.kill()
		_banner_tween = null
		_banner_active = false
		_banner_queue.clear()
		if _banner != null:
			_banner.visible = false
			_banner.modulate = Color.WHITE

func _on_cosmetics_changed() -> void:
	if _banner != null:
		_banner.custom_minimum_size = Vector2(0, roundi(56.0 * maxf(1.0, TcgThemeFactory.ui_scale)))
	if _banner_label != null:
		_banner_label.add_theme_font_size_override("font_size", TcgThemeFactory.scaled_font(22))
	if cosmetics != null and cosmetics.reduced_motion and _banner != null and _banner.visible:
		if _banner_tween != null and _banner_tween.is_valid():
			_banner_tween.kill()
		_banner_tween = null
		_banner.modulate = Color.WHITE
		if is_inside_tree():
			_banner_tween = create_tween()
			_banner_tween.tween_interval(0.9)
			_banner_tween.tween_callback(_on_banner_finished)

func show_banner(text: String, accent: Color = TcgThemeFactory.BORDER_ACCENT) -> void:
	if is_inside_tree() and _banner_active:
		if _banner_label != null and _banner_label.text == text and _banner_queue.is_empty():
			return
		if not _banner_queue.is_empty() and TcgUtils.as_string(_banner_queue.back().get("text", "")) == text:
			return
		if _banner_queue.size() < MAX_BANNER_QUEUE:
			_banner_queue.append({"text": text, "accent": accent})
		return
	_display_banner(text, accent)

func _display_banner(text: String, accent: Color) -> void:
	_banner_label.text = text
	_banner.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color(TcgThemeFactory.panel_bg(), 0.94), accent, 10, 2, 10),
	)
	if _banner_tween != null and _banner_tween.is_valid():
		_banner_tween.kill()
	_banner_tween = null
	_banner.visible = true
	var reduced := cosmetics != null and cosmetics.reduced_motion
	if not is_inside_tree():
		_banner_active = false
		_banner.modulate = Color.WHITE
		return
	_banner_active = true
	if reduced:
		_banner.modulate = Color.WHITE
		_banner_tween = create_tween()
		_banner_tween.tween_interval(0.9)
		_banner_tween.tween_callback(_on_banner_finished)
		return
	_banner.modulate = Color(1, 1, 1, 0)
	_banner_tween = create_tween()
	_banner_tween.tween_property(_banner, "modulate:a", 1.0, 0.14)
	_banner_tween.tween_interval(0.75)
	_banner_tween.tween_property(_banner, "modulate:a", 0.0, 0.25)
	_banner_tween.tween_callback(_on_banner_finished)

func _on_banner_finished() -> void:
	_banner_active = false
	_banner.visible = false
	_banner.modulate = Color.WHITE
	if not _banner_queue.is_empty() and is_inside_tree() and is_visible_in_tree():
		var next: Dictionary = _banner_queue.pop_front()
		_display_banner(TcgUtils.as_string(next.get("text", "")), next.get("accent", TcgThemeFactory.BORDER_ACCENT))

static func compute_tone_volume_db(pct: int) -> float:
	var clamped := clampi(pct, 1, 100)
	return -14.0 + linear_to_db(float(clamped) / 100.0)

func should_play_tone() -> bool:
	return cosmetics == null or (not cosmetics.sfx_muted and cosmetics.sfx_volume_pct > 0)

func play_turn_chime() -> void:
	play_tone(640.0, 0.08, "turn")

func play_attack_cue() -> void:
	play_tone(340.0, 0.09, "attack")

func play_prompt_cue() -> void:
	play_tone(520.0, 0.07, "prompt")

func play_tone(freq_hz: float = 520.0, duration_sec: float = 0.07, cue_kind: String = "tone") -> void:
	if not should_play_tone():
		return
	var pct := clampi(cosmetics.sfx_volume_pct, 1, 100) if cosmetics != null else 100
	var vol_db := compute_tone_volume_db(pct)
	last_cue = {"kind": cue_kind, "freq_hz": freq_hz, "duration_sec": duration_sec, "volume_db": vol_db}
	cue_count += 1
	if not is_inside_tree() or DisplayServer.get_name() == "headless" or _sfx_pool.is_empty():
		return
	var player: AudioStreamPlayer = null
	for candidate in _sfx_pool:
		if not candidate.playing:
			player = candidate
			break
	if player == null:
		player = _sfx_pool[_sfx_cursor % _sfx_pool.size()]
		_sfx_cursor = (_sfx_cursor + 1) % _sfx_pool.size()
	var gen := AudioStreamGenerator.new()
	gen.mix_rate = 22050.0
	gen.buffer_length = duration_sec + 0.05
	player.stream = gen
	player.volume_db = vol_db
	player.play()
	var pb := player.get_stream_playback() as AudioStreamGeneratorPlayback
	if pb == null:
		return
	var frames := int(gen.mix_rate * duration_sec)
	for i in range(frames):
		var t := float(i) / gen.mix_rate
		var env := 1.0 - (float(i) / float(max(1, frames)))
		var sample := sin(TAU * freq_hz * t) * 0.35 * env
		pb.push_frame(Vector2(sample, sample))
