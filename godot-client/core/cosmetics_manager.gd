class_name CosmeticsManager
extends RefCounted

## Manages persistent user visual preferences: Square-Cards mode, playmat, sleeves,
## locale, custom local asset-pack root, and audio mute state.

signal cosmetics_changed

const SETTINGS_PATH := "user://tabletop_settings.cfg"
const CONNECTION_PRESETS: PackedStringArray = ["localhost", "remote", "custom"]

var settings_path: String = SETTINGS_PATH
var last_save_error: int = OK

var locale: String = "en"
var square_cards_mode: bool = false
var reduced_motion: bool = false
var playmat_id: String = "midnight_grid"
var sleeve_id: String = "obsidian_hex"
var smart_auto_pay: bool = true
var sfx_muted: bool = false
var sfx_volume_pct: int = 100
var ui_scale: float = 1.0
var high_contrast_mode: bool = false
var custom_asset_root: String = "user://asset-packs"
var connection_preset: String = "localhost"
var remote_url: String = ""

func _reset_defaults() -> void:
	locale = "en"
	square_cards_mode = false
	reduced_motion = false
	playmat_id = "midnight_grid"
	sleeve_id = "obsidian_hex"
	smart_auto_pay = true
	sfx_muted = false
	custom_asset_root = "user://asset-packs"
	connection_preset = "localhost"
	remote_url = ""
	sfx_volume_pct = 100
	ui_scale = 1.0
	high_contrast_mode = false
	TcgThemeFactory.apply_cosmetics(self)

static func _sanitize_remote_url(raw_url: String) -> String:
	var cleaned := raw_url.strip_edges()
	while cleaned.length() > 1 and cleaned.ends_with("/") and not cleaned.ends_with("://"):
		cleaned = cleaned.trim_suffix("/")
	if cleaned == "" or cleaned.length() > 256:
		return ""
	for i in cleaned.length():
		var code := cleaned.unicode_at(i)
		if code <= 32 or (code >= 127 and code <= 159):
			return ""
	var lower := cleaned.to_lower()
	if lower.begins_with("https://"):
		cleaned = "https://" + cleaned.substr(8)
	elif lower.begins_with("http://"):
		cleaned = "http://" + cleaned.substr(7)
	else:
		return ""
	if "?" in cleaned or "#" in cleaned:
		return ""
	var authority := cleaned.get_slice("://", 1).get_slice("/", 0)
	if authority == "" or "@" in authority:
		return ""
	return cleaned

static func _sanitize_asset_root(raw_path: String) -> String:
	var cleaned := raw_path.strip_edges()
	while cleaned.length() > 1 and cleaned.ends_with("/") and not cleaned.ends_with("://"):
		cleaned = cleaned.trim_suffix("/")
	if cleaned == "":
		return "user://asset-packs"
	for i in cleaned.length():
		var code := cleaned.unicode_at(i)
		if code < 32 or (code >= 127 and code <= 159):
			return "user://asset-packs"
	var check_body := cleaned
	if check_body.begins_with("user://"):
		check_body = check_body.substr(7)
	elif check_body.begins_with("res://"):
		check_body = check_body.substr(6)
	for seg in check_body.replace("\\", "/").split("/", false):
		if seg == "..":
			return "user://asset-packs"
	return cleaned

func load_settings() -> void:
	_reset_defaults()
	var cfg := ConfigFile.new()
	if cfg.load(settings_path) != OK:
		return
	var loc := TcgUtils.as_nonempty_string(cfg.get_value("ui", "locale", "en")).strip_edges().to_lower()
	var pm := TcgUtils.as_nonempty_string(cfg.get_value("cosmetics", "playmat_id", "midnight_grid"))
	var sl := TcgUtils.as_nonempty_string(cfg.get_value("cosmetics", "sleeve_id", "obsidian_hex"))
	locale = loc if TcgI18n.LOCALES.has(loc) else "en"
	playmat_id = pm if TcgThemeFactory.PLAYMAT_THEMES.has(pm) else "midnight_grid"
	sleeve_id = sl if TcgThemeFactory.SLEEVE_THEMES.has(sl) else "obsidian_hex"
	square_cards_mode = TcgUtils.as_bool(cfg.get_value("ui", "square_cards_mode", false))
	reduced_motion = TcgUtils.as_bool(cfg.get_value("ui", "reduced_motion", false))
	ui_scale = clampf(float(cfg.get_value("ui", "ui_scale", 1.0)), 0.85, 1.5)
	high_contrast_mode = TcgUtils.as_bool(cfg.get_value("ui", "high_contrast_mode", false))
	smart_auto_pay = TcgUtils.as_bool(cfg.get_value("gameplay", "smart_auto_pay", true), true)
	sfx_muted = TcgUtils.as_bool(cfg.get_value("audio", "sfx_muted", false))
	sfx_volume_pct = clampi(TcgUtils.as_int(cfg.get_value("audio", "sfx_volume_pct", 100), 100), 0, 100)
	TcgThemeFactory.apply_cosmetics(self)
	custom_asset_root = _sanitize_asset_root(TcgUtils.as_nonempty_string(cfg.get_value("assets", "root", "")))
	var cp := TcgUtils.as_nonempty_string(cfg.get_value("connection", "preset", "localhost")).strip_edges().to_lower()
	connection_preset = cp if CONNECTION_PRESETS.has(cp) else "localhost"
	remote_url = _sanitize_remote_url(TcgUtils.as_nonempty_string(cfg.get_value("connection", "remote_url", "")))

