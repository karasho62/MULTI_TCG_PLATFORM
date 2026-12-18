class_name TcgUtils
extends RefCounted

const _STANDARD_PROJECTION_KEYS := {
	"protocolVersion": true, "schema": true, "topologyOmitted": true,
	"matchId": true, "packId": true, "packVersion": true, "formatId": true,
	"revision": true, "turnNumber": true, "phase": true, "viewer": true,
	"seats": true, "teams": true, "turn": true, "topology": true,
	"zones": true, "combat": true, "trackPositions": true,
	"recentEvents": true, "legalActions": true, "gameOver": true,
}

static func as_dict(val: Variant) -> Dictionary:
	return val if val is Dictionary else {}

static func as_array(val: Variant) -> Array:
	return val if val is Array else []

static func as_string(val: Variant, default_val: String = "") -> String:
	match typeof(val):
		TYPE_STRING, TYPE_INT, TYPE_FLOAT, TYPE_BOOL:
			return str(val)
	return default_val

static func as_nonempty_string(val: Variant) -> String:
	return val if val is String and val != "" else ""

static func as_bool(val: Variant, default_val: bool = false) -> bool:
	if val is bool:
		return val
	if val is int or val is float:
		return val != 0
	return default_val

static func as_int(val: Variant, default_val: int = 0) -> int:
	if val is float:
		return int(val) if is_finite(val) else default_val
	if val is int or (val is String and val.is_valid_int()):
		return int(val)
	return default_val

static func ref_id(ref: Variant) -> String:
	return as_nonempty_string(as_dict(ref).get("entityId"))

static func ref_generation(ref: Variant) -> int:
	return as_int(as_dict(ref).get("generation"))

static func ref_key(ref: Variant) -> String:
	var id := ref_id(ref)
	return "%s#%d" % [id, ref_generation(ref)] if id != "" else ""

static func same_entity_ref(a: Variant, b: Variant) -> bool:
	var id := ref_id(a)
	return id != "" and id == ref_id(b) and ref_generation(a) == ref_generation(b)

static func is_entity_hidden(entity: Variant) -> bool:
	var d := as_dict(entity)
	return as_bool(d.get("hidden")) or as_string(d.get("orientation")) == "face_down"

static func projection_teams(projection: Dictionary) -> Array:
	var teams := as_array(projection.get("teams"))
	if not teams.is_empty():
		return teams
	var seats := as_array(projection.get("seats"))
	var by_team := {}
	for i in seats.size():
		var seat := as_dict(seats[i])
		var idx := as_int(seat.get("seatIndex"), i)
		var team_id := as_nonempty_string(seat.get("teamId"))
		if team_id == "":
			team_id = "seat-%d" % idx
		if not by_team.has(team_id):
			by_team[team_id] = {"teamId": team_id, "seats": [], "leaderSeat": idx}
		by_team[team_id].seats.append(idx)
	return by_team.values()

static func team_id_of_seat(teams: Array, seat_idx: int) -> String:
	for team in teams:
		if team is Dictionary:
			for seat in as_array(team.get("seats")):
				if as_int(seat, -2) == seat_idx:
					var team_id := as_nonempty_string(team.get("teamId"))
					return team_id if team_id != "" else "seat-%d" % seat_idx
	return "seat-%d" % seat_idx

static func is_zone_concealed(projection: Dictionary, zone: Dictionary) -> bool:
	# Both the declared zone and the recipient view can restrict a face.
	var z_id := as_nonempty_string(zone.get("zoneId"))
	var visibility := [as_nonempty_string(zone.get("visibility"))]
	if z_id != "":
		for spec in as_array(as_dict(projection.get("topology")).get("cardZones")):
			if spec is Dictionary and as_nonempty_string(spec.get("zoneId")) == z_id:
				visibility.append(as_nonempty_string(spec.get("visibility")))
				break
	if "hidden" in visibility:
		return true
	for v in visibility:
		if not (v in ["", "public", "hidden", "owner_only", "team"]):
			return true
	if "owner_only" not in visibility and "team" not in visibility:
		return false
	var viewer := as_dict(projection.get("viewer"))
	var seat := as_int(viewer.get("seatIndex"), -1)
	if viewer.get("kind") != "seat" or seat < 0:
		return true
	var owner := as_int(zone.get("ownerSeat"), -1)
	var scope := as_nonempty_string(zone.get("ownerScope"))
	var zone_team := as_nonempty_string(zone.get("teamId"))
	var is_team_scoped := scope == "team" or (scope == "" and owner < 0 and zone_team != "")
	if not is_team_scoped and seat == owner:
		return false
	if "owner_only" in visibility and not is_team_scoped:
		return true
	var teams := projection_teams(projection)
	var team := zone_team if zone_team != "" else (team_id_of_seat(teams, owner) if owner >= 0 else "")
	return team == "" or team != team_id_of_seat(teams, seat)

