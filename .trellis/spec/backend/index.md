# Backend Development Guidelines

> Architecture and coding guidelines for the IP-free Multi-TCG Platform Engine backend.

---

## Architecture Overview

See [README.md](../../../README.md) and [CONTEXT.md](../../../CONTEXT.md) for the authoritative workspace overview and domain glossary.

- `packages/platform-kernel` — Game-agnostic `GameModule` contract, `SeatRing`, `BoardTopologySpec`, `AuthorityOwner`, `LifecycleClock`, `ReplayStream`, `FormatPolicy`, `en`/`ja`/`zh` localization, and `PracticeBot`.
- `packages/tcg-sdk` — Composable TypeScript Effect Primitives DSL (`ContinuationStack`, `ContinuousLayer`, `TriggerScheduler`, deterministic RNG, `EntityRef`), horizontal mechanics kits, and pack build/validation tooling.
- `packs/demo-elements` — Original IP-free demonstration pack (`en`/`ja`/`zh`) validating 1v1, 2v2, FFA, Deck Lab, Nakama dynamic pack loading, and client UI end-to-end.
- `nakama-server` — Slim ES5 Nakama 3.34 authoritative host dynamically mounting trusted external Game Packs at runtime.

## Core Principles

1. **100% IP-free core**: Never commit commercial card-game rules, card catalogs, localized card text, or artwork into this repository. Specific games live in external Game Pack repositories mounted dynamically at runtime.
2. **Server authority**: All game state transitions, legal-action generation, hidden-information projection, clocks, and replay logging are owned exclusively by the server host.
3. **Slim ES5 bundle**: Keep `nakama-server/dist/index.js` well under the CI size budget (`< 1.5 MB`).

## Runtime & Replay Invariants

- **Trigger & continuation bounds (`@tcg/sdk`)**: `TriggerQueueState` prunes `"resolved"` and `"cancelled"` items once their enclosing frame pops (or when `frames` is empty and no active item remains), keeping queue lookups bounded while preserving monotonic `nextId` IDs. `resumeContinuation` accepts `answer = []` for `pay_cost` when `amount === 0` even if `cancelable === false`.
- **Trusted & chunked replay (`@tcg/platform-kernel`, `nakama-server`)**: `AuthorityOwner.create` accepts `catalogAlreadyOverridden` (cached per format on `LoadedPack`) and `replayMode`, `AuthorityOwner.project(viewer, { skipLegalActions })` omits `legalActions` when requested, and `dispatchReplayStep` bypasses wire JSON validation/ledgers while keeping exact state isolation, revision, and event seq parity. `buildReplayTimelineChunk` and `tcg_replay_frames` support `startStep`, `maxFrames` (`1..200`), `maxBuildMs` (`4500ms` default budget), `includeLegalActions`, and `compactTopology`. `ReplaySummary` includes `seatCount`.
- **Practice Bot pacing & safety (`@tcg/platform-kernel`, `nakama-server`)**: Passive `play_or_act` intents (`pass`, `end_turn`, `end_phase`, `decline`, `skip`) score `2`; `answerPrompt` falls back to `poolRefs` for `pay_cost` or emits `cancelled: true` on cancelable impossible prompts. `match-handler` sets `botCooldownTicks = 4` on `waiting_for_players -> playing`, applies exponential-capped reject backoff (`min(50, 5 * botConsecutiveRejects)`), and pauses bot ticks in `roomMode === "bot"` when no non-spectator human is connected.
- **Session & launch hardening**: `nakama-server/config.yml` sets `session.token_expiry_sec: 3600` and `refresh_token_expiry_sec: 86400`; `joinTeamSeries` rolls back `status` from `"launching"` to `"recruiting"` if match creation fails; Pack Studio's `nakama-ops-service` caches tokens by JWT `exp - 15s` skew (45s fallback).

## Verification

```bash
npm run ci:fast
docker compose up -d --wait && npm run test:nakama-smoke
```
