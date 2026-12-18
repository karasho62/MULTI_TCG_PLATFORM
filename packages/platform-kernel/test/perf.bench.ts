import assert from "node:assert/strict";
import {
  adjacentActiveSeats,
  AuthorityOwner,
  buildNPatternOrder,
  buildReplayTimelineChunk,
  canonicalJson,
  expandReplayTimelineChunk,
  LifecycleClockManager,
  nextTurnSeats,
  ok,
  orderedPriorityRing,
  parseWireIntentEnvelope,
  PLATFORM_PROTOCOL_VERSION,
  redactReplayRecord,
  sha256,
  sha256FirstUint32,
  validateDeckAgainstFormat,
  validateFormatSeatRing,
  validateSeatRing,
  type CardCatalog,
  type DeckSubmission,
  type FormatPolicy,
  type GameModule,
  type ReplayCheckpoint,
  type ReplayRecord,
  type SeatStatus,
  type TeamConfig,
} from "../src/index.js";
import { runPerfSuite } from "./perf-harness.js";

type BenchUnit = { id: string; hp: number; tags: string[] };
type BenchState = { step: number; active: number; units: BenchUnit[] };
type BenchIntent = { kind: "act"; tag: string };

function makeBenchFixture(unitCount = 240) {
  const topology = {
    layoutMode: "ffa_ring" as const,
    cardZones: [0, 1, 2, 3].map((i) => ({
      zoneId: `board-${i}`,
      label: { en: `Board ${i}` },
      owner: "seat" as const,
      visibility: "public" as const,
      kind: "row" as const,
      anchor: "front_row" as const,
    })),
  };

  const module: GameModule<BenchState, BenchIntent> = {
    packId: "kernel-bench",
    packVersion: "1.0.0",
    boardTopology: topology,
    validateDeck: () => ok(true),
    createInitialState: () =>
      ok({
        step: 0,
        active: 0,
        units: Array.from({ length: unitCount }, (_, i) => ({
          id: `u-${i}`,
          hp: 5,
          tags: ["unit", `s${i % 4}`],
        })),
      }),
    dispatch(state, seatIndex, intent) {
      const nextStep = state.step + 1;
      const units = state.units.slice();
      const targetIdx = nextStep % units.length;
      const target = units[targetIdx]!;
      units[targetIdx] = { ...target, hp: target.hp + 1 };
      return ok({
        state: {
          step: nextStep,
          active: (seatIndex + 1) % 4,
          units,
        },
        events: [
          {
            seq: 0,
            kind: "step",
            actorSeat: seatIndex,
            payload: { step: nextStep, tag: intent.tag },
            visibility: { kind: "public" },
          },
          {
            seq: 0,
            kind: "priv",
            actorSeat: seatIndex,
            payload: { secret: intent.tag },
            visibility: { kind: "seat", seatIndex },
          },
        ],
        gameOver: null,
      });
    },
    projectForSeat(state, viewer) {
      return {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "bench-m",
        packId: "kernel-bench",
        packVersion: "1.0.0",
        formatId: "bench-ffa",
        revision: state.step,
        turnNumber: state.step + 1,
        phase: "main",
        viewer,
        seats: [0, 1, 2, 3].map((seatIndex) => ({
          seatIndex,
          playerId: `u${seatIndex}`,
          eliminated: false,
        })),
        turn: {
          activeSeats: [state.active],
          turnDirection: "clockwise",
          prioritySeats: [state.active],
        },
        topology,
        zones: [0, 1, 2, 3].map((seatIndex) => {
          const seatUnits = state.units.filter(
            (_, idx) => idx % 4 === seatIndex,
          );
          return {
            zoneId: `board-${seatIndex}`,
            ownerScope: "seat",
            ownerSeat: seatIndex,
            visibility: "public",
            count: seatUnits.length,
            entities: seatUnits.map((u) => ({
              ref: { entityId: u.id, generation: 0 },
              entityKind: "card",
              ownerSeat: seatIndex,
              controllerSeat: seatIndex,
              zoneId: `board-${seatIndex}`,
              stats: { hp: u.hp },
              counters: {},
              badges: [],
              attachments: [],
            })),
          };
        }),
        combat: null,
        recentEvents: [],
        legalActions: null,
        gameOver: null,
      };
    },
    queryLegalActions: (_s, seatIndex) => ({
      seatIndex,
      revision: 0,
      actions: [],
      prompt: null,
      canConcede: true,
    }),
    extractClockFacts: (s) => ({
      terminal: false,
      turnNumber: s.step + 1,
      turnOwnerSeats: [s.active],
      decisionSeats: [],
      turnClockRunning: true,
      decisionClockRunning: false,
    }),
  };

  const format: FormatPolicy = {
    formatId: "bench-ffa",
    name: { en: "Bench FFA" },
    seatCount: 4,
    turnSchedule: "alternating_seat",
    roomKind: "single_table",
    deckRules: { sections: [] },
    banlist: {},
  };
  const catalog: CardCatalog = {
    packId: "kernel-bench",
    packVersion: "1.0.0",
    cards: {},
  };
  const seed = {
    matchId: "bench-m",
    packId: "kernel-bench",
    packVersion: "1.0.0",
    formatId: "bench-ffa",
    randomSeed: "bench-seed",
    seats: [0, 1, 2, 3].map((seatIndex) => ({
      seatIndex,
      playerId: `u${seatIndex}`,
      deck: { sections: {} },
    })),
  };
  const membership = [0, 1, 2, 3].map((seatIndex) => ({
    userId: `u${seatIndex}`,
    seatIndex,
  }));

  return { module, format, catalog, seed, membership };
}

