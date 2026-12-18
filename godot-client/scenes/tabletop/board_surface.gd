class_name BoardSurface
extends Control

## Pluggable tabletop viewport seam.
## Stage 1A implements CardTableSurface (1v1, 2v2 Team, 3-4P FFA Ring);
## Final milestone plugs in HexBattlefieldSurface without changing Lobby/Session/Inspector/Replay.

signal entity_hovered(entity: Dictionary, meta: Dictionary)
signal entity_clicked(entity: Dictionary, meta: Dictionary)
signal action_triggered(intent: Dictionary)
signal team_target_clicked(team_id: String)
signal targeting_started(from_global: Vector2, color: Color)
signal targeting_moved(target_global: Vector2)
signal targeting_ended()

func render_projection(
	_projection: Dictionary,
	_i18n: TcgI18n,
	_assets: PackAssetLoader,
	_cosmetics: CosmeticsManager,
	_selected_refs: Array,
	_highlight_candidate_ids: Dictionary,
	_prompt_active: bool = false
) -> void:
	pass
