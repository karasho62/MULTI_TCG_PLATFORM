class_name PackAssetLoader
extends RefCounted

## Loads script-free ClientPack presentation metadata (manifest, board, card catalog)
## and caches external local artwork textures from user://asset-packs/<namespace>/<artKey>.
## Zero hardcoded card IDs, zero hardcoded SHA-256 digests, zero client script execution.

signal textures_cleared
signal texture_ready(pack_id: String, card_id: String)

const MIN_IMAGE_DIM := 48
const MAX_IMAGE_DIM := 2048
const MAX_IMAGE_FILE_BYTES := 16777216
const MAX_PACK_FILE_BYTES := 33554432
const TEXT_RENDER_PREFIX := "MultiTCG.local-render"

var max_texture_cache_entries: int = 256
var max_texture_cache_bytes: int = 268435456
var max_miss_cache_entries: int = 256
var max_registered_packs: int = 16
var _packs: Dictionary = {} # packId -> clientPack dict
var _pack_lru: Array[String] = []
var _texture_cache: Dictionary = {} # cacheKey -> Texture2D (insertion-ordered LRU)
var _texture_byte_sizes: Dictionary = {} # cacheKey -> estimated RGBA8 byte size
var _texture_cache_bytes: int = 0
var _miss_cache: Dictionary = {} # cacheKey -> true (isolated negative cache)
var asset_root: String = "user://asset-packs"
var _preload_queue: Array[Dictionary] = []
var _preload_queued_keys: Dictionary = {}
var _preload_generation: int = 0
var _preload_pump_running: bool = false

func register_client_pack(client_pack: Dictionary) -> bool:
	var manifest := TcgUtils.as_dict(client_pack.get("manifest"))
	var pack_id := TcgUtils.as_nonempty_string(manifest.get("packId"))
	if pack_id == "":
		return false
	if client_pack.has("catalog"):
		var catalog: Variant = client_pack.get("catalog")
		if not (catalog is Dictionary):
			return false
		if (catalog as Dictionary).has("cards") and not ((catalog as Dictionary).get("cards") is Dictionary):
			return false
	_packs[pack_id] = client_pack
	_pack_lru.erase(pack_id)
	_pack_lru.append(pack_id)
	while _pack_lru.size() > maxi(1, max_registered_packs):
		var old_pid: String = _pack_lru.pop_front()
		_packs.erase(old_pid)
	return true

func unregister_pack(pack_id: String) -> void:
	_packs.erase(pack_id)
	_pack_lru.erase(pack_id)
	_preload_generation += 1
	var kept: Array[Dictionary] = []
	for item in _preload_queue:
		if TcgUtils.as_string(item.get("pack_id")) == pack_id:
			_preload_queued_keys.erase(TcgUtils.as_string(item.get("cache_key")))
		else:
			kept.append(item)
	_preload_queue = kept

func get_preload_queue_size() -> int:
	return _preload_queue.size()

func queue_pack_art_preload(pack_id: String, card_ids: Array, batch_size: int = 4) -> void:
	if pack_id == "" or card_ids.is_empty():
		return
	for cid in card_ids:
		var card_id := TcgUtils.as_nonempty_string(cid)
		if card_id == "":
			continue
		var cache_key := "%s|%s|" % [pack_id, card_id]
		if _texture_cache.has(cache_key) or _preload_queued_keys.has(cache_key):
			continue
		_preload_queued_keys[cache_key] = true
		_preload_queue.append({"pack_id": pack_id, "card_id": card_id, "cache_key": cache_key})
	if _preload_queue.is_empty() or _preload_pump_running:
		return
	var loop := Engine.get_main_loop()
	if loop is SceneTree:
		_pump_preload_queue(_preload_generation, maxi(1, batch_size))

func process_preload_batch(max_count: int = 4) -> int:
	var processed := 0
	var limit := maxi(1, max_count)
	var gen := _preload_generation
	while processed < limit and not _preload_queue.is_empty():
		if gen != _preload_generation:
			break
		var item: Dictionary = _preload_queue.pop_front()
		var cache_key := TcgUtils.as_string(item.get("cache_key"))
		_preload_queued_keys.erase(cache_key)
		var pid := TcgUtils.as_string(item.get("pack_id"))
		var cid := TcgUtils.as_string(item.get("card_id"))
		if pid == "" or cid == "" or not _packs.has(pid):
			continue
		var tex := get_card_texture(pid, cid)
		processed += 1
		if gen == _preload_generation and tex != null:
			texture_ready.emit(pid, cid)
	return processed

