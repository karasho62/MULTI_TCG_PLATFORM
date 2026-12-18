# Multi-TCG Platform Engine

A clean, **IP-free, modular tabletop & trading card game engine** built on **TypeScript**, **Nakama 3.34**, and **Godot 4.3**.

## Architecture

This repository contains **only the generic game-agnostic engine** plus one original demonstration pack (`packs/demo-elements`). Specific trading card games or tabletop games are developed and mounted externally as **trusted Game Packs**—keeping game rules, card catalogs, localized text, and artwork cleanly separated from the core engine.

- **`packages/platform-kernel`**: Game-agnostic `GameModule` contract, seat-ring utilities (`validateSeatRing`, `nextActiveSeat`, `orderedPriorityRing`) for 1v1, 2v2 simultaneous & N-pattern teams, and 3–4P FFA clockwise/counterclockwise play, declarative `BoardTopologySpec` (card zones + reserved optional hex/track/dice surface slots), generic `LegalAction` / `PromptSpec` envelope, `EntityRef`, authoritative `AuthorityOwner` (idempotency ledgers, cursors, hidden-info projection), `LifecycleClockManager`, replay timeline reconstruction (`ReplayRecord`, `buildReplayTimeline`, `buildReplayTimelineChunk`), `FormatPolicy` (banlists + stat overrides), `en`/`ja`/`zh` localization, and heuristic `PracticeBotPolicy` (`chooseDefaultBotAction`).
- **`packages/tcg-sdk`**: Composable TypeScript Effect Primitives DSL (`ContinuationFrame`/`fx`, `ContinuousContribution`/`sumStatModifiers`, `TriggerQueueState`/`settleTriggerQueue`, deterministic SHA-256 RNG, and `createRuntimeSdk().kernel` exposing kernel helpers), opt-in horizontal mechanics kits (`kits/resource-shield-kit.ts`, `kits/stack-kit.ts`), and external pack build/validation tooling (`buildGamePack`).
- **`packs/demo-elements`**: 16 original IP-free cards (`en`/`ja`/`zh`) verifying 1v1, 2v2, FFA, Deck Lab, Nakama dynamic pack loading, and Godot UI end-to-end.
- **`nakama-server`**: Unified slim ES5 Nakama 3.34 host (`< 1.5 MB`) dynamically loading external packs via `nk.fileRead`, featuring OCC queue matchmaking, Private 6-char Room Codes, Multi-Table `2on2`/`3on3` Team Series rooms, Spectator streams, Hotseat multi-seat self-test rooms, 120s reconnect/turn clocks, Deck Storage, and Event-Stream Replay persistence.
- **`tools/admin-portal`**: Local & containerized 100% IP-free **Pack Studio & Ops Dashboard** (`npm run studio` or `tools/admin-portal/Dockerfile` under Compose profile `studio`) supporting Upgrade Doctor checks, Pack/Format/Banlist/Preset editing (with graceful `READ_ONLY_PACK` mode on `:ro` mounts), generic Card Inbox & Dual-Entry Authoring Studio (via external pack `studio.config.json` hooks), and Live Nakama Ops.
- **`godot-client`**: Thin server-driven Godot 4.3 desktop tabletop client (zero duplicated game rules), supporting external local Asset Packs (`user://asset-packs/`) with programmatic `CardView` fallback, drag-to-play & curved targeting arrows, smart auto-pay, responsive 1v1 / 2v2 / 3–4P FFA layouts, Square-Cards mode, cosmetics, Inspector (`en`/`ja`/`zh`), Deck Lab, and Visual Replay Player with step rewind.

## Quick Start