func save_settings() -> void:
	var cfg := ConfigFile.new()
	cfg.set_value("ui", "locale", locale)
	cfg.set_value("ui", "square_cards_mode", square_cards_mode)
	cfg.set_value("ui", "reduced_motion", reduced_motion)
	cfg.set_value("cosmetics", "playmat_id", playmat_id)
	cfg.set_value("cosmetics", "sleeve_id", sleeve_id)
	cfg.set_value("gameplay", "smart_auto_pay", smart_auto_pay)
	cfg.set_value("audio", "sfx_muted", sfx_muted)
	cfg.set_value("assets", "root", custom_asset_root)
	cfg.set_value("connection", "preset", connection_preset)
	cfg.set_value("ui", "ui_scale", clampf(ui_scale, 0.85, 1.5))
	cfg.set_value("ui", "high_contrast_mode", high_contrast_mode)
	cfg.set_value("audio", "sfx_volume_pct", clampi(sfx_volume_pct, 0, 100))
	cfg.set_value("connection", "remote_url", remote_url)
	last_save_error = cfg.save(settings_path)
	if last_save_error != OK:
		push_warning("Failed to save settings to %s (err=%d)" % [settings_path, last_save_error])
		return
	cosmetics_changed.emit()

func set_square_cards(enabled: bool) -> void:
	if square_cards_mode == enabled:
		return
	square_cards_mode = enabled
	save_settings()

func set_reduced_motion(enabled: bool) -> void:
	if reduced_motion == enabled:
		return
	reduced_motion = enabled
	save_settings()

func set_sfx_muted(enabled: bool) -> void:
	if sfx_muted == enabled:
		return
	sfx_muted = enabled
	save_settings()

func set_smart_auto_pay(enabled: bool) -> void:
	if smart_auto_pay == enabled:
		return
	smart_auto_pay = enabled
	save_settings()

func set_playmat(id: String) -> void:
	if TcgThemeFactory.PLAYMAT_THEMES.has(id) and playmat_id != id:
		playmat_id = id
		save_settings()

func set_sleeve(id: String) -> void:
	if TcgThemeFactory.SLEEVE_THEMES.has(id) and sleeve_id != id:
		sleeve_id = id
		save_settings()

func set_sfx_volume(pct: int) -> void:
	var clamped := clampi(pct, 0, 100)
	if sfx_volume_pct == clamped:
		return
	sfx_volume_pct = clamped
	save_settings()

func set_ui_scale(scale_val: float) -> void:
	var clamped := clampf(scale_val, 0.85, 1.5)
	if is_equal_approx(ui_scale, clamped):
		return
	ui_scale = clamped
	TcgThemeFactory.apply_cosmetics(self)
	save_settings()

func set_high_contrast(enabled: bool) -> void:
	if high_contrast_mode == enabled:
		return
	high_contrast_mode = enabled
	TcgThemeFactory.apply_cosmetics(self)
	save_settings()

func set_custom_asset_root(path: String) -> void:
	var cleaned := _sanitize_asset_root(path)
	if custom_asset_root == cleaned:
		return
	custom_asset_root = cleaned
	save_settings()

func reset_defaults() -> void:
	_reset_defaults()
	save_settings()

func set_connection(preset: String, url: String = "") -> void:
	var next_preset := preset.strip_edges().to_lower()
	if not CONNECTION_PRESETS.has(next_preset):
		next_preset = "localhost"
	var sanitized := _sanitize_remote_url(url)
	var next_url := sanitized if sanitized != "" else remote_url
	if connection_preset == next_preset and remote_url == next_url:
		return
	connection_preset = next_preset
	remote_url = next_url
	save_settings()

func get_playmat() -> Dictionary:
	return TcgThemeFactory.PLAYMAT_THEMES.get(playmat_id, TcgThemeFactory.PLAYMAT_THEMES["midnight_grid"])

func get_sleeve() -> Dictionary:
	return TcgThemeFactory.SLEEVE_THEMES.get(sleeve_id, TcgThemeFactory.SLEEVE_THEMES["obsidian_hex"])
