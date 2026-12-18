# ADR-0003: Room Lifecycle CAS Launch and Clock State Machine

- **Status**: Accepted
- **Date**: 2026-12-18
- **Related Issues**: #10, #23, #25, #27

## Context

Private 6-character lobbies, practice-bot solo rooms, hotseat test rooms, and multi-table `2on2`/`3on3` Team Series rooms share Nakama storage and live match lifecycle hooks. Unchecked transitions risk duplicate match launches, orphaned room keys, or missed bot-first opening turns and reconnect clocks.

## Decisions

1. **CAS Room Launch & Cleanup (`nakama-server/src/room-service.ts`)**:
   - Room state mutations (`join`, `ready`, `launch`, `rematch`) use Nakama Storage Compare-And-Swap (`version` preconditions) so concurrent joins or launch triggers cannot double-allocate matches or corrupt team board assignments.
   - Failed or stale launches roll back / clean up room state deterministically across both single-table rooms and `2on2`/`3on3` Team Series series records.

2. **Clock & Turn State Machine (`LifecycleClockManager` + `AuthorityOwner`)**:
   - Match clocks track `waiting_for_players`, per-seat active turn clocks (`turnTimeoutMs`), and disconnect grace windows (`reconnectGraceMs`, default `120s`) using explicit clock fact transitions rather than ad-hoc timers.
   - For `roomMode: "bot"`, Nakama dispatches `PracticeBotPolicy` (`chooseDefaultBotAction`) through `AuthorityOwner.dispatch`, including autonomous bot-first opening sequences until a human prompt or terminal state is reached.

## Consequences

- Concurrent room launches remain linearizable without external locking services.
- Client turn/reconnect countdowns stay synchronized with authoritative server clock facts across direct joins, reconnects, spectators, and hotseat switches.
