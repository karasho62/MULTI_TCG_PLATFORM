# ADR-0006: Non-Root NAS Ops, TLS Studio Subpath, Backup-Age Monitoring, and Same-Version Pack Hot-Reload

- **Status**: Accepted
- **Date**: 2026-12-19
- **Context**: Wave 11 follow-up to [ADR-0005](0005-nas-tls-and-backup-ops.md) addressing Ubuntu 24.04 Docker-only NAS operational findings: root-owned `pack-stager` artifacts, restarting `nakama` after disk bundle/pack updates, zero-socket container backups, opt-in TLS `/studio/` proxying, cron-safe backup-age health checks, shared ES5 AST validation, and same-version `contentSha256` pack hot-reload.

## Decision

1. **Non-Root `pack-stager`, Lockfile Cache & Post-Stage `nakama` Restart (`docker-compose.nas.yml`, `scripts/nas-backup.sh`)**:
   - Run `pack-stager` as `${HOST_UID:-1000}:${HOST_GID:-1000}` (`HOME=/tmp`, `NPM_CONFIG_CACHE=/tmp/.npm`) and hash `package-lock.json` into `node_modules/.stager-lock.sha256` (`PACK_STAGER_FORCE_INSTALL=1` override) so host workspaces avoid `root:root` build outputs and redundant `npm ci` runs.
   - Forward `TCG_PACKS_SCAN_DIR` cleanly into `pack-stager` and deduplicate identical cross-mount `demo-elements` staging candidates via `contentSha256`.
   - Codify running `docker compose ... restart nakama` (or `sh scripts/nas-backup.sh reload-nakama`) after `pack-stager` updates `./nakama-server/dist/index.js` or `./.local-packs/` when the Compose service definition did not change, so Nakama reloads the updated Goja bundle into memory.

2. **Zero-Socket Container Backup & Ops Runners (`docker-compose.nas.yml`, `scripts/nas-backup.sh`)**:
   - Add `backup-runner` (`postgres:15-alpine`, `profiles: ["backup"]`) and `verify-runner` (`node:22-alpine`, `profiles: ["ops"]`, `read_only: true`) plus POSIX host wrapper `scripts/nas-backup.sh` (`backup`, `restore`, `list`, `prune`, `verify`, `reload-nakama`) so Docker-only NAS hosts without host Node.js can back up, restore, and verify deployments without mounting `/var/run/docker.sock`.

3. **Opt-In `/studio/` TLS Subpath Proxy (`docker-compose.tls.yml`)**:
   - Gate `/studio` / `/studio/` proxying behind `TLS_ENABLE_STUDIO=1` (disabled by default), resolve `http://studio:4173` dynamically via Docker DNS `resolver 127.0.0.11` so `tls-proxy` boots even without `--profile studio`, enforce `absolute_redirect off;` on `/studio` redirects so `:7443` is preserved, disable proxy buffering (`3600s` timeouts) for SSE job streams, and require explicit `STUDIO_ALLOWED_HOSTS` / `STUDIO_ALLOWED_ORIGINS` when enabled.

4. **Cron-Safe Backup-Age Alerting (`scripts/nas-backup.mjs`, `scripts/verify-deploy.mjs`)**:
   - Add `nas-backup.mjs verify` (`verifyBackupHealth`) and `verify-deploy.mjs --max-backup-age-hours <n> [--backup-dir <dir>]` emitting one non-destructive, zero-secret health report covering Nakama, mounted packs, optional Studio, and latest backup freshness + SHA-256 integrity.

5. **Shared ES5 Stdlib Validation & `contentSha256` Index Digests (`scripts/stage-packs.mjs`, `scripts/check-ip-hygiene.mjs`)**:
   - Validate staged `rules.es5.js` bundles with `@tcg/sdk/es5-ast-guard` (`parseAndValidateEs5`) alongside `pack-builder.ts` and Nakama builds, and emit deterministic 64-hex `contentSha256` digests per pack entry in `packs/index.json` (validated by `--check-stage-schema`) to power same-version Nakama hot-reload and cross-container Pack Studio freshness checks.

## Consequences

- Ubuntu 24.04 NAS operators gain repeatable, least-privilege upgrade, backup/restore, and monitoring workflows with zero host Node.js and zero Docker socket mounts.
- Same-version external pack restages and cross-container Studio images never produce stale mtime false positives or silent Goja runtime drift.
