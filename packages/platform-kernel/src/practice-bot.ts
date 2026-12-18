import { sha256 } from "./facilities.js";
import { hasOwn, isPlainObject, isSafeNonNegativeInt } from "./json.js";
import { isEntityRef, type EntityRef } from "./types.js";
import type {
  LegalAction,
  LegalActionSet,
  PromptOption,
  PromptSpec,
  RecipientProjection,
} from "./topology.js";

export type BotDecision = {
  intent: Record<string, unknown>;
  reason: string;
};

export interface PracticeBotPolicy {
  choose(
    projection: RecipientProjection,
    legal: LegalActionSet,
    seed: string,
  ): BotDecision | null;
}

function deterministicPick<T>(items: readonly T[], seed: string): T | null {
  if (!items.length) return null;
  const hash = parseInt(sha256(seed).slice(0, 8), 16);
  return items[hash % items.length]!;
}

function filterEntityRefs(refs: readonly EntityRef[] | undefined): EntityRef[] {
  if (!Array.isArray(refs)) return [];
  const out: EntityRef[] = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    if (isEntityRef(ref)) out.push(ref);
  }
  return out;
}

function filterNonEmptyStrings(items: readonly string[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  for (let i = 0; i < items.length; i++) {
    const s = items[i];
    if (typeof s === "string" && s.length > 0) out.push(s);
  }
  return out;
}

function filterSafeSeats(items: readonly number[] | undefined): number[] {
  if (!Array.isArray(items)) return [];
  const out: number[] = [];
  for (let i = 0; i < items.length; i++) {
    const n = items[i];
    if (isSafeNonNegativeInt(n)) out.push(n);
  }
  return out;
}

function resolvePaymentRefs(
  amount: number,
  suggestedRefs: readonly EntityRef[],
  poolRefs: readonly EntityRef[],
): EntityRef[] | null {
  if (!isSafeNonNegativeInt(amount)) return null;
  const validSuggested = filterEntityRefs(suggestedRefs);
  if (validSuggested.length >= amount) return validSuggested.slice(0, amount);
  const validPool = filterEntityRefs(poolRefs);
  if (validPool.length >= amount) return validPool.slice(0, amount);
  return null;
}

function isUsableAction(action: LegalAction): boolean {
  if (
    !isPlainObject(action) ||
    typeof action.actionId !== "string" ||
    action.actionId.length === 0 ||
    typeof action.intentKind !== "string" ||
    action.intentKind.length === 0
  ) {
    return false;
  }
  if (action.kind === "pass_or_advance") return true;
  if (action.kind !== "play_or_act") return false;
  if (action.sourceRef !== undefined && !isEntityRef(action.sourceRef)) {
    return false;
  }
  if (action.requiresCost) {
    const req = action.requiresCost;
    if (
      !isPlainObject(req) ||
      !resolvePaymentRefs(req.amount, req.suggestedRefs, req.poolRefs)
    ) {
      return false;
    }
  }
  const hasTargetRefs =
    Array.isArray(action.validTargetRefs) && action.validTargetRefs.length > 0;
  const hasTargetTeams =
    Array.isArray(action.validTargetTeams) &&
    action.validTargetTeams.length > 0;
  const hasTargetSeats =
    Array.isArray(action.validTargetSeats) &&
    action.validTargetSeats.length > 0;
  if (hasTargetRefs || hasTargetTeams || hasTargetSeats) {
    const validRefs = filterEntityRefs(action.validTargetRefs);
    const validTeams = filterNonEmptyStrings(action.validTargetTeams);
    const validSeats = filterSafeSeats(action.validTargetSeats);
    if (
      validRefs.length === 0 &&
      validTeams.length === 0 &&
      validSeats.length === 0
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Hidden-info-respecting generic heuristic practice bot: inspects ONLY
 * `projection` (viewer's own view) and `legal` (server-emitted LegalActionSet).
 * Works out of the box for any game pack!
 */
export function chooseDefaultBotAction(
  projection: RecipientProjection,
  legal: LegalActionSet,
  seed: string,
): BotDecision | null {
  if (!isPlainObject(projection) || !isPlainObject(legal)) return null;
  if (projection.gameOver) return null;
  if (
    projection.viewer?.kind === "seat" &&
    legal.seatIndex !== projection.viewer.seatIndex
  ) {
    return null;
  }
  if (Array.isArray(projection.seats)) {
    for (let i = 0; i < projection.seats.length; i++) {
      const s = projection.seats[i]!;
      if (s.seatIndex === legal.seatIndex && s.eliminated) return null;
    }
  }

  if (legal.prompt) {
    if (legal.prompt.seatIndex !== legal.seatIndex) return null;
    return answerPrompt(legal.prompt, `${seed}:r${legal.revision}`);
  }

  if (!Array.isArray(legal.actions) || legal.actions.length === 0) return null;

  // Prefer proactive plays/attacks over passive pass/end actions in a single pass.
  let topScore = -Infinity;
  const tied: LegalAction[] = [];
  for (let i = 0; i < legal.actions.length; i++) {
    const action = legal.actions[i]!;
    if (!isUsableAction(action)) continue;
    const score = scoreAction(action);
    if (score > topScore) {
      topScore = score;
      tied.length = 0;
      tied.push(action);
    } else if (score === topScore) {
      tied.push(action);
    }
  }
  if (tied.length === 0) return null;
  const chosen = deterministicPick(tied, `${seed}:a:${legal.revision}`);

  if (!chosen) return null;
  return {
    intent: buildIntentFromAction(chosen, `${seed}:t:${legal.revision}`),
    reason: `heuristic:${chosen.kind}:${chosen.intentKind}`,
  };
}

function scoreAction(action: LegalAction): number {
  if (action.kind === "pass_or_advance") return 1;
  const k = action.intentKind.toLowerCase();
  if (
    k === "pass" ||
    k === "end_turn" ||
    k === "end_phase" ||
    k === "decline" ||
    k === "skip"
  )
    return 2;
  if (k.indexOf("attack") >= 0) return 90;
  if (k.indexOf("pair") >= 0 || k.indexOf("attach") >= 0) return 80;
  if (k.indexOf("deploy") >= 0 || k.indexOf("play") >= 0) return 70;
  if (k.indexOf("activate") >= 0) return 60;
  return 50;
}

function assignPayloadFields(
  target: Record<string, unknown>,
  payload: unknown,
): void {
  if (!isPlainObject(payload)) return;
  for (const k in payload) {
    if (!hasOwn(payload, k) || k === "__proto__") continue;
    target[k] = payload[k];
  }
}

function buildIntentFromAction(
  action: LegalAction,
  targetSeed: string,
): Record<string, unknown> {
  const intent: Record<string, unknown> = {};
  assignPayloadFields(intent, action.payload);
  intent.kind = action.intentKind;
  intent.actionId = action.actionId;
  if (action.kind === "play_or_act") {
    if (isEntityRef(action.sourceRef)) intent.sourceRef = action.sourceRef;
    if (
      typeof action.targetZoneId === "string" &&
      action.targetZoneId.length > 0
    ) {
      intent.targetZoneId = action.targetZoneId;
    }
    const validRefs = filterEntityRefs(action.validTargetRefs);
    const validTeams = filterNonEmptyStrings(action.validTargetTeams);
    const validSeats = filterSafeSeats(action.validTargetSeats);
    if (validRefs.length > 0) {
      intent.targetRef =
        deterministicPick(validRefs, targetSeed) ?? validRefs[0];
    } else if (validTeams.length > 0) {
      intent.targetTeamId =
        deterministicPick(validTeams, targetSeed) ?? validTeams[0];
    } else if (validSeats.length > 0) {
      intent.targetSeat =
        deterministicPick(validSeats, targetSeed) ?? validSeats[0];
    }
    if (action.requiresCost) {
      const req = action.requiresCost;
      const paymentRefs = resolvePaymentRefs(
        req.amount,
        req.suggestedRefs,
        req.poolRefs,
      );
      if (paymentRefs) intent.paymentRefs = paymentRefs;
    }
  }
  return intent;
}

function cancelPrompt(prompt: PromptSpec, kind: string): BotDecision | null {
  if (!prompt.cancelable) return null;
  return {
    intent: {
      kind: "prompt_response",
      promptId: prompt.promptId,
      cancelled: true,
    },
    reason: `prompt:${kind}:cancel`,
  };
}

function answerPrompt(prompt: PromptSpec, seed: string): BotDecision | null {
  if (
    !isPlainObject(prompt) ||
    typeof prompt.promptId !== "string" ||
    prompt.promptId.length === 0
  ) {
    return null;
  }
  if (prompt.kind === "choose_option") {
    const validOptions: PromptOption[] = [];
    if (Array.isArray(prompt.options)) {
      for (let i = 0; i < prompt.options.length; i++) {
        const o = prompt.options[i];
        if (isPlainObject(o) && typeof o.id === "string" && o.id.length > 0) {
          validOptions.push(o as PromptOption);
        }
      }
    }
    const opt = deterministicPick(validOptions, seed);
    if (!opt) return cancelPrompt(prompt, "choose_option");
    const intent: Record<string, unknown> = {};
    assignPayloadFields(intent, opt.payload);
    intent.kind = "prompt_response";
    intent.promptId = prompt.promptId;
    intent.optionId = opt.id;
    return {
      intent,
      reason: `prompt:choose_option:${opt.id}`,
    };
  }
  if (prompt.kind === "pay_cost") {
    const paymentRefs = resolvePaymentRefs(
      prompt.amount,
      prompt.suggestedRefs,
      prompt.poolRefs,
    );
    if (!paymentRefs) return cancelPrompt(prompt, "pay_cost");
    return {
      intent: {
        kind: "prompt_response",
        promptId: prompt.promptId,
        paymentRefs,
      },
      reason: `prompt:pay_cost:${paymentRefs.length}`,
    };
  }
  if (prompt.kind !== "select_entities") return null;
  const candidates = filterEntityRefs(prompt.candidateRefs);
  if (
    !isSafeNonNegativeInt(prompt.min) ||
    typeof prompt.max !== "number" ||
    (isFinite(prompt.max) && prompt.max >= 0 && prompt.min > prompt.max) ||
    candidates.length < prompt.min
  ) {
    return cancelPrompt(prompt, "select_entities");
  }
  // select_entities: pick min (or 1 if min=0 and max>0 and candidates exist)
  const clampedMax = isFinite(prompt.max)
    ? Math.max(0, Math.floor(prompt.max))
    : candidates.length;
  const count = Math.min(
    candidates.length,
    prompt.min > 0 ? prompt.min : Math.min(1, clampedMax),
  );
  const selected = candidates.slice(0, count);
  return {
    intent: {
      kind: "prompt_response",
      promptId: prompt.promptId,
      selectedRefs: selected,
    },
    reason: `prompt:select_entities:${selected.length}`,
  };
}

export const defaultPracticeBot: PracticeBotPolicy = {
  choose: chooseDefaultBotAction,
};
