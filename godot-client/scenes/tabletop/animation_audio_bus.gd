class_name AnimationAudioBus
extends Control

## Non-blocking Tween toast banners (Burst / Link / Turn Start / Damage) +
## lightweight procedural tabletop SFX with mute toggle.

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

func _init() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	set_anchors_preset(Control.PRESET_FULL_RECT)
	z_index = 100

	_banner = PanelContainer.new()
	_banner.visible = false
	_banner.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_banner.anchor_left = 0.15
	_banner.anchor_right = 0.85
	_banner.anchor_top = 0.42
	_banner.anchor_bottom = 0.52
	_banner_label = Label.new()
	_banner_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	_banner_label.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_banner_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_banner_label.vertical_alignment = VERTICAL_ALIGNMENT_CENTER
	_banner_label.add_theme_font_size_override("font_size", 22)
	_banner_label.add_theme_color_override("font_color", Color.WHITE)
	_banner.add_child(_banner_label)
	add_child(_banner)

	_sfx_player = AudioStreamPlayer.new()
	add_child(_sfx_player)

func _notification(what: int) -> void:
	if what == NOTIFICATION_EXIT_TREE:
		if cosmetics != null and cosmetics.cosmetics_changed.is_connected(_on_cosmetics_changed):
			cosmetics.cosmetics_changed.disconnect(_on_cosmetics_changed)
	if what == NOTIFICATION_EXIT_TREE or (what == NOTIFICATION_VISIBILITY_CHANGED and not is_visible_in_tree()):
		if _banner_tween != null and _banner_tween.is_valid():
			_banner_tween.kill()
		_banner_tween = null
		if _banner != null:
			_banner.visible = false
			_banner.modulate = Color.WHITE

func _on_cosmetics_changed() -> void:
	if cosmetics != null and cosmetics.reduced_motion and _banner != null and _banner.visible:
		if _banner_tween != null and _banner_tween.is_valid():
			_banner_tween.kill()
		_banner_tween = null
		_banner.modulate = Color.WHITE
		if is_inside_tree():
			_banner_tween = create_tween()
			_banner_tween.tween_interval(0.9)
			_banner_tween.tween_callback(func() -> void: _banner.visible = false)

func show_banner(text: String, accent: Color = TcgThemeFactory.BORDER_ACCENT) -> void:
	_banner_label.text = text
	_banner.add_theme_stylebox_override(
		"panel",
		TcgThemeFactory.make_panel_style(Color(0.06, 0.09, 0.16, 0.92), accent, 10, 2, 10),
	)
	if _banner_tween != null and _banner_tween.is_valid():
		_banner_tween.kill()
	_banner.visible = true
	var reduced := cosmetics != null and cosmetics.reduced_motion
	if not is_inside_tree():
		_banner.modulate = Color.WHITE
		return
	if reduced:
		_banner.modulate = Color.WHITE
		_banner_tween = create_tween()
		_banner_tween.tween_interval(0.9)
		_banner_tween.tween_callback(func() -> void: _banner.visible = false)
		return
	_banner.modulate = Color(1, 1, 1, 0)
	_banner_tween = create_tween()
	_banner_tween.tween_property(_banner, "modulate:a", 1.0, 0.14)
	_banner_tween.tween_interval(0.75)
	_banner_tween.tween_property(_banner, "modulate:a", 0.0, 0.25)
	_banner_tween.tween_callback(func() -> void: _banner.visible = false)

func play_tone(freq_hz: float = 520.0, duration_sec: float = 0.07) -> void:
	if cosmetics != null and cosmetics.sfx_muted:
		return
	if not is_inside_tree() or DisplayServer.get_name() == "headless":
		return
	var gen := AudioStreamGenerator.new()
	gen.mix_rate = 22050.0
	gen.buffer_length = duration_sec + 0.05
	_sfx_player.stream = gen
	_sfx_player.volume_db = -14.0
	_sfx_player.play()
	var pb := _sfx_player.get_stream_playback() as AudioStreamGeneratorPlayback
	if pb == null:
		return
	var frames := int(gen.mix_rate * duration_sec)
	for i in range(frames):
		var t := float(i) / gen.mix_rate
		var env := 1.0 - (float(i) / float(max(1, frames)))
		var sample := sin(TAU * freq_hz * t) * 0.35 * env
		pb.push_frame(Vector2(sample, sample))
