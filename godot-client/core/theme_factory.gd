class_name TcgThemeFactory
extends RefCounted

## Modern high-craft dark-slate TCG visual styling palette and stylebox helpers.

const BG_OBSIDIAN := Color("#0a0f18")
const BG_PLAYMAT := Color("#0f1726")
const BG_PANEL := Color("#131d2f")
const BG_PANEL_ELEVATED := Color("#1a2740")
const BORDER_SUBTLE := Color("#263854")
const BORDER_ACCENT := Color("#38bdf8")
const TEXT_PRIMARY := Color("#f1f5f9")
const TEXT_MUTED := Color("#94a3b8")
const GLOW_LEGAL := Color("#22c55e")
const GLOW_LINK := Color("#f59e0b")
const GLOW_ATTACK := Color("#ef4444")
const GLOW_SHIELD := Color("#38bdf8")

static var ui_scale: float = 1.0
static var high_contrast: bool = false

static func apply_cosmetics(cosmetics: Variant) -> void:
	if cosmetics == null:
		ui_scale = 1.0
		high_contrast = false
		return
	var next_scale: Variant = cosmetics.get("ui_scale")
	ui_scale = clampf(float(next_scale), 0.85, 1.5) if (next_scale is float or next_scale is int) else 1.0
	var next_hc: Variant = cosmetics.get("high_contrast_mode")
	high_contrast = bool(next_hc) if next_hc != null else false

static func border_subtle() -> Color:
	return Color("#cbd5e1") if high_contrast else BORDER_SUBTLE

static func text_muted() -> Color:
	return Color("#f1f5f9") if high_contrast else TEXT_MUTED

static func panel_bg() -> Color:
	return Color("#080d16") if high_contrast else BG_PANEL

static func scaled_font(base_size: int) -> int:
	return clampi(int(round(float(base_size) * clampf(ui_scale, 0.85, 1.5))), 10, 32)

static func color_luminance(c: Color) -> float:
	return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b

static func contrast_text_for_bg(bg: Color) -> Color:
	return Color("#0f1726") if color_luminance(bg) > 0.45 else Color.WHITE

const FACTION_COLORS: Dictionary = {
	"blue": Color("#1d4ed8"),
	"azure": Color("#0284c7"),
	"green": Color("#15803d"),
	"emerald": Color("#059669"),
	"red": Color("#b91c1c"),
	"crimson": Color("#be123c"),
	"white": Color("#cbd5e1"),
	"ivory": Color("#e2e8f0"),
	"purple": Color("#7e22ce"),
	"yellow": Color("#ca8a04"),
	"black": Color("#64748b"),
	"brown": Color("#92400e"),
	"colorless": Color("#475569"),
}

const PLAYMAT_THEMES: Dictionary = {
	"midnight_grid": {"name": "Midnight Tactical", "bg": Color("#0c1322"), "zone": Color("#132038"), "border": Color("#243b5e")},
	"orbital_slate": {"name": "Orbital Slate", "bg": Color("#0d151d"), "zone": Color("#162330"), "border": Color("#2f4a62")},
	"crimson_foundry": {"name": "Crimson Foundry", "bg": Color("#180d14"), "zone": Color("#281520"), "border": Color("#54283e")},
	"emerald_sanctuary": {"name": "Emerald Sanctuary", "bg": Color("#0b1814"), "zone": Color("#132a22"), "border": Color("#245242")},
}

const SLEEVE_THEMES: Dictionary = {
	"obsidian_hex": {"name": "Obsidian Hex", "bg": Color("#162033"), "border": Color("#38bdf8"), "crest": "◆"},
	"imperial_gold": {"name": "Imperial Gold", "bg": Color("#261c0f"), "border": Color("#f59e0b"), "crest": "✦"},
	"crimson_crest": {"name": "Crimson Crest", "bg": Color("#2b1218"), "border": Color("#f43f5e"), "crest": "❖"},
	"emerald_rune": {"name": "Emerald Rune", "bg": Color("#10261e"), "border": Color("#10b981"), "crest": "◈"},
}

static func faction_color(color_name: String) -> Color:
	var key := color_name.to_lower()
	return FACTION_COLORS.get(key, FACTION_COLORS["colorless"])

static func make_panel_style(
	bg: Color = BG_PANEL,
	border: Color = BORDER_SUBTLE,
	radius: int = 8,
	border_width: int = 1,
	pad: int = 8
) -> StyleBoxFlat:
	var eff_bg := panel_bg() if (high_contrast and bg == BG_PANEL) else bg
	var eff_border := border_subtle() if (high_contrast and border == BORDER_SUBTLE) else border
	var eff_bw := maxi(border_width, 2) if high_contrast else border_width
	var box := StyleBoxFlat.new()
	box.bg_color = eff_bg
	box.border_color = eff_border
	box.set_border_width_all(eff_bw)
	box.set_corner_radius_all(radius)
	box.set_content_margin_all(pad)
	return box

