# Frontend Development Guidelines

> Architecture and coding guidelines for the thin server-driven Godot 4.3 desktop tabletop client (`godot-client/`).

---

## Architecture Overview

See [README.md](../../../README.md) and [CONTEXT.md](../../../CONTEXT.md) for the workspace overview and domain glossary.

- `godot-client/` is a thin, game-agnostic Godot 4.3 tabletop renderer with **zero duplicated game rules**.
- All legal actions, zone visibility, prompts, clocks, and outcomes come strictly from the authoritative Nakama server.
- Visual assets (card artwork, sleeves, playmats, SFX) are loaded optionally from local external Asset Packs under `user://asset-packs/<assetNamespace>/<artKey>.<extension>`, falling back cleanly to programmatic `CardView` frames.

## Public field rows and inspection

- Read the ordered `front_row` and `back_row` entries from `projection.topology.cardZones`. Match public projected zones by ID and ownership. Fall back to `battle` and `battlefield` only when the topology declares no field anchors. A field ID such as `hand` or `base` must not render a second time in the conventional layout.
- Normalize JSON seat numbers before checking membership. Godot can deserialize a seat as a float, and array membership distinguishes float and integer values.
- Use the full entity reference for targeting and inspection. Clear private previews, including enlarged images, when changing views or losing visibility. Check both topology and projected zone visibility with `TcgUtils.is_zone_concealed`. A hidden zone or parent also conceals nested attachments, including in prompts.
- Use `PackAssetLoader` for optional images. Namespace defaults to pack ID, and art key defaults to card ID. Prefer PNG, then WebP, then JPG. A local texture only proves that the file decodes. Marked text-only JPEGs use a `MultiTCG.local-render` comment. Leave missing artwork playable and refresh previews after clearing textures.
- Exercise the rendered surface, target input, Deck Lab and inspection using generic fixtures. Compare the visible entity references before and after a replay or perspective switch. File counts alone cannot confirm that a player sees the intended cards.

## Verification

```bash
GODOT_BIN=~/.local/bin/godot43 npm run test:godot
```
