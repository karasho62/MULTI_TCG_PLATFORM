---
name: project-stack
description: >-
  Project-specific stack, architecture boundaries, verified commands, and runtime
  pitfalls for MULTI_TCG_PLATFORM (TypeScript 5.7 npm workspaces, Nakama 3.34 Goja
  ES5 dynamic pack host, PostgreSQL 15, and Godot 4.3 desktop tabletop client).
  Use whenever developing, testing, debugging, or modifying code in this repository.
---

# MULTI_TCG_PLATFORM — Project Stack & Conventions

## Stack & Key Versions

- **Runtime & Toolchain**: Node.js 22 (`type: "module"` npm workspaces), TypeScript 5.7.3, `tsx` 4.19.3 (Node built-in `node:test`), `esbuild` 0.25.0, `acorn` 8.15.0 (ES5 AST gate), Prettier 3.5.0.
- **Authoritative Server**: Nakama **3.34.0** (`heroiclabs/nakama:3.34.0`, Goja ES5 JS runtime) + PostgreSQL **15-alpine** via `docker-compose.yml`.
  - Default local ports: `7350` (HTTP/WebSocket), `7351` (Nakama Console), `7349` (gRPC). Default server key: `defaultkey`.
  - Mounts: `./nakama-server/dist` -> `/nakama/data/modules/build:ro`, `./.local-packs` -> `/nakama/data/modules/packs:ro`, `./nakama-server/config.yml` -> `/nakama/data/config.yml:ro`.
- **Desktop Client**: Godot **4.3** (`gl_compatibility`, `1440x900`, main scene `res://scenes/app_shell.tscn`). Local macOS binary typically at `~/.local/bin/godot43` (override via `GODOT_BIN`).

## Repository Map & Source-of-Truth Docs

- `README.md` — Architecture summary and quick start.
- `CONTEXT.md` — Canonical game-agnostic domain glossary (`Game Pack`, `Client Asset Pack`, `FormatPolicy`, `SeatRing`, `Team Series Room`, `Hotseat Room`, `EntityRef`, `Replay Stream`).
- `.github/workflows/ci.yml` — Authoritative Ubuntu 24.04 CI pipeline.
- `packages/platform-kernel` (`@tcg/platform-kernel`) — Core `GameModule` contract, `SeatRing` (1v1, 2v2, 3–4P FFA), `BoardTopologySpec`, `AuthorityOwner`, `LifecycleClock`, `ReplayStream`, `FormatPolicy`, `en`/`ja`/`zh` localization, `PracticeBot`.
- `packages/tcg-sdk` (`@tcg/sdk`) — Composable Effect DSL (`ContinuationStack`, `ContinuousLayer`, `TriggerScheduler`, deterministic RNG, `EntityRef`), horizontal kits (`ResourceShieldKit`, `StackKit`), and `./pack-builder` for compiling external packs.
- `packs/demo-elements` (`@tcg/pack-demo-elements`) — 16 original IP-free cards (`en`/`ja`/`zh`) validating the full stack end-to-end.
- `nakama-server` (`@tcg/nakama-server`) — Slim ES5 host (`dist/index.js`, ~63 KB) dynamically loading packs via `nk.fileRead` (`pack-registry.ts`, `match-handler.ts`, `room-service.ts`, `deck-service.ts`, `replay-service.ts`), with 29 unit tests in `nakama-server/test/`.
- `tools/admin-portal` (`@tcg/admin-portal`) — 100% IP-free local Pack Studio & Ops Dashboard (`npm run studio`, `http://127.0.0.1:4173`) providing Upgrade Doctor, Pack/Format/Banlist/Preset management, Card Inbox & Dual-Entry Authoring Workbench, and Live Nakama Ops.
- `godot-client/` — Thin server-driven Godot 4.3 UI (`core/`, `scenes/{lobby,tabletop,deck_lab,replay,cosmetics}/`, headless suite `tests/run_all.gd`).
- `scripts/` — `stage-packs.mjs` (stages `.local-packs/` + `index.json`), `nakama-smoke.mjs` (live Docker E2E), `godot-test.mjs` (headless Godot runner).

## Verified Commands

Run from repository root:

```bash
# Full fast gate: typecheck all workspaces + unit tests + build demo-elements + build Nakama ES5 bundle + stage packs
npm run ci:fast

# Individual workspace checks
npm run typecheck
npm test
npm run format:check        # or: npm run format

# Stage built-in demo-elements plus external pack dist dirs (comma-separated)
TCG_PACKS=../external-packs/<pack-dir>/dist npm run stage:packs

# Live Nakama 3.34 + Postgres E2E smoke test
docker compose up -d --wait
npm run test:nakama-smoke
docker compose down -v

# Godot 4.3 headless client test suite (36 assertions)
GODOT_BIN=~/.local/bin/godot43 npm run test:godot
```

## Project Conventions & Pitfalls

1. **Strict 100% IP-Free Core Boundary**: Never commit commercial TCG rules, card catalogs, localized card text, or artwork into this repo. External game packs live in sibling repositories and mount dynamically at runtime into gitignored `.local-packs/`. Local client artwork loads from `user://asset-packs/<packId>/<setId>/` with programmatic `CardView` fallback.
2. **Nakama Goja ES5 + Top-Level Callback Registration**:
   - `nakama-server/scripts/build.mjs` bundles with esbuild, downlevels to ES5 via TypeScript (`downlevelIteration: true`), minifies, and appends **unminified top-level `var` wrapper functions** (`rpc*`, `match*`, `InitModule`) required by Nakama's AST callback extractor.
   - Whenever adding a new RPC or match handler callback in `nakama-server/src/`, you **must** expose it in `globalWrapper` and register it in `InitModule` inside `nakama-server/scripts/build.mjs`.
   - The build enforces `acorn.parse(..., { ecmaVersion: 5 })` and a `< 1.5 MB` (`1572864` bytes) bundle size budget (mirrored in CI).
3. **Nakama HTTP RPC Double-JSON Payload**: Direct REST calls to `/v2/rpc/<id>` (as in `scripts/nakama-smoke.mjs`) require the request body to be a JSON-encoded string (`JSON.stringify(JSON.stringify(body))`).
4. **Strict TypeScript Compiler Settings (`tsconfig.base.json`)**: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, and `verbatimModuleSyntax` are all enabled. Always use `import type` for type-only imports and avoid passing explicit `undefined` to optional fields unless typed `| undefined`.
5. **Direct TypeScript Package Exports**: `@tcg/platform-kernel` and `@tcg/sdk` export `./src/index.ts` directly without a pre-build step; tests execute via `tsx --test` and downstream bundles compile via `esbuild`.
6. **Zero Rules in Godot Client**: `godot-client/` must stay a thin server-driven renderer. Never duplicate rule evaluation, cost calculation, or legal-action filtering in GDScript.
7. **Godot Headless Verification Gotchas**: `scripts/godot-test.mjs` runs `--headless --import --quit` before executing `res://tests/run_all.gd` so `class_name` globals exist on fresh checkouts, and explicitly fails if stdout/stderr contains `SCRIPT ERROR:` or `Parse Error:` even on exit code 0. Always run via `npm run test:godot` rather than raw `godot --script`.
8. **`.local-packs/` Reset on Build**: Running `npm run build` or `npm run ci:fast` recreates `.local-packs/` with only `demo-elements` unless `TCG_PACKS` is set in the environment. Re-run `TCG_PACKS=... npm run stage:packs` before local Docker playtesting with external packs.
