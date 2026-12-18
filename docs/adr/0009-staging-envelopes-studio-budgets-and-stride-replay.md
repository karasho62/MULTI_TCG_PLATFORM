# ADR-0009: Pack Staging Envelopes, Studio Byte-LRU & HEAD Metrics, Stride Replays, and Buildx CI

- Status: Accepted
- Date: 2026-12-19

## Context

Following Wave 14 live TLS edge hardening and multi-pack CI validation, Wave 15 standardizes ops CLI automation, eliminates Studio memory/HEAD blind spots, bounds Nakama replay storage & broken-pack scans, and hardens CI Buildx triage:

1. **Ops CLI & CI observability**: `scripts/stage-packs.mjs` previously lacked `tcg-ops-report-1` `--json` envelopes and fail-closed `--strict-warnings`, and `parseBundleSizeThresholds` silently floored fractional integers. `scripts/verify-deploy.mjs` defaulted `--backup-dir` to `"backups"` before reading `NAS_BACKUP_DIR` from `.env.nas` and checked Studio `/api/nakama/metrics` without a dedicated loopback `:9100/metrics` CLI probe. Meanwhile, CI `live-docker-e2e` rebuilt `tools/admin-portal/Dockerfile` without GHA Buildx cache and collected `ps -a` without container health/readonly inspection.
2. **Pack Studio memory & RFC 9110 parity**: Unbounded byte caches (`cardFileCache`, `catalogIndexCache`) risked memory bloat on large art/card repositories, while `HEAD /api/nakama/metrics` / `/api/openapi.json` and `If-None-Match` conditional responses needed clean RFC 9110 parity alongside typed OpenAPI schemas.
3. **Nakama & Godot/SDK resilience**: Repeated failing loads on broken external packs re-parsed broken manifests on every scan, replay frame rebuilding deserialized from step 0 without bounded checkpoint strides, and Godot `1.3x` theme scaling / SDK subpath injection needed strict edge parity.

## Decisions

1. **Ops CLI Envelopes, Prometheus Probe & CI Diagnostics (`scripts/`, `.github/workflows/ci.yml`)**
   - Add `--json` (`schema: "tcg-ops-report-1"`, `STAGE_CLI_ERROR`, `STAGE_PACKS_FAILED`, `STAGE_STRICT_WARNINGS_FAILED`) and `--strict-warnings` to `scripts/stage-packs.mjs`, and enforce `Number.isSafeInteger` (`> 0`) in `parseBundleSizeThresholds` (rejecting fractional CLI/env overrides).
   - Default `parseVerifyArgs` `backupDir` to `null` in `scripts/verify-deploy.mjs` so `NAS_BACKUP_DIR` in `.env.nas` acts as fallback before `"backups"`, and add `--nakama-prom-url <url>` (`verifyNakamaPromEndpoint`, checking HTTP `200`, `process_resident_memory_bytes`, and secret-redaction).
   - Add GHA Buildx caching (`type=gha,scope=studio`) for `studio` image builds and append sanitized `docker inspect` state (`Status`, `ExitCode`, `Health.Status`, `ReadonlyRootfs`, `State.Error` — zero env vars) to `ci-diagnostics/compose-ps.txt` on `live-docker-e2e` failure.
   - Add `PERF_SOFT_WARN_MULTIPLIER` (`resolveSoftWarnMultiplier`, defaulting to `1.0`) in `scripts/run-perf-bench.mjs`.

2. **Cross-Stack Studio, Nakama, Godot, and SDK Parity**
   - Pair `§1` with Studio Server `128 MB` byte-budgeted LRU + `HEAD` / `If-None-Match` RFC 9110 support, Nakama broken-pack summary caching + stride `64` replay checkpoints + `256 KB` RPC limits, Godot `1.3x` scaling/focus hardening, and Kernel/SDK subpath injection & AST validation.

## Consequences

- `stage-packs.mjs`, `verify-deploy.mjs`, `nas-backup.mjs`, and `run-perf-bench.mjs` share consistent `tcg-ops-report-1` envelopes and strict integer/env validation.
- CI caches Studio Docker layers across runs and captures container security/health diagnostics without exposing credentials.