function buildReplay(steps: number): {
  fixture: ReturnType<typeof makeBenchFixture>;
  replay: ReplayRecord;
  tailCheckpoint: ReplayCheckpoint | undefined;
} {
  const fixture = makeBenchFixture(240);
  const created = AuthorityOwner.create({
    ...fixture,
    trustedPureModule: true,
  });
  assert.ok(created.ok);
  const auth = created.value;
  for (let i = 0; i < steps; i++) {
    const seat = i % 4;
    const res = auth.dispatch(`u${seat}`, {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "bench-m",
      requestId: `req-${i}`,
      expectedRevision: i,
      intent: { kind: "act", tag: `t-${i}` },
    });
    assert.equal(res.receipt.result, "accepted");
  }
  const replay: ReplayRecord = {
    schema: "tcg-replay-1",
    replayId: `rep-${steps}`,
    packId: "kernel-bench",
    packVersion: "1.0.0",
    formatId: "bench-ffa",
    recordedAtMs: 1000,
    seed: fixture.seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };

  let tailCheckpoint: ReplayCheckpoint | undefined;
  if (steps >= 450) {
    const pre = buildReplayTimelineChunk({
      ...fixture,
      replay,
      viewer: { kind: "spectator" },
      startStep: 0,
      maxFrames: 450,
      includeLegalActions: false,
      omitFrameTopology: true,
      trustedPureModule: true,
    });
    assert.ok(pre.ok);
    tailCheckpoint = pre.value.checkpoint;
  }
  return { fixture, replay, tailCheckpoint };
}

const fixture40 = makeBenchFixture(40);
const { fixture, replay, tailCheckpoint } = buildReplay(500);
const envelopes = Array.from({ length: 5000 }, (_, i) => ({
  protocolVersion: PLATFORM_PROTOCOL_VERSION,
  matchId: "bench-m",
  requestId: `req-${i}`,
  expectedRevision: i,
  actingSeat: i % 4,
  intent: {
    kind: "attack",
    actionId: `act-${i}`,
    sourceRef: { entityId: `u-${i}`, generation: 0 },
    targetTeamId: "seat-1",
  },
}));

