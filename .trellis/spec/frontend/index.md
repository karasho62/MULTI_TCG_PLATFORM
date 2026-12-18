# Frontend Development Guidelines

> Architecture and coding guidelines for the thin server-driven Godot 4.3 desktop tabletop client (`godot-client/`).

---

## Architecture Overview

See [README.md](../../../README.md) and [CONTEXT.md](../../../CONTEXT.md) for the workspace overview and domain glossary.

- `godot-client/` is a thin, game-agnostic Godot 4.3 tabletop renderer with **zero duplicated game rules**.
- All legal actions, zone visibility, prompts, clocks, and outcomes come strictly from the authoritative Nakama server.
- Optional card artwork is loaded from local external Asset Packs under `user://asset-packs/<assetNamespace>/<artKey>.<extension>`, falling back cleanly to programmatic `CardView` frames (playmats/sleeves use programmatic `TcgThemeFactory` themes and SFX uses procedural `AnimationAudioBus`).

## Public field rows and inspection

- Read the ordered `front_row` and `back_row` entries from `projection.topology.cardZones`, filtering to non-empty `zoneId` and public visibility (`""` or `"public"`). Match public projected zones by ID and ownership (`seat`, `team`, or `shared` in a dedicated shared band). Fall back to `battle` and `battlefield` only when the topology declares no public field anchors. A field ID such as `hand` or `base` must not render a second time in the conventional layout, and `hand_panel.visible` must follow hand visibility. Stack multi-row compact opponent panels vertically to prevent horizontal clipping on 2v2 and 3-4P FFA layouts.
- Normalize JSON seat numbers before checking membership (`TcgUtils.as_int`) and normalize optional string fields (`visibility`, `ownerScope`, `teamId`) via `TcgUtils.as_nonempty_string`.
- Use the full entity reference for targeting and inspection. Clear private previews, including enlarged images (`close_art_dialog`), when locking interaction, hiding views, switching pages, changing `matchId`, or losing visibility. Check both topology and projected zone visibility with `TcgUtils.is_zone_concealed` (respecting team-scoped vs seat-scoped `owner_only` and rejecting empty `{}` zones). A hidden zone or parent also conceals nested attachments, including in prompts; `PromptOverlay` and `InspectorPanel` may display visible server-provided `candidateMeta` (e.g. deck search/peek) only when not `hidden: true` and not concealed in `projection.zones`.
- Use `PackAssetLoader` for optional images. Namespace defaults to pack ID, and art key defaults to card ID. Prefer PNG, then WebP, then JPG. A local texture only proves that the file decodes. Marked text-only JPEGs use a `MultiTCG.local-render` comment (skipping JPEG standalone markers `0x01`, `0xd0..0xd8` and `0xff` fill bytes). Leave missing artwork playable and refresh previews (`textures_cleared -> refresh_locale`) after clearing textures.
- Exercise the rendered surface, target input, Deck Lab and inspection using generic fixtures. Compare the visible entity references before and after a replay or perspective switch. File counts alone cannot confirm that a player sees the intended cards.

## Session Renewal, Chunked Replay & Bot-First UX

- `TcgSession` handles single-flight JWT renewal (`refresh_session()` -> `session_refreshed`) via `/v2/account/session/refresh` with in-place `/v2/account/authenticate/device?create=true` fallback (without resetting match state or emitting `authenticated`), preserves `refresh_token` and reschedules reconnects with jitter on transient network/5xx errors, exposes `call_rpc_seq` / `last_error_req_id` for scoped error handling, supports proactive expiry skew checks (`is_token_expiring_soon`), HTTP 401 single retry, concurrent RPC coalescing, and non-destructive hotseat reconnect sync (`OP_SYNC` without `hotseat_switch_pending`).
- `ReplayPlayerScene` fetches `tcg_replay_frames` in 50-frame chunks (`includeLegalActions: false, compactTopology: true`), re-attaches chunk-level `topology` onto frame projections, appends chunks progressively while waiting cleanly at chunk boundaries when `_loading_chunks` is true, guards stale async callbacks and `rpc_error` responses via `_load_seq` / `call_rpc_seq`, handles `terminate` / `seatIndex < 0` frames cleanly, and prefers `summary.seatCount` over `participants.size()`.
- `TabletopScene` shows a localized waiting-for-opponent/bot banner (`table.waiting_opponent`) when `gameOver == null` and a seat viewer's `legalActions` has neither `prompt` nor `actions`. Live bot tests wait for an active human prompt, action, or terminal state before asserting opening interaction.
- `TcgThemeFactory.FACTION_COLORS` maps explicit `black` and `brown` entries alongside core colors; `CardView` resets `_hover_tween`, `scale`, and pointer/drag flags on reuse; `InspectorPanel` displays bonus (`apBonus`/`hpBonus`) and generic pack stats; `DeckLabScene` pre-indexes searchable card entries on `load_pack()` and responsively sizes `_catalog_grid.columns` to viewport width.

## Verification

```bash
GODOT_BIN=~/.local/bin/godot43 npm run test:godot
```
