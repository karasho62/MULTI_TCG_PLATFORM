import {
  PLATFORM_PROTOCOL_VERSION,
  clone,
  fail,
  isSameTeam,
  nextGeneration,
  nextTurnSeats,
  ok,
  orderedPriorityRing,
  teamOfSeat,
  validateDeckAgainstFormat,
  type BadgeView,
  type BoardTopologySpec,
  type CardCatalog,
  type ClockFacts,
  type DeckSubmission,
  type DispatchContext,
  type DispatchTransition,
  type EntityRef,
  type EntityView,
  type FormatPolicy,
  type GameModule,
  type GameOverSummary,
  type LegalAction,
  type LegalActionSet,
  type MatchEvent,
  type MatchSeed,
  type Outcome,
  type PromptSpec,
  type RecipientProjection,
  type SeatStatus,
  type SeatViewer,
  type TeamConfig,
  type TurnDirection,
  type ZoneStateView,
} from "@tcg/platform-kernel";
import {
  buildInterleavedTeamStack,
  pruneModifiersByTurn,
  shuffleDeterministic,
  suggestResourcePayment,
  sumStatModifiers,
  validateResourcePayment,
  type ResourceUnit,
  type StatModifier,
} from "@tcg/sdk";

/**
 * 100% original IP-free Demonstration Pack ("Elemental Vanguard").
 * Exercises 1v1, 2v2 Simultaneous Team Battle, and 3-4P Free-For-All (CW/CCW),
 * plus attachments, spells, bursts, guard interception, support buffs, and smart auto-pay.
 */

export type DemoCardInstance = {
  ref: EntityRef;
  cardId: string;
  ownerSeat: number;
};

export type DemoUnit = {
  ref: EntityRef;
  cardId: string;
  ownerSeat: number;
  controllerSeat: number;
  teamId: string;
  orientation: "active" | "rested";
  damage: number;
  deployedTurn: number;
  attachment: DemoCardInstance | null;
  usedSupportTurn: number;
};

export type DemoBastion = {
  ref: EntityRef;
  cardId: string;
  ownerSeat: number;
  teamId: string;
  damage: number;
  maxHp: number;
};

export type DemoResource = {
  ref: EntityRef;
  ownerSeat: number;
  active: boolean;
  consumable: boolean;
};

export type DemoPendingPrompt =
  | {
      kind: "choose_direction";
      promptId: string;
      seatIndex: number;
    }
  | {
      kind: "select_damage_target";
      promptId: string;
      seatIndex: number;
      amount: number;
      sourceCardId: string;
      candidateRefs: EntityRef[];
    }
  | {
      kind: "choose_guard";
      promptId: string;
      seatIndex: number;
      attackerRef: EntityRef;
      defender:
        { kind: "entity"; ref: EntityRef } | { kind: "team"; teamId: string };
      guardRefs: EntityRef[];
    };

export type DemoState = {
  matchId: string;
  formatId: string;
  turnNumber: number;
  phase: "setup" | "main" | "terminal";
  turnDirection: TurnDirection;
  seats: SeatStatus[];
  teams: TeamConfig[];
  activeSeats: number[];
  activeTeamId: string;
  readyToEndSeats: number[];
  hands: Record<number, DemoCardInstance[]>;
  decks: Record<number, DemoCardInstance[]>;
  graves: Record<number, DemoCardInstance[]>;
  resources: Record<number, DemoResource[]>;
  shields: Record<string, DemoCardInstance[]>; // keyed by teamId (in 1v1/FFA each seat has own teamId "seat-i")
  bastions: Record<string, DemoBastion | null>;
  units: DemoUnit[];
  modifiers: StatModifier[];
  pending: DemoPendingPrompt | null;
  nextSeq: number;
  gameOver: GameOverSummary | null;
};

export type DemoIntent =
  | { kind: "deploy"; sourceRef: EntityRef; paymentRefs?: EntityRef[] }
  | {
      kind: "attach";
      sourceRef: EntityRef;
      targetRef: EntityRef;
      paymentRefs?: EntityRef[];
    }
  | { kind: "cast_spell"; sourceRef: EntityRef; paymentRefs?: EntityRef[] }
  | { kind: "support"; sourceRef: EntityRef; targetRef: EntityRef }
  | {
      kind: "attack";
      sourceRef: EntityRef;
      targetRef?: EntityRef;
      targetTeamId?: string;
    }
  | { kind: "end_turn" }
  | {
      kind: "prompt_response";
      promptId: string;
      optionId?: string;
      selectedRefs?: EntityRef[];
    };

export const DEMO_TOPOLOGY: BoardTopologySpec = {
  layoutMode: "1v1",
  cardZones: [
    {
      zoneId: "hand",
      label: { en: "Hand", ja: "手札", zh: "手牌" },
      owner: "seat",
      visibility: "team",
      kind: "fan",
      anchor: "hand",
    },
    {
      zoneId: "battlefield",
      label: { en: "Battlefield", ja: "戦場", zh: "战场" },
      owner: "team",
      visibility: "public",
      kind: "row",
      anchor: "front_row",
      maxSlots: 6,
    },
    {
      zoneId: "bastion",
      label: { en: "Bastion", ja: "拠点", zh: "要塞" },
      owner: "team",
      visibility: "public",
      kind: "slot",
      anchor: "base",
      maxSlots: 1,
    },
    {
      zoneId: "shields",
      label: { en: "Shields", ja: "シールド", zh: "护盾" },
      owner: "team",
      visibility: "hidden",
      kind: "stack",
      anchor: "shields",
      ordered: true,
    },
    {
      zoneId: "mana",
      label: { en: "Mana", ja: "マナ", zh: "魔力" },
      owner: "seat",
      visibility: "public",
      kind: "row",
      anchor: "resource_row",
    },
    {
      zoneId: "deck",
      label: { en: "Deck", ja: "デッキ", zh: "牌库" },
      owner: "seat",
      visibility: "hidden",
      kind: "pile",
      anchor: "deck",
      ordered: true,
    },
    {
      zoneId: "grave",
      label: { en: "Discard", ja: "トラッシュ", zh: "弃牌区" },
      owner: "seat",
      visibility: "public",
      kind: "pile",
      anchor: "trash",
    },
  ],
};

function teamIdForSeat(state: DemoState, seatIndex: number): string {
  return state.seats[seatIndex]?.teamId ?? `seat-${seatIndex}`;
}

function getEffectiveAp(
  state: DemoState,
  unit: DemoUnit,
  catalog: CardCatalog,
): number {
  const meta = catalog.cards[unit.cardId];
  const base = Number(meta?.stats.ap ?? 0);
  const attachBonus = unit.attachment
    ? Number(catalog.cards[unit.attachment.cardId]?.stats.apBonus ?? 0)
    : 0;
  return Math.max(
    0,
    base + attachBonus + sumStatModifiers(state.modifiers, unit.ref, "ap"),
  );
}

