import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AuthorityOwner,
  PLATFORM_PROTOCOL_VERSION,
  chooseDefaultBotAction,
  type CardCatalog,
  type PackManifest,
} from "@tcg/platform-kernel";
import demoElementsModule from "../src/index.js";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  fs.readFileSync(path.join(DIR, "manifest.json"), "utf8"),
) as PackManifest;
const rawCards = JSON.parse(
  fs.readFileSync(path.join(DIR, "cards/core.json"), "utf8"),
) as { cards: CardCatalog["cards"][string][] };
const catalog: CardCatalog = {
  packId: manifest.packId,
  packVersion: manifest.packVersion,
  cards: Object.fromEntries(rawCards.cards.map((c) => [c.cardId, c])),
};

test("demo-elements 1v1 bot-vs-bot completes cleanly under AuthorityOwner with hidden-info projection", () => {
  const format = manifest.formats.find((f) => f.formatId === "demo-1v1")!;
  const p0Deck = manifest.presets[0]!.deck;
  const p1Deck = manifest.presets[1]!.deck;

  const created = AuthorityOwner.create({
    module: demoElementsModule,
    format,
    catalog,
    seed: {
      matchId: "demo-m1",
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId: format.formatId,
      randomSeed: "demo-seed-1",
      seats: [
        { seatIndex: 0, playerId: "bot-0", deck: p0Deck },
        { seatIndex: 1, playerId: "bot-1", deck: p1Deck },
      ],
    },
    membership: [
      { userId: "bot-0", seatIndex: 0 },
      { userId: "bot-1", seatIndex: 1 },
    ],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const auth = created.value;

  // Verify spectator sees zero unmasked hand cards
  const spec = auth.project({ kind: "spectator" });
  for (const z of spec.zones) {
    if (z.zoneId === "hand") {
      for (const e of z.entities) assert.equal(e.hidden, true);
    }
  }

  let steps = 0;
  while (!auth.getGameOver() && steps < 300) {
    let acted = false;
    for (const seat of [0, 1]) {
      const proj = auth.project({ kind: "seat", seatIndex: seat });
      if (!proj.legalActions) continue;
      if (!proj.legalActions.prompt && proj.legalActions.actions.length === 0)
        continue;
      const decision = chooseDefaultBotAction(
        proj,
        proj.legalActions,
        `s${seat}:${steps}`,
      );
      if (!decision) continue;
      const res = auth.dispatch(`bot-${seat}`, {
        protocolVersion: PLATFORM_PROTOCOL_VERSION,
        matchId: "demo-m1",
        requestId: `req-${steps}`,
        expectedRevision: auth.getRevision(),
        intent: decision.intent,
      });
      assert.equal(res.receipt.result, "accepted", JSON.stringify(res.receipt));
      acted = true;
      break;
    }
    assert.ok(acted, `Stuck at step ${steps}`);
    steps++;
  }
  assert.ok(
    auth.getGameOver() !== null,
    "Expected demo match to reach terminal state",
  );
});

test("demo-elements 2v2 shares team shields/bastion and grants team-only hand visibility", () => {
  const format = manifest.formats.find((f) => f.formatId === "demo-2v2")!;
  const deckA = manifest.presets[0]!.deck;
  const deckB = manifest.presets[1]!.deck;
  const created = AuthorityOwner.create({
    module: demoElementsModule,
    format,
    catalog,
    seed: {
      matchId: "demo-2v2-m1",
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId: format.formatId,
      randomSeed: "demo-2v2-seed",
      seats: [
        { seatIndex: 0, playerId: "a0", teamId: "alpha", deck: deckA },
        { seatIndex: 1, playerId: "a1", teamId: "alpha", deck: deckA },
        { seatIndex: 2, playerId: "b0", teamId: "beta", deck: deckB },
        { seatIndex: 3, playerId: "b1", teamId: "beta", deck: deckB },
      ],
    },
    membership: [
      { userId: "a0", seatIndex: 0 },
      { userId: "a1", seatIndex: 1 },
      { userId: "b0", seatIndex: 2 },
      { userId: "b1", seatIndex: 3 },
    ],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const auth = created.value;

  const p0View = auth.project({ kind: "seat", seatIndex: 0 });
  const teammateHand = p0View.zones.find(
    (z) => z.zoneId === "hand" && z.ownerSeat === 1,
  )!;
  const enemyHand = p0View.zones.find(
    (z) => z.zoneId === "hand" && z.ownerSeat === 2,
  )!;
  assert.ok(
    teammateHand.entities.every(
      (e) => !e.hidden && typeof e.cardId === "string",
    ),
  );
  assert.ok(
    enemyHand.entities.every(
      (e) => e.hidden === true && e.cardId === undefined,
    ),
  );

  const alphaShields = p0View.zones.find(
    (z) => z.zoneId === "shields" && z.teamId === "alpha",
  )!;
  assert.equal(alphaShields.count, 6); // 3 interleaved from each teammate
});

test("demo-elements 3-4P FFA opens with clockwise/counterclockwise direction choice", () => {
  const format = manifest.formats.find((f) => f.formatId === "demo-ffa")!;
  const deck = manifest.presets[0]!.deck;
  const created = AuthorityOwner.create({
    module: demoElementsModule,
    format,
    catalog,
    seed: {
      matchId: "demo-ffa-m1",
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      formatId: format.formatId,
      randomSeed: "demo-ffa-seed",
      seats: [0, 1, 2].map((i) => ({ seatIndex: i, playerId: `u${i}`, deck })),
    },
    membership: [0, 1, 2].map((i) => ({ userId: `u${i}`, seatIndex: i })),
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const auth = created.value;

  const p0 = auth.project({ kind: "seat", seatIndex: 0 });
  assert.equal(p0.legalActions?.prompt?.kind, "choose_option");
  const res = auth.dispatch("u0", {
    protocolVersion: PLATFORM_PROTOCOL_VERSION,
    matchId: "demo-ffa-m1",
    requestId: "dir-1",
    expectedRevision: 0,
    intent: {
      kind: "prompt_response",
      promptId: p0.legalActions!.prompt!.promptId,
      optionId: "counterclockwise",
    },
  });
  assert.equal(res.receipt.result, "accepted");
  assert.equal(
    auth.project({ kind: "seat", seatIndex: 0 }).turn.turnDirection,
    "counterclockwise",
  );
});
