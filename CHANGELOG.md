# Changelog

All notable changes to the Multi-TCG Platform Engine (`MULTI_TCG_PLATFORM`) are documented in this file.

The format follows Conventional Releases while keeping repository history 100% IP-free.

## [Unreleased] — Wave 8

- **Scripts, CI & Docs**: Hardened `scripts/stage-packs.mjs` (`maxSdkVersion` bounds, `tcg-pack-manifest-1` schema, unique `cardZones`), `scripts/check-ip-hygiene.mjs` (GitHub heading anchor validation, `--check-commits`, isolated `--check-stage-schema`), `scripts/godot-runner.mjs` (`resolveNakamaHttpUrl`, symlink-safe `GODOT_LOG_FILE` timeout flushing), `scripts/nakama-smoke.mjs` (remote `http://`/`https://` normalization, `ws://`/`wss://` derivation, `NAKAMA_SERVER_KEY`/timeout validation, secret-safe error reporting + `scripts/test/nakama-smoke.test.mjs`), `docker-compose.yml` (`COMPOSE_PROJECT_NAME` portability), `.github/workflows/ci.yml` (branch/concurrency guards, Godot SHA-512 verification, live failure diagnostics), PR template, ADRs 0001–0003, `CONTEXT.md`, and `README.md`.

## [0.2.0] — Waves 1–7

### Wave 7 (PR [#26](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/26))
- **Kernel & SDK**: Added `ReplayCheckpoint` snapshots, `canonicalJson` fast paths, clock fact structures, batched continuous/scheduler passes, compact `client-pack.json`, `maxSdkVersion` compatibility bounds, and `perf.bench.ts` suites.
- **Nakama Server**: Partitioned deck storage, lazy `client-pack.json` loading, `OP_SYNC` `sinceRevision`/`omitTopology` negotiation, CAS room launch cleanup, and server latency/size benchmarks.
- **Pack Studio**: Added 20k catalog/drafts indexing, paginated `/drafts`, resumable SSE job streams, memoized Studio panes, deque `LogRingBuffer`, SSE exponential backoff, and roving tabindex accessibility.
- **Godot Client & CI**: Hardened session/JWT/asset loading, 720p layout & focus/reduced-motion polish (`1336` headless assertions), added `scripts/check-ip-hygiene.mjs` + `scripts/run-perf-bench.mjs` + `scripts/test/*`, and moved CI to a 3-job parallel/artifact-backed DAG (`fast-checks`, `godot-headless`, `live-docker-e2e`).

### Wave 6 (PR [#24](https://github.com/karasho62/MULTI_TCG_PLATFORM/pull/24))
- Hardened kernel validation/authority/seat-ring/replay/clocks, SDK continuous layers/RNG/scheduler/pack-builder, Nakama match/room/replay/deck services, Pack Studio validation/redaction/a11y dialogs, and full 183-key `EN`/`JA`/`ZH` Godot i18n with JWT renewal and bot-first opening sync.
