# ADR-0007: Telemetry, Ops Envelope Consistency, and Container Hardening

- Status: Accepted
- Date: 2026-12-19

## Context

Wave 12 live deployment and operational validation identified five needs as the platform scales across packs and operators:

1. **Prometheus observability**: Nakama 3.34 does not enable `metrics.prometheus_port` by default (`0`), while operators and Studio need standardized Prometheus exposition for match loops, pack caches, replay persistence failures, and room-pruning counters without exposing Nakama console credentials externally.
2. **Bounded maintenance & filtering**: Ops replay cleanup requires strict request bounds (`maxDeletes <= 100`) alongside room pruning, and replay history queries need outcome (`win`/`loss`/`draw`) and timestamp (`sinceMs`/`untilMs`) filtering.
3. **Machine-readable ops & benchmark CLIs**: Automation callers parsing `--json` output from `verify-deploy.mjs`, `nas-backup.mjs`, and `run-perf-bench.mjs` need a uniform `schema: "tcg-ops-report-1"` envelope (including structured error outputs and normalized soft/hard threshold reporting).
4. **Least-privilege NAS containers & staging safety**: The NAS Studio container should run with an immutable root filesystem, dropped Linux capabilities, non-root image layer ownership, parameterized backup directory paths (`NAS_BACKUP_DIR`), and non-blocking pack bundle-size warnings derived from `@tcg/sdk/es5-ast-guard`.

## Decisions

1. **Dual-layer telemetry & metrics checks**
   - `nakama-server/config.yml` enables `metrics.prometheus_port: 9100`, bound strictly to loopback (`127.0.0.1:${NAKAMA_METRICS_PORT:-9100}:9100`) in `docker-compose.nas.yml`.
   - `tcg_metrics` exposes engine/cache/loop-histogram Prometheus metrics (`text/plain; version=0.0.4`) via `GET /api/nakama/metrics` in Studio with short-TTL cache coalescing, never leaking session tokens or server keys.
   - `verify-deploy.mjs` adds `--expect-pack-ids`, `--expect-studio-staged-packs`, `--check-metrics`, and failure threshold gates (`--max-replay-save-failures`, `--max-series-report-failures`).

2. **Uniform `tcg-ops-report-1` CLI contracts & bounded prune checks**
   - `verify-deploy.mjs`, `nas-backup.mjs` (plus `--project` / `-p`), and `run-perf-bench.mjs` emit `schema: "tcg-ops-report-1"` on `--json` success and structured `{ schema: "tcg-ops-report-1", ok: false, code, error }` envelopes on CLI failures, including `EACCES`/`EPERM` remediation hints for `HOST_UID` / file ownership.
   - `run-perf-bench.mjs` fails closed when `--filter` matches `0` cases and always includes top-level `summary` plus `effectiveSoftWarnMs` / `effectiveHardFailMs`.
   - `nakama-smoke.mjs` verifies `tcg_metrics`, `tcg_ops_prune_rooms`, `tcg_ops_prune_replays`, and bidirectional PvP `tcg_replay_list` outcome/time filters.

3. **Container hardening & pack/ADR hygiene**
   - `docker-compose.nas.yml` configures `studio` with `read_only: true`, `/tmp` `tmpfs` (`noexec,nosuid`), `cap_drop: ["ALL"]`, `security_opt: ["no-new-privileges:true"]`, and `${NAS_BACKUP_DIR:-./backups}:/backups` for `backup-runner`.
   - `stage-packs.mjs` imports `DEFAULT_RULES_BUNDLE_WARN_BYTES` and `DEFAULT_CLIENT_PACK_WARN_BYTES` from `@tcg/sdk/es5-ast-guard` to emit soft warnings for oversized bundles without breaking valid packs.
   - `check-ip-hygiene.mjs` guards `docs/**` and `scripts/*.sh` for private IP leaks and enforces unique sequential `docs/adr/NNNN-*.md` prefixes plus `README.md` link coverage.

## Consequences

- CI (`ci.yml`) and `verify-deploy.mjs` verify live metrics exposition, Studio health/metrics proxying, and non-destructive ops prune bounds end-to-end.
- Operators deploying custom packs receive early bundle-size warnings and actionable permission hints while preserving strict loopback-only metrics exposure.