```bash
# 1. Install workspace dependencies
npm install

# 2. Check formatting, IP hygiene, typecheck, test, build server & stage packs
npm run format:check
npm run check:hygiene
npm run ci:fast

# (Optional) Stage external packs manually or via directory auto-discovery:
TCG_PACKS=../external-packs/<pack-a>/dist,../external-packs/<pack-b>/dist npm run stage:packs -- --out .local-packs
node scripts/stage-packs.mjs --scan-dir ../external-packs --out .local-packs

# (Optional) Validate script unit tests & performance benchmark gates
node --check scripts/*.mjs scripts/test/*.mjs && npm run test:scripts
PERF_BUDGET_MULTIPLIER=1.5 node scripts/run-perf-bench.mjs --require-all

# 3. Start Postgres + Nakama 3.34 (supports NAKAMA_HTTP_PORT=0 for ephemeral binding)
docker compose up -d --wait

# 4. Run live Nakama smoke test
npm run test:nakama-smoke

# 5. Open godot-client/ in Godot 4.3 (or run headless / live E2E suites)
# Optional Lobby prefill & E2E timing env: NAKAMA_HTTP_URL, NAKAMA_SERVER_KEY, E2E_TIMEOUT_SCALE
GODOT_BIN=~/.local/bin/godot43 npm run test:godot
GODOT_BIN=~/.local/bin/godot43 E2E_TIMEOUT_SCALE=1.0 npm run test:godot-live

# 6. Launch Pack Studio & Ops Dashboard (http://127.0.0.1:4173)
npm run studio
```

### NAS / Docker-Only Deployment (Ubuntu 24.04, Zero Host Node.js)

```bash
cp .env.nas.example .env.nas && chmod 600 .env.nas   # set COMPOSE_PROJECT_NAME, HOST_UID/HOST_GID, and secrets
# One-time Wave 10 -> Wave 11+ upgrade reclaim if prior root `pack-stager` runs left root-owned artifacts:
sudo chown -R "$(id -u):$(id -g)" node_modules .local-packs nakama-server/dist packs/demo-elements/dist packages/*/dist
# Optional multi-pack staging: set TCG_EXTERNAL_PACKS_MOUNT & TCG_PACKS=/packs-in/<pack>/dist,... (or TCG_PACKS_SCAN_DIR=/packs-in) in .env.nas
# Build Studio before `pack-stager` so container dist timestamps stay older than `.local-packs/`
docker compose --env-file .env.nas -f docker-compose.yml -f docker-compose.nas.yml --profile studio build studio
docker compose --env-file .env.nas -f docker-compose.yml -f docker-compose.nas.yml --profile stage run --rm pack-stager
docker compose --env-file .env.nas -f docker-compose.yml -f docker-compose.nas.yml up -d --wait
# After in-place bundle/pack restaging on an already-running stack, restart `nakama` (or use `reload-nakama`):
docker compose --env-file .env.nas -f docker-compose.yml -f docker-compose.nas.yml restart nakama
# Optional loopback-bound Pack Studio UI: add `--profile studio` (`docker-compose.nas.yml` appends internal `studio:4173,studio` to STUDIO_ALLOWED_HOSTS for `verify-runner`/`tls-proxy`; when STUDIO_PORT != 4173 or TLS_ENABLE_STUDIO=1, set STUDIO_ALLOWED_HOSTS & STUDIO_ALLOWED_ORIGINS)
# Optional TLS/WSS proxy (port 7443): add `-f docker-compose.tls.yml --profile tls` (requires NAKAMA_TLS_CERT_DIR with cert.pem + key.pem; set TLS_ENABLE_STUDIO=1 for `/studio/` subpath proxying)
# Multi-pack staging (`--json` emits `tcg-ops-report-1`; `--strict-warnings` exits `1` on bundle warnings) and optional `:9100/metrics` / `NAS_BACKUP_DIR` verification:
node scripts/stage-packs.mjs --scan-dir ../external-packs --strict-warnings --json
NAKAMA_HTTP_URL="https://example.com:7443" NAKAMA_SERVER_KEY="<runtime-key>" node scripts/verify-deploy.mjs --env-file .env.nas --health-only --expect-packs 1 --expect-zero-skipped --nakama-prom-url http://127.0.0.1:9100/metrics --max-backup-age-hours 26
# Docker-only NAS host helpers (zero host Node.js, zero Docker socket mounts; pass `--project <name>` or set COMPOSE_PROJECT_NAME):
sh scripts/nas-backup.sh backup
sh scripts/nas-backup.sh cron-backup
sh scripts/nas-backup.sh verify
sh scripts/nas-backup.sh restore backups/<archive>.dump
sh scripts/nas-backup.sh reload-nakama
```

