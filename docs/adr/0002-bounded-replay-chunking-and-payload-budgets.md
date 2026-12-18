# ADR-0002: Bounded Replay Chunking, Delta Projections, and Payload Budgets

- **Status**: Accepted
- **Date**: 2026-12-18
- **Related Issues**: #10, #25, #27

## Context

Multiplayer matches and long rule-verification replays can span hundreds of actions over rich board topologies and 10k+ card catalogs. Sending unchunked replay payloads or repeating full board topology on every revision risks Goja memory spikes on Nakama 3.34, bloated WebSocket frames in Godot 4.3, and exceeding the strict `< 1.5 MB` ES5 bundle ceiling.

## Decisions

1. **Bounded Replay Chunking & Checkpoints (`@tcg/platform-kernel` + `nakama-server`)**:
   - Replay playback reconstructs deterministic slices through `buildReplayTimelineChunk` bounded by `MAX_REPLAY_FRAMES_PER_CHUNK = 200` and `DEFAULT_REPLAY_BUILD_BUDGET_MS = 4500`, returning explicit `ReplayErrorCode` diagnostics when bounds or replay hashes fail.
   - `AuthorityOwner` and `buildReplayTimelineChunk` reuse periodic `ReplayCheckpoint` snapshots so chunked `tcg_replay_frames` RPC fetches avoid replaying from revision `0` on later chunks.
   - Replays support `compactTopology` to omit redundant static zone schemas once received by the client.

2. **Delta `OP_SYNC` & `omitTopology` Projection Negotiation (`nakama-server` + `godot-client`)**:
   - `OP_SYNC` supports optional `sinceRevision` and tri-state `omitTopology` flags so reconnecting or steady-state clients avoid resending unchanged state or full board topology when already cached.
   - Match handlers maintain lazy per-pack `client-pack.json` loading and partitioned deck storage keys to keep match bootstrap and WebSocket broadcast overhead bounded.

3. **ES5 Server Bundle & Cross-Workspace Performance Budgets**:
   - `nakama-server/dist/index.js` must remain ES5-parseable (`acorn`) and strictly under `1,572,864` bytes (`1.5 MB`).
   - `scripts/run-perf-bench.mjs` enforces repeatable median latency and heap-delta budgets across `@tcg/platform-kernel`, `@tcg/sdk`, `@tcg/nakama-server`, and `@tcg/admin-portal`.

## Consequences

- Long replays load progressively in Godot without blocking Nakama ticks or hitting payload caps.
- Topology caching stays strictly optional and backward-compatible with older clients.