const b1hInputs = Array.from(
  { length: 256 },
  (_, i) => `wave13-sha-bench-${i}`,
);
const b1hCards: CardCatalog["cards"] = {};
const b1hMain: string[] = [];
for (let i = 0; i < 100; i++) {
  const cardId = `B1H-${i}`;
  b1hCards[cardId] = {
    cardId,
    setId: "S1",
    name: { en: cardId },
    cardType: "unit",
    colors: ["red"],
    cost: 1,
    stats: { ap: 1, hp: 1 },
    traits: [],
    keywords: [],
  };
  b1hMain.push(cardId);
}
const b1hCatalog: CardCatalog = {
  packId: "b1h-pack",
  packVersion: "1.0.0",
  cards: b1hCards,
};
const b1hFormat: FormatPolicy = {
  formatId: "b1h-std",
  name: { en: "B1h Standard" },
  seatCount: 2,
  turnSchedule: "alternating_seat",
  roomKind: "single_table",
  deckRules: {
    sections: [
      {
        sectionId: "main",
        label: { en: "Main" },
        minCards: 100,
        maxCards: 100,
        maxCopiesPerCard: 4,
        allowedCardTypes: ["unit"],
      },
    ],
  },
  banlist: {},
};
const b1hDeck: DeckSubmission = { sections: { main: b1hMain } };
const b1hEnvelope = {
  protocolVersion: PLATFORM_PROTOCOL_VERSION,
  matchId: "m-b1h",
  requestId: "req-b1h",
  expectedRevision: 0,
  actingSeat: 0,
  intent: {
    kind: "act",
    tag: "t0",
    nested: { arr: [1, 2, 3], flag: true },
  },
};

let b1hShaCalls = 0;
let b1hU32Calls = 0;
let b1hEnvOk = 0;
let b1hDeckOk = 0;

const fixture4 = makeBenchFixture(4);
const replay4 = (() => {
  const created = AuthorityOwner.create({
    ...fixture4,
    trustedPureModule: true,
  });
  assert.ok(created.ok);
  const auth = created.value;
  for (let i = 0; i < 500; i++) {
    const seat = i % 4;
    const res = auth.dispatch(`u${seat}`, {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: "bench-m",
      requestId: `req4-${i}`,
      expectedRevision: i,
      intent: { kind: "act", tag: `t-${i}` },
    });
    assert.equal(res.receipt.result, "accepted");
  }
  return {
    schema: "tcg-replay-1" as const,
    replayId: "rep-4-500",
    packId: "kernel-bench",
    packVersion: "1.0.0",
    formatId: fixture4.format.formatId,
    recordedAtMs: 1000,
    seed: fixture4.seed,
    actions: auth.getActionLog(),
    gameOver: auth.getGameOver(),
  };
})();

const b1iFullProbe = buildReplayTimelineChunk({
  ...fixture4,
  replay: replay4,
  viewer: { kind: "spectator" },
  startStep: 0,
  includeLegalActions: false,
  omitFrameTopology: false,
  deltaEncode: false,
  trustedPureModule: true,
});
assert.ok(b1iFullProbe.ok);
const b1iFullBytes = Buffer.byteLength(
  JSON.stringify(b1iFullProbe.value),
  "utf8",
);
let b1iFrames = 0;
let b1iLastStep = -1;
let b1iLastChunk: ReturnType<typeof buildReplayTimelineChunk> | null = null;
let b1hLastHex = "";
let b1hLastU32 = 0;

let b1jReady = false;
let b1jChecks = 0;
let b1jSeats4: SeatStatus[] = [];
let b1jSeats8: SeatStatus[] = [];
let b1jTeams4: TeamConfig[] = [];
let b1jCatalog: CardCatalog;
let b1jFormat4: FormatPolicy;
let b1jFormat8: FormatPolicy;
let b1jDeck: DeckSubmission;

