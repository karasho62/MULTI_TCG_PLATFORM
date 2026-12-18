import { isEntityRef, sameEntityRef } from "@tcg/platform-kernel";
import type {
  EntityRef,
  LocalizedText,
  PromptCandidateMeta,
  PromptSpec,
} from "@tcg/platform-kernel";

/**
 * Serializable Pause/Resume Continuation Stack for composable card effects.
 *
 * Instead of storing non-serializable JS closures or writing hardcoded AST
 * pattern matchers, each card effect declares an ordered list of typed steps.
 * Any step that needs player input suspends cleanly with a PromptSpec and
 * resumes with the player's answer stored in `bindings`.
 */

export type EffectStep =
  | {
      step: "choose_entities";
      bind: string;
      seatIndex: number;
      label: LocalizedText;
      min: number;
      max: number;
      ordered?: boolean;
      strictMin?: boolean;
      candidateRefs: EntityRef[];
      cancelable?: boolean;
    }
  | {
      step: "choose_option";
      bind: string;
      seatIndex: number;
      label: LocalizedText;
      options: {
        id: string;
        label: LocalizedText;
        description?: LocalizedText;
      }[];
      cancelable?: boolean;
    }
  | {
      step: "action";
      op: string;
      params: Record<string, unknown>;
      bind?: string;
    }
  | {
      step: "if_truthy";
      binding: string;
      thenSteps: EffectStep[];
      elseSteps?: EffectStep[];
    };

export type ContinuationFrame = {
  frameId: string;
  sourceRef: EntityRef;
  controllerSeat: number;
  cardId: string;
  abilityId: string;
  remaining: EffectStep[];
  bindings: Record<string, unknown>;
  waitingPrompt: PromptSpec | null;
  waitingBind: string | null;
};

export type ContinuationRunnerContext<TState> = {
  state: TState;
  executeOp: (
    state: TState,
    op: string,
    params: Record<string, unknown>,
    frame: ContinuationFrame,
  ) => unknown;
  allocatePromptId: () => string;
  describeCandidate?: (
    state: TState,
    ref: EntityRef,
    seatIndex: number,
  ) => PromptCandidateMeta | undefined;
};

export function createContinuationFrame(params: {
  frameId: string;
  sourceRef: EntityRef;
  controllerSeat: number;
  cardId: string;
  abilityId: string;
  steps: EffectStep[];
  initialBindings?: Record<string, unknown>;
}): ContinuationFrame {
  return {
    frameId: params.frameId,
    sourceRef: { ...params.sourceRef },
    controllerSeat: params.controllerSeat,
    cardId: params.cardId,
    abilityId: params.abilityId,
    remaining: params.steps.slice(),
    bindings: params.initialBindings ? { ...params.initialBindings } : {},
    waitingPrompt: null,
    waitingBind: null,
  };
}

export const MAX_CONTINUATION_STEPS = 1000;

function isFiniteInt(value: unknown): value is number {
  return (
    typeof value === "number" && isFinite(value) && Math.floor(value) === value
  );
}

/**
 * Advances the top continuation frame until it either completes (`done: true`)
 * or pauses on a player prompt (`done: false`, `prompt !== null`).
 */
export function advanceContinuation<TState>(
  frame: ContinuationFrame,
  ctx: ContinuationRunnerContext<TState>,
): { done: boolean; prompt: PromptSpec | null } {
  if (frame.waitingPrompt) {
    return { done: false, prompt: frame.waitingPrompt };
  }

  let stepsExecuted = 0;
  while (frame.remaining.length > 0) {
    if (++stepsExecuted > MAX_CONTINUATION_STEPS) {
      throw new RangeError(
        `Continuation exceeded MAX_CONTINUATION_STEPS (${MAX_CONTINUATION_STEPS})`,
      );
    }
    const next = frame.remaining.shift()!;
    if (next.step === "choose_entities") {
      if (
        !isFiniteInt(next.max) ||
        !isFiniteInt(next.min) ||
        next.candidateRefs.length === 0 ||
        !(next.max > 0) ||
        next.min < 0 ||
        (next.strictMin === true &&
          (next.candidateRefs.length < next.min || next.min > next.max))
      ) {
        frame.bindings[next.bind] = [];
        continue;
      }
      const max = Math.min(next.max, next.candidateRefs.length);
      const min = Math.min(Math.max(0, next.min), max);
      let candidateMeta: Record<string, PromptCandidateMeta> | undefined;
      if (ctx.describeCandidate) {
        const collected: Record<string, PromptCandidateMeta> =
          Object.create(null);
        let hasMeta = false;
        for (const r of next.candidateRefs) {
          const meta = ctx.describeCandidate(ctx.state, r, next.seatIndex);
          if (meta !== undefined) {
            collected[r.entityId] = meta;
            hasMeta = true;
          }
        }
        if (hasMeta) {
          candidateMeta = collected;
        }
      }
      const prompt: PromptSpec = {
        kind: "select_entities",
        promptId: ctx.allocatePromptId(),
        seatIndex: next.seatIndex,
        label: next.label,
        min,
        max,
        ordered: next.ordered === true,
        candidateRefs: next.candidateRefs.map((r) => ({ ...r })),
        ...(candidateMeta !== undefined ? { candidateMeta } : {}),
        cancelable: next.cancelable === true,
      };
      frame.waitingPrompt = prompt;
      frame.waitingBind = next.bind;
      return { done: false, prompt };
    }

    if (next.step === "choose_option") {
      if (!next.options.length) {
        frame.bindings[next.bind] = null;
        continue;
      }
      const prompt: PromptSpec = {
        kind: "choose_option",
        promptId: ctx.allocatePromptId(),
        seatIndex: next.seatIndex,
        label: next.label,
        options: next.options.map((o) =>
          o.description !== undefined
            ? { id: o.id, label: o.label, description: o.description }
            : { id: o.id, label: o.label },
        ),
        cancelable: next.cancelable === true,
      };
      frame.waitingPrompt = prompt;
      frame.waitingBind = next.bind;
      return { done: false, prompt };
    }

    if (next.step === "if_truthy") {
      const val = frame.bindings[next.binding];
      const truthy = Array.isArray(val) ? val.length > 0 : Boolean(val);
      const branch = truthy ? next.thenSteps : (next.elseSteps ?? []);
      frame.remaining = branch.concat(frame.remaining);
      continue;
    }

    if (next.step === "action") {
      const res = ctx.executeOp(ctx.state, next.op, next.params, frame);
      if (next.bind) frame.bindings[next.bind] = res;
    }
  }

  return { done: true, prompt: null };
}