function getEffectiveHp(
  state: DemoState,
  unit: DemoUnit,
  catalog: CardCatalog,
): number {
  const meta = catalog.cards[unit.cardId];
  const base = Number(meta?.stats.hp ?? 1);
  const attachBonus = unit.attachment
    ? Number(catalog.cards[unit.attachment.cardId]?.stats.hpBonus ?? 0)
    : 0;
  return Math.max(
    1,
    base + attachBonus + sumStatModifiers(state.modifiers, unit.ref, "hp"),
  );
}

function hasKeyword(unit: DemoUnit, catalog: CardCatalog, kw: string): boolean {
  const meta = catalog.cards[unit.cardId];
  return meta
    ? meta.keywords.some((k) => k === kw || k.indexOf(kw + " ") === 0)
    : false;
}

function isLinked(unit: DemoUnit, catalog: CardCatalog): boolean {
  if (!unit.attachment) return false;
  const uMeta = catalog.cards[unit.cardId];
  const aMeta = catalog.cards[unit.attachment.cardId];
  if (!uMeta || !aMeta) return false;
  return aMeta.traits.some((t) => uMeta.traits.indexOf(t) >= 0);
}

function drawCard(
  state: DemoState,
  seatIndex: number,
  events: MatchEvent[],
): boolean {
  const deck = state.decks[seatIndex]!;
  if (deck.length === 0) {
    eliminateSeatOrTeam(state, seatIndex, "deck_empty", events);
    return false;
  }
  const card = deck.shift()!;
  const moved: DemoCardInstance = { ...card, ref: nextGeneration(card.ref) };
  state.hands[seatIndex]!.push(moved);
  events.push({
    seq: 0,
    kind: "card_drawn",
    actorSeat: seatIndex,
    payload: { seatIndex, cardId: moved.cardId, ref: moved.ref },
    visibility: { kind: "team", teamId: teamIdForSeat(state, seatIndex) },
  });
  return true;
}

function eliminateSeatOrTeam(
  state: DemoState,
  losingSeat: number,
  reason: string,
  events: MatchEvent[],
): void {
  const teamId = teamIdForSeat(state, losingSeat);
  const team = state.teams.find((t) => t.teamId === teamId);
  const affectedSeats = team ? team.seats : [losingSeat];

  for (const sIdx of affectedSeats) {
    const s = state.seats[sIdx];
    if (s) s.eliminated = true;
  }
  // Remove eliminated units & bastion
  state.units = state.units.filter((u) => u.teamId !== teamId);
  state.bastions[teamId] = null;

  events.push({
    seq: 0,
    kind: "team_eliminated",
    payload: { teamId, seats: affectedSeats, reason },
    visibility: { kind: "public" },
  });

  const aliveTeams = state.teams.filter((t) =>
    t.seats.some((sIdx) => !state.seats[sIdx]!.eliminated),
  );
  if (aliveTeams.length <= 1) {
    const winnerTeam = aliveTeams[0];
    state.phase = "terminal";
    state.gameOver = {
      reason,
      winningSeats: winnerTeam ? winnerTeam.seats.slice() : [],
      ...(winnerTeam ? { winningTeamId: winnerTeam.teamId } : {}),
      losingSeats: state.seats
        .filter((s) => s.eliminated)
        .map((s) => s.seatIndex),
    };
  }
}

function destroyUnit(
  state: DemoState,
  unit: DemoUnit,
  events: MatchEvent[],
): void {
  state.units = state.units.filter((u) => u.ref.entityId !== unit.ref.entityId);
  state.graves[unit.ownerSeat]!.push({
    ref: nextGeneration(unit.ref),
    cardId: unit.cardId,
    ownerSeat: unit.ownerSeat,
  });
  if (unit.attachment) {
    state.graves[unit.attachment.ownerSeat]!.push({
      ref: nextGeneration(unit.attachment.ref),
      cardId: unit.attachment.cardId,
      ownerSeat: unit.attachment.ownerSeat,
    });
  }
  events.push({
    seq: 0,
    kind: "unit_destroyed",
    payload: { ref: unit.ref, cardId: unit.cardId, ownerSeat: unit.ownerSeat },
    visibility: { kind: "public" },
  });
}

function dealDamageToUnit(
  state: DemoState,
  unit: DemoUnit,
  amount: number,
  catalog: CardCatalog,
  events: MatchEvent[],
): void {
  unit.damage += amount;
  events.push({
    seq: 0,
    kind: "unit_damaged",
    payload: { ref: unit.ref, amount, totalDamage: unit.damage },
    visibility: { kind: "public" },
  });
  if (unit.damage >= getEffectiveHp(state, unit, catalog)) {
    destroyUnit(state, unit, events);
  }
}

function beginTurn(
  state: DemoState,
  activeSeats: number[],
  activeTeamId: string,
  events: MatchEvent[],
): void {
  state.activeSeats = activeSeats.slice();
  state.activeTeamId = activeTeamId;
  state.readyToEndSeats = [];

  for (const sIdx of activeSeats) {
    // Ready units and mana
    for (const u of state.units) {
      if (u.controllerSeat === sIdx) u.orientation = "active";
    }
    const mana = state.resources[sIdx]!;
    for (const r of mana) r.active = true;
    // Gain 1 mana crystal up to 10
    if (mana.length < 10) {
      mana.push({
        ref: { entityId: `mana-s${sIdx}-${state.nextSeq++}`, generation: 0 },
        ownerSeat: sIdx,
        active: true,
        consumable: false,
      });
    }
    drawCard(state, sIdx, events);
  }
  events.push({
    seq: 0,
    kind: "turn_started",
    payload: { turnNumber: state.turnNumber, activeSeats, activeTeamId },
    visibility: { kind: "public" },
  });
}

