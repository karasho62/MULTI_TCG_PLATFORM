# Changelog

All notable changes to the Multi-TCG Platform Engine (`MULTI_TCG_PLATFORM`) are documented in this file.

The format follows Conventional Releases while keeping repository history 100% IP-free.

## [Unreleased] — Wave 15

- **Pack Staging Envelopes, Deploy Verifier Env Parity & Buildx CI**:
  - Added `--json` (`schema: "tcg-ops-report-1"` success and `STAGE_CLI_ERROR` / `STAGE_PACKS_FAILED` / `STAGE_STRICT_WARNINGS_FAILED` envelopes) and `--strict-warnings` to `scripts/stage-packs.mjs`, and tightened `parseBundleSizeThresholds` to enforce `Number.isSafeInteger` (`> 0`) on CLI/env bundle-size warning overrides (`TCG_RULES_BUNDLE_WARN_BYTES`, `TCG_CLIENT_PACK_WARN_BYTES`).
  - Defaulted `parseVerifyArgs` `backupDir` to `null` in `scripts/verify-deploy.mjs` so `NAS_BACKUP_DIR` in `.env.nas` acts as fallback before `"backups"`, and added `--nakama-prom-url <url>` (`verifyNakamaPromEndpoint`, verifying HTTP `200`, `process_resident_memory_bytes`, and secret-redaction).
  - Updated `.github/workflows/ci.yml` to cache Studio Docker Buildx layers via `type=gha,scope=studio`, exercise `--nakama-prom-url` and `NAS_BACKUP_DIR` fallback in `live-docker-e2e`, and capture sanitized `docker inspect` state (`Status`, `ExitCode`, `Health`, `ReadonlyRootfs`, `State.Error` — zero env vars) in `ci-diagnostics/compose-ps.txt`.
  - Added `PERF_SOFT_WARN_MULTIPLIER` (`resolveSoftWarnMultiplier`, defaulting to `1.0`) in `scripts/run-perf-bench.mjs` and documented [ADR-0009](docs/adr/0009-staging-envelopes-studio-budgets-and-stride-replay.md).

## [0.2.7] — Wave 14 (PR [#40](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/40))

