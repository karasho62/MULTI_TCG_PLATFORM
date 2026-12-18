class_name PackAssetLoader
extends RefCounted

## Loads script-free ClientPack presentation metadata (manifest, board, card catalog)
## and caches external local artwork textures from user://asset-packs/<namespace>/<artKey>.
## Zero hardcoded card IDs, zero hardcoded SHA-256 digests, zero client script execution.

signal textures_cleared

const MAX_IMAGE_DIM := 2048
const TEXT_RENDER_PREFIX := "MultiTCG.local-render"

var max_texture_cache_entries: int = 256
var _cache_order: Array[String] = []
var _packs: Dictionary = {} # packId -> clientPack dict
var _texture_cache: Dictionary = {} # cacheKey -> Texture2D | null
var asset_root: String = "user://asset-packs"

func register_client_pack(client_pack: Dictionary) -> bool:
	var manifest := TcgUtils.as_dict(client_pack.get("manifest"))
	var pack_id := TcgUtils.as_nonempty_string(manifest.get("packId"))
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

func _cards(pack_id: String) -> Dictionary:
	var catalog := TcgUtils.as_dict(get_pack(pack_id).get("catalog"))
	return TcgUtils.as_dict(catalog.get("cards"))

func get_card_meta(pack_id: String, card_id: String) -> Dictionary:
	return TcgUtils.as_dict(_cards(pack_id).get(card_id))

func list_cards(pack_id: String) -> Array:
	var cards := _cards(pack_id)
	var ids: Array[String] = []
	for id in cards:
		if TcgUtils.as_nonempty_string(id) != "" and cards[id] is Dictionary:
			ids.append(id)
	ids.sort()
	var out: Array = []
	for id in ids:
		out.append(cards[id])
	return out

static func is_safe_path_component(segment: String) -> bool:
	if segment in ["", "<null>", ".", ".."] or "/" in segment or "\\" in segment or ":" in segment:
		return false
	for i in segment.length():
		var code := segment.unicode_at(i)
		if code < 32 or (code >= 127 and code <= 159):
			return false
	return true

static func is_safe_relative_art_key(key: String) -> bool:
	for segment in key.split("/", true):
		if not is_safe_path_component(segment):
			return false
	return key != ""

func get_card_texture(pack_id: String, card_id: String, alt_art_override: String = "") -> Texture2D:
	var manifest := TcgUtils.as_dict(get_pack(pack_id).get("manifest"))
	var ns := TcgUtils.as_nonempty_string(manifest.get("assetNamespace"))
	if ns == "":
		ns = pack_id
	var art_key := alt_art_override.strip_edges()
	if art_key == "":
		art_key = TcgUtils.as_nonempty_string(get_card_meta(pack_id, card_id).get("artKey"))
	if art_key == "":
		art_key = card_id
	if not is_safe_path_component(ns) or not is_safe_relative_art_key(art_key):
		return null

	var root_clean := asset_root.strip_edges()
	if not root_clean.ends_with("://"):
		root_clean = root_clean.trim_suffix("/")
	if root_clean == "":
		return null
	if root_clean.begins_with("user://") or root_clean.begins_with("res://"):
		root_clean = ProjectSettings.globalize_path(root_clean)
	var root_abs := root_clean.simplify_path().trim_suffix("/")
	var cache_key := "%s/%s/%s" % [root_abs, ns, art_key]
	if _texture_cache.has(cache_key):
		_cache_order.erase(cache_key)
	else:
		_texture_cache[cache_key] = _load_texture(root_abs, ns, art_key)
	_cache_order.append(cache_key)
	while _cache_order.size() > maxi(1, max_texture_cache_entries):
		_texture_cache.erase(_cache_order.pop_front())
	return _texture_cache[cache_key]

func _load_texture(root_abs: String, ns: String, art_key: String) -> Texture2D:
	var dir := DirAccess.open(root_abs)
	if dir == null:
		return null
	# simplify_path removes dot segments but does not resolve symbolic links.
	var parent := root_abs.path_join(ns)
	for segment in art_key.split("/"):
		if dir.is_link(parent):
			return null
		parent = parent.path_join(segment)
	for ext in [".png", ".webp", ".jpg"]:
		var candidate_abs := ("%s/%s/%s%s" % [root_abs, ns, art_key, ext]).simplify_path()
		if not candidate_abs.begins_with(root_abs + "/") or dir.is_link(candidate_abs):
			continue
		if not FileAccess.file_exists(candidate_abs):
			continue
		var img := Image.new()
		if img.load(candidate_abs) != OK:
			continue
		if (img.get_width() > 0 and img.get_width() <= MAX_IMAGE_DIM
				and img.get_height() > 0 and img.get_height() <= MAX_IMAGE_DIM):
			var texture := ImageTexture.create_from_image(img)
			if ext == ".jpg" and _has_text_render_comment(candidate_abs):
				texture.set_meta(&"text_render", true)
			return texture
	return null

static func is_text_render(texture: Texture2D) -> bool:
	return texture != null and texture.has_meta(&"text_render")

# Inspect only JPEG header segments, never compressed data or arbitrary embedded strings.
func _has_text_render_comment(path: String) -> bool:
	var file := FileAccess.open(path, FileAccess.READ)
	if file == null:
		return false
	file.big_endian = true
	var length := file.get_length()
	if length < 2 or file.get_16() != 0xffd8:
		return false
	while file.get_position() + 2 <= length:
		if file.get_8() != 0xff:
			return false
		var marker := file.get_8()
		while marker == 0xff and file.get_position() < length:
			marker = file.get_8()
		if marker == 0xff:
			break
		if marker == 0xda or marker == 0xd9: # Start of scan or end of image.
			break
		if marker == 0x01 or (marker >= 0xd0 and marker <= 0xd8):
			continue
		if file.get_position() + 2 > length:
			break
		var size := file.get_16() - 2
		var next := file.get_position() + size
		if size < 0 or next > length:
			break
		if marker == 0xfe and size >= TEXT_RENDER_PREFIX.length():
			if file.get_buffer(TEXT_RENDER_PREFIX.length()) == TEXT_RENDER_PREFIX.to_ascii_buffer():
				return true
		file.seek(next)
	return false

func clear_texture_cache() -> void:
	_texture_cache.clear()
	_cache_order.clear()
	textures_cleared.emit()
