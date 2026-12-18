# Domain Glossary — Multi-TCG Platform Engine

Core platform terminology shared across the engine, SDK, server host, and Godot client. All terms are game-agnostic.

- **Core Engine (`MULTI_TCG_PLATFORM`)**: The IP-free runtime kernel, composable SDK, Nakama server host, and Godot tabletop client. Contains zero commercial card-game rules, text, or artwork.
- **Game Pack (External Module)**: A self-contained staged/mounted pack under `packs/<packId>/` (indexed by `packs/index.json`) containing `manifest.json`, `board.json`, `catalog.json`, `client-pack.json`, and compiled `rules.es5.js` (with formats declared in `manifest.json` and inline `LocalizedText` `en`/`ja`/`zh` strings).
- **Client Asset Pack**: Optional local card-artwork directory loaded by Godot from `user://asset-packs/<assetNamespace>/<artKey>.{png,webp,jpg}` (`assetNamespace` defaults to `packId`; `artKey` defaults to `cardId`). Missing artwork falls back cleanly to programmatic `CardView` frames, while playmats/sleeves are programmatic (`TcgThemeFactory`) and SFX is procedural (`AnimationAudioBus`).
- **Format Policy**: Rule parameters for a play environment—seat count, team composition, turn schedule (`alternating_seat`, `simultaneous_team`, `n_pattern_team`), room kind (`single_table` vs `team_series`), banlists, and optional stat/cost overrides for custom/rebalanced formats.
- **Zone Topology & Visibility**: Declarative board definition assigning each zone an owner scope (`seat`, `team`, or `shared`) and visibility (`public`, `team`, `owner_only`, or `hidden`).
- **Seat Ring**: Circular table topology supporting clockwise/counterclockwise turn flow, mid-match seat elimination, and immediate left/right neighbor adjacency queries.
- **Team Series Room**: A platform-level multiplayer lobby grouping `K` parallel 1v1 authoritative matches (`2on2` or `3on3`) with aggregate team scoring and cross-table teammate spectating.
- **Hotseat Room**: A single-client multi-seat authoritative Nakama match allowing one developer or player to switch active seat perspectives (`Seat 1..N`) inside one window for rapid rule and deck testing.
- **EntityRef**: `{ entityId, generation }` immutable identity that increments `generation` on zone transitions so stale targets never silently resolve against a recreated object.
- **Replay Stream**: Compact ordered event log recorded by the authoritative host for deterministic visual playback and step-by-step rewind inside the Godot tabletop renderer.
- **Pack Studio (Admin Portal)**: Local 100% IP-free developer workbench and lightweight Nakama ops dashboard (`tools/admin-portal`, `npm run studio`) that discovers and manages external Game Packs through a generic plugin contract.
- **Pack Studio Plugin Contract (`studio.config.json`)**: Optional per-pack descriptor declaring inbox paths, card/art fetchers, deterministic rule compilers, audit scripts, and build/test commands so game-specific tooling stays strictly inside each external Game Pack.
- **Authoring Draft & Provenance Digest**: Versioned per-card authoring record (`unparsed` / `draft` / `needs_review` / `verified` / `blocked`) linking an immutable SHA-256 source digest of printed card facts to declarative/script rules and `manualOverrides` locks that automated re-generation must never silently overwrite.
- **Platform Compatibility Contract (`engineCompat`)**: Explicit `protocolVersion` (`tcg-platform-v1`) and `minSdkVersion` (`SDK_API_VERSION`) metadata validated at pack build time and audited by the Upgrade Doctor to keep Nakama, Godot, SDK, and external Game Packs independently upgradeable.