function resolveCombat(
  state: DemoState,
  attacker: DemoUnit,
  defender:
    { kind: "entity"; ref: EntityRef } | { kind: "team"; teamId: string },
  catalog: CardCatalog,
  events: MatchEvent[],
): void {
  const atkAp = getEffectiveAp(state, attacker, catalog);
  if (defender.kind === "entity") {
    const defUnit = state.units.find(
      (u) => u.ref.entityId === defender.ref.entityId,
    );
    if (!defUnit) return;
    const defAp = getEffectiveAp(state, defUnit, catalog);
    const firstStrike = hasKeyword(attacker, catalog, "FirstStrike");
    if (firstStrike) {
      dealDamageToUnit(state, defUnit, atkAp, catalog, events);
      const stillAlive = state.units.some(
        (u) => u.ref.entityId === defUnit.ref.entityId,
      );
      if (stillAlive) {
        dealDamageToUnit(state, attacker, defAp, catalog, events);
      }
    } else {
      defUnit.damage += atkAp;
      attacker.damage += defAp;
      events.push({
        seq: 0,
        kind: "combat_damage",
        payload: {
          attackerRef: attacker.ref,
          defenderRef: defUnit.ref,
          atkAp,
          defAp,
        },
        visibility: { kind: "public" },
      });
      if (defUnit.damage >= getEffectiveHp(state, defUnit, catalog)) {
        destroyUnit(state, defUnit, events);
      }
      if (attacker.damage >= getEffectiveHp(state, attacker, catalog)) {
        destroyUnit(state, attacker, events);
      }
    }
    return;
  }

  // Attacking a team (Bastion first -> Shields -> Direct elimination)
  const targetTeamId = defender.teamId;
  const bastion = state.bastions[targetTeamId];
  if (bastion) {
    bastion.damage += atkAp;
    events.push({
      seq: 0,
      kind: "bastion_damaged",
      payload: { teamId: targetTeamId, ref: bastion.ref, amount: atkAp },
      visibility: { kind: "public" },
    });
    if (bastion.damage >= bastion.maxHp) {
      state.bastions[targetTeamId] = null;
      if (bastion.cardId !== "EX-BASTION") {
        state.graves[bastion.ownerSeat]!.push({
          ref: nextGeneration(bastion.ref),
          cardId: bastion.cardId,
          ownerSeat: bastion.ownerSeat,
        });
      }
      events.push({
        seq: 0,
        kind: "bastion_destroyed",
        payload: { teamId: targetTeamId, ref: bastion.ref },
        visibility: { kind: "public" },
      });
    }
    return;
  }

  const stack = state.shields[targetTeamId]!;
  if (stack.length > 0) {
    const broken = stack.shift()!;
    const meta = catalog.cards[broken.cardId];
    events.push({
      seq: 0,
      kind: "shield_broken",
      payload: {
        teamId: targetTeamId,
        ownerSeat: broken.ownerSeat,
        cardId: broken.cardId,
        ref: broken.ref,
      },
      visibility: { kind: "public" },
    });
    // Auto-resolve demo Burst effects cleanly
    if (meta && meta.keywords.indexOf("Burst") >= 0) {
      if (meta.cardType === "bastion") {
        state.bastions[targetTeamId] = {
          ref: nextGeneration(broken.ref),
          cardId: broken.cardId,
          ownerSeat: broken.ownerSeat,
          teamId: targetTeamId,
          damage: 0,
          maxHp: Number(meta.stats.hp ?? 5),
        };
        events.push({
          seq: 0,
          kind: "burst_triggered",
          payload: { cardId: broken.cardId, effect: "deploy_bastion" },
          visibility: { kind: "public" },
        });
        return;
      }
      if (broken.cardId === "EL-012") {
        state.hands[broken.ownerSeat]!.push({
          ...broken,
          ref: nextGeneration(broken.ref),
        });
        events.push({
          seq: 0,
          kind: "burst_triggered",
          payload: { cardId: broken.cardId, effect: "add_to_hand" },
          visibility: { kind: "public" },
        });
        return;
      }
      if (broken.cardId === "EL-010") {
        drawCard(state, broken.ownerSeat, events);
        events.push({
          seq: 0,
          kind: "burst_triggered",
          payload: { cardId: broken.cardId, effect: "draw_1" },
          visibility: { kind: "public" },
        });
      }
    }
    state.graves[broken.ownerSeat]!.push({
      ...broken,
      ref: nextGeneration(broken.ref),
    });
    return;
  }

  // Zero shields & zero bastion -> direct defeat!
  const targetTeam = state.teams.find((t) => t.teamId === targetTeamId);
  if (targetTeam && targetTeam.seats[0] !== undefined) {
    eliminateSeatOrTeam(state, targetTeam.seats[0], "direct_damage", events);
  }
}

function payMana(
  state: DemoState,
  seatIndex: number,
  cost: number,
  chosenRefs?: EntityRef[],
): Outcome<true> {
  const pool: ResourceUnit[] = state.resources[seatIndex]!.map((r) => ({
    ref: r.ref,
    active: r.active,
    consumable: r.consumable,
  }));
  const refs = chosenRefs ?? suggestResourcePayment(pool, cost);
  if (!refs || !validateResourcePayment(pool, refs, cost)) {
    return fail("INSUFFICIENT_MANA", `Cannot pay cost ${cost}`);
  }
  const toConsume = new Set<string>();
  for (const r of refs) toConsume.add(r.entityId);
  const nextList: DemoResource[] = [];
  for (const r of state.resources[seatIndex]!) {
    if (toConsume.has(r.ref.entityId)) {
      if (!r.consumable) nextList.push({ ...r, active: false });
    } else {
      nextList.push(r);
    }
  }
  state.resources[seatIndex] = nextList;
  return ok(true);
}

