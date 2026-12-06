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

## Verification

```bash
npm run ci:fast
docker compose up -d --wait && npm run test:nakama-smoke
```