function b1jSetup(): void {
  if (b1jReady) return;
  b1jSeats4 = [0, 1, 2, 3].map((seatIndex) => ({
    seatIndex,
    playerId: `b1j-p${seatIndex}`,
    eliminated: false,
  }));
  b1jSeats8 = Array.from({ length: 8 }, (_, seatIndex) => ({
    seatIndex,
    playerId: `b1j-f${seatIndex}`,
    eliminated: false,
  }));
  b1jTeams4 = [
    { teamId: "team-a", seats: [0, 2], leaderSeat: 0 },
    { teamId: "team-b", seats: [1, 3], leaderSeat: 1 },
  ];
  const cards: CardCatalog["cards"] = {};
  const main: string[] = [];
  const reserve: string[] = [];
  for (let i = 0; i < 20; i++) {
    const cid = `B1J-${i}`;
    cards[cid] = {
      cardId: cid,
      name: { en: `Card ${i}` },
      cardType: "unit",
      setId: "B1J",
      colors: ["red"],
      cost: 1,
      stats: { ap: 1, hp: 1 },
      traits: [],
      keywords: [],
    };
    for (let copy = 0; copy < 3; copy++) main.push(cid);
    if (i < 12) reserve.push(cid);
  }
  b1jCatalog = { packId: "b1j", packVersion: "1.0.0", cards };
  b1jFormat4 = {
    formatId: "b1j-2v2",
    name: { en: "2v2" },
    seatCount: 4,
    minSeats: 4,
    turnSchedule: "simultaneous_team",
    roomKind: "single_table",
    teams: b1jTeams4,
    deckRules: {
      sections: [
        {
          sectionId: "main",
          label: { en: "Main" },
          minCards: 40,
          maxCards: 60,
          maxCopiesPerCard: 4,
          allowedCardTypes: ["unit"],
        },
        {
          sectionId: "reserve",
          label: { en: "Reserve" },
          minCards: 0,
          maxCards: 15,
          maxCopiesPerCard: 4,
          allowedCardTypes: ["unit"],
        },
      ],
    },
    banlist: {},
  };
  b1jFormat8 = {
    formatId: "b1j-ffa8",
    name: { en: "FFA 8" },
    seatCount: 8,
    minSeats: 2,
    turnSchedule: "alternating_seat",
    roomKind: "single_table",
    deckRules: b1jFormat4.deckRules,
    banlist: {},
  };
  b1jDeck = { sections: { main, reserve } };
  b1jReady = true;
}