- **TLS Edge Hardening, Backup Script Parity & Multi-Pack CI E2E**:
  - Hardened `docker-compose.tls.yml` `tls-proxy` with NGINX `limit_req_zone`/`limit_req` rate limiting (`30r/s`, `burst=60`) on `/studio/api/` and `/v2/rpc/` (keeping `/ws` and static `/studio/` assets unthrottled), defensive response headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`), WAN edge `404` blocks on `/metrics` and `/studio/metrics`, and container sandboxing (`read_only: true`, `tmpfs`, `cap_drop: ["ALL"]`, `no-new-privileges:true`).
  - Aligned `scripts/nas-backup.sh` with `NAS_BACKUP_DIR` resolution from `$ENV_FILE`, Compose `NAS_BACKUP_DIR` export, automatic `--check-metrics` forwarding when `STUDIO_URL` (or `VERIFY_CHECK_METRICS=1`) is set, and NUL-delimited `(mtime, path)` `do_prune` retention with `scripts/test/nas-backup.test.mjs` coverage.
  - Updated `.github/workflows/ci.yml` to report `effectiveSoftWarnMs`/`effectiveHardFailMs` in `$GITHUB_STEP_SUMMARY` and verify multi-pack (`demo-elements` + synthetic `scan-dir` pack) NAS overlay `:9100/metrics`, Studio `/api/openapi.json` (`ETag`/`304`/`gzip`) + bounded `prune-replays`, TLS edge `404` metrics blocks, and `NAS_BACKUP_DIR` backup/prune/restore/verify E2E.
  - Added Caddy TLS/loopback scrape documentation in `docs/ops/systemd-and-cron.md`, `docs/adr/0008-tls-rate-limiting-delta-replay-and-series-resilience.md`, and updated `README.md`/`CONTEXT.md`.

## [0.2.6] — Wave 13 (PR [#38](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/38))

- **Telemetry & Observability**: Enabled `metrics.prometheus_port: 9100` (loopback-bound in `docker-compose.nas.yml`), added Nakama `tcg_metrics` + `tcg_ops_prune_replays` + bidirectional `tcg_replay_list` outcome/time filters + `2v2`/`3on3` Team Series live checks, Studio `GET /api/nakama/metrics` + `GET /api/openapi.json` (`3.1.0`) + `POST /api/nakama/ops/prune-replays`, `verify-deploy.mjs --check-metrics` / `--expect-pack-ids` / `--expect-studio-staged-packs` / failure-budget flags, and `nakama-smoke.mjs` Wave 13 coverage.
- **Ops CLI, Container Hardening & Cross-Stack Parity**: Added `schema: "tcg-ops-report-1"` structured `--json` error envelopes + `EACCES`/`HOST_UID` hints across `verify-deploy.mjs`, `nas-backup.mjs` (`--project`/`-p`), and `run-perf-bench.mjs` (`summary`, `effectiveSoftWarnMs`/`effectiveHardFailMs`, fail-closed `--filter`, `GITHUB_ACTIONS` annotations); hardened `studio` NAS container (`read_only: true`, `cap_drop: ALL`, `no-new-privileges:true`) + parameterized `NAS_BACKUP_DIR`; added `stage-packs.mjs` soft bundle-size warnings (`@tcg/sdk/es5-ast-guard`), `check-ip-hygiene.mjs` ADR/`docs/**`/`scripts/*.sh` guards, `docs/adr/0007-telemetry-openapi-and-ops-hardening.md`, replay `deltaEncode` across Kernel/Nakama/Godot, and full Pack Studio Web Vitest + a11y coverage.

## [0.2.5] — Wave 12 (PR [#36](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/36))

- **Infra, NAS Ops Automation, CI & Docs**: Extended root `package.json` Prettier globs to cover `packages/*/src/**/*.{ts,mts,mjs,d.mts}`, completed `.env.nas.example` (`COMPOSE_PROJECT_NAME`, `HOST_UID`/`HOST_GID`, `TCG_PACKS_SCAN_DIR`, `PACK_STAGER_FORCE_INSTALL`, TLS overlay vars, `NAKAMA_METRICS_PORT`), added writable-ownership preflight + loopback `127.0.0.1:9100` metrics port + `HOST_UID`/`HOST_GID` `verify-runner` alignment in `docker-compose.nas.yml`, hardened `scripts/nas-backup.sh` (`--project`/`COMPOSE_PROJECT_NAME`, live-service guard, `cron-backup` `flock` wrapper, Docker DNS `NAKAMA_HTTP_URL`/`STUDIO_URL` forwarding, shared `wait_verify_runner` retry helper in `restore` & `reload-nakama`) + stub-`docker` & multi-pack `.env.nas` integration tests in `scripts/test/nas-backup.test.mjs`, enabled `ci-diagnostics/` + per-service failure logs and `TLS_ENABLE_STUDIO=1` `/studio/` redirect/gzip/SSE-route + `verify-deploy.mjs` CI E2E in `.github/workflows/ci.yml`, and added `docs/ops/systemd-and-cron.md` with updated `README.md`/`CONTEXT.md`.

## [0.2.4] — Wave 11 (PR [#35](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/35))

- **Infra, NAS Ops, TLS Studio, CI & Docs**: Upgraded `docker-compose.nas.yml` `pack-stager` to non-root `${HOST_UID:-1000}:${HOST_GID:-1000}` + `.stager-lock.sha256` lockfile cache + `TCG_PACKS_SCAN_DIR`, added zero-socket `backup-runner` (`--profile backup`) and `verify-runner` (`--profile ops`) services + POSIX `scripts/nas-backup.sh` (`backup`/`restore`/`list`/`prune`/`verify`/`reload-nakama`), added opt-in `TLS_ENABLE_STUDIO=1` `/studio/` proxying (`absolute_redirect off;`, unbuffered SSE) in `docker-compose.tls.yml`, added `nas-backup.mjs verify` (`verifyBackupHealth`) + `verify-deploy.mjs --max-backup-age-hours`, added `run-perf-bench.mjs` `resolveBudgetMultiplier`/`PERF_SUITE_TIMEOUT_MS` validation and `godot-runner.mjs` testable `executeGodotScript`, wired `stage-packs.mjs` to `@tcg/sdk/es5-ast-guard` (`parseAndValidateEs5`) + `contentSha256` index digests + cross-mount `demo-elements` deduplication, added CI Buildx/Godot-import caching & `$GITHUB_STEP_SUMMARY` perf summary, and added `ADR-0006` + `restart nakama` upgrade runbooks across `README.md`/`CONTEXT.md`.

## [0.2.3] — Wave 10 (PR [#33](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/33))

- **Infra, TLS Proxy, Backup CLI, CI & Docs**: Added `docker-compose.tls.yml` (`profiles: ["tls"]`, port `7443`, `:ro` certs, WebSocket `3600s` + gzip), `scripts/nas-backup.mjs` (`backup`/`restore`/`list`/`prune --keep`, `0o600` `.dump` + `.sha256` inside gitignored/dockerignored `backups/`, Nakama stop/start + `verify-deploy` hook, + `scripts/test/nas-backup.test.mjs`), `stage-packs.mjs` `--scan-dir` deterministic pack discovery, `verify-deploy.mjs` `--health-only` / `--expect-packs` / `--expect-zero-skipped`, `check-ip-hygiene.mjs` RFC1918/CGNAT private IPv4 guard, `docker-compose.nas.yml` `STUDIO_EXTERNAL_PACKS_ROOT=none` + `STUDIO_PORT` allowlist note, CI TLS/backup smoke checks, `ADR-0005`, and updated `README.md`/`CONTEXT.md` (including Godot `E2E_TIMEOUT_SCALE` & `LobbyScene` env prefill docs).

## [0.2.2] — Wave 9 (PR [#31](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/31))

- **Infra, Docker NAS & CI**: Added `.dockerignore`, `.env.nas.example`, `docker-compose.nas.yml` (fail-closed `${VAR:?...}` guards, `pack-stager` init, `studio` profile with `init: true`, resource limits, and log rotation), `tools/admin-portal/Dockerfile` (multi-stage `node:22-alpine` + `USER node`), `scripts/verify-deploy.mjs` (+ `scripts/test/verify-deploy.test.mjs`), `stage-packs.mjs` `REQUIRED_FILES` filtering + `0o755`/`0o644` permission normalization, `godot-runner.mjs` URL normalization/credential rejection, `run-perf-bench.mjs` `p50Ms`/`medianMs` text normalization, `check-ip-hygiene.mjs` strict internal Compose `http://nakama:7349` / `http://nakama:7350` / `http://nakama:7351` allowlist, CI NAS overlay validation & Studio container smoke, and `ADR-0004`.

