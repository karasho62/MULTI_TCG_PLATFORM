class_name TcgUtils
extends RefCounted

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
	if val is int or val is float or (val is String and val.is_valid_int()):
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
