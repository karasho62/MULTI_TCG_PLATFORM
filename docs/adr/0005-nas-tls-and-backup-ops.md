# ADR-0005: Optional NAS TLS Reverse-Proxy, Automated Backups, and Zero-Config Pack Hygiene

- **Status**: Accepted
- **Date**: 2026-12-19
- **Context**: Wave 10 follow-up to [ADR-0004](0004-nas-compose-overlay-and-multi-pack-deployment.md) hardening remote NAS TLS/WSS transport, `nakama_data` backup/restore operations, zero-config multi-pack discovery, and RFC1918/CGNAT hygiene gates.

## Decision

1. **Optional TLS / WSS Reverse-Proxy Overlay (`docker-compose.tls.yml`)**:
   - Provide an opt-in `profiles: ["tls"]` `tls-proxy` service (`nginx:1.27-alpine`) layered atop `docker-compose.yml` + `docker-compose.nas.yml`.
   - Bind `${NAKAMA_TLS_BIND_HOST:-127.0.0.1}:${NAKAMA_HTTPS_PORT:-7443}:7443` (avoiding NAS host collisions on `443`, `8443`, `8080`, `8000`, `7700`, `5433`, and `4200`), mount `${NAKAMA_TLS_CERT_DIR}` containing `cert.pem` and `key.pem` read-only (`:ro`), enable HTTP/1.1 WebSocket `Upgrade` (`3600s` read/send timeouts) to `http://nakama:7350`, and enable gzip compression on multi-MB JSON RPC payloads such as `/v2/rpc/tcg_get_pack`.

2. **Automated Postgres Backup & Restore CLI (`scripts/nas-backup.mjs`)**:
   - Standardize NAS backup/restore operations via `backup`, `restore`, `list`, and `prune --keep <n>` subcommands wrapping `docker compose exec -T postgres pg_dump` (`--format=custom --compress=9`) and `pg_restore` (`--clean --if-exists --no-owner`).
   - Store `.dump` + `.sha256` pairs inside symlink-safe `backups/` (`0o700` directory, `0o600` files, excluded in `.gitignore` and `.dockerignore`). `restore` verifies `.sha256` before touching containers, stops `nakama`, restores Postgres, restarts `nakama`, and verifies live health via `scripts/verify-deploy.mjs` (`--health-only`).

3. **Zero-Config Multi-Pack Staging & Deploy Health Gates**:
   - Extend `scripts/stage-packs.mjs` with `--scan-dir <dir>` (and `TCG_PACKS_SCAN_DIR`) to deterministically discover `*/dist/manifest.json` or `*/manifest.json` while skipping dotfiles and symlinks and deduplicating identical source paths.
   - Extend `scripts/verify-deploy.mjs` with `--health-only`, `--expect-packs <n>`, and `--expect-zero-skipped` (`tcg_health` `skippedPackCount === 0`) so post-deploy and post-restore checks validate mounted pack health without mutating production match/deck tables.

4. **RFC1918 & CGNAT IP Hygiene Gate (`scripts/check-ip-hygiene.mjs`)**:
   - Flag literal private IPv4 addresses (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`, `100.64–127.x.x`) in tracked Compose files, Markdown docs, `.env.*.example` templates, `.github/`, and `tools/admin-portal/Dockerfile` while continuing to allow `127.0.0.1` loopback and internal `http://nakama:7349` / `http://nakama:7350` / `http://nakama:7351` Compose links.

## Consequences

- Remote Godot 4.3 clients and `scripts/verify-deploy.mjs` can target `https://` / `wss://` on port `7443` without modifying Nakama's internal plaintext listener or exposing `7349`/`7351` off loopback.
- Backups and restores remain atomic, checksum-verified, and excluded from Git commits and Docker build contexts.