static func make_button_style(bg: Color, border: Color, radius: int = 6) -> StyleBoxFlat:
	var eff_border := border_subtle() if (high_contrast and border == BORDER_SUBTLE) else border
	var box := StyleBoxFlat.new()
	box.bg_color = bg
	box.border_color = eff_border
	box.set_border_width_all(2 if high_contrast else 1)
	box.set_corner_radius_all(radius)
	box.content_margin_left = 12
	box.content_margin_right = 12
	box.content_margin_top = 6
	box.content_margin_bottom = 6
	return box

static func style_button(btn: Button, accent: bool = false) -> void:
	var normal_bg := Color("#1d4ed8") if accent else BG_PANEL_ELEVATED
	var hover_bg := Color("#2563eb") if accent else Color("#243656")
	var border := BORDER_ACCENT if accent else border_subtle()
	btn.add_theme_stylebox_override("normal", make_button_style(normal_bg, border))
	btn.add_theme_stylebox_override("hover", make_button_style(hover_bg, BORDER_ACCENT))
	btn.add_theme_stylebox_override("pressed", make_button_style(normal_bg.darkened(0.2), BORDER_ACCENT))
	btn.add_theme_stylebox_override("hover_pressed", make_button_style(normal_bg.darkened(0.15), BORDER_ACCENT))
	var focus_sb := make_button_style(hover_bg, Color("#fde047") if high_contrast else Color("#f8fafc"), 6)
	focus_sb.set_border_width_all(2)
	focus_sb.set_expand_margin_all(1)
	btn.add_theme_stylebox_override("focus", focus_sb)
	var disabled_sb := make_button_style(panel_bg().darkened(0.15), border_subtle().darkened(0.35))
	btn.add_theme_stylebox_override("disabled", disabled_sb)
	btn.add_theme_color_override("font_color", TEXT_PRIMARY)
	btn.add_theme_color_override("font_focus_color", TEXT_PRIMARY)
	btn.add_theme_color_override("font_disabled_color", text_muted())

static func style_input(edit: LineEdit) -> void:
	var normal_sb := make_button_style(BG_OBSIDIAN, border_subtle(), 6)
	normal_sb.content_margin_left = 10
	normal_sb.content_margin_right = 10
	var focus_sb := make_button_style(BG_OBSIDIAN, Color("#fde047") if high_contrast else Color("#f8fafc"), 6)
	focus_sb.content_margin_left = 10
	focus_sb.content_margin_right = 10
	focus_sb.set_border_width_all(2)
	focus_sb.set_expand_margin_all(1)
	var ro_sb := make_button_style(panel_bg().darkened(0.2), border_subtle().darkened(0.35), 6)
	ro_sb.content_margin_left = 10
	ro_sb.content_margin_right = 10
	edit.add_theme_stylebox_override("normal", normal_sb)
	edit.add_theme_stylebox_override("focus", focus_sb)
	edit.add_theme_stylebox_override("read_only", ro_sb)
	edit.add_theme_color_override("font_color", TEXT_PRIMARY)
	edit.add_theme_color_override("font_placeholder_color", text_muted())
	edit.add_theme_color_override("caret_color", BORDER_ACCENT)

static func style_option(opt: OptionButton) -> void:
	style_button(opt, false)
	var popup := opt.get_popup()
	if popup != null:
		popup.add_theme_stylebox_override("panel", make_panel_style(BG_OBSIDIAN, BORDER_ACCENT, 6, 1, 4))
		popup.add_theme_stylebox_override("hover", make_panel_style(BG_PANEL_ELEVATED, BORDER_ACCENT, 4, 1, 4))
		popup.add_theme_color_override("font_color", TEXT_PRIMARY)
		popup.add_theme_color_override("font_hover_color", TEXT_PRIMARY)
		popup.add_theme_color_override("font_disabled_color", text_muted())
		popup.add_theme_color_override("font_separator_color", text_muted())

static func style_list(list: ItemList) -> void:
	var panel_sb := make_panel_style(BG_OBSIDIAN, border_subtle(), 6, 1, 6)
	var focus_sb := make_panel_style(BG_OBSIDIAN, Color("#fde047") if high_contrast else Color("#f8fafc"), 6, 2, 6)
	focus_sb.set_expand_margin_all(1)
	var sel_sb := make_panel_style(Color("#1d4ed8").darkened(0.25), BORDER_ACCENT, 4, 1, 4)
	var sel_focus_sb := make_panel_style(Color("#1d4ed8"), Color("#fde047") if high_contrast else Color("#f8fafc"), 4, 1, 4)
	var hover_sb := make_panel_style(BG_PANEL_ELEVATED, border_subtle(), 4, 1, 4)
	list.add_theme_stylebox_override("panel", panel_sb)
	list.add_theme_stylebox_override("focus", focus_sb)
	list.add_theme_stylebox_override("selected", sel_sb)
	list.add_theme_stylebox_override("selected_focus", sel_focus_sb)
	list.add_theme_stylebox_override("hovered", hover_sb)
	list.add_theme_color_override("font_color", TEXT_PRIMARY)
	list.add_theme_color_override("font_selected_color", TEXT_PRIMARY)
	list.add_theme_color_override("font_hovered_color", TEXT_PRIMARY)