await runPerfSuite("platform-kernel", [
  {
    id: "B1a",
    name: "4P 300-step dispatch + project (4 seats + spectator)",
    softWarnMs: 200,
    hardFailMs: 450,
    fn() {
      const created = AuthorityOwner.create({
        ...fixture40,
        trustedPureModule: true,
      });
      if (!created.ok) throw new Error("AuthorityOwner.create failed");
      const auth = created.value;
      for (let i = 0; i < 300; i++) {
        const seat = i % 4;
        const out = auth.dispatch(`u${seat}`, {
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "bench-m",
          requestId: `b1a-${i}`,
          expectedRevision: i,
          intent: { kind: "act", tag: `t-${i}` },
        });
        if (out.receipt.result !== "accepted") {
          throw new Error("dispatch rejected");
        }
        for (let v = 0; v < 4; v++) {
          auth.project(
            { kind: "seat", seatIndex: v },
            { skipLegalActions: true, omitTopology: i > 0, skipClone: true },
          );
        }
        auth.project(
          { kind: "spectator" },
          { skipLegalActions: true, omitTopology: i > 0, skipClone: true },
        );
      }
    },
  },
  {
    id: "B1b",
    name: "500-step 4P 50x11 chunked replay with checkpoint resume",
    softWarnMs: 140,
    hardFailMs: 250,
    fn() {
      let cursor = 0;
      let checkpoint: ReplayCheckpoint | undefined;
      let frames = 0;
      let chunks = 0;
      while (true) {
        const res = buildReplayTimelineChunk({
          ...fixture,
          replay,
          viewer: { kind: "spectator" },
          startStep: cursor,
          maxFrames: 50,
          includeLegalActions: false,
          omitFrameTopology: true,
          trustedPureModule: true,
          ...(checkpoint ? { checkpoint } : {}),
        });
        if (!res.ok) throw new Error("chunk failed");
        frames += res.value.frames.length;
        chunks++;
        if (!res.value.truncated) break;
        cursor = res.value.nextStartStep;
        checkpoint = res.value.checkpoint;
      }
      assert.equal(frames, 501);
      assert.equal(chunks, 11);
    },
    check() {
      const t0 = performance.now();
      const tail = buildReplayTimelineChunk({
        ...fixture,
        replay,
        viewer: { kind: "spectator" },
        startStep: 450,
        maxFrames: 51,
        includeLegalActions: false,
        omitFrameTopology: true,
        trustedPureModule: true,
        ...(tailCheckpoint ? { checkpoint: tailCheckpoint } : {}),
      });
      const tailMs = Math.round((performance.now() - t0) * 10) / 10;
      assert.ok(tail.ok);
      assert.equal(tail.value.frames.length, 51);
      assert.equal(tail.value.truncated, false);
      assert.ok(tailMs <= 40, `tail chunk took ${tailMs}ms (> 40ms)`);
      return { tailMs };
    },
  },
  {
    id: "B1c",
    name: "canonicalJson x5000 envelopes",
    softWarnMs: 35,
    hardFailMs: 75,
    fn() {
      let totalLen = 0;
      for (let i = 0; i < envelopes.length; i++) {
        totalLen += canonicalJson(envelopes[i]).length;
      }
      assert.ok(totalLen > 0);
    },
  },
  {
    id: "B1d",
    name: "32-seat LifecycleClockManager steady ticks x1000",
    softWarnMs: 20,
    hardFailMs: 60,
    fn() {
      const clocks = new LifecycleClockManager(
        Array.from({ length: 32 }, (_, i) => i * 2),
        0,
      );
      clocks.setPhase("playing", 0);
      for (let s = 0; s < 32; s++) clocks.markConnected(s * 2, 10);
      assert.equal(clocks.areAllSeatsConnected(), true);
      const facts = {
        terminal: false,
        turnNumber: 1,
        turnOwnerSeats: [0, 2, 4, 6],
        decisionSeats: [] as number[],
        turnClockRunning: true,
        decisionClockRunning: false,
      };
      for (let i = 1; i <= 1000; i++) {
        clocks.tick(facts, 10 + i);
      }
    },
  },
  {
    id: "B1e",
    name: "32-seat orderedPriorityRing + adjacentActiveSeats + nextTurnSeats x500",
    softWarnMs: 20,
    hardFailMs: 60,
    fn() {
      const seats: SeatStatus[] = Array.from({ length: 32 }, (_, i) => ({
        seatIndex: i * 2,
        playerId: `p${i}`,
        teamId: i % 2 === 0 ? "A" : "B",
        eliminated: i % 7 === 0,
      }));
      const teams: TeamConfig[] = [
        {
          teamId: "A",
          seats: seats.filter((_, i) => i % 2 === 0).map((s) => s.seatIndex),
          leaderSeat: 0,
        },
        {
          teamId: "B",
          seats: seats.filter((_, i) => i % 2 === 1).map((s) => s.seatIndex),
          leaderSeat: 2,
        },
      ];
      let total = 0;
      for (let i = 0; i < 500; i++) {
        const ring = orderedPriorityRing(seats, 2, "clockwise", true);
        const adj = adjacentActiveSeats(seats, 2);
        const nxt = nextTurnSeats({
          seats,
          teams,
          schedule: "n_pattern_team",
          currentActiveSeats: [2],
          direction: "clockwise",
        });
        total += ring.length + adj.length + nxt.activeSeats.length;
      }
      assert.ok(total > 0);
    },
  },
  {
    id: "B1f",
    name: "12-seat 120-zone omitTopology project x400",
    softWarnMs: 25,
    hardFailMs: 75,
    fn(): void {
      const topology = {
        layoutMode: "custom" as const,
        cardZones: Array.from({ length: 120 }, (_, i) => ({
          zoneId: `z-${i}`,
          label: { en: `Zone ${i}` },
          owner: "seat" as const,
          visibility: "public" as const,
          kind: "row" as const,
          anchor: "front_row" as const,
        })),
      };
      const module12: GameModule<{ step: number }, { kind: "nop" }> = {
        packId: "b1f-pack",
        packVersion: "1.0.0",
        boardTopology: topology,
        validateDeck: () => ok(true),
        createInitialState: () => ok({ step: 0 }),
        dispatch: (s) =>
          ok({ state: { step: s.step + 1 }, events: [], gameOver: null }),
        projectForSeat: (s, viewer) => ({
          protocolVersion: PLATFORM_PROTOCOL_VERSION,
          matchId: "m12",
          packId: "b1f-pack",
          packVersion: "1.0.0",
          formatId: "f12",
          revision: s.step,
          turnNumber: 1,
          phase: "main",
          viewer,
          seats: Array.from({ length: 12 }, (_, seatIndex) => ({
            seatIndex,
            playerId: `p${seatIndex}`,
            eliminated: false,
          })),
          turn: {
            activeSeats: [0],
            turnDirection: "clockwise",
            prioritySeats: [0],
          },
          topology,
          zones: [],
          combat: null,
          recentEvents: [],
          legalActions: null,
          gameOver: null,
        }),
        queryLegalActions: (_s, seatIndex) => ({
          seatIndex,
          revision: 0,
          actions: [],
          prompt: null,
          canConcede: true,
        }),
        extractClockFacts: () => ({
          terminal: false,
          turnNumber: 1,
          turnOwnerSeats: [0],
          decisionSeats: [],
          turnClockRunning: true,
          decisionClockRunning: false,
        }),
      };
      const auth12 = AuthorityOwner.create<{ step: number }, { kind: "nop" }>({
        module: module12,
        seed: {
          matchId: "m12",
          packId: "b1f-pack",
          packVersion: "1.0.0",
          formatId: "f12",
          randomSeed: "s12",
          seats: Array.from({ length: 12 }, (_, seatIndex) => ({
            seatIndex,
            playerId: `p${seatIndex}`,
            deck: { sections: {} },
          })),
        },
        format: {
          formatId: "f12",
          name: { en: "F12" },
          seatCount: 12,
          turnSchedule: "alternating_seat",
          roomKind: "single_table",
          deckRules: { sections: [] },
          banlist: {},
        },
        catalog: { packId: "b1f-pack", packVersion: "1.0.0", cards: {} },
        membership: Array.from({ length: 12 }, (_, seatIndex) => ({
          userId: `p${seatIndex}`,
          seatIndex,
        })),
        trustedPureModule: true,
      });
      if (!auth12.ok) throw new Error("auth12 create failed");
      const authOwner = auth12.value;
      for (let i = 0; i < 400; i++) {
        const proj = authOwner.project(
          { kind: "seat", seatIndex: i % 12 },
          { skipClone: true, omitTopology: true, skipLegalActions: true },
        );
        assert.equal("topology" in proj, false);
      }
    },
  },
  {
    id: "B1g",
    name: "32-seat clock snapshot x5000 + 2v2 200-action redactReplayRecord x25",
    softWarnMs: 60,
    hardFailMs: 180,
    fn() {
      const clocks = new LifecycleClockManager(32, 0);
      clocks.setPhase("playing", 0);
      const facts = {
        terminal: false,
        turnNumber: 4,
        turnOwnerSeats: [0],
        decisionSeats: [],
        turnClockRunning: true,
        decisionClockRunning: false,
      };
      for (let i = 0; i < 5000; i++) {
        const snap = clocks.snapshot(facts, i);
        if (snap.seats.length !== 32) throw new Error("unexpected seats");
      }
      const teams: TeamConfig[] = [
        { teamId: "a", seats: [0, 2], leaderSeat: 0 },
        { teamId: "b", seats: [1, 3], leaderSeat: 1 },
      ];
      const replay: ReplayRecord = {
        schema: "tcg-replay-1",
        replayId: "b1g-rep",
        packId: "p",
        packVersion: "1.0.0",
        formatId: "2v2",
        recordedAtMs: 1,
        seed: {
          matchId: "m-b1g",
          packId: "p",
          packVersion: "1.0.0",
          formatId: "2v2",
          randomSeed: "secret",
          seats: [0, 1, 2, 3].map((seatIndex) => ({
            seatIndex,
            playerId: `p${seatIndex}`,
            deck: { sections: { main: ["C-1", "C-2", "C-3", "C-4"] } },
          })),
        },
        actions: Array.from({ length: 200 }, (_, idx) => ({
          revision: idx + 1,
          seatIndex: idx % 4,
          intent: { kind: "act", tag: `t${idx}` },
          events: [
            {
              seq: idx + 1,
              kind: "ev",
              visibility:
                idx % 2 === 0
                  ? ({ kind: "public" } as const)
                  : ({ kind: "team", teamId: "a" } as const),
              payload: { idx },
            },
          ],
          timestampMs: 10 + idx,
        })),
        gameOver: null,
      };
      for (let i = 0; i < 25; i++) {
        const r = redactReplayRecord(
          replay,
          { kind: "seat", seatIndex: 2 },
          teams,
        );
        if (r.seed.randomSeed !== "[REDACTED]") throw new Error("not redacted");
      }
    },
  },
  {
    id: "B1h",
    name: "SHA-256 scratch + FirstUint32 + pre-parsed envelope + 100-card deck validation",
    softWarnMs: 80,
    hardFailMs: 180,
    fn() {
      b1hShaCalls = 0;
      b1hU32Calls = 0;
      b1hEnvOk = 0;
      b1hDeckOk = 0;
      for (let i = 0; i < 5000; i++) {
        b1hLastHex = sha256(b1hInputs[i & 255]!);
        b1hShaCalls++;
      }
      for (let i = 0; i < 5000; i++) {
        b1hLastU32 = sha256FirstUint32(b1hInputs[i & 255]!);
        b1hU32Calls++;
      }
      for (let i = 0; i < 1000; i++) {
        if (parseWireIntentEnvelope(b1hEnvelope).ok) b1hEnvOk++;
      }
      for (let i = 0; i < 200; i++) {
        if (validateDeckAgainstFormat(b1hDeck, b1hFormat, b1hCatalog).ok) {
          b1hDeckOk++;
        }
      }
    },
    check() {
      assert.equal(b1hShaCalls, 5000);
      assert.equal(b1hU32Calls, 5000);
      assert.equal(b1hEnvOk, 1000);
      assert.equal(b1hDeckOk, 200);
      assert.equal(b1hLastHex.length, 64);
      const lastInput = b1hInputs[4999 & 255]!;
      assert.equal(b1hLastU32, parseInt(sha256(lastInput).slice(0, 8), 16));
      return {
        shaCalls: b1hShaCalls,
        u32Calls: b1hU32Calls,
        envOk: b1hEnvOk,
        deckOk: b1hDeckOk,
      };
    },
  },
  {
    id: "B1i",
    name: "500-action 4P buildReplayTimelineChunk(deltaEncode+compactTopology) + expandReplayTimelineChunk",
    softWarnMs: 35,
    hardFailMs: 90,
    fn() {
      const chunkRes = buildReplayTimelineChunk({
        ...fixture4,
        replay: replay4,
        viewer: { kind: "spectator" },
        startStep: 0,
        includeLegalActions: false,
        omitFrameTopology: true,
        deltaEncode: true,
        trustedPureModule: true,
      });
      if (!chunkRes.ok) throw new Error("B1i delta chunk failed");
      const expanded = expandReplayTimelineChunk(chunkRes.value);
      b1iFrames = expanded.length;
      b1iLastStep = expanded[expanded.length - 1]!.stepIndex;
      b1iLastChunk = chunkRes;
    },
    check() {
      assert.equal(b1iFrames, 501);
      assert.equal(b1iLastStep, 500);
      assert.ok(b1iLastChunk && b1iLastChunk.ok);
      const deltaBytes = Buffer.byteLength(
        JSON.stringify(b1iLastChunk.value),
        "utf8",
      );
      assert.ok(deltaBytes > 0 && deltaBytes < b1iFullBytes);
      return {
        frames: b1iFrames,
        deltaBytes,
        fullBytes: b1iFullBytes,
      };
    },
  },
  {
    id: "B1j",
    name: "250-cycle validateFormatSeatRing(4P/8P) + validateSeatRing + buildNPatternOrder + validateDeckAgainstFormat",
    softWarnMs: 12,
    hardFailMs: 35,
    fn() {
      b1jSetup();
      b1jChecks = 0;
      for (let i = 0; i < 250; i++) {
        const order = buildNPatternOrder(b1jTeams4);
        if (order.length !== 4) throw new Error("bad n-pattern");
        if (!validateSeatRing(b1jSeats4, b1jTeams4).ok) {
          throw new Error("bad ring4");
        }
        if (!validateFormatSeatRing(b1jFormat4, b1jSeats4).ok) {
          throw new Error("bad fmt4");
        }
        if (!validateFormatSeatRing(b1jFormat8, b1jSeats8).ok) {
          throw new Error("bad fmt8");
        }
        if (!validateDeckAgainstFormat(b1jDeck, b1jFormat4, b1jCatalog).ok) {
          throw new Error("bad deck");
        }
        b1jChecks += 5;
      }
    },
    check() {
      assert.equal(b1jChecks, 1250);
      return { checks: b1jChecks };
    },
  },
]);