static func find_projection_entity(projection: Dictionary, ref: Dictionary) -> Dictionary:
	for z in as_array(projection.get("zones", [])):
		if not (z is Dictionary):
			continue
		var found := _find_in_entities(as_array(z.get("entities")), ref)
		if not found.is_empty():
			var zone_concealed := is_zone_concealed(projection, z)
			var hit: Dictionary = {"hidden": true} if zone_concealed else found["entity"]
			return {
				"entity": hit,
				"zoneId": as_string(z.get("zoneId")),
				"isAttachment": found["isAttachment"],
				"parentHidden": found["parentHidden"],
				"zoneConcealed": zone_concealed,
			}
	return {}

static func _find_in_entities(entities: Array, ref: Dictionary, inside_attachment: bool = false, parent_hidden: bool = false, depth: int = 0) -> Dictionary:
	if depth > 8:
		return {}
	for entity in entities:
		if not entity is Dictionary:
			continue
		if same_entity_ref(entity.get("ref"), ref):
			return {
				"entity": {"hidden": true} if parent_hidden else entity,
				"isAttachment": inside_attachment,
				"parentHidden": parent_hidden,
			}
		var attachments := as_array(entity.get("attachments"))
		if not attachments.is_empty():
			var hit := _find_in_entities(attachments, ref, true, parent_hidden or is_entity_hidden(entity), depth + 1)
			if not hit.is_empty():
				return hit
	return {}

static func escape_bbcode(text: String) -> String:
	return text.replace("[", "[lb]")

static func count_action_targets(act: Dictionary) -> int:
	return (as_array(act.get("validTargetRefs")).size()
		+ as_array(act.get("validTargetTeams")).size()
		+ as_array(act.get("validTargetSeats")).size())

static func is_targeted_action(act: Dictionary) -> bool:
	return count_action_targets(act) > 0

static func build_action_intent(act: Dictionary, smart_auto_pay: bool = true) -> Dictionary:
	var intent := {"kind": as_string(act.get("intentKind"))}
	var action_id := as_nonempty_string(act.get("actionId"))
	if action_id != "":
		intent["actionId"] = action_id
	intent.merge(as_dict(act.get("payload")), false)
	if act.get("sourceRef") is Dictionary:
		intent["sourceRef"] = act["sourceRef"]
	var zone := as_nonempty_string(act.get("targetZoneId"))
	if zone != "":
		intent["targetZoneId"] = zone
	if act.get("requiresCost") is Dictionary:
		var cost: Dictionary = act["requiresCost"]
		if smart_auto_pay or not as_bool(cost.get("allowManualOverride"), true):
			intent["paymentRefs"] = as_array(cost.get("suggestedRefs")).duplicate()
	return intent

static func is_loopback_url(url: String) -> bool:
	var lower := url.to_lower()
	if not lower.begins_with("http://") and not lower.begins_with("https://"):
		return false
	var authority := lower.get_slice("://", 1).get_slice("/", 0).get_slice("?", 0).get_slice("#", 0)
	for host in ["localhost", "127.0.0.1", "[::1]"]:
		if authority == host:
			return true
		if authority.begins_with(host + ":"):
			var port := authority.substr(host.length() + 1)
			return port.is_valid_int() and port.to_int() > 0 and port.to_int() <= 65535
	return false

static func _clone_variant(val: Variant) -> Variant:
	if val is Dictionary:
		return (val as Dictionary).duplicate(true)
	if val is Array:
		return (val as Array).duplicate(true)
	return val

static func _zone_compound_key(z: Dictionary) -> String:
	var sep := String.chr(31)
	var seat_str := str(as_int(z.get("ownerSeat"))) if z.has("ownerSeat") and z.get("ownerSeat") != null else ""
	return as_string(z.get("zoneId")) + sep + as_string(z.get("ownerScope")) + sep + seat_str + sep + as_string(z.get("teamId"))