static func style_check(cb: BaseButton) -> void:
	var focus_sb := make_button_style(BG_PANEL_ELEVATED, Color("#fde047") if high_contrast else Color("#f8fafc"), 6)
	focus_sb.content_margin_left = 6
	focus_sb.content_margin_right = 6
	focus_sb.content_margin_top = 4
	focus_sb.content_margin_bottom = 4
	focus_sb.set_border_width_all(2)
	focus_sb.set_expand_margin_all(1)
	var normal_sb := StyleBoxEmpty.new()
	normal_sb.content_margin_left = 6
	normal_sb.content_margin_right = 6
	normal_sb.content_margin_top = 4
	normal_sb.content_margin_bottom = 4
	var hover_sb := make_button_style(BG_PANEL_ELEVATED, border_subtle(), 6)
	hover_sb.content_margin_left = 6
	hover_sb.content_margin_right = 6
	hover_sb.content_margin_top = 4
	hover_sb.content_margin_bottom = 4
	cb.add_theme_stylebox_override("normal", normal_sb)
	cb.add_theme_stylebox_override("hover", hover_sb)
	cb.add_theme_stylebox_override("pressed", normal_sb)
	cb.add_theme_stylebox_override("hover_pressed", hover_sb)
	cb.add_theme_stylebox_override("focus", focus_sb)
	cb.add_theme_stylebox_override("disabled", normal_sb)
	cb.add_theme_color_override("font_color", TEXT_PRIMARY)
	cb.add_theme_color_override("font_focus_color", TEXT_PRIMARY)
	cb.add_theme_color_override("font_disabled_color", text_muted())

static func make_transparent_focus_style() -> StyleBoxFlat:
	var focus_sb := StyleBoxFlat.new()
	focus_sb.bg_color = Color(0, 0, 0, 0)
	focus_sb.border_color = Color("#fde047") if high_contrast else Color("#f8fafc")
	focus_sb.set_border_width_all(2)
	focus_sb.set_corner_radius_all(4)
	return focus_sb

static func style_dialog(dlg: AcceptDialog) -> void:
	dlg.add_theme_stylebox_override("panel", make_panel_style(panel_bg(), BORDER_ACCENT, 8, 2, 12))
	dlg.add_theme_color_override("title_color", TEXT_PRIMARY)
	var ok_btn := dlg.get_ok_button()
	if ok_btn != null:
		style_button(ok_btn, true)

static func style_text_edit(te: TextEdit) -> void:
	var normal_sb := make_panel_style(BG_OBSIDIAN, border_subtle(), 6, 1, 8)
	var focus_sb := make_panel_style(BG_OBSIDIAN, Color("#fde047") if high_contrast else Color("#f8fafc"), 6, 2, 8)
	var ro_sb := make_panel_style(panel_bg().darkened(0.2), border_subtle().darkened(0.35), 6, 1, 8)
	te.add_theme_stylebox_override("normal", normal_sb)
	te.add_theme_stylebox_override("focus", focus_sb)
	te.add_theme_stylebox_override("read_only", ro_sb)
	te.add_theme_color_override("font_color", TEXT_PRIMARY)
	te.add_theme_color_override("font_readonly_color", TEXT_PRIMARY)
	te.add_theme_color_override("font_placeholder_color", text_muted())
	te.add_theme_color_override("caret_color", BORDER_ACCENT)

static func style_slider(sl: HSlider) -> void:
	var normal_sb := make_panel_style(BG_OBSIDIAN, border_subtle(), 4, 1, 2)
	var focus_sb := make_panel_style(BG_OBSIDIAN, Color("#fde047") if high_contrast else Color("#f8fafc"), 4, 2, 2)
	var area_sb := make_panel_style(BORDER_ACCENT.darkened(0.2), BORDER_ACCENT, 4, 0, 2)
	var area_hi_sb := make_panel_style(BORDER_ACCENT, Color("#f8fafc"), 4, 1, 2)
	sl.add_theme_stylebox_override("slider", normal_sb)
	sl.add_theme_stylebox_override("grabber_area", area_sb)
	sl.add_theme_stylebox_override("grabber_area_highlight", area_hi_sb)
	var on_focus := func() -> void:
		if is_instance_valid(sl):
			sl.add_theme_stylebox_override("slider", focus_sb)
	var on_blur := func() -> void:
		if is_instance_valid(sl):
			sl.add_theme_stylebox_override("slider", normal_sb)
	if not sl.focus_entered.is_connected(on_focus):
		sl.focus_entered.connect(on_focus)
	if not sl.focus_exited.is_connected(on_blur):
		sl.focus_exited.connect(on_blur)