For turnkey Ubuntu 24.04 systemd `.service`/`.timer` units, `crontab` entries, and loopback-only Prometheus scraping (`:9100/metrics` + Pack Studio `/api/nakama/metrics`), see [Ubuntu 24.04 NAS Ops Guide](docs/ops/systemd-and-cron.md).

## Ports & Environment

| Service / Endpoint                                        | Default Port | Key Environment Variables                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nakama gRPC                                               | `7349`       | `NAKAMA_BIND_HOST` (`127.0.0.1` in NAS overlay), `NAKAMA_GRPC_PORT`                                                                                                                                                                                                                                                         |
| Nakama HTTP / WebSocket                                   | `7350`       | `NAKAMA_BIND_HOST`, `NAKAMA_HTTP_PORT`, `NAKAMA_HTTP_URL`, `NAKAMA_SERVER_KEY`, `NAKAMA_HTTP_TIMEOUT_MS`, `NAKAMA_WS_TIMEOUT_MS`, `E2E_TIMEOUT_SCALE` (also prefills Godot `LobbyScene` `[connection]` presets)                                                                                                             |
| Nakama Prometheus Metrics (loopback-only)                 | `9100`       | `NAKAMA_METRICS_PORT` (`127.0.0.1` only in `docker-compose.nas.yml`), plus `/v2/rpc/tcg_metrics?unwrap`                                                                                                                                                                                                                     |
| Nakama TLS / WSS Proxy (`docker-compose.tls.yml`)         | `7443`       | `NAKAMA_TLS_BIND_HOST`, `NAKAMA_HTTPS_PORT`, `NAKAMA_TLS_CERT_DIR` (`cert.pem`, `key.pem`), `TLS_ENABLE_STUDIO` (`/studio/` subpath opt-in; rate-limits `/studio/api/` & `/v2/rpc/`, blocks `/metrics` & `/studio/metrics` with `404`)                                                                                      |
| Nakama Console                                            | `7351`       | `NAKAMA_BIND_HOST` (`127.0.0.1` in NAS overlay), `NAKAMA_CONSOLE_PORT`, `NAKAMA_CONSOLE_URL`, `NAKAMA_CONSOLE_USER`, `NAKAMA_CONSOLE_PASSWORD`                                                                                                                                                                              |
| Pack Studio Server & Web UI                               | `4173`       | `STUDIO_PORT`, `STUDIO_BIND_HOST`, `STUDIO_ALLOWED_HOSTS`, `STUDIO_ALLOWED_ORIGINS`, `STUDIO_SETTINGS_FILE`, `STUDIO_NAKAMA_FROM_ENV`, `STUDIO_PLATFORM_ROOT`, `STUDIO_EXTERNAL_PACKS_ROOT`, `STUDIO_GODOT_ASSET_DIR`, `STUDIO_LLM_PROVIDER`, `STUDIO_LLM_BASE_URL`, `STUDIO_LLM_MODEL`, `STUDIO_LLM_API_KEY`, `GODOT_BIN`  |
| Performance Benchmark Gate (`scripts/run-perf-bench.mjs`) | —            | `PERF_BUDGET_MULTIPLIER`, `PERF_SOFT_WARN_MULTIPLIER`, `PERF_SUITE_TIMEOUT_MS`, `PERF_STRICT`, `SKIP_PERF_BENCH`                                                                                                                                                                                                            |
| NAS Compose & `pack-stager` Overlay                       | —            | `COMPOSE_PROJECT_NAME`, `HOST_UID`, `HOST_GID`, `PACK_STAGER_FORCE_INSTALL`, `TCG_EXTERNAL_PACKS_MOUNT`, `TCG_PACKS`, `TCG_PACKS_SCAN_DIR`, `TCG_RULES_BUNDLE_WARN_BYTES`, `TCG_CLIENT_PACK_WARN_BYTES`, `NAS_BACKUP_DIR`, `BACKUP_DIR`, `KEEP`, `EXPECT_PACKS`, `MAX_AGE_HOURS`, `VERIFY_CHECK_METRICS`, `NAKAMA_PROM_URL` |

