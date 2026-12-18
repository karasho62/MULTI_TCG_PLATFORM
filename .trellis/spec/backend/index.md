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

- **Trigger, continuation & pack-builder bounds (`@tcg/sdk`, `@tcg/platform-kernel`)**: `TriggerQueueState` pops empty frames immediately and prunes `"resolved"` and `"cancelled"` items whenever `waiting` is empty or the enclosing frame pops, keeping queue lookups bounded while preserving monotonic `nextId` IDs. `resumeContinuation` accepts `answer = []` for `pay_cost` when `amount === 0` even if `cancelable === false`, and `collectCandidateMeta` uses `Object.create(null)` so entity IDs like `"__proto__"` are safe. `LifecycleClockManager` accepts `number | readonly number[]` and resolves seats by `seatIndex` (supporting sparse `seatIndex` rings). `pack-builder` validates non-empty unique `zoneId`s on `board.cardZones` and verifies `format.overrides` / `manifest.presets` card IDs against the merged catalog.
- **Trusted & chunked replay (`@tcg/platform-kernel`, `nakama-server`)**: `AuthorityOwner.create` accepts `catalogAlreadyOverridden` (cached per format on `LoadedPack`) and `replayMode`, `AuthorityOwner.project(viewer, { skipLegalActions, omitTopology })` omits `legalActions` and/or skips `topology` cloning when requested, and `dispatchReplayStep` preserves `clone(this.state)` mutation isolation even in `replayMode` while bypassing wire JSON validation/ledgers and keeping exact revision/seq parity. `tcg_replay_frames` accepts `replayId`, `viewerSeat`, `startStep`, `maxFrames` (`1..200`, defaulting to `MAX_REPLAY_FRAMES_PER_CHUNK = 200` in `buildMatchReplayFrames` when omitted), `includeLegalActions`, and `compactTopology`; `buildMatchReplayFrames` and `buildReplayTimelineChunk` additionally support `maxBuildMs` (`4500ms` default budget) and `omitFrameTopology`. `buildMatchReplayFrames` short-circuits past-end `startStep >= totalFrames` without loading pack modules; `saveMatchReplay` validates non-empty `replayId` and clamps non-finite `recordedAtMs` before computing reverse-timestamp storage keys; `ReplaySummary` includes `seatCount`.
- **Pack, room, deck & lifecycle hardening (`nakama-server`)**: `pack-registry` freezes the injected `runtimeSdk`, validates `manifest.formats`/`presets` arrays and `gameModule.packId`, deduplicates `packs/index.json` entries in `listInstalledPacksSummary`, and pre-serializes `clientPackRpcResponse` on pack load (`rpcGetPack` returns the cached envelope without re-parsing/re-stringifying multi-MB pack JSON). `joinPrivateRoom` rejects an already-seated player claiming a different `seatIndex` (`ALREADY_SEATED`); `joinTeamSeries` preserves already-launched board decks on retry and treats shared `[0, 1]` wins as `"draw"`; `deleteUserDeck` rejects empty `expectedVersion` (`INVALID_VERSION`); `listUserDecksPage` with `packId` advances up to `100` storage pages past empty non-matching pages. `match-handler` resolves seats by `seatIndex` (not array position), hoists `clockJson` serialization once per `broadcastProjections`, tracks `eliminatedSeats` so eliminated 3P/4P FFA seats do not trigger disconnect timeouts or win on fallback termination, and starts `emptySinceMs` for `bot`/`hotseat` matches whenever no non-spectator human remains connected.
- **Practice Bot pacing & safety (`@tcg/platform-kernel`, `nakama-server`)**: Passive `play_or_act` intents (`pass`, `end_turn`, `end_phase`, `decline`, `skip`) score `2`; `answerPrompt` falls back to `poolRefs` for `pay_cost` or emits `cancelled: true` on cancelable impossible prompts. `match-handler` sets `botCooldownTicks = 4` on `waiting_for_players -> playing`, caches `lastBotIdleRevision` so idle human turns skip repeated per-tick bot projections until `authority.getRevision()` advances, applies linear-capped reject backoff (`min(50, 5 * botConsecutiveRejects)`), and pauses bot ticks in `roomMode === "bot"` when no non-spectator human is connected.
- **Session & launch hardening**: `nakama-server/config.yml` sets `session.token_expiry_sec: 3600` and `refresh_token_expiry_sec: 86400`; `joinTeamSeries` rolls back `status` from `"launching"` to `"recruiting"` if match creation fails; Pack Studio's `nakama-ops-service` caches tokens by JWT `exp - 15s` skew (45s fallback).

## Verification

```bash
npm run ci:fast
docker compose up -d --wait && npm run test:nakama-smoke
```
