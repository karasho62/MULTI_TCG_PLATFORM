# Frontend Development Guidelines

> Architecture and coding guidelines for the thin server-driven Godot 4.3 desktop tabletop client (`godot-client/`).

---

## Architecture Overview

See [README.md](../../../README.md) and [CONTEXT.md](../../../CONTEXT.md) for the workspace overview and domain glossary.

- `godot-client/` is a thin, game-agnostic Godot 4.3 tabletop renderer with **zero duplicated game rules**.
- All legal actions, zone visibility, prompts, clocks, and outcomes come strictly from the authoritative Nakama server.
- Visual assets (card artwork, sleeves, playmats, SFX) are loaded optionally from local external Asset Packs under `user://asset-packs/<packId>/<setId>/`, falling back cleanly to programmatic `CardView` frames.

## Verification

```bash
GODOT_BIN=~/.local/bin/godot43 npm run test:godot
```
