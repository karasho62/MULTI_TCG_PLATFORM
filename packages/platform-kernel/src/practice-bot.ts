import { sha256 } from "./facilities.js";
import type {
  LegalAction,
  LegalActionSet,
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
  if (projection.gameOver) return null;

  if (legal.prompt) {
    return answerPrompt(legal.prompt, `${seed}:r${legal.revision}`);
  }

  if (legal.actions.length === 0) return null;

  // Prefer proactive plays/attacks over passive pass/end actions.
  const scored = legal.actions.map((action, idx) => ({
    action,
    score: scoreAction(action),
    idx,
  }));
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const topScore = scored[0]!.score;
  const tied = scored.filter((s) => s.score === topScore).map((s) => s.action);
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

function buildIntentFromAction(
  action: LegalAction,
  targetSeed: string,
): Record<string, unknown> {
  const intent: Record<string, unknown> = {
    kind: action.intentKind,
    actionId: action.actionId,
    ...(action.payload ?? {}),
  };
  if (action.kind === "play_or_act") {
    if (action.sourceRef) intent.sourceRef = action.sourceRef;
    if (action.targetZoneId) intent.targetZoneId = action.targetZoneId;
    if (action.validTargetRefs && action.validTargetRefs.length > 0) {
      intent.targetRef =
        deterministicPick(action.validTargetRefs, targetSeed) ??
        action.validTargetRefs[0];
    } else if (action.validTargetTeams && action.validTargetTeams.length > 0) {
      intent.targetTeamId =
        deterministicPick(action.validTargetTeams, targetSeed) ??
        action.validTargetTeams[0];
    } else if (action.validTargetSeats && action.validTargetSeats.length > 0) {
      intent.targetSeat =
        deterministicPick(action.validTargetSeats, targetSeed) ??
        action.validTargetSeats[0];
    }
    if (action.requiresCost) {
      const req = action.requiresCost;
      intent.paymentRefs =
        req.suggestedRefs.length >= req.amount
          ? req.suggestedRefs.slice(0, req.amount)
          : req.poolRefs.slice(0, req.amount);
    }
  }
  return intent;
}

function answerPrompt(prompt: PromptSpec, seed: string): BotDecision | null {
  if (prompt.kind === "choose_option") {
    const opt = deterministicPick(prompt.options, seed);
    if (!opt) {
      if (prompt.cancelable) {
        return {
          intent: {
            kind: "prompt_response",
            promptId: prompt.promptId,
            cancelled: true,
          },
          reason: "prompt:choose_option:cancel",
        };
      }
      return null;
    }
    return {
      intent: {
        kind: "prompt_response",
        promptId: prompt.promptId,
        optionId: opt.id,
        ...(opt.payload ?? {}),
      },
      reason: `prompt:choose_option:${opt.id}`,
    };
  }
  if (prompt.kind === "pay_cost") {
    const paymentRefs =
      prompt.suggestedRefs.length >= prompt.amount
        ? prompt.suggestedRefs.slice(0, prompt.amount)
        : prompt.poolRefs.slice(0, prompt.amount);
    if (paymentRefs.length < prompt.amount) {
      if (prompt.cancelable) {
        return {
          intent: {
            kind: "prompt_response",
            promptId: prompt.promptId,
            cancelled: true,
          },
          reason: "prompt:pay_cost:cancel",
        };
      }
      return null;
    }
    return {
      intent: {
        kind: "prompt_response",
        promptId: prompt.promptId,
        paymentRefs,
      },
      reason: `prompt:pay_cost:${paymentRefs.length}`,
    };
  }
  if (prompt.candidateRefs.length < prompt.min) {
    if (prompt.cancelable) {
      return {
        intent: {
          kind: "prompt_response",
          promptId: prompt.promptId,
          cancelled: true,
        },
        reason: "prompt:select_entities:cancel",
      };
    }
    return null;
  }
  // select_entities: pick min (or 1 if min=0 and max>0 and candidates exist)
  const count = Math.min(
    prompt.candidateRefs.length,
    prompt.min > 0 ? prompt.min : Math.min(1, Math.max(0, prompt.max)),
  );
  const selected = prompt.candidateRefs.slice(0, count);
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
