class_name CosmeticsManager
extends RefCounted

## Manages persistent user visual preferences: Square-Cards mode, playmat, sleeves,
## locale, custom local asset-pack root, and audio mute state.

signal cosmetics_changed

const SETTINGS_PATH := "user://tabletop_settings.cfg"

var locale: String = "en"
var square_cards_mode: bool = false
var playmat_id: String = "midnight_grid"
var sleeve_id: String = "obsidian_hex"
var smart_auto_pay: bool = true
var sfx_muted: bool = false
var custom_asset_root: String = "user://asset-packs"

func load_settings() -> void:
	var cfg := ConfigFile.new()
	if cfg.load(SETTINGS_PATH) != OK:
		return
	locale = str(cfg.get_value("ui", "locale", "en"))
	square_cards_mode = bool(cfg.get_value("ui", "square_cards_mode", false))
	playmat_id = str(cfg.get_value("cosmetics", "playmat_id", "midnight_grid"))
	sleeve_id = str(cfg.get_value("cosmetics", "sleeve_id", "obsidian_hex"))
	smart_auto_pay = bool(cfg.get_value("gameplay", "smart_auto_pay", true))
	sfx_muted = bool(cfg.get_value("audio", "sfx_muted", false))
	custom_asset_root = str(cfg.get_value("assets", "root", "user://asset-packs"))

func save_settings() -> void:
	var cfg := ConfigFile.new()
	cfg.set_value("ui", "locale", locale)
	cfg.set_value("ui", "square_cards_mode", square_cards_mode)
	cfg.set_value("cosmetics", "playmat_id", playmat_id)
	cfg.set_value("cosmetics", "sleeve_id", sleeve_id)
	cfg.set_value("gameplay", "smart_auto_pay", smart_auto_pay)
	cfg.set_value("audio", "sfx_muted", sfx_muted)
	cfg.set_value("assets", "root", custom_asset_root)
	cfg.save(SETTINGS_PATH)
	cosmetics_changed.emit()

func set_square_cards(enabled: bool) -> void:
	square_cards_mode = enabled
	save_settings()

func set_playmat(id: String) -> void:
	if TcgThemeFactory.PLAYMAT_THEMES.has(id):
		playmat_id = id
		save_settings()

func set_sleeve(id: String) -> void:
	if TcgThemeFactory.SLEEVE_THEMES.has(id):
		sleeve_id = id
		save_settings()

func get_playmat() -> Dictionary:
	return TcgThemeFactory.PLAYMAT_THEMES.get(playmat_id, TcgThemeFactory.PLAYMAT_THEMES["midnight_grid"])

func get_sleeve() -> Dictionary:
	return TcgThemeFactory.SLEEVE_THEMES.get(sleeve_id, TcgThemeFactory.SLEEVE_THEMES["obsidian_hex"])