func _pump_preload_queue(gen: int, batch_size: int) -> void:
	_preload_pump_running = true
	var tree := Engine.get_main_loop() as SceneTree
	if tree == null:
		_preload_pump_running = false
		return
	await tree.process_frame
	while gen == _preload_generation and not _preload_queue.is_empty():
		process_preload_batch(batch_size)
		if gen != _preload_generation or _preload_queue.is_empty():
			break
		await tree.process_frame
	_preload_pump_running = false

func get_texture_cache_bytes() -> int:
	return _texture_cache_bytes

func load_client_pack_file(file_path: String) -> Dictionary:
	if not FileAccess.file_exists(file_path):
		push_warning("Client pack file not found: %s" % file_path)
		return {}
	var file := FileAccess.open(file_path, FileAccess.READ)
	if file == null:
		push_warning("Failed to open client pack file: %s" % file_path)
		return {}
	if file.get_length() > MAX_PACK_FILE_BYTES:
		push_warning("Client pack file exceeds %d bytes: %s" % [MAX_PACK_FILE_BYTES, file_path])
		return {}
	var raw := file.get_as_text()
	var parsed: Variant = JSON.parse_string(raw)
	if parsed is Dictionary and register_client_pack(parsed):
		return parsed
	push_warning("Invalid client pack JSON structure: %s" % file_path)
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
	if not root_clean.begins_with("user://") and not root_clean.begins_with("res://") and not root_clean.is_absolute_path():
		root_clean = "user://" + root_clean
	if root_clean.begins_with("user://") or root_clean.begins_with("res://"):
		root_clean = ProjectSettings.globalize_path(root_clean)
	var root_abs := root_clean.simplify_path().trim_suffix("/")
	var cache_key := "%s/%s/%s" % [root_abs, ns, art_key]
	if _texture_cache.has(cache_key):
		var cached_tex: Texture2D = _texture_cache[cache_key]
		_texture_cache.erase(cache_key)
		_texture_cache[cache_key] = cached_tex
		return cached_tex
	if _miss_cache.has(cache_key):
		_miss_cache.erase(cache_key)
		_miss_cache[cache_key] = true
		return null
	var loaded := _load_texture(root_abs, ns, art_key)
	if loaded != null:
		var tex_bytes := maxi(1, loaded.get_width() * loaded.get_height() * 4)
		_texture_cache[cache_key] = loaded
		_texture_byte_sizes[cache_key] = tex_bytes
		_texture_cache_bytes += tex_bytes
		while _texture_cache.size() > maxi(1, max_texture_cache_entries) or (max_texture_cache_bytes > 0 and _texture_cache.size() > 1 and _texture_cache_bytes > max_texture_cache_bytes):
			var oldest_key: Variant = _texture_cache.keys()[0]
			_texture_cache.erase(oldest_key)
			_texture_cache_bytes = maxi(0, _texture_cache_bytes - TcgUtils.as_int(_texture_byte_sizes.get(oldest_key, 0)))
			_texture_byte_sizes.erase(oldest_key)
		return loaded
	_miss_cache[cache_key] = true
	while _miss_cache.size() > maxi(1, max_miss_cache_entries):
		var oldest_miss: Variant = _miss_cache.keys()[0]
		_miss_cache.erase(oldest_miss)
	return null

func _load_texture(root_abs: String, ns: String, art_key: String) -> Texture2D:
	var parent_dir := DirAccess.open(root_abs.get_base_dir())
	if parent_dir != null and parent_dir.is_link(root_abs.get_file()):
		return null
	var dir := DirAccess.open(root_abs)
	if dir == null:
		return null
	# simplify_path removes dot segments but does not resolve symbolic links.
	var parent := root_abs.path_join(ns)
	for segment in art_key.split("/"):
		if dir.is_link(parent):
			return null
		parent = parent.path_join(segment)
	for ext in [".png", ".webp", ".jpg", ".jpeg"]:
		var candidate_abs := ("%s/%s/%s%s" % [root_abs, ns, art_key, ext]).simplify_path()
		if not candidate_abs.begins_with(root_abs + "/") or dir.is_link(candidate_abs):
			continue
		if not FileAccess.file_exists(candidate_abs):
			continue
		var size_probe := FileAccess.open(candidate_abs, FileAccess.READ)
		if size_probe == null:
			continue
		var file_len := size_probe.get_length()
		size_probe.close()
		if file_len <= 0 or file_len > MAX_IMAGE_FILE_BYTES:
			continue
		var header_dims := _peek_image_dimensions(candidate_abs, ext)
		if header_dims != Vector2i.ZERO:
			if (header_dims.x < MIN_IMAGE_DIM or header_dims.x > MAX_IMAGE_DIM
					or header_dims.y < MIN_IMAGE_DIM or header_dims.y > MAX_IMAGE_DIM):
				continue
		var img := Image.new()
		if img.load(candidate_abs) != OK:
			continue
		if (img.get_width() >= MIN_IMAGE_DIM and img.get_width() <= MAX_IMAGE_DIM
				and img.get_height() >= MIN_IMAGE_DIM and img.get_height() <= MAX_IMAGE_DIM):
			var texture := ImageTexture.create_from_image(img)
			if ext in [".jpg", ".jpeg"] and _has_text_render_comment(candidate_abs):
				texture.set_meta(&"text_render", true)
			return texture
	return null

