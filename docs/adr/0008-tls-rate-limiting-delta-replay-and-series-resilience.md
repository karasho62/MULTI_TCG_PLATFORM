# ADR-0008: TLS Edge Rate-Limiting, Delta Replay Expansion, and Series Resilience

- Status: Accepted
- Date: 2026-12-19

## Context

Following Wave 13 live NAS verification and telemetry rollout, Wave 14 hardens internet-facing TLS edge boundaries, multi-pack CI parity, backup wrapper consistency, replay transport bandwidth, and multi-table Team Series fault handling:

1. **WAN TLS proxy edge isolation & rate limiting**: Exposing `docker-compose.tls.yml` (`:7443`) to remote clients requires separating API/RPC throttling (`limit_req`) from unthrottled WebSocket (`/ws`) and static Vite bundle traffic, blocking `/metrics` and `/studio/metrics` at the TLS edge, setting standard HTTP security headers, and running `tls-proxy` itself with an immutable rootfs and minimal Linux capabilities.
2. **Backup directory & CI E2E drift**: `scripts/nas-backup.sh` previously defaulted `BACKUP_DIR=backups` without resolving `NAS_BACKUP_DIR` from `.env.nas` or safely pruning arbitrary filenames without `ls -1t`, while `.github/workflows/ci.yml` tested only single-pack `demo-elements` and base Compose `nakama` without `:9100/metrics`.
3. **Browser-safe replay delta hydration & OpenAPI discovery**: Pack Studio Web and Godot both need compact `deltaEncode: true` chunk hydration without pulling `node:*` built-ins into Vite bundles or blowing the 500 kB chunk budget, plus offline `/api/openapi.json` (`3.1.0`) schema exploration.
4. **Team Series timeout & bounded cleanup**: Multi-table `team_series` sub-matches must reconcile `emptyAbandonTimeoutMs` vs `waitingTimeoutMs` forfeits cleanly, emit explicit `series_report_exhausted` errors after bounded retries, optimize replay deletion via `directKey` lookup + bounded CAS retries, and expose low-cardinality `tcg_ops_*` Prometheus counters.

## Decisions

1. **Hardened TLS Edge (`docker-compose.tls.yml` & Caddy Reference)**
   - Configure NGINX `limit_req_zone $binary_remote_addr zone=api_limit:10m rate=30r/s;` with `burst=60 nodelay` (`limit_req_status 429`) on `/studio/api/` and `/v2/rpc/` while leaving `/ws` WebSocket upgrades and `/studio/` static assets unthrottled.
   - Return `404` on `/metrics` and `/studio/metrics` at the WAN edge, add `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `Referrer-Policy: no-referrer`, and harden `tls-proxy` with `read_only: true`, `tmpfs` mounts, `cap_drop: ["ALL"]`, minimal `cap_add` (`CHOWN`, `SETGID`, `SETUID`, `NET_BIND_SERVICE`), and `no-new-privileges:true`.
   - Document an equivalent Caddy TLS 1.2/1.3 reverse-proxy configuration in `docs/ops/systemd-and-cron.md` keeping Prometheus scrapes strictly on `127.0.0.1:9100` and `127.0.0.1:4173`.

2. **Backup Wrapper Parity & Multi-Pack CI E2E (`scripts/nas-backup.sh`, `.github/workflows/ci.yml`)**
   - Resolve `NAS_BACKUP_DIR` from `$ENV_FILE` when `BACKUP_DIR` is unset, export `NAS_BACKUP_DIR="$BACKUP_DIR"` across `docker compose` invocations, forward `--check-metrics` when `STUDIO_URL` (or `VERIFY_CHECK_METRICS=1`) is set, and replace `ls -1t` in `do_prune` with NUL-delimited `(mtime, path)` sorting and `.sha256` sidecar removal.
   - Expand CI `live-docker-e2e` to stage a synthetic second pack alongside `demo-elements`, boot `postgres` + `nakama` + `studio` under `docker-compose.nas.yml` (`127.0.0.1:9100/metrics`), probe `/api/openapi.json` (`ETag`/`304`/`gzip`) and `/api/nakama/ops/prune-replays` bounds, assert TLS `404` on `/metrics` and `/studio/metrics`, and verify `NAS_BACKUP_DIR` retention + restore.

3. **Shared Delta Replay, Code-Split Studio, and Series/Ops Observability**
   - Extract browser-safe `@tcg/platform-kernel/replay` (`expandReplayTimelineChunk`), proxy `GET /api/nakama/replays/:replayId/frames` with aligned bounds in Pack Studio Server, code-split Studio Web (`< 500 kB` JS chunks) with offline OpenAPI & delta scrubber views, harden Nakama series timeouts/replay deletes + `tcg_ops_*` counters, and mirror `expand_replay_chunk` + bookmarks/offline JSON/reconnect locks in Godot 4.3.

## Consequences

- WAN TLS deployments isolate Prometheus metrics to loopback while throttling API/RPC abuse without degrading WebSocket gameplay or chunked web UI loads.
- Host-side backup cron jobs, systemd timers, and Compose `backup-runner` containers always operate on the same `NAS_BACKUP_DIR` path.
