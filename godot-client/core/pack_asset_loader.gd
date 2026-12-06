class_name PackAssetLoader
extends RefCounted

## Loads script-free ClientPack presentation metadata (manifest, board, card catalog)
## and caches external local artwork textures from user://asset-packs/<namespace>/<artKey>.
## Zero hardcoded card IDs, zero hardcoded SHA-256 digests, zero client script execution.

var _packs: Dictionary = {} # packId -> clientPack dict
var _texture_cache: Dictionary = {} # cacheKey -> Texture2D | null
var asset_root: String = "user://asset-packs"

func register_client_pack(client_pack: Dictionary) -> bool:
	var manifest: Variant = client_pack.get("manifest")
	if not (manifest is Dictionary):
		return false
	var pack_id: String = str(manifest.get("packId", ""))
	if pack_id == "":
		return false
	_packs[pack_id] = client_pack
	return true

func load_client_pack_file(file_path: String) -> Dictionary:
	if not FileAccess.file_exists(file_path):
		return {}
	var raw := FileAccess.get_file_as_string(file_path)
	var parsed: Variant = JSON.parse_string(raw)
	if parsed is Dictionary:
		register_client_pack(parsed)
		return parsed
	return {}

func get_pack(pack_id: String) -> Dictionary:
	return _packs.get(pack_id, {})

func get_card_meta(pack_id: String, card_id: String) -> Dictionary:
	var pack: Dictionary = _packs.get(pack_id, {})
	var catalog: Variant = pack.get("catalog")
	if catalog is Dictionary:
		var cards: Variant = catalog.get("cards")
		if cards is Dictionary and cards.has(card_id):
			return cards[card_id]
	return {}

func list_cards(pack_id: String) -> Array:
	var pack: Dictionary = _packs.get(pack_id, {})
	var catalog: Variant = pack.get("catalog")
	if catalog is Dictionary:
		var cards: Variant = catalog.get("cards")
		if cards is Dictionary:
			var cards_dict: Dictionary = cards
			var out: Array = []
			var keys: Array = cards_dict.keys()
			keys.sort()
			for k in keys:
				out.append(cards_dict[k])
			return out
	return []

func get_card_texture(pack_id: String, card_id: String, alt_art_override: String = "") -> Texture2D:
	var meta := get_card_meta(pack_id, card_id)
	var pack: Dictionary = _packs.get(pack_id, {})
	var manifest: Dictionary = pack.get("manifest", {})
	var ns: String = str(manifest.get("assetNamespace", pack_id))
	var art_key: String = alt_art_override if alt_art_override != "" else str(meta.get("artKey", card_id))
	var cache_key := "%s/%s" % [ns, art_key]
	if _texture_cache.has(cache_key):
		return _texture_cache[cache_key]

	var tex: Texture2D = null
	var exts := [".png", ".webp", ".jpg"]
	for ext in exts:
		var candidate := "%s/%s/%s%s" % [asset_root, ns, art_key, ext]
		var global_path := ProjectSettings.globalize_path(candidate) if candidate.begins_with("user://") or candidate.begins_with("res://") else candidate
		if FileAccess.file_exists(global_path):
			var img := Image.new()
			if img.load(global_path) == OK:
				tex = ImageTexture.create_from_image(img)
				break
	_texture_cache[cache_key] = tex
	return tex

func clear_texture_cache() -> void:
	_texture_cache.clear()
