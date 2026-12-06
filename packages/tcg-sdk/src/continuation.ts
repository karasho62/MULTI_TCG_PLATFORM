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

  while (frame.remaining.length > 0) {
    const next = frame.remaining.shift()!;
    if (next.step === "choose_entities") {
      if (next.candidateRefs.length === 0 && next.min === 0) {
        frame.bindings[next.bind] = [];
        continue;
      }
      let candidateMeta: Record<string, PromptCandidateMeta> | undefined;
      if (ctx.describeCandidate) {
        const collected: Record<string, PromptCandidateMeta> = {};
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
        min: Math.min(next.min, next.candidateRefs.length),
        max: Math.min(next.max, next.candidateRefs.length),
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
  if (frame.waitingBind) {
    frame.bindings[frame.waitingBind] = answer;
  }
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