## [0.2.1] — Wave 8 (PR [#29](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/29))

- **Kernel, SDK & Demo Pack**: Added `seatByIndex` / `areAllSeatsConnected()` fast paths, ES5 `typeof Set` cycle guard, monomorphic `omitTopology` helper, `O(1)` `actionsPrefixDigest`, `KernelErrorCode` (26 codes), `rng.ts` `preimagePrefix` fast path, `validateEs5RuntimeStdlib` AST guard, and `demo-elements` loop/allocation optimizations.
- **Nakama Server**: Added per-session `cacheTopologySessions`/`topologyDeliveredSessions`, tri-state `OP_SYNC` `omitTopology`, `pendingJoinRoles` cleanup, FFA `advanceClocks` skip, explicit `viewerKind` validation in `rpcReplayFrames`, and `NakamaErrorCode`.
- **Pack Studio**: Added `MAX_CONCURRENT_JOBS = 4`, resumable SSE `32 KB + 218 KB` tail, streaming `/art`, `<10ms` 32-bucket `B3b` cache, full `en`/`ja`/`zh` UI i18n, WCAG/`forced-colors` polish, modal `inert`, and 5 Vitest + Testing Library suites.
- **Godot 4.3 Client**: Added per-match `_cached_match_topology`, non-jitter focus styles, `cosmetics_manager` toggles, EN/JA/ZH theme/status keys, `LB`/`RB` tab switching, focus/scroll/chunk-retry fixes, and `1450` headless assertions.
- **Scripts, CI & Docs**: Hardened `scripts/stage-packs.mjs` (`maxSdkVersion` bounds, `tcg-pack-manifest-1` schema, unique `cardZones`), `scripts/check-ip-hygiene.mjs` (GitHub heading anchor validation, `--check-commits`, isolated `--check-stage-schema`), `scripts/godot-runner.mjs` (`resolveNakamaHttpUrl`, symlink-safe `GODOT_LOG_FILE` timeout flushing), `scripts/nakama-smoke.mjs` (remote `http://`/`https://` normalization, `ws://`/`wss://` derivation, `NAKAMA_SERVER_KEY`/timeout validation, secret-safe error reporting + `scripts/test/nakama-smoke.test.mjs`), `docker-compose.yml` (`COMPOSE_PROJECT_NAME` portability), `.github/workflows/ci.yml` (branch/concurrency guards, Godot SHA-512 verification, live failure diagnostics), PR template, ADRs 0001–0003, `CONTEXT.md`, and `README.md`.

## [0.2.0] — Waves 1–7

### Wave 7 (PR [#26](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/26))

- **Kernel & SDK**: Added `ReplayCheckpoint` snapshots, `canonicalJson` fast paths, clock fact structures, batched continuous/scheduler passes, compact `client-pack.json`, `maxSdkVersion` compatibility bounds, and `perf.bench.ts` suites.
- **Nakama Server**: Partitioned deck storage, lazy `client-pack.json` loading, `OP_SYNC` `sinceRevision`/`omitTopology` negotiation, CAS room launch cleanup, and server latency/size benchmarks.
- **Pack Studio**: Added 20k catalog/drafts indexing, paginated `/drafts`, resumable SSE job streams, memoized Studio panes, deque `LogRingBuffer`, SSE exponential backoff, and roving tabindex accessibility.
- **Godot Client & CI**: Hardened session/JWT/asset loading, 720p layout & focus/reduced-motion polish (`1336` headless assertions), added `scripts/check-ip-hygiene.mjs` + `scripts/run-perf-bench.mjs` + `scripts/test/*`, and moved CI to a 3-job parallel/artifact-backed DAG (`fast-checks`, `godot-headless`, `live-docker-e2e`).

### Wave 6 (PR [#24](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/24))

- Hardened kernel validation/authority/seat-ring/replay/clocks, SDK continuous layers/RNG/scheduler/pack-builder, Nakama match/room/replay/deck services, Pack Studio validation/redaction/a11y dialogs, and full 183-key `EN`/`JA`/`ZH` Godot i18n with JWT renewal and bot-first opening sync.