func _peek_image_dimensions(path: String, ext: String) -> Vector2i:
	var file := FileAccess.open(path, FileAccess.READ)
	if file == null:
		return Vector2i.ZERO
	var length := file.get_length()
	if ext == ".png":
		if length < 24:
			return Vector2i.ZERO
		file.big_endian = true
		var sig := file.get_buffer(8)
		if sig != PackedByteArray([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]):
			return Vector2i.ZERO
		var ihdr_len := file.get_32()
		var ihdr_tag := file.get_buffer(4)
		if ihdr_len < 8 or ihdr_tag != "IHDR".to_ascii_buffer():
			return Vector2i.ZERO
		return Vector2i(int(file.get_32()), int(file.get_32()))
	if ext in [".jpg", ".jpeg"]:
		if length < 4:
			return Vector2i.ZERO
		file.big_endian = true
		if file.get_16() != 0xffd8:
			return Vector2i.ZERO
		while file.get_position() + 2 <= length:
			if file.get_8() != 0xff:
				break
			var marker := file.get_8()
			while marker == 0xff and file.get_position() < length:
				marker = file.get_8()
			if marker == 0xff or marker == 0xda or marker == 0xd9:
				break
			if marker == 0x01 or (marker >= 0xd0 and marker <= 0xd8):
				continue
			if file.get_position() + 2 > length:
				break
			var size := file.get_16() - 2
			var next := file.get_position() + size
			if size < 0 or next > length:
				break
			if marker in [0xc0, 0xc1, 0xc2, 0xc3] and size >= 5:
				file.get_8() # precision
				var h := int(file.get_16())
				var w := int(file.get_16())
				return Vector2i(w, h)
			file.seek(next)
	if ext == ".webp":
		if length < 25:
			return Vector2i.ZERO
		file.big_endian = false
		if file.get_buffer(4) != "RIFF".to_ascii_buffer():
			return Vector2i.ZERO
		file.get_32()
		if file.get_buffer(4) != "WEBP".to_ascii_buffer():
			return Vector2i.ZERO
		var chunk_id := file.get_buffer(4).get_string_from_ascii()
		var chunk_size := file.get_32()
		if chunk_id == "VP8 " and length >= 30 and chunk_size >= 10:
			file.get_buffer(3)
			if file.get_buffer(3) == PackedByteArray([0x9d, 0x01, 0x2a]):
				return Vector2i(int(file.get_16()) & 0x3fff, int(file.get_16()) & 0x3fff)
		elif chunk_id == "VP8L" and length >= 25 and chunk_size >= 5:
			if file.get_8() == 0x2f:
				var bits := int(file.get_32())
				return Vector2i((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
		elif chunk_id == "VP8X" and length >= 30 and chunk_size >= 10:
			file.get_32() # flags
			var w0 := int(file.get_8())
			var w1 := int(file.get_8())
			var w2 := int(file.get_8())
			var h0 := int(file.get_8())
			var h1 := int(file.get_8())
			var h2 := int(file.get_8())
			return Vector2i(1 + w0 + (w1 << 8) + (w2 << 16), 1 + h0 + (h1 << 8) + (h2 << 16))
	return Vector2i.ZERO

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
		var marker_prefix := TEXT_RENDER_PREFIX + ".v1:"
		if marker_prefix == "":
			return false
		if marker == 0xfe and size >= marker_prefix.length():
			var comment_bytes := file.get_buffer(size)
			var comment_str := comment_bytes.get_string_from_utf8()
			if comment_str.begins_with(marker_prefix):
				var tail := comment_str.substr(marker_prefix.length()).strip_edges()
				if tail != "":
					return true
		file.seek(next)
	return false

func clear_texture_cache() -> void:
	_preload_generation += 1
	_preload_queue.clear()
	_preload_queued_keys.clear()
	_texture_cache.clear()
	_texture_byte_sizes.clear()
	_texture_cache_bytes = 0
	_miss_cache.clear()
	textures_cleared.emit()
