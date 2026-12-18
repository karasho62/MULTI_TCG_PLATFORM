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
	var box := StyleBoxFlat.new()
	box.bg_color = bg
	box.border_color = border
	box.set_border_width_all(border_width)
	box.set_corner_radius_all(radius)
	box.set_content_margin_all(pad)
	return box

static func make_button_style(bg: Color, border: Color, radius: int = 6) -> StyleBoxFlat:
	var box := StyleBoxFlat.new()
	box.bg_color = bg
	box.border_color = border
	box.set_border_width_all(1)
	box.set_corner_radius_all(radius)
	box.content_margin_left = 12
	box.content_margin_right = 12
	box.content_margin_top = 6
	box.content_margin_bottom = 6
	return box

static func style_button(btn: Button, accent: bool = false) -> void:
	var normal_bg := Color("#1d4ed8") if accent else BG_PANEL_ELEVATED
	var hover_bg := Color("#2563eb") if accent else Color("#243656")
	var border := BORDER_ACCENT if accent else BORDER_SUBTLE
	btn.add_theme_stylebox_override("normal", make_button_style(normal_bg, border))
	btn.add_theme_stylebox_override("hover", make_button_style(hover_bg, BORDER_ACCENT))
	btn.add_theme_stylebox_override("pressed", make_button_style(normal_bg.darkened(0.2), BORDER_ACCENT))
	btn.add_theme_stylebox_override("hover_pressed", make_button_style(normal_bg.darkened(0.15), BORDER_ACCENT))
	var focus_sb := make_button_style(hover_bg, Color("#f8fafc"), 10)
	focus_sb.set_border_width_all(2)
	btn.add_theme_stylebox_override("focus", focus_sb)
	var disabled_sb := make_button_style(BG_PANEL.darkened(0.15), BORDER_SUBTLE.darkened(0.35))
	btn.add_theme_stylebox_override("disabled", disabled_sb)
	btn.add_theme_color_override("font_color", TEXT_PRIMARY)
	btn.add_theme_color_override("font_focus_color", TEXT_PRIMARY)
	btn.add_theme_color_override("font_disabled_color", TEXT_MUTED)