export function resumeContinuation(
  frame: ContinuationFrame,
  promptId: string,
  answer: unknown,
): boolean {
  if (!frame.waitingPrompt || frame.waitingPrompt.promptId !== promptId) {
    return false;
  }
  const prompt = frame.waitingPrompt;
  const canceled = answer === null || answer === undefined;
  if (canceled && prompt.cancelable !== true) return false;
  let value: EntityRef[] | string | null;
  if (prompt.kind === "choose_option") {
    if (canceled) value = null;
    else if (
      typeof answer === "string" &&
      prompt.options.some((o) => o.id === answer)
    )
      value = answer;
    else return false;
  } else {
    if (!canceled && !Array.isArray(answer)) return false;
    const refs: EntityRef[] = canceled
      ? []
      : new Array((answer as unknown[]).length);
    if (!canceled) {
      const pool =
        prompt.kind === "pay_cost" ? prompt.poolRefs : prompt.candidateRefs;
      if (
        prompt.kind === "pay_cost"
          ? !isFiniteInt(prompt.amount) || prompt.amount < 0
          : !isFiniteInt(prompt.min) ||
            !isFiniteInt(prompt.max) ||
            prompt.min < 0 ||
            prompt.max < prompt.min
      ) {
        return false;
      }
      if (answer.length === 0) {
        if (
          prompt.cancelable !== true &&
          !(prompt.kind === "select_entities" && prompt.min === 0) &&
          !(prompt.kind === "pay_cost" && prompt.amount === 0)
        )
          return false;
      } else if (
        prompt.kind === "pay_cost"
          ? answer.length !== prompt.amount
          : answer.length < prompt.min || answer.length > prompt.max
      )
        return false;
      const useMap = typeof Map === "function";
      let poolMap: Map<string, boolean> | null = null;
      let poolObj: Record<string, boolean> | null = null;
      if (pool.length > 8) {
        if (useMap) {
          poolMap = new Map<string, boolean>();
          for (let k = 0; k < pool.length; k++) {
            const ref = pool[k]!;
            poolMap.set(`${ref.entityId}@${ref.generation}`, true);
          }
        } else {
          poolObj = Object.create(null);
          for (let k = 0; k < pool.length; k++) {
            const ref = pool[k]!;
            poolObj![`${ref.entityId}@${ref.generation}`] = true;
          }
        }
      }
      const seenMap =
        useMap && answer.length > 8 ? new Map<string, boolean>() : null;
      const seenObj =
        !seenMap && answer.length > 8 ? Object.create(null) : null;
      for (let i = 0; i < answer.length; i++) {
        const item = answer[i];
        if (!isEntityRef(item)) return false;
        const key = `${item.entityId}@${item.generation}`;
        if (poolMap) {
          if (!poolMap.has(key)) return false;
        } else if (poolObj) {
          if (!poolObj[key]) return false;
        } else if (!pool.some((ref) => sameEntityRef(ref, item))) {
          return false;
        }
        if (seenMap) {
          if (seenMap.has(key)) return false;
          seenMap.set(key, true);
        } else if (seenObj) {
          if (seenObj[key]) return false;
          seenObj[key] = true;
        } else {
          for (let j = 0; j < i; j++) {
            if (sameEntityRef(refs[j]!, item)) return false;
          }
        }
        refs[i] = { entityId: item.entityId, generation: item.generation };
      }
    }
    value = refs;
  }
  if (frame.waitingBind !== null) frame.bindings[frame.waitingBind] = value;
  frame.waitingPrompt = null;
  frame.waitingBind = null;
  return true;
}

/** Composable ergonomic helpers for writing crisp TypeScript card scripts. */
export const fx = {
  chooseEntities(
    bind: string,
    seatIndex: number,
    label: LocalizedText,
    candidateRefs: EntityRef[],
    min = 1,
    max = 1,
    ordered = false,
  ): EffectStep {
    return {
      step: "choose_entities",
      bind,
      seatIndex,
      label,
      min,
      max,
      ordered,
      candidateRefs,
    };
  },
  chooseOption(
    bind: string,
    seatIndex: number,
    label: LocalizedText,
    options: {
      id: string;
      label: LocalizedText;
      description?: LocalizedText;
    }[],
  ): EffectStep {
    return { step: "choose_option", bind, seatIndex, label, options };
  },
  op(
    op: string,
    params: Record<string, unknown> = {},
    bind?: string,
  ): EffectStep {
    return bind !== undefined
      ? { step: "action", op, params, bind }
      : { step: "action", op, params };
  },
  when(
    binding: string,
    thenSteps: EffectStep[],
    elseSteps?: EffectStep[],
  ): EffectStep {
    return elseSteps !== undefined
      ? { step: "if_truthy", binding, thenSteps, elseSteps }
      : { step: "if_truthy", binding, thenSteps };
  },
};