static func expand_replay_chunk(chunk: Dictionary) -> Array:
	var raw_frames := as_array(chunk.get("frames"))
	if raw_frames.is_empty():
		return []
	var has_chunk_topology := chunk.has("topology") and chunk.get("topology") != null
	var out: Array = []
	for item in raw_frames:
		if not (item is Dictionary and (item as Dictionary).get("projection") is Dictionary):
			continue
		var f := item as Dictionary
		var proj := as_dict(f.get("projection")).duplicate(true)
		if not proj.has("topology") and has_chunk_topology:
			proj["topology"] = _clone_variant(chunk.get("topology"))
			proj.erase("topologyOmitted")
		var act: Variant = as_dict(f.get("action")).duplicate(true) if f.get("action") is Dictionary else null
		out.append({
			"stepIndex": as_int(f.get("stepIndex")),
			"totalSteps": as_int(f.get("totalSteps")),
			"action": act,
			"projection": proj,
		})
	var delta_frames := as_array(chunk.get("deltaFrames"))
	if delta_frames.is_empty():
		return out
	var prev_proj: Dictionary = (out[out.size() - 1] as Dictionary)["projection"]
	for d_item in delta_frames:
		var d := as_dict(d_item)
		var removed: Dictionary = {}
		for rz_item in as_array(d.get("removedZones")):
			removed[_zone_compound_key(as_dict(rz_item))] = true
		var changed_zones := as_array(d.get("changedZones"))
		var changed_by_key: Dictionary = {}
		var changed_seen: Dictionary = {}
		for cz_item in changed_zones:
			var cz := as_dict(cz_item)
			changed_by_key[_zone_compound_key(cz)] = cz.duplicate(true)
		var zones: Array = []
		for prev_z_item in as_array(prev_proj.get("zones")):
			var existing := as_dict(prev_z_item)
			var k := _zone_compound_key(existing)
			if removed.has(k):
				continue
			if changed_by_key.has(k):
				zones.append(changed_by_key[k])
				changed_seen[k] = true
			else:
				zones.append(existing.duplicate(true))
		for cz_item in changed_zones:
			var k := _zone_compound_key(as_dict(cz_item))
			if not changed_seen.has(k):
				zones.append(changed_by_key[k])
				changed_seen[k] = true
		var next_proj: Dictionary = {
			"protocolVersion": as_string(prev_proj.get("protocolVersion")),
			"matchId": as_string(prev_proj.get("matchId")),
			"packId": as_string(prev_proj.get("packId")),
			"packVersion": as_string(prev_proj.get("packVersion")),
			"formatId": as_string(prev_proj.get("formatId")),
			"revision": as_int(d.get("revision")),
			"turnNumber": as_int(d.get("turnNumber")),
			"phase": as_string(d.get("phase")),
			"viewer": as_dict(prev_proj.get("viewer")).duplicate(true),
			"seats": as_array(d.get("seatsChanged")).duplicate(true) if d.get("seatsChanged") is Array else as_array(prev_proj.get("seats")).duplicate(true),
			"turn": as_dict(d.get("turn")).duplicate(true),
			"zones": zones,
			"combat": as_dict(d.get("combat")).duplicate(true) if d.get("combat") is Dictionary else null,
			"recentEvents": as_array(d.get("recentEvents")).duplicate(true),
			"legalActions": as_dict(d.get("legalActions")).duplicate(true) if d.get("legalActions") is Dictionary else null,
			"gameOver": as_dict(d.get("gameOver")).duplicate(true) if d.get("gameOver") is Dictionary else null,
		}
		if prev_proj.has("topology"):
			next_proj["topology"] = _clone_variant(prev_proj.get("topology"))
		elif has_chunk_topology:
			next_proj["topology"] = _clone_variant(chunk.get("topology"))
		if prev_proj.has("schema") and prev_proj.get("schema") != null:
			next_proj["schema"] = prev_proj.get("schema")
		if d.has("teamsChanged") and d.get("teamsChanged") is Array:
			next_proj["teams"] = as_array(d.get("teamsChanged")).duplicate(true)
		elif prev_proj.has("teams") and prev_proj.get("teams") is Array:
			next_proj["teams"] = as_array(prev_proj.get("teams")).duplicate(true)
		if d.has("trackPositions") and d.get("trackPositions") is Dictionary:
			next_proj["trackPositions"] = as_dict(d.get("trackPositions")).duplicate(true)
		if d.get("customFields") is Dictionary:
			var custom := as_dict(d.get("customFields"))
			for ck in custom.keys():
				var ks := as_string(ck)
				if ks == "" or ks == "__proto__" or _STANDARD_PROJECTION_KEYS.has(ks):
					continue
				next_proj[ks] = _clone_variant(custom.get(ck))
		var d_act: Variant = as_dict(d.get("action")).duplicate(true) if d.get("action") is Dictionary else null
		out.append({
			"stepIndex": as_int(d.get("stepIndex")),
			"totalSteps": as_int(d.get("totalSteps")),
			"action": d_act,
			"projection": next_proj,
		})
		prev_proj = next_proj
	return out

static func should_bypass_scene_shortcuts(vp: Viewport, open_options: Array = [], allow_text_edit: bool = false) -> bool:
	for opt in open_options:
		if opt is OptionButton:
			var pop: PopupMenu = (opt as OptionButton).get_popup()
			if pop != null and pop.visible:
				return true
		elif opt is Window and (opt as Window).visible:
			return true
	if vp == null:
		return false
	var focus_owner: Control = vp.gui_get_focus_owner()
	if focus_owner == null:
		return false
	if not allow_text_edit:
		if focus_owner is LineEdit or focus_owner is TextEdit or focus_owner is SpinBox or focus_owner is OptionButton or focus_owner is ItemList or focus_owner.get_parent() is SpinBox:
			return true
	var p: Node = focus_owner
	while p != null:
		if p is Popup or p is AcceptDialog:
			return true
		p = p.get_parent()
	return false
