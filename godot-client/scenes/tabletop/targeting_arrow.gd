class_name TargetingArrow
extends Control

## Animated curved quadratic Bezier targeting arrow for attack and effect targeting.

var active: bool = false
var start_pos: Vector2 = Vector2.ZERO
var end_pos: Vector2 = Vector2.ZERO
var arrow_color: Color = TcgThemeFactory.GLOW_ATTACK

func _init() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	set_anchors_preset(Control.PRESET_FULL_RECT)
	z_index = 90

func begin_arrow(from_global: Vector2, color: Color = TcgThemeFactory.GLOW_ATTACK) -> void:
	active = true
	arrow_color = color
	start_pos = from_global - global_position
	end_pos = start_pos
	queue_redraw()

func update_target(to_global: Vector2) -> void:
	if not active:
		return
	end_pos = to_global - global_position
	queue_redraw()

func clear_arrow() -> void:
	active = false
	queue_redraw()

func _draw() -> void:
	if not active or start_pos.distance_to(end_pos) < 8.0:
		return
	var mid := (start_pos + end_pos) * 0.5
	var lift := minf(120.0, start_pos.distance_to(end_pos) * 0.35)
	var ctrl := mid + Vector2(0, -lift)

	var pts := PackedVector2Array()
	var steps := 24
	for i in range(steps + 1):
		var t := float(i) / float(steps)
		var inv := 1.0 - t
		var p := inv * inv * start_pos + 2.0 * inv * t * ctrl + t * t * end_pos
		pts.append(p)

	draw_polyline(pts, Color(arrow_color.r, arrow_color.g, arrow_color.b, 0.30), 10.0, true)
	draw_polyline(pts, arrow_color, 4.0, true)

	# Arrowhead
	var dir := (pts[pts.size() - 1] - pts[pts.size() - 2]).normalized()
	var perp := Vector2(-dir.y, dir.x)
	var tip := end_pos
	var head := PackedVector2Array([
		tip,
		tip - dir * 18.0 + perp * 10.0,
		tip - dir * 18.0 - perp * 10.0,
	])
	draw_colored_polygon(head, arrow_color)