export const demoElementsModule: GameModule<DemoState, DemoIntent> = {
  packId: "demo-elements",
  packVersion: "1.0.0",
  boardTopology: DEMO_TOPOLOGY,

  validateDeck(
    deck: DeckSubmission,
    format: FormatPolicy,
    catalog: CardCatalog,
  ): Outcome<true> {
    return validateDeckAgainstFormat(deck, format, catalog);
  },

  createInitialState(
    seed: MatchSeed,
    format: FormatPolicy,
    catalog: CardCatalog,
  ): Outcome<DemoState> {
    for (const s of seed.seats) {
      const checked = validateDeckAgainstFormat(s.deck, format, catalog);
      if (!checked.ok) return checked;
    }

    const teams: TeamConfig[] =
      format.teams && format.teams.length > 0
        ? clone(format.teams)
        : seed.seats.map((s) => ({
            teamId: `seat-${s.seatIndex}`,
            seats: [s.seatIndex],
            leaderSeat: s.seatIndex,
          }));

    const seats: SeatStatus[] = seed.seats.map((s) => {
      const team = teamOfSeat(teams, s.seatIndex);
      return {
        seatIndex: s.seatIndex,
        playerId: s.playerId,
        ...(s.displayName ? { displayName: s.displayName } : {}),
        teamId: team ? team.teamId : `seat-${s.seatIndex}`,
        eliminated: false,
      };
    });

    let seq = 1;
    const decks: Record<number, DemoCardInstance[]> = {};
    const hands: Record<number, DemoCardInstance[]> = {};
    const graves: Record<number, DemoCardInstance[]> = {};
    const resources: Record<number, DemoResource[]> = {};

    for (const s of seed.seats) {
      const mainIds = s.deck.sections.main ?? [];
      const shuffled = shuffleDeterministic(
        mainIds,
        seed.randomSeed,
        `deck-s${s.seatIndex}`,
      );
      decks[s.seatIndex] = shuffled.map((cardId) => ({
        ref: { entityId: `c-s${s.seatIndex}-${seq++}`, generation: 0 },
        cardId,
        ownerSeat: s.seatIndex,
      }));
      hands[s.seatIndex] = [];
      graves[s.seatIndex] = [];
      resources[s.seatIndex] = [];
      // Opening hand of 5
      for (let i = 0; i < 5; i++) {
        const card = decks[s.seatIndex]!.shift();
        if (card)
          hands[s.seatIndex]!.push({ ...card, ref: nextGeneration(card.ref) });
      }
      // Non-first team / seat gets 1 consumable EX Crystal
      const firstTeam = teams[0]!;
      if (firstTeam.seats.indexOf(s.seatIndex) < 0) {
        resources[s.seatIndex]!.push({
          ref: { entityId: `ex-s${s.seatIndex}-${seq++}`, generation: 0 },
          ownerSeat: s.seatIndex,
          active: true,
          consumable: true,
        });
      }
    }

    const shields: Record<string, DemoCardInstance[]> = {};
    const bastions: Record<string, DemoBastion | null> = {};
    for (const team of teams) {
      const perPlayer = Number(
        format.params?.shieldsPerPlayer ?? format.params?.startingShields ?? 4,
      );
      const memberDecks = team.seats.map((idx) => decks[idx]!);
      shields[team.teamId] = buildInterleavedTeamStack(memberDecks, perPlayer);
      bastions[team.teamId] = {
        ref: { entityId: `ex-bastion-${team.teamId}`, generation: 0 },
        cardId: "EX-BASTION",
        ownerSeat: team.leaderSeat,
        teamId: team.teamId,
        damage: 0,
        maxHp: 3,
      };
    }

    const isFfaMulti =
      seats.length >= 3 && (!format.teams || format.teams.length === 0);
    const firstTeam = teams[0]!;
    const state: DemoState = {
      matchId: seed.matchId,
      formatId: format.formatId,
      turnNumber: 1,
      phase: isFfaMulti ? "setup" : "main",
      turnDirection: "clockwise",
      seats,
      teams,
      activeSeats: firstTeam.seats.slice(),
      activeTeamId: firstTeam.teamId,
      readyToEndSeats: [],
      hands,
      decks,
      graves,
      resources,
      shields,
      bastions,
      units: [],
      modifiers: [],
      pending: isFfaMulti
        ? { kind: "choose_direction", promptId: `dir-${seq++}`, seatIndex: 0 }
        : null,
      nextSeq: seq,
      gameOver: null,
    };

    if (!isFfaMulti) {
      beginTurn(state, firstTeam.seats, firstTeam.teamId, []);
    }

    return ok(state);
  },

  dispatch(
    prevState: DemoState,
    seatIndex: number,
    intent: DemoIntent,
    ctx: DispatchContext,
  ): Outcome<DispatchTransition<DemoState>> {
    if (prevState.gameOver) return fail("TERMINAL", "Match already ended");
    const state = clone(prevState);
    const events: MatchEvent[] = [];

    if (state.pending) {
      if (
        intent.kind !== "prompt_response" ||
        intent.promptId !== state.pending.promptId
      ) {
        return fail("PROMPT_PENDING", "Must answer active prompt first");
      }
      if (seatIndex !== state.pending.seatIndex) {
        return fail("WRONG_SEAT", "Prompt belongs to another seat");
      }

      if (state.pending.kind === "choose_direction") {
        if (
          intent.optionId !== "clockwise" &&
          intent.optionId !== "counterclockwise"
        ) {
          return fail("INVALID_OPTION", "Choose clockwise or counterclockwise");
        }
        state.turnDirection = intent.optionId;
        state.pending = null;
        state.phase = "main";
        beginTurn(state, state.activeSeats, state.activeTeamId, events);
        return ok({ state, events, gameOver: state.gameOver });
      }

      if (state.pending.kind === "select_damage_target") {
        const chosen = intent.selectedRefs?.[0];
        if (!chosen) return fail("MISSING_TARGET", "Must pick target unit");
        const target = state.units.find(
          (u) =>
            u.ref.entityId === chosen.entityId &&
            u.ref.generation === chosen.generation,
        );
        if (!target) return fail("INVALID_TARGET", "Target not found");
        const amt = state.pending.amount;
        state.pending = null;
        dealDamageToUnit(state, target, amt, ctx.catalog, events);
        return ok({ state, events, gameOver: state.gameOver });
      }

      if (state.pending.kind === "choose_guard") {
        const p = state.pending;
        state.pending = null;
        const attacker = state.units.find(
          (u) => u.ref.entityId === p.attackerRef.entityId,
        );
        if (!attacker) return ok({ state, events, gameOver: state.gameOver });
        const guardRef = intent.selectedRefs?.[0];
        if (guardRef) {
          const guard = state.units.find(
            (u) =>
              u.ref.entityId === guardRef.entityId &&
              u.orientation === "active",
          );
          if (!guard)
            return fail("INVALID_GUARD", "Selected guard is not active");
          guard.orientation = "rested";
          events.push({
            seq: 0,
            kind: "attack_guarded",
            actorSeat: seatIndex,
            payload: { guardRef: guard.ref, attackerRef: attacker.ref },
            visibility: { kind: "public" },
          });
          resolveCombat(
            state,
            attacker,
            { kind: "entity", ref: guard.ref },
            ctx.catalog,
            events,
          );
        } else {
          resolveCombat(state, attacker, p.defender, ctx.catalog, events);
        }
        return ok({ state, events, gameOver: state.gameOver });
      }
    }

    if (state.activeSeats.indexOf(seatIndex) < 0) {
      return fail("NOT_ACTIVE_SEAT", "It is not your turn");
    }

    if (intent.kind === "end_turn") {
      if (state.readyToEndSeats.indexOf(seatIndex) < 0) {
        state.readyToEndSeats.push(seatIndex);
      }
      const activeTeam = state.teams.find(
        (t) => t.teamId === state.activeTeamId,
      );
      const leaderConfirmed =
        activeTeam !== undefined && seatIndex === activeTeam.leaderSeat;
      const allReady = state.activeSeats.every(
        (s) => state.readyToEndSeats.indexOf(s) >= 0,
      );
      if (allReady || leaderConfirmed) {
        // End-of-turn Repair triggers
        for (const u of state.units) {
          if (
            state.activeSeats.indexOf(u.controllerSeat) >= 0 &&
            u.damage > 0
          ) {
            if (hasKeyword(u, ctx.catalog, "Repair")) {
              u.damage = Math.max(0, u.damage - 1);
              events.push({
                seq: 0,
                kind: "unit_repaired",
                payload: { ref: u.ref, amount: 1 },
                visibility: { kind: "public" },
              });
            }
          }
        }
        state.modifiers = pruneModifiersByTurn(
          state.modifiers,
          state.turnNumber,
        );
        const next = nextTurnSeats({
          seats: state.seats,
          teams: state.teams,
          schedule: ctx.format.turnSchedule,
          currentActiveSeats: state.activeSeats,
          direction: state.turnDirection,
        });
        state.turnNumber++;
        beginTurn(
          state,
          next.activeSeats,
          next.activeTeamId ?? teamIdForSeat(state, next.activeSeats[0] ?? 0),
          events,
        );
      }
      return ok({ state, events, gameOver: state.gameOver });
    }

    if (intent.kind === "deploy") {
      const hand = state.hands[seatIndex]!;
      const idx = hand.findIndex(
        (c) =>
          c.ref.entityId === intent.sourceRef.entityId &&
          c.ref.generation === intent.sourceRef.generation,
      );
      if (idx < 0) return fail("NOT_IN_HAND", "Card not in hand");
      const card = hand[idx]!;
      const meta = ctx.catalog.cards[card.cardId]!;
      if (meta.cardType !== "creature" && meta.cardType !== "bastion") {
        return fail("INVALID_TYPE", "Card cannot be deployed");
      }
      const cost = meta.cost ?? 0;
      const paid = payMana(state, seatIndex, cost, intent.paymentRefs);
      if (!paid.ok) return paid;
      hand.splice(idx, 1);

      const tId = teamIdForSeat(state, seatIndex);
      if (meta.cardType === "bastion") {
        const old = state.bastions[tId];
        if (old && old.cardId !== "EX-BASTION") {
          state.graves[old.ownerSeat]!.push({
            ref: nextGeneration(old.ref),
            cardId: old.cardId,
            ownerSeat: old.ownerSeat,
          });
        }
        state.bastions[tId] = {
          ref: nextGeneration(card.ref),
          cardId: card.cardId,
          ownerSeat: seatIndex,
          teamId: tId,
          damage: 0,
          maxHp: Number(meta.stats.hp ?? 5),
        };
        // Deploy: add top shield to hand
        const topShield = state.shields[tId]!.shift();
        if (topShield) {
          state.hands[topShield.ownerSeat]!.push({
            ...topShield,
            ref: nextGeneration(topShield.ref),
          });
        }
        events.push({
          seq: 0,
          kind: "bastion_deployed",
          actorSeat: seatIndex,
          payload: { cardId: card.cardId, teamId: tId },
          visibility: { kind: "public" },
        });
        return ok({ state, events, gameOver: state.gameOver });
      }

      const maxUnits = Number(ctx.format.params?.maxUnitsPerSide ?? 6);
      const teamUnits = state.units.filter((u) => u.teamId === tId);
      if (teamUnits.length >= maxUnits) {
        return fail(
          "BOARD_FULL",
          `Team battlefield limit (${maxUnits}) reached`,
        );
      }

      const unit: DemoUnit = {
        ref: nextGeneration(card.ref),
        cardId: card.cardId,
        ownerSeat: seatIndex,
        controllerSeat: seatIndex,
        teamId: tId,
        orientation: "active",
        damage: 0,
        deployedTurn: state.turnNumber,
        attachment: null,
        usedSupportTurn: -1,
      };
      state.units.push(unit);
      events.push({
        seq: 0,
        kind: "unit_deployed",
        actorSeat: seatIndex,
        payload: { ref: unit.ref, cardId: unit.cardId, ownerSeat: seatIndex },
        visibility: { kind: "public" },
      });

      // Composable OnDeploy effects
      if (card.cardId === "EL-006") {
        drawCard(state, seatIndex, events);
      } else if (card.cardId === "EL-002") {
        const enemies = state.units
          .filter((u) => !isSameTeam(state.teams, u.controllerSeat, seatIndex))
          .map((u) => u.ref);
        if (enemies.length > 0) {
          state.pending = {
            kind: "select_damage_target",
            promptId: `dmg-${state.nextSeq++}`,
            seatIndex,
            amount: 1,
            sourceCardId: card.cardId,
            candidateRefs: enemies,
          };
        }
      }
      return ok({ state, events, gameOver: state.gameOver });
    }

    if (intent.kind === "attach") {
      const hand = state.hands[seatIndex]!;
      const idx = hand.findIndex(
        (c) => c.ref.entityId === intent.sourceRef.entityId,
      );
      if (idx < 0) return fail("NOT_IN_HAND", "Relic not in hand");
      const card = hand[idx]!;
      const meta = ctx.catalog.cards[card.cardId]!;
      if (meta.cardType !== "relic")
        return fail("INVALID_TYPE", "Must be a relic");
      const target = state.units.find(
        (u) =>
          u.ref.entityId === intent.targetRef.entityId &&
          u.controllerSeat === seatIndex &&
          !u.attachment,
      );
      if (!target)
        return fail(
          "INVALID_TARGET",
          "Must attach to your own unattached creature",
        );
      const paid = payMana(
        state,
        seatIndex,
        meta.cost ?? 0,
        intent.paymentRefs,
      );
      if (!paid.ok) return paid;
      hand.splice(idx, 1);
      target.attachment = { ...card, ref: nextGeneration(card.ref) };
      events.push({
        seq: 0,
        kind: "relic_attached",
        actorSeat: seatIndex,
        payload: {
          targetRef: target.ref,
          cardId: card.cardId,
          linked: isLinked(target, ctx.catalog),
        },
        visibility: { kind: "public" },
      });
      if (card.cardId === "EL-011") {
        drawCard(state, seatIndex, events);
      }
      return ok({ state, events, gameOver: state.gameOver });
    }

    if (intent.kind === "cast_spell") {
      const hand = state.hands[seatIndex]!;
      const idx = hand.findIndex(
        (c) => c.ref.entityId === intent.sourceRef.entityId,
      );
      if (idx < 0) return fail("NOT_IN_HAND", "Spell not in hand");
      const card = hand[idx]!;
      const meta = ctx.catalog.cards[card.cardId]!;
      if (meta.cardType !== "spell")
        return fail("INVALID_TYPE", "Must be a spell");
      const paid = payMana(
        state,
        seatIndex,
        meta.cost ?? 0,
        intent.paymentRefs,
      );
      if (!paid.ok) return paid;
      hand.splice(idx, 1);
      state.graves[seatIndex]!.push({ ...card, ref: nextGeneration(card.ref) });
      events.push({
        seq: 0,
        kind: "spell_cast",
        actorSeat: seatIndex,
        payload: { cardId: card.cardId },
        visibility: { kind: "public" },
      });
      if (card.cardId === "EL-012") {
        drawCard(state, seatIndex, events);
        if (!state.gameOver) drawCard(state, seatIndex, events);
      } else if (card.cardId === "EL-010") {
        const enemies = state.units
          .filter((u) => !isSameTeam(state.teams, u.controllerSeat, seatIndex))
          .map((u) => u.ref);
        if (enemies.length > 0) {
          state.pending = {
            kind: "select_damage_target",
            promptId: `dmg-${state.nextSeq++}`,
            seatIndex,
            amount: 2,
            sourceCardId: card.cardId,
            candidateRefs: enemies,
          };
        }
      }
      return ok({ state, events, gameOver: state.gameOver });
    }

    if (intent.kind === "support") {
      const src = state.units.find(
        (u) =>
          u.ref.entityId === intent.sourceRef.entityId &&
          u.controllerSeat === seatIndex &&
          u.orientation === "active",
      );
      if (!src || src.cardId !== "EL-015")
        return fail("INVALID_SOURCE", "Not an active support unit");
      const tgt = state.units.find(
        (u) =>
          u.ref.entityId === intent.targetRef.entityId &&
          u.ref.entityId !== src.ref.entityId &&
          isSameTeam(state.teams, u.controllerSeat, seatIndex),
      );
      if (!tgt) return fail("INVALID_TARGET", "Choose another friendly unit");
      src.orientation = "rested";
      src.usedSupportTurn = state.turnNumber;
      state.modifiers.push({
        id: `mod-${state.nextSeq++}`,
        targetRef: { ...tgt.ref },
        stat: "ap",
        delta: 2,
        sourceRef: { ...src.ref },
        abilityId: "support",
        expiry: { kind: "turn", turnNumber: state.turnNumber },
      });
      events.push({
        seq: 0,
        kind: "support_buff",
        actorSeat: seatIndex,
        payload: { sourceRef: src.ref, targetRef: tgt.ref, delta: 2 },
        visibility: { kind: "public" },
      });
      return ok({ state, events, gameOver: state.gameOver });
    }

    if (intent.kind === "attack") {
      const attacker = state.units.find(
        (u) =>
          u.ref.entityId === intent.sourceRef.entityId &&
          u.controllerSeat === seatIndex &&
          u.orientation === "active",
      );
      if (!attacker)
        return fail(
          "INVALID_ATTACKER",
          "Must attack with your own active unit",
        );
      if (
        attacker.deployedTurn === state.turnNumber &&
        !isLinked(attacker, ctx.catalog)
      ) {
        return fail(
          "SUMMONING_SICKNESS",
          "Newly deployed units cannot attack unless linked",
        );
      }

      let defender:
        { kind: "entity"; ref: EntityRef } | { kind: "team"; teamId: string };
      let defendingTeamId: string;

      if (intent.targetRef) {
        const target = state.units.find(
          (u) =>
            u.ref.entityId === intent.targetRef!.entityId &&
            !isSameTeam(state.teams, u.controllerSeat, seatIndex) &&
            u.orientation === "rested",
        );
        if (!target)
          return fail("INVALID_TARGET", "Can only attack enemy rested units");
        defender = { kind: "entity", ref: target.ref };
        defendingTeamId = target.teamId;
      } else if (intent.targetTeamId) {
        if (intent.targetTeamId === teamIdForSeat(state, seatIndex)) {
          return fail("INVALID_TARGET", "Cannot attack own team");
        }
        const exists = state.teams.some(
          (t) =>
            t.teamId === intent.targetTeamId &&
            t.seats.some((s) => !state.seats[s]!.eliminated),
        );
        if (!exists) return fail("INVALID_TARGET", "Target team not active");
        defender = { kind: "team", teamId: intent.targetTeamId };
        defendingTeamId = intent.targetTeamId;
      } else {
        return fail("MISSING_TARGET", "Specify targetRef or targetTeamId");
      }

      attacker.orientation = "rested";
      events.push({
        seq: 0,
        kind: "attack_declared",
        actorSeat: seatIndex,
        payload: { attackerRef: attacker.ref, defender },
        visibility: { kind: "public" },
      });

      const unblockable = hasKeyword(attacker, ctx.catalog, "Unblockable");
      const guards = unblockable
        ? []
        : state.units.filter(
            (u) =>
              u.teamId === defendingTeamId &&
              u.orientation === "active" &&
              hasKeyword(u, ctx.catalog, "Guard") &&
              (defender.kind !== "entity" ||
                u.ref.entityId !== defender.ref.entityId),
          );

      if (guards.length > 0) {
        const defTeam = state.teams.find((t) => t.teamId === defendingTeamId)!;
        const guardSeat = guards[0]!.controllerSeat ?? defTeam.leaderSeat;
        state.pending = {
          kind: "choose_guard",
          promptId: `guard-${state.nextSeq++}`,
          seatIndex: guardSeat,
          attackerRef: { ...attacker.ref },
          defender,
          guardRefs: guards.map((g) => ({ ...g.ref })),
        };
        return ok({ state, events, gameOver: state.gameOver });
      }

      resolveCombat(state, attacker, defender, ctx.catalog, events);
      return ok({ state, events, gameOver: state.gameOver });
    }

    return fail("UNKNOWN_INTENT", "Unsupported intent");
  },

  concede(
    state: DemoState,
    seatIndex: number,
  ): Outcome<DispatchTransition<DemoState>> {
    const next = clone(state);
    const events: MatchEvent[] = [];
    eliminateSeatOrTeam(next, seatIndex, "concession", events);
    return ok({ state: next, events, gameOver: next.gameOver });
  },

  queryLegalActions(
    state: DemoState,
    seatIndex: number,
    ctx: DispatchContext,
  ): LegalActionSet {
    if (state.gameOver || state.seats[seatIndex]?.eliminated) {
      return {
        seatIndex,
        revision: 0,
        actions: [],
        prompt: null,
        canConcede: false,
      };
    }

    if (state.pending) {
      if (state.pending.seatIndex !== seatIndex) {
        return {
          seatIndex,
          revision: 0,
          actions: [],
          prompt: null,
          canConcede: true,
        };
      }
      let prompt: PromptSpec;
      if (state.pending.kind === "choose_direction") {
        prompt = {
          kind: "choose_option",
          promptId: state.pending.promptId,
          seatIndex,
          label: {
            en: "Choose turn direction",
            ja: "ターン方向を選択",
            zh: "选择回合顺序方向",
          },
          options: [
            {
              id: "clockwise",
              label: { en: "Clockwise", ja: "時計回り", zh: "顺时针" },
            },
            {
              id: "counterclockwise",
              label: { en: "Counterclockwise", ja: "反時計回り", zh: "逆时针" },
            },
          ],
          cancelable: false,
        };
      } else if (state.pending.kind === "select_damage_target") {
        prompt = {
          kind: "select_entities",
          promptId: state.pending.promptId,
          seatIndex,
          label: {
            en: `Choose enemy creature to deal ${state.pending.amount} damage`,
            ja: `${state.pending.amount}ダメージを与える敵クリーチャーを選択`,
            zh: `选择1个敌方生物造成 ${state.pending.amount} 点伤害`,
          },
          min: 1,
          max: 1,
          ordered: false,
          candidateRefs: state.pending.candidateRefs,
          cancelable: false,
        };
      } else {
        prompt = {
          kind: "select_entities",
          promptId: state.pending.promptId,
          seatIndex,
          label: {
            en: "Choose a Guard creature to block (or submit empty to decline)",
            ja: "ブロックするガードを選択（空のまま決定でスルー）",
            zh: "选择1个守护生物阻挡（不选直接确认则放弃阻挡）",
          },
          min: 0,
          max: 1,
          ordered: false,
          candidateRefs: state.pending.guardRefs,
          cancelable: true,
        };
      }
      return { seatIndex, revision: 0, actions: [], prompt, canConcede: true };
    }

    if (state.activeSeats.indexOf(seatIndex) < 0) {
      return {
        seatIndex,
        revision: 0,
        actions: [],
        prompt: null,
        canConcede: true,
      };
    }

    const actions: LegalAction[] = [];
    const pool: ResourceUnit[] = state.resources[seatIndex]!.map((r) => ({
      ref: r.ref,
      active: r.active,
      consumable: r.consumable,
    }));
    const activePoolRefs = pool.filter((r) => r.active).map((r) => r.ref);
    const tId = teamIdForSeat(state, seatIndex);
    const maxUnits = Number(ctx.format.params?.maxUnitsPerSide ?? 6);
    const teamUnitCount = state.units.filter((u) => u.teamId === tId).length;

    // Hand plays
    for (const card of state.hands[seatIndex]!) {
      const meta = ctx.catalog.cards[card.cardId];
      if (!meta) continue;
      const cost = meta.cost ?? 0;
      const suggested = suggestResourcePayment(pool, cost);
      if (!suggested) continue;

      if (meta.cardType === "creature" && teamUnitCount < maxUnits) {
        actions.push({
          kind: "play_or_act",
          actionId: `deploy:${card.ref.entityId}`,
          intentKind: "deploy",
          label: {
            en: `Deploy ${meta.name.en}`,
            ja: `${meta.name.ja ?? meta.name.en}を配備`,
            zh: `部署 ${meta.name.zh ?? meta.name.en}`,
          },
          sourceRef: card.ref,
          targetZoneId: "battlefield",
          requiresCost: {
            amount: cost,
            poolRefs: activePoolRefs,
            suggestedRefs: suggested,
            allowManualOverride: true,
          },
        });
      } else if (meta.cardType === "bastion") {
        actions.push({
          kind: "play_or_act",
          actionId: `deploy:${card.ref.entityId}`,
          intentKind: "deploy",
          label: {
            en: `Deploy ${meta.name.en}`,
            ja: `${meta.name.ja ?? meta.name.en}を配備`,
            zh: `部署 ${meta.name.zh ?? meta.name.en}`,
          },
          sourceRef: card.ref,
          targetZoneId: "bastion",
          requiresCost: {
            amount: cost,
            poolRefs: activePoolRefs,
            suggestedRefs: suggested,
            allowManualOverride: true,
          },
        });
      } else if (meta.cardType === "relic") {
        const targets = state.units
          .filter((u) => u.controllerSeat === seatIndex && !u.attachment)
          .map((u) => u.ref);
        if (targets.length > 0) {
          actions.push({
            kind: "play_or_act",
            actionId: `attach:${card.ref.entityId}`,
            intentKind: "attach",
            label: {
              en: `Attach ${meta.name.en}`,
              ja: `${meta.name.ja ?? meta.name.en}を装備`,
              zh: `挂载 ${meta.name.zh ?? meta.name.en}`,
            },
            sourceRef: card.ref,
            validTargetRefs: targets,
            requiresCost: {
              amount: cost,
              poolRefs: activePoolRefs,
              suggestedRefs: suggested,
              allowManualOverride: true,
            },
          });
        }
      } else if (meta.cardType === "spell") {
        actions.push({
          kind: "play_or_act",
          actionId: `spell:${card.ref.entityId}`,
          intentKind: "cast_spell",
          label: {
            en: `Cast ${meta.name.en}`,
            ja: `${meta.name.ja ?? meta.name.en}を発動`,
            zh: `施放 ${meta.name.zh ?? meta.name.en}`,
          },
          sourceRef: card.ref,
          requiresCost: {
            amount: cost,
            poolRefs: activePoolRefs,
            suggestedRefs: suggested,
            allowManualOverride: true,
          },
        });
      }
    }

    // Battlefield attacks & support
    const enemyRestedUnits = state.units
      .filter(
        (u) =>
          !isSameTeam(state.teams, u.controllerSeat, seatIndex) &&
          u.orientation === "rested",
      )
      .map((u) => u.ref);
    const enemyTeams = state.teams
      .filter(
        (t) =>
          t.teamId !== tId && t.seats.some((s) => !state.seats[s]!.eliminated),
      )
      .map((t) => t.teamId);

    for (const u of state.units) {
      if (u.controllerSeat !== seatIndex || u.orientation !== "active")
        continue;
      const canAttack =
        u.deployedTurn < state.turnNumber || isLinked(u, ctx.catalog);
      if (canAttack && (enemyRestedUnits.length > 0 || enemyTeams.length > 0)) {
        actions.push({
          kind: "play_or_act",
          actionId: `attack:${u.ref.entityId}`,
          intentKind: "attack",
          label: { en: "Attack", ja: "アタック", zh: "攻击" },
          sourceRef: u.ref,
          validTargetRefs: enemyRestedUnits,
          validTargetTeams: enemyTeams,
        });
      }
      if (u.cardId === "EL-015") {
        const allies = state.units
          .filter(
            (a) =>
              a.ref.entityId !== u.ref.entityId &&
              isSameTeam(state.teams, a.controllerSeat, seatIndex),
          )
          .map((a) => a.ref);
        if (allies.length > 0) {
          actions.push({
            kind: "play_or_act",
            actionId: `support:${u.ref.entityId}`,
            intentKind: "support",
            label: {
              en: "Support (+2 AP)",
              ja: "支援 (AP+2)",
              zh: "支援 (AP+2)",
            },
            sourceRef: u.ref,
            validTargetRefs: allies,
          });
        }
      }
    }

    actions.push({
      kind: "pass_or_advance",
      actionId: "end_turn",
      intentKind: "end_turn",
      label: { en: "End Turn", ja: "ターン終了", zh: "结束回合" },
    });

    return { seatIndex, revision: 0, actions, prompt: null, canConcede: true };
  },

  projectForSeat(
    state: DemoState,
    viewer: SeatViewer,
    ctx: DispatchContext,
  ): RecipientProjection {
    const viewerSeat = viewer.kind === "seat" ? viewer.seatIndex : -1;
    const viewerTeam =
      viewerSeat >= 0 ? teamIdForSeat(state, viewerSeat) : null;
    const zones: ZoneStateView[] = [];

    for (const seat of state.seats) {
      const canSeeHand =
        viewerSeat === seat.seatIndex ||
        (viewerTeam !== null && viewerTeam === seat.teamId);
      const handCards = state.hands[seat.seatIndex]!;
      zones.push({
        zoneId: "hand",
        ownerScope: "seat",
        ownerSeat: seat.seatIndex,
        visibility: "team",
        count: handCards.length,
        entities: canSeeHand
          ? handCards.map((c) => ({
              ref: c.ref,
              entityKind: "card",
              cardId: c.cardId,
              ownerSeat: c.ownerSeat,
              controllerSeat: seat.seatIndex,
              zoneId: "hand",
              stats: clone(ctx.catalog.cards[c.cardId]?.stats ?? {}),
              counters: {},
              badges: [],
              attachments: [],
            }))
          : handCards.map((c) => ({
              ref: { entityId: `hidden-${c.ref.entityId}`, generation: 0 },
              entityKind: "card",
              ownerSeat: seat.seatIndex,
              controllerSeat: seat.seatIndex,
              zoneId: "hand",
              orientation: "face_down",
              stats: {},
              counters: {},
              badges: [],
              attachments: [],
              hidden: true,
            })),
      });

      zones.push({
        zoneId: "mana",
        ownerScope: "seat",
        ownerSeat: seat.seatIndex,
        visibility: "public",
        count: state.resources[seat.seatIndex]!.length,
        entities: state.resources[seat.seatIndex]!.map((r) => ({
          ref: r.ref,
          entityKind: r.consumable ? "token" : "card",
          cardId: r.consumable ? "EX-CRYSTAL" : "MANA-CRYSTAL",
          ownerSeat: r.ownerSeat,
          controllerSeat: r.ownerSeat,
          zoneId: "mana",
          orientation: r.active ? "active" : "rested",
          stats: {},
          counters: {},
          badges: r.consumable
            ? [{ id: "ex", label: "EX", tone: "accent" }]
            : [],
          attachments: [],
        })),
      });

      zones.push({
        zoneId: "deck",
        ownerScope: "seat",
        ownerSeat: seat.seatIndex,
        visibility: "hidden",
        count: state.decks[seat.seatIndex]!.length,
        entities: [],
      });

      zones.push({
        zoneId: "grave",
        ownerScope: "seat",
        ownerSeat: seat.seatIndex,
        visibility: "public",
        count: state.graves[seat.seatIndex]!.length,
        entities: state.graves[seat.seatIndex]!.map((c) => ({
          ref: c.ref,
          entityKind: "card",
          cardId: c.cardId,
          ownerSeat: c.ownerSeat,
          controllerSeat: c.ownerSeat,
          zoneId: "grave",
          stats: clone(ctx.catalog.cards[c.cardId]?.stats ?? {}),
          counters: {},
          badges: [],
          attachments: [],
        })),
      });
    }

    for (const team of state.teams) {
      const teamUnits = state.units.filter((u) => u.teamId === team.teamId);
      zones.push({
        zoneId: "battlefield",
        ownerScope: "team",
        teamId: team.teamId,
        visibility: "public",
        count: teamUnits.length,
        entities: teamUnits.map((u): EntityView => {
          const ap = getEffectiveAp(state, u, ctx.catalog);
          const hp = getEffectiveHp(state, u, ctx.catalog);
          const linked = isLinked(u, ctx.catalog);
          const badges: BadgeView[] = [];
          if (linked) badges.push({ id: "link", label: "LINK", tone: "link" });
          if (hasKeyword(u, ctx.catalog, "Guard")) {
            badges.push({ id: "guard", label: "GUARD", tone: "shield" });
          }
          if (hasKeyword(u, ctx.catalog, "FirstStrike")) {
            badges.push({ id: "fs", label: "1ST", tone: "warning" });
          }
          return {
            ref: u.ref,
            entityKind: "card",
            cardId: u.cardId,
            ownerSeat: u.ownerSeat,
            controllerSeat: u.controllerSeat,
            teamId: u.teamId,
            zoneId: "battlefield",
            orientation: u.orientation,
            stats: { ap, hp },
            baseStats: clone(ctx.catalog.cards[u.cardId]?.stats ?? {}),
            counters: u.damage > 0 ? { damage: u.damage } : {},
            badges,
            attachments: u.attachment
              ? [
                  {
                    ref: u.attachment.ref,
                    entityKind: "card",
                    cardId: u.attachment.cardId,
                    ownerSeat: u.attachment.ownerSeat,
                    controllerSeat: u.controllerSeat,
                    zoneId: "battlefield",
                    stats: clone(
                      ctx.catalog.cards[u.attachment.cardId]?.stats ?? {},
                    ),
                    counters: {},
                    badges: [],
                    attachments: [],
                  },
                ]
              : [],
          };
        }),
      });

      const bast = state.bastions[team.teamId];
      zones.push({
        zoneId: "bastion",
        ownerScope: "team",
        teamId: team.teamId,
        visibility: "public",
        count: bast ? 1 : 0,
        entities: bast
          ? [
              {
                ref: bast.ref,
                entityKind: bast.cardId === "EX-BASTION" ? "token" : "card",
                cardId: bast.cardId,
                ownerSeat: bast.ownerSeat,
                controllerSeat: bast.ownerSeat,
                teamId: team.teamId,
                zoneId: "bastion",
                orientation: "active",
                stats: { hp: bast.maxHp },
                counters: bast.damage > 0 ? { damage: bast.damage } : {},
                badges: [{ id: "bastion", label: "BASE", tone: "shield" }],
                attachments: [],
              },
            ]
          : [],
      });

      const sh = state.shields[team.teamId]!;
      zones.push({
        zoneId: "shields",
        ownerScope: "team",
        teamId: team.teamId,
        visibility: "hidden",
        count: sh.length,
        entities: sh.map((_, idx) => ({
          ref: { entityId: `shield-${team.teamId}-${idx}`, generation: 0 },
          entityKind: "card",
          ownerSeat: team.leaderSeat,
          controllerSeat: team.leaderSeat,
          teamId: team.teamId,
          zoneId: "shields",
          orientation: "face_down",
          stats: {},
          counters: {},
          badges: [],
          attachments: [],
          hidden: true,
        })),
      });
    }

    const layoutMode =
      ctx.format.teams && ctx.format.teams.length > 0
        ? "team_2v2"
        : state.seats.length >= 3
          ? "ffa_ring"
          : "1v1";

    return {
      protocolVersion: PLATFORM_PROTOCOL_VERSION,
      matchId: state.matchId,
      packId: this.packId,
      packVersion: this.packVersion,
      formatId: state.formatId,
      revision: 0,
      turnNumber: state.turnNumber,
      phase: state.phase,
      viewer,
      seats: clone(state.seats),
      teams: clone(state.teams),
      turn: {
        activeSeats: state.activeSeats.slice(),
        activeTeamId: state.activeTeamId,
        turnDirection: state.turnDirection,
        prioritySeats: state.pending
          ? [state.pending.seatIndex]
          : orderedPriorityRing(
              state.seats,
              state.activeSeats[0] ?? 0,
              state.turnDirection,
              true,
            ),
      },
      topology: { ...DEMO_TOPOLOGY, layoutMode },
      zones,
      combat: null,
      recentEvents: [],
      legalActions:
        viewer.kind === "seat"
          ? this.queryLegalActions(state, viewer.seatIndex, ctx)
          : null,
      gameOver: state.gameOver ? clone(state.gameOver) : null,
    };
  },

  extractClockFacts(state: DemoState): ClockFacts {
    return {
      terminal: state.gameOver !== null,
      turnNumber: state.turnNumber,
      turnOwnerSeats: state.activeSeats.slice(),
      decisionSeats: state.pending ? [state.pending.seatIndex] : [],
      turnClockRunning: !state.gameOver && state.pending === null,
      decisionClockRunning: !state.gameOver && state.pending !== null,
    };
  },
};

export default demoElementsModule;
