# Multi-TCG Platform Engine

A clean, **IP-free, modular tabletop & trading card game engine** built on **TypeScript**, **Nakama 3.34**, and **Godot 4.3**.

## Architecture

This repository contains **only the generic game-agnostic engine** plus one original demonstration pack (`packs/demo-elements`). Specific trading card games or tabletop games are developed and mounted externally as **trusted Game Packs**—keeping game rules, card catalogs, localized text, and artwork cleanly separated from the core engine.

- **`packages/platform-kernel`**: Game-agnostic `GameModule` contract, seat-ring utilities (`validateSeatRing`, `nextActiveSeat`, `orderedPriorityRing`) for 1v1, 2v2 simultaneous & N-pattern teams, and 3–4P FFA clockwise/counterclockwise play, declarative `BoardTopologySpec` (card zones + reserved optional hex/track/dice surface slots), generic `LegalAction` / `PromptSpec` envelope, `EntityRef`, authoritative `AuthorityOwner` (idempotency ledgers, cursors, hidden-info projection), `LifecycleClockManager`, replay timeline reconstruction (`ReplayRecord`, `buildReplayTimeline`, `buildReplayTimelineChunk`), `FormatPolicy` (banlists + stat overrides), `en`/`ja`/`zh` localization, and heuristic `PracticeBotPolicy` (`chooseDefaultBotAction`).
- **`packages/tcg-sdk`**: Composable TypeScript Effect Primitives DSL (`ContinuationFrame`/`fx`, `ContinuousContribution`/`sumStatModifiers`, `TriggerQueueState`/`settleTriggerQueue`, deterministic SHA-256 RNG, and `createRuntimeSdk().kernel` exposing kernel helpers), opt-in horizontal mechanics kits (`kits/resource-shield-kit.ts`, `kits/stack-kit.ts`), and external pack build/validation tooling (`buildGamePack`).
- **`packs/demo-elements`**: 16 original IP-free cards (`en`/`ja`/`zh`) verifying 1v1, 2v2, FFA, Deck Lab, Nakama dynamic pack loading, and Godot UI end-to-end.
- **`nakama-server`**: Unified slim ES5 Nakama 3.34 host (`< 1.5 MB`) dynamically loading external packs via `nk.fileRead`, featuring OCC queue matchmaking, Private 6-char Room Codes, Multi-Table `2on2`/`3on3` Team Series rooms, Spectator streams, Hotseat multi-seat self-test rooms, 120s reconnect/turn clocks, Deck Storage, and Event-Stream Replay persistence.
- **`tools/admin-portal`**: Local 100% IP-free **Pack Studio & Ops Dashboard** (`npm run studio`) supporting Upgrade Doctor checks, Pack/Format/Banlist/Preset editing, generic Card Inbox & Dual-Entry Authoring Studio (via external pack `studio.config.json` hooks), and Live Nakama Ops.
- **`godot-client`**: Thin server-driven Godot 4.3 desktop tabletop client (zero duplicated game rules), supporting external local Asset Packs (`user://asset-packs/`) with programmatic `CardView` fallback, drag-to-play & curved targeting arrows, smart auto-pay, responsive 1v1 / 2v2 / 3–4P FFA layouts, Square-Cards mode, cosmetics, Inspector (`en`/`ja`/`zh`), Deck Lab, and Visual Replay Player with step rewind.

## Quick Start

```bash
# 1. Install workspace dependencies
npm install

# 2. Check formatting, typecheck, test, build server & stage packs
npm run format:check
npm run ci:fast

# (Optional) Stage one or more local external packs alongside demo-elements (comma-separated):
TCG_PACKS=../external-packs/<pack-a>/dist,../external-packs/<pack-b>/dist npm run stage:packs

# 3. Start Postgres + Nakama 3.34
docker compose up -d --wait

# 4. Run live Nakama smoke test
npm run test:nakama-smoke

# 5. Open godot-client/ in Godot 4.3 (or run headless / live E2E suites)
GODOT_BIN=~/.local/bin/godot43 npm run test:godot
GODOT_BIN=~/.local/bin/godot43 npm run test:godot-live

# 6. Launch Pack Studio & Ops Dashboard
npm run studio
```

## Documentation

- [Domain Glossary (`CONTEXT.md`)](CONTEXT.md)
- [ADR-0001: IP-Free Pack Studio, Hybrid Card Authoring, and Runtime Upgrade Contracts](docs/adr/0001-pack-studio-and-upgrade-contracts.md)
