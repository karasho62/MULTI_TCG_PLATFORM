# Ubuntu 24.04 NAS Operations: Systemd, Cron & Loopback Telemetry

This guide documents turnkey, zero-host-Node.js operations for Docker-only Ubuntu 24.04 NAS deployments using `scripts/nas-backup.sh`, `backup-runner`, `verify-runner`, and loopback-only Prometheus monitoring. Keep `.env.nas` (`chmod 600`) strictly out of version control.

## Prerequisites & Upgrade Safety

1. Copy [`.env.nas.example`](../../.env.nas.example) to `.env.nas` (`chmod 600 .env.nas`) and configure:
   - `COMPOSE_PROJECT_NAME=multi-tcg` (ensures systemd timers, cron jobs, and `scripts/nas-backup.sh` always attach to the live stack rather than a folder-basename project)
   - `HOST_UID` and `HOST_GID` matching the host operator UID/GID (`id -u` / `id -g`, default `1000:1000`)
   - All fail-closed `POSTGRES_PASSWORD` and `NAKAMA_*` secrets
2. **One-time Wave 10 -> Wave 11+ upgrade reclaim**: prior Wave 9/10 `pack-stager` runs executed as `root:root`. Before running non-root `pack-stager` on an upgraded host, reclaim ownership once:

```sh
sudo chown -R "$(id -u):$(id -g)" node_modules .local-packs nakama-server/dist packs/demo-elements/dist packages/*/dist
```

If any of those directories remain non-writable, Wave 12's `pack-stager` entrypoint exits immediately with `PACK_STAGER_PERMS_ERROR` and prints the exact command above.

## Multi-Pack Staging & Hot Reload

When staging external packs from a directory mounted into `/packs-in`:

```ini
# Inside .env.nas
COMPOSE_PROJECT_NAME=multi-tcg
HOST_UID=1000
HOST_GID=1000
TCG_EXTERNAL_PACKS_MOUNT=../external-packs
TCG_PACKS_SCAN_DIR=/packs-in
```

Build Studio first (if using `--profile studio`), run `pack-stager`, and reload Nakama Goja memory with retry-backed verification:

```sh
docker compose --env-file .env.nas -f docker-compose.yml -f docker-compose.nas.yml --profile studio build studio
docker compose --env-file .env.nas -f docker-compose.yml -f docker-compose.nas.yml --profile stage run --rm pack-stager
EXPECT_PACKS=2 sh scripts/nas-backup.sh reload-nakama
```

## Ubuntu 24.04 Systemd Services & Timers

Replace `/opt/multi-tcg/MULTI_TCG_PLATFORM` with the repository path on your host. Replace `User=`/`Group=` if your Docker operator runs under a dedicated user in the `docker` group.

### Daily Backup Service and Timer

Create `/etc/systemd/system/tcg-nas-backup.service`:

```ini
[Unit]
Description=Multi-TCG Nakama Postgres Backup and Retention Prune
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=/opt/multi-tcg/MULTI_TCG_PLATFORM
Environment=ENV_FILE=.env.nas
Environment=COMPOSE_PROJECT_NAME=multi-tcg
Environment=NAS_BACKUP_DIR=backups
Environment=KEEP=7
ExecStart=/bin/sh scripts/nas-backup.sh cron-backup

[Install]
WantedBy=multi-user.target
```

Create `/etc/systemd/system/tcg-nas-backup.timer`:

```ini
[Unit]
Description=Daily Multi-TCG Nakama Postgres Backup Timer

[Timer]
OnCalendar=*-*-* 03:15:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
```

`cron-backup` internally acquires a non-blocking `flock` lock (`LOCK_FILE=/tmp/tcg-nas-backup.lock`), delegates `pg_dump --format=custom --compress=9` + `.sha256` generation (`0o600`) to `backup-runner`, and prunes old archives down to `KEEP`.

### Periodic Ops Verify Service and Timer

Create `/etc/systemd/system/tcg-nas-verify.service`:

```ini
[Unit]
Description=Multi-TCG Non-Destructive NAS Ops Health Check
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
WorkingDirectory=/opt/multi-tcg/MULTI_TCG_PLATFORM
Environment=ENV_FILE=.env.nas
Environment=COMPOSE_PROJECT_NAME=multi-tcg
Environment=EXPECT_PACKS=1
Environment=MAX_AGE_HOURS=26
Environment=NAKAMA_HTTP_URL=http://nakama:7350
# Optional when `--profile studio` is active (`docker-compose.nas.yml` appends `studio:4173,studio` to STUDIO_ALLOWED_HOSTS; setting STUDIO_URL automatically enables `--check-metrics`):
# Environment=STUDIO_URL=http://studio:4173
# Or force `--check-metrics` without Studio via `Environment=VERIFY_CHECK_METRICS=1`:
# Environment=VERIFY_CHECK_METRICS=1
ExecStart=/bin/sh scripts/nas-backup.sh verify

[Install]
WantedBy=multi-user.target
```

Create `/etc/systemd/system/tcg-nas-verify.timer`:

```ini
[Unit]
Description=15-Minute Multi-TCG NAS Ops Health Timer

[Timer]
OnCalendar=*:0/15
Persistent=true

[Install]
WantedBy=timers.target
```

Enable both timers:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now tcg-nas-backup.timer tcg-nas-verify.timer
sudo systemctl list-timers 'tcg-nas-*'
```

## Crontab Equivalents

If you prefer `cron` over systemd timers (`crontab -e`):

```cron
# Daily 03:15 UTC Postgres backup + prune (flock-guarded inside scripts/nas-backup.sh)
15 3 * * * cd /opt/multi-tcg/MULTI_TCG_PLATFORM && ENV_FILE=.env.nas COMPOSE_PROJECT_NAME=multi-tcg KEEP=7 sh scripts/nas-backup.sh cron-backup >> backups/cron-backup.log 2>&1

