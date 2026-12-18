# ADR-0001: IP-Free Pack Studio, Hybrid Card Authoring, and Runtime Upgrade Contracts

- **Status**: Accepted
- **Date**: 2026-12-06
- **Related Issue**: #2

## Context

The Multi-TCG Platform Engine (`MULTI_TCG_PLATFORM`) hosts multiple trading card games via dynamically mounted external Game Packs (both single-system packs and future custom multi-system TCGs). Earlier single-game experiments showed two failure modes:
1. Encoding every cross-game card effect inside one monolithic JSON Schema AST explodes in schema complexity and validator footprint while still failing on game-specific mechanics.
2. Scattering card scraping, PDF art extraction, catalog compilation, deck validation, pack staging, and Nakama runtime inspection across disconnected CLI scripts slows down multi-set authoring and makes platform upgrades (Nakama, Godot, SDK) risky.

## Decisions

1. **100% IP-Free Local Pack Studio (`tools/admin-portal`)**:
   - The Admin Portal lives in `MULTI_TCG_PLATFORM/tools/admin-portal` as an independent workspace (`@tcg/admin-portal`), adding zero bytes to `nakama-server/dist/index.js`.
   - It contains zero game-specific card data, URLs, or rules. External packs opt into studio workflows by declaring a generic `studio.config.json` with paths to their own inbox, fetcher, art extractor, compiler, and audit scripts.
   - Runtime security & scale guarantees: bound strictly to `127.0.0.1:4173` (configurable via `STUDIO_PORT`), Host/Origin CSRF checks on mutating endpoints, symlink-free path containment (`resolveInsideDir`), secret/header redaction in logs and error payloads, explicit `POST /api/packs/:packId/trust` approval before running external hook scripts, resumable SSE job streaming (`?offset=` / `Last-Event-ID`), and paginated `/drafts` + indexed 20k-card catalog search.

2. **Three-Layer Hybrid Card Authoring & Dual-Entry Workflow**:
   - **Layer 1 — Printed Provenance**: Raw source imports (API/PDF/JSON) are hashed with SHA-256 (`sourceDigest`) and never mutated by rule generation or balance overrides.
   - **Layer 2 — Hybrid Executable Rules**: Each external game pack defines its own lightweight declarative templates for the ~70–80% routine card patterns on top of `@tcg/sdk`'s `ContinuationFrame` + `fx.op`, while retaining strongly typed TypeScript `CardScript` escape hatches for complex interactions. Unrecognized clauses are flagged `needs_review`/`blocked` rather than silently approximated.
   - **Layer 3 — Versioned Drafts & Conflict Guards**: Both automated generation entry points (in-tool Deterministic Compiler / configurable LLM API, and Agent Task Bundle export/import) write to the same versioned `authoring/drafts.json` store with explicit `manualOverrides` locks so re-running generation never silently overwrites human edits.

3. **Explicit Upgrade Contracts for Nakama, Godot, Kernel, and SDK**:
   - External Game Packs depend solely on `@tcg/platform-kernel` (`PLATFORM_PROTOCOL_VERSION`) and `@tcg/sdk` (`SDK_API_VERSION`), with zero direct Nakama or Godot imports.
   - `PackManifest.engineCompat` (`protocolVersion`, `minSdkVersion`, optional `maxSdkVersion`) is verified during `buildGamePack()`, staged in `scripts/stage-packs.mjs`, and surfaced by the Admin Portal's Upgrade Doctor alongside local Node, Docker, Nakama, and Godot checks.
   - Upgrading Nakama is gated by `nakama-server` unit tests + ES5 AST/size check + Docker smoke test; upgrading Godot is gated by `godot-client` headless tests (`npm run test:godot`) with zero game rules duplicated in GDScript.

## Consequences

- Adding a new TCG requires only implementing its external Game Pack + optional `studio.config.json` hooks; the entire authoring studio, format/banlist/preset manager, Upgrade Doctor, and Nakama Ops dashboard work immediately.
- Platform maintainers can bump Nakama or Godot versions with deterministic local automated verification before touching any Game Pack.
