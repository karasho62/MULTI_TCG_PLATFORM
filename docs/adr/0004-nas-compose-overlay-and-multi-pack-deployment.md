# ADR-0004: NAS Compose Overlay, Containerized Pack Studio, and Multi-Pack Deployment

- **Status**: Accepted
- **Date**: 2026-12-18
- **Related Issues**: #10, #27, #28

## Context

Deploying `MULTI_TCG_PLATFORM` together with external Game Packs onto an Ubuntu 24.04 Docker-only NAS host (with no host Node.js runtime) introduces four operational constraints:
1. Local development and CI rely on `docker-compose.yml` dev defaults and ephemeral host ports, whereas a LAN/Tailscale-reachable NAS deployment must fail closed if any default database password or Nakama signing/server key is left unset.
2. Postgres, Nakama, and optional Pack Studio containers must avoid host port collisions with common NAS services (`8080`, `8000`, `7700`, `5433`, `4200`) and protect disk/RAM via explicit resource caps and log rotation.
3. Non-root `heroiclabs/nakama:3.34.0` requires deterministic `0755`/`0644` permissions on read-only `:ro` runtime/pack mounts without copying unused build artifacts.
4. Pack Studio (`tools/admin-portal`) imports TypeScript workspace packages (`@tcg/platform-kernel`, `@tcg/sdk`) and enforces loopback-only defaults; running it in a slim `node:22-alpine` container requires bundling, writable settings storage, and explicit opt-in bind/allowlist configuration.

## Decisions

1. **Layered NAS Compose Overlay (`docker-compose.nas.yml`) & Fail-Closed Env Guards**:
   - `docker-compose.nas.yml` layers on top of `docker-compose.yml` using `--env-file .env.nas` (seeded from `.env.nas.example`, `chmod 600`, gitignored and dockerignored).
   - Required `${VAR:?...}` interpolation guards enforce non-empty `POSTGRES_PASSWORD` and `NAKAMA_*` keys, and `scripts/verify-deploy.mjs` rejects known dev-default credentials and URL-reserved characters in `POSTGRES_PASSWORD`.
   - Services set `restart: unless-stopped`, memory/CPU limits (`postgres` `512m`, `nakama` `1536m`, `studio` `512m`), `json-file` log rotation (`10m` x `5`), internal-only Postgres (`5432` unpublished), `127.0.0.1`-bound Console (`7351`), gRPC (`7349`), and Studio (`4173`), and explicit `NAKAMA_BIND_HOST` binding for HTTP/WebSocket (`7350`).

2. **Containerized Pack Studio (`tools/admin-portal/Dockerfile`) & Read-Only Pack Separation**:
   - Root `.dockerignore` excludes `.git`, `node_modules`, `.local-packs`, `.env*` (except `!.env.nas.example`), `.studio.local.json`, `godot-client`, logs, and build caches from Docker build context.
   - Multi-stage `node:22-alpine` builds `packs/demo-elements/dist/`, Vite `tools/admin-portal/dist/web/`, and an `esbuild` ESM server bundle at `tools/admin-portal/dist/index.mjs` (preserving `PORTAL_ROOT` resolution), running as non-root `USER node` with `init: true` and an `/api/health` `HEALTHCHECK`.
   - Container access stays gated behind explicit `STUDIO_BIND_HOST`, `STUDIO_ALLOWED_HOSTS`, `STUDIO_ALLOWED_ORIGINS`, `STUDIO_SETTINGS_FILE` (`/data/studio.local.json`), and `STUDIO_NAKAMA_FROM_ENV`, while pack writes against `:ro` mounts fail clearly with `READ_ONLY_PACK`.

3. **Docker-Only Multi-Pack Staging & Live Verification (`scripts/verify-deploy.mjs`)**:
   - The `pack-stager` (`profiles: ["stage"]`, `node:22-alpine`) compiles `demo-elements` + `nakama-server/dist/index.js` and runs `scripts/stage-packs.mjs` (copying only the 5 required pack runtime files, validating ES5 AST + `engineCompat`, and normalizing `0o755`/`0o644` modes); `check-ip-hygiene.mjs --check-stage-schema .local-packs` runs in CI `fast-checks` for IP-free core packs.
   - `scripts/verify-deploy.mjs` combines `.env.nas` validation, `scripts/nakama-smoke.mjs` (`http://`/`https://` -> `ws://`/`wss://`, configurable timeouts), and optional Studio `/`, `/api/health`, `/api/nakama/status` probes, while `scripts/check-ip-hygiene.mjs` strictly permits only `http://nakama:7349`, `http://nakama:7350`, and `http://nakama:7351` for internal Compose service links.

## Consequences

- NAS deployments require only Docker Compose and `.env.nas` (zero host Node.js), while keeping local development and CI `docker-compose.yml` workflows untouched.
- Repository history, Docker build contexts, and verification logs remain 100% IP-free and zero-secret.