## CI Pipeline

`.github/workflows/ci.yml` executes a 3-job DAG on pull requests and `main` pushes:

1. **`fast-checks`**: formatting (`npm run format:check`), IP hygiene & link/commit/API-compat/private-IP gates (`scripts/check-ip-hygiene.mjs`), workspace typecheck/tests/builds (`npm run ci:fast`), staged pack schema validation (`--check-stage-schema .local-packs`), `< 1.5 MB` Nakama ES5 bundle check, shell syntax + script unit tests (`sh -n scripts/nas-backup.sh`, `npm run test:scripts`), base + NAS + TLS Docker Compose validation (`docker compose -f docker-compose.yml -f docker-compose.nas.yml -f docker-compose.tls.yml --profile stage --profile studio --profile tls --profile backup --profile ops config --quiet`), and performance benchmark gates (`scripts/run-perf-bench.mjs --require-all`).
2. **`godot-headless`** (downloads built runtime artifact from `fast-checks`): headless Godot 4.3 unit, i18n, and presentation suite (`npm run test:godot`).
3. **`live-docker-e2e`** (runs after `fast-checks` and `godot-headless`): isolated Postgres + Nakama 3.34 container stack with ephemeral host port resolution, `npm run test:nakama-smoke`, `npm run test:godot-live`, multi-pack (`demo-elements` + synthetic `scan-dir` pack) NAS overlay verification (`127.0.0.1:9100/metrics`, containerized NAS Studio `/api/nakama/metrics` + `/api/openapi.json` + bounded `prune-replays` + `verify-deploy.mjs --check-metrics`), `TLS_ENABLE_STUDIO=1` `/studio/` redirect/gzip/`openapi.json` `ETag`/`304`/SSE-route + edge `/metrics` `404` checks, `scripts/nas-backup.mjs` custom `--backup-dir` retention/restore/verify smoke, and per-service + `ci-diagnostics/` failure artifact collection.

## Documentation

- [Domain Glossary (`CONTEXT.md`)](CONTEXT.md)
- [Changelog (`CHANGELOG.md`)](CHANGELOG.md)
- [Ubuntu 24.04 NAS Ops: Systemd, Cron & Loopback Telemetry](docs/ops/systemd-and-cron.md)
- [ADR-0001: IP-Free Pack Studio, Hybrid Card Authoring, and Runtime Upgrade Contracts](docs/adr/0001-pack-studio-and-upgrade-contracts.md)
- [ADR-0002: Bounded Replay Chunking, Delta Projections, and Payload Budgets](docs/adr/0002-bounded-replay-chunking-and-payload-budgets.md)
- [ADR-0003: Room Lifecycle CAS Launch and Clock State Machine](docs/adr/0003-room-lifecycle-cas-and-clock-state-machine.md)
- [ADR-0004: NAS Compose Overlay, Containerized Pack Studio, and Multi-Pack Deployment](docs/adr/0004-nas-compose-overlay-and-multi-pack-deployment.md)
- [ADR-0005: Optional NAS TLS Reverse-Proxy, Automated Backups, and Zero-Config Pack Hygiene](docs/adr/0005-nas-tls-and-backup-ops.md)
- [ADR-0006: Non-Root NAS Ops, TLS Studio Subpath, Backup-Age Monitoring, and Same-Version Pack Hot-Reload](docs/adr/0006-ops-health-and-replay-lifecycle.md)
- [ADR-0007: Telemetry, Ops Envelope Consistency, and Container Hardening](docs/adr/0007-telemetry-openapi-and-ops-hardening.md)
- [ADR-0008: TLS Edge Rate-Limiting, Delta Replay Expansion, and Series Resilience](docs/adr/0008-tls-rate-limiting-delta-replay-and-series-resilience.md)
- [ADR-0009: Pack Staging Envelopes, Studio Byte-LRU & HEAD Metrics, Stride Replays, and Buildx CI](docs/adr/0009-staging-envelopes-studio-budgets-and-stride-replay.md)