# Every 15 minutes: non-destructive Nakama + pack + backup-age check
*/15 * * * * cd /opt/multi-tcg/MULTI_TCG_PLATFORM && ENV_FILE=.env.nas COMPOSE_PROJECT_NAME=multi-tcg EXPECT_PACKS=1 MAX_AGE_HOURS=26 sh scripts/nas-backup.sh verify >> backups/cron-verify.log 2>&1
```

## Loopback-Only Prometheus & Observability

`docker-compose.nas.yml` binds Nakama's built-in Prometheus endpoint strictly to loopback (`127.0.0.1:${NAKAMA_METRICS_PORT:-9100}:9100`), never off-loopback:

- **Nakama runtime metrics (`:9100/metrics`)**: Go runtime, database, socket, and match-system metrics (also probeable directly via `node scripts/verify-deploy.mjs --nakama-prom-url http://127.0.0.1:9100/metrics`, with `NAS_BACKUP_DIR` from `.env.nas` used automatically as backup-dir fallback when `--max-backup-age-hours` is set without `--backup-dir`).
- **Custom TCG counters**: Exposed in JSON via `tcg_health.metrics` (`NakamaStatusReport.metrics` in Pack Studio), as raw Prometheus `0.0.4` text via Nakama RPC `/v2/rpc/tcg_metrics?unwrap`, and proxied secret-free at `GET /api/nakama/metrics` when Pack Studio (`--profile studio`) runs on `127.0.0.1:4173`.
- **Pack Studio container telemetry**: Surfaced by `DoctorReport.runtime` (`uptimeSec`, `rssBytes`, `activeJobs`, `activeSseStreams`, `cacheCounts`, `llmStats`) via `GET /api/doctor`.

Example loopback-only `prometheus.yml` scrape snippet (keep any optional `http_key` in external secret files, never in repository configs):

```yaml
scrape_configs:
  - job_name: nakama-runtime
    scrape_interval: 15s
    metrics_path: /metrics
    static_configs:
      - targets: ["127.0.0.1:9100"]

  - job_name: tcg-custom-metrics-via-studio
    scrape_interval: 15s
    metrics_path: /api/nakama/metrics
    static_configs:
      - targets: ["127.0.0.1:4173"]
```

## Optional TLS Reverse-Proxy Hardening (NGINX & Caddy)

When exposing Nakama or Pack Studio remotely via `docker-compose.tls.yml` (`--profile tls`, `:7443`), Prometheus `/metrics` and `/studio/metrics` must remain blocked (`HTTP 404`) at the WAN edge while `/v2/rpc/` and `/studio/api/` are rate-limited (`limit_req_zone` `30r/s`, `burst=60`), leaving `/ws` WebSocket upgrades and `/studio/` static bundle fetches unthrottled.

Equivalent standalone `Caddyfile` reference (TLS 1.2/1.3 automatic certificates, `/studio/*` subpath stripping, WebSocket upgrade passthrough, and edge `/metrics` blocking):

```caddyfile
example.com {
	tls {
		protocols tls1.2 tls1.3
	}

	header {
		X-Content-Type-Options "nosniff"
		X-Frame-Options "SAMEORIGIN"
		Referrer-Policy "no-referrer"
	}

	@blocked_metrics path /metrics /studio/metrics
	handle @blocked_metrics {
		respond 404
	}

	redir /studio /studio/ 301

	handle_path /studio/* {
		reverse_proxy 127.0.0.1:4173 {
			flush_interval -1
			header_up X-Forwarded-Proto {scheme}
		}
	}

	handle {
		reverse_proxy 127.0.0.1:7350
	}
}
```

Keep `prometheus.yml` scrape targets bound strictly to loopback (`127.0.0.1:9100` and `127.0.0.1:4173`), never via the public TLS proxy.

## Restore & Diagnostics Reference

- List backups: `sh scripts/nas-backup.sh --project multi-tcg list`
- Restore verified `.dump`: `sh scripts/nas-backup.sh --project multi-tcg restore backups/<archive>.dump`
- Inspect timer logs: `journalctl -u tcg-nas-backup.service -u tcg-nas-verify.service -n 100 --no-pager`

See also:

- [Platform README](../../README.md)
- [Backup Shell Wrapper](../../scripts/nas-backup.sh)
- [ADR-0004: NAS Compose Overlay, Containerized Pack Studio, and Multi-Pack Deployment](../adr/0004-nas-compose-overlay-and-multi-pack-deployment.md)
- [ADR-0005: Optional NAS TLS Reverse-Proxy, Automated Backups, and Zero-Config Pack Hygiene](../adr/0005-nas-tls-and-backup-ops.md)
- [ADR-0006: Non-Root NAS Ops, TLS Studio Subpath, Backup-Age Monitoring, and Same-Version Pack Hot-Reload](../adr/0006-ops-health-and-replay-lifecycle.md)
- [ADR-0007: Telemetry, Ops Envelope Consistency, and Container Hardening](../adr/0007-telemetry-openapi-and-ops-hardening.md)
- [ADR-0008: TLS Edge Rate-Limiting, Delta Replay Expansion, and Series Resilience](../adr/0008-tls-rate-limiting-delta-replay-and-series-resilience.md)
- [ADR-0009: Pack Staging Envelopes, Studio Byte-LRU & HEAD Metrics, Stride Replays, and Buildx CI](../adr/0009-staging-envelopes-studio-budgets-and-stride-replay.md)
