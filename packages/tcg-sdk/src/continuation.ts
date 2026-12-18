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
      abortOnCancel?: boolean;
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
      abortOnCancel?: boolean;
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
  waitingAbortOnCancel?: boolean;
};

/**
 * Serializable multi-frame LIFO stack for nested triggered continuations.
 */
export type ContinuationStack = {
  frames: ContinuationFrame[];
};

export type ContinuationErrorCode =
  | "MAX_STEPS_EXCEEDED"
  | "STACK_DEPTH_EXCEEDED"
  | "OP_EXECUTION_FAILED"
  | "INVALID_CONTINUATION_STATE";

/**
 * Structured error raised by continuation execution when step budgets overflow
 * or an effect op throws, without embedding non-serializable stack state.
 */
export type ContinuationError = Error & {
  readonly code: ContinuationErrorCode;
  readonly frameId: string;
  readonly cardId: string;
  readonly abilityId: string;
  readonly stepIndex: number;
  readonly promptId?: string;
  readonly opType?: string;
  readonly cause?: unknown;
};

export type ChooseEntitiesOptions = {
  ordered?: boolean;
  strictMin?: boolean;
  cancelable?: boolean;
  abortOnCancel?: boolean;
};

export type ChooseOptionOptions = {
  cancelable?: boolean;
  abortOnCancel?: boolean;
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

function copyBindings(
  raw: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!raw) return out;
  for (const k in raw) {
    if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
    if (k === "__proto__") {
      Object.defineProperty(out, k, {
        value: raw[k],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      out[k] = raw[k];
    }
  }
  return out;
}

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
    sourceRef: {
      entityId: params.sourceRef.entityId,
      generation: params.sourceRef.generation,
    },
    controllerSeat: params.controllerSeat,
    cardId: params.cardId,
    abilityId: params.abilityId,
    remaining: params.steps.slice(),
    bindings: copyBindings(params.initialBindings),
    waitingPrompt: null,
    waitingBind: null,
  };
}

export const MAX_CONTINUATION_STEPS = 1000;
export const DEFAULT_MAX_CONTINUATION_FRAMES = 64;
const HAS_MAP = typeof Map === "function";

function isFiniteInt(value: unknown): value is number {
  return (
    typeof value === "number" && isFinite(value) && Math.floor(value) === value
  );
}

/**
 * Constructs a pure-ES5 `Error` carrying typed continuation diagnostics so both
 * Node and Goja runtimes preserve stack traces and error metadata cleanly.
 */
export function createContinuationError(
  code: ContinuationErrorCode,
  message: string,
  diagnostics: {
    frameId: string;
    cardId: string;
    abilityId: string;
    stepIndex: number;
    promptId?: string;
    opType?: string;
    cause?: unknown;
  },
): ContinuationError {
  const err = new Error(message) as Error & Record<string, unknown>;
  err.name = "ContinuationError";
  err.code = code;
  err.frameId = diagnostics.frameId;
  err.cardId = diagnostics.cardId;
  err.abilityId = diagnostics.abilityId;
  err.stepIndex = diagnostics.stepIndex;
  if (diagnostics.promptId !== undefined) err.promptId = diagnostics.promptId;
  if (diagnostics.opType !== undefined) err.opType = diagnostics.opType;
  if (diagnostics.cause !== undefined) err.cause = diagnostics.cause;
  return err as unknown as ContinuationError;
}

function isErrorInstance(value: unknown): value is Error {
  if (value instanceof Error) return true;
  if (typeof value !== "object" || value === null) return false;
  return (
    Object.prototype.toString.call(value) === "[object Error]" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

/**
 * Narrows unknown thrown values to `ContinuationError` (safe across VM realms).
 */
export function isContinuationError(
  value: unknown,
): value is ContinuationError {
  return (
    isErrorInstance(value) &&
    value.name === "ContinuationError" &&
    typeof (value as { code?: unknown }).code === "string"
  );
}

function advanceFrameInternal<TState>(
  frame: ContinuationFrame,
  ctx: ContinuationRunnerContext<TState>,
  stepLimit: number,
  shouldYieldAfterOp?: () => boolean,
): {
  done: boolean;
  prompt: PromptSpec | null;
  stepsExecuted: number;
  yielded: boolean;
} {
  if (frame.waitingPrompt) {
    return {
      done: false,
      prompt: frame.waitingPrompt,
      stepsExecuted: 0,
      yielded: false,
    };
  }

  let stepsExecuted = 0;
  let cursor = 0;
  function flushRemaining(): void {
    if (cursor > 0) {
      frame.remaining =
        cursor >= frame.remaining.length ? [] : frame.remaining.slice(cursor);
      cursor = 0;
    }
  }
  while (cursor < frame.remaining.length) {
    if (++stepsExecuted > stepLimit) {
      flushRemaining();
      throw createContinuationError(
        "MAX_STEPS_EXCEEDED",
        `Continuation exceeded MAX_CONTINUATION_STEPS (${MAX_CONTINUATION_STEPS})`,
        {
          frameId: frame.frameId,
          cardId: frame.cardId,
          abilityId: frame.abilityId,
          stepIndex: stepsExecuted - 1,
        },
      );
    }
    const next = frame.remaining[cursor++]!;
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
      const candCount = next.candidateRefs.length;
      const candidateRefs: EntityRef[] = new Array(candCount);
      if (ctx.describeCandidate) {
        const collected: Record<string, PromptCandidateMeta> =
          Object.create(null);
        let hasMeta = false;
        for (let i = 0; i < candCount; i++) {
          const r = next.candidateRefs[i]!;
          candidateRefs[i] = { entityId: r.entityId, generation: r.generation };
          const meta = ctx.describeCandidate(ctx.state, r, next.seatIndex);
          if (meta !== undefined) {
            collected[r.entityId] = meta;
            hasMeta = true;
          }
        }
        if (hasMeta) {
          candidateMeta = collected;
        }
      } else {
        for (let i = 0; i < candCount; i++) {
          const r = next.candidateRefs[i]!;
          candidateRefs[i] = { entityId: r.entityId, generation: r.generation };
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
        candidateRefs,
        cancelable: next.cancelable === true,
      };
      if (candidateMeta !== undefined) prompt.candidateMeta = candidateMeta;
      flushRemaining();
      frame.waitingPrompt = prompt;
      frame.waitingBind = next.bind;
      if (next.abortOnCancel === true) {
        frame.waitingAbortOnCancel = true;
      } else {
        delete frame.waitingAbortOnCancel;
      }
      return {
        done: false,
        prompt,
        stepsExecuted,
        yielded: false,
      };
    }

    if (next.step === "choose_option") {
      if (!next.options.length) {
        frame.bindings[next.bind] = null;
        continue;
      }
      const options: {
        id: string;
        label: LocalizedText;
        description?: LocalizedText;
      }[] = new Array(next.options.length);
      for (let i = 0; i < next.options.length; i++) {
        const o = next.options[i]!;
        options[i] =
          o.description !== undefined
            ? { id: o.id, label: o.label, description: o.description }
            : { id: o.id, label: o.label };
      }
      const prompt: PromptSpec = {
        kind: "choose_option",
        promptId: ctx.allocatePromptId(),
        seatIndex: next.seatIndex,
        label: next.label,
        options,
        cancelable: next.cancelable === true,
      };
      flushRemaining();
      frame.waitingPrompt = prompt;
      frame.waitingBind = next.bind;
      if (next.abortOnCancel === true) {
        frame.waitingAbortOnCancel = true;
      } else {
        delete frame.waitingAbortOnCancel;
      }
      return {
        done: false,
        prompt,
        stepsExecuted,
        yielded: false,
      };
    }

    if (next.step === "if_truthy") {
      const val = frame.bindings[next.binding];
      const truthy = Array.isArray(val) ? val.length > 0 : Boolean(val);
      const branch = truthy ? next.thenSteps : (next.elseSteps ?? []);
      if (branch.length > 0) {
        const tailLen = frame.remaining.length - cursor;
        if (tailLen === 0) {
          frame.remaining = branch;
          cursor = 0;
        } else {
          const nextRemaining: EffectStep[] = new Array(
            branch.length + tailLen,
          );
          for (let i = 0; i < branch.length; i++) nextRemaining[i] = branch[i]!;
          for (let i = 0; i < tailLen; i++) {
            nextRemaining[branch.length + i] = frame.remaining[cursor + i]!;
          }
          frame.remaining = nextRemaining;
          cursor = 0;
        }
      }
      continue;
    }

    if (next.step === "action") {
      flushRemaining();
      let res: unknown;
      try {
        res = ctx.executeOp(ctx.state, next.op, next.params, frame);
      } catch (err) {
        if (isContinuationError(err)) throw err;
        throw createContinuationError(
          "OP_EXECUTION_FAILED",
          `Continuation op '${next.op}' failed: ${isErrorInstance(err) ? err.message : String(err)}`,
          {
            frameId: frame.frameId,
            cardId: frame.cardId,
            abilityId: frame.abilityId,
            stepIndex: stepsExecuted - 1,
            opType: next.op,
            cause: err,
          },
        );
      }
      if (next.bind) frame.bindings[next.bind] = res;
      if (shouldYieldAfterOp && shouldYieldAfterOp()) {
        return {
          done: false,
          prompt: null,
          stepsExecuted,
          yielded: true,
        };
      }
    }
  }

  frame.remaining = [];
  return {
    done: true,
    prompt: null,
    stepsExecuted,
    yielded: false,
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
  const res = advanceFrameInternal(frame, ctx, MAX_CONTINUATION_STEPS);
  return { done: res.done, prompt: res.prompt };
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
    if (canceled) {
      value = null;
    } else if (typeof answer === "string") {
      let matched = false;
      for (let i = 0; i < prompt.options.length; i++) {
        if (prompt.options[i]!.id === answer) {
          matched = true;
          break;
        }
      }
      if (!matched) return false;
      value = answer;
    } else {
      return false;
    }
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
      const poolMap =
        HAS_MAP && pool.length > 8 ? new Map<string, boolean>() : null;
      const poolObj: Record<string, boolean> | null =
        !poolMap && pool.length > 8 ? Object.create(null) : null;
      if (poolMap) {
        for (let k = 0; k < pool.length; k++) {
          const ref = pool[k]!;
          poolMap.set(`${ref.entityId}\0${ref.generation}`, true);
        }
      } else if (poolObj) {
        for (let k = 0; k < pool.length; k++) {
          const ref = pool[k]!;
          poolObj[`${ref.entityId}\0${ref.generation}`] = true;
        }
      }
      const seenMap =
        HAS_MAP && answer.length > 8 ? new Map<string, boolean>() : null;
      const seenObj =
        !seenMap && answer.length > 8 ? Object.create(null) : null;
      for (let i = 0; i < answer.length; i++) {
        const item = answer[i];
        if (!isEntityRef(item)) return false;
        const key = `${item.entityId}\0${item.generation}`;
        if (poolMap) {
          if (!poolMap.has(key)) return false;
        } else if (poolObj) {
          if (!poolObj[key]) return false;
        } else {
          let inPool = false;
          for (let k = 0; k < pool.length; k++) {
            if (sameEntityRef(pool[k]!, item)) {
              inPool = true;
              break;
            }
          }
          if (!inPool) return false;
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
  const declinedByEmpty =
    !canceled &&
    Array.isArray(answer) &&
    answer.length === 0 &&
    prompt.cancelable === true &&
    ((prompt.kind === "select_entities" && prompt.min > 0) ||
      (prompt.kind === "pay_cost" && prompt.amount > 0));
  const shouldAbort =
    (canceled || declinedByEmpty) && frame.waitingAbortOnCancel === true;
  if (frame.waitingBind !== null) frame.bindings[frame.waitingBind] = value;
  frame.waitingPrompt = null;
  frame.waitingBind = null;
  delete frame.waitingAbortOnCancel;
  if (shouldAbort) frame.remaining = [];
  return true;
}

function isContinuationStack(
  target: ContinuationFrame | ContinuationStack,
): target is ContinuationStack {
  return Array.isArray((target as ContinuationStack).frames);
}

function resolveActiveFrame(
  target: ContinuationFrame | ContinuationStack,
): ContinuationFrame | undefined {
  if (isContinuationStack(target)) {
    const len = target.frames.length;
    return len > 0 ? target.frames[len - 1] : undefined;
  }
  return target;
}

/**
 * Cancels an active cancelable continuation prompt (`null` answer).
 * Clears remaining frame steps when `abortOnCancel` was enabled on that step.
 */
export function cancelContinuation(
  target: ContinuationFrame | ContinuationStack,
  promptId: string,
): { ok: boolean; canceled: boolean; aborted: boolean } {
  const frame = resolveActiveFrame(target);
  if (
    !frame ||
    !frame.waitingPrompt ||
    frame.waitingPrompt.promptId !== promptId ||
    frame.waitingPrompt.cancelable !== true
  ) {
    return { ok: false, canceled: false, aborted: false };
  }
  const abortedOnCancel = frame.waitingAbortOnCancel === true;
  const resumed = resumeContinuation(frame, promptId, null);
  if (!resumed) return { ok: false, canceled: false, aborted: false };
  if (abortedOnCancel && isContinuationStack(target)) {
    target.frames.pop();
  }
  return { ok: true, canceled: true, aborted: abortedOnCancel };
}

/**
 * Resolves a stalled `waitingPrompt` when a host decision clock expires:
 * applies valid `fallbackAnswer` first, cancels if cancelable, or cleanly
 * aborts the stalled frame (and pops it from a `ContinuationStack`).
 */
export function timeoutContinuation(
  target: ContinuationFrame | ContinuationStack,
  promptId: string,
  fallbackAnswer?: unknown,
): { resolved: boolean; mode: "none" | "fallback" | "canceled" | "aborted" } {
  const frame = resolveActiveFrame(target);
  if (
    !frame ||
    !frame.waitingPrompt ||
    frame.waitingPrompt.promptId !== promptId
  ) {
    return { resolved: false, mode: "none" };
  }
  if (
    fallbackAnswer !== undefined &&
    resumeContinuation(frame, promptId, fallbackAnswer)
  ) {
    return { resolved: true, mode: "fallback" };
  }
  if (
    frame.waitingPrompt.cancelable === true &&
    resumeContinuation(frame, promptId, null)
  ) {
    if (frame.remaining.length === 0 && isContinuationStack(target)) {
      target.frames.pop();
    }
    return { resolved: true, mode: "canceled" };
  }
  frame.waitingPrompt = null;
  frame.waitingBind = null;
  delete frame.waitingAbortOnCancel;
  frame.remaining = [];
  if (isContinuationStack(target)) {
    target.frames.pop();
  }
  return { resolved: true, mode: "aborted" };
}

/**
 * Creates a JSON-serializable multi-frame continuation stack.
 */
export function createContinuationStack(
  initialFrames?: readonly ContinuationFrame[],
): ContinuationStack {
  if (initialFrames !== undefined && !Array.isArray(initialFrames)) {
    throw createContinuationError(
      "INVALID_CONTINUATION_STATE",
      "initialFrames must be an array",
      {
        frameId: "",
        cardId: "",
        abilityId: "",
        stepIndex: 0,
      },
    );
  }
  const frames: ContinuationFrame[] = [];
  if (initialFrames) {
    const seenFrameIds: Record<string, boolean> = Object.create(null);
    for (let i = 0; i < initialFrames.length; i++) {
      const f = initialFrames[i];
      if (
        !f ||
        typeof f !== "object" ||
        typeof f.frameId !== "string" ||
        f.frameId.length === 0
      ) {
        throw createContinuationError(
          "INVALID_CONTINUATION_STATE",
          `Invalid continuation frame at index ${i}`,
          {
            frameId: "",
            cardId: "",
            abilityId: "",
            stepIndex: i,
          },
        );
      }
      if (seenFrameIds[f.frameId]) {
        throw createContinuationError(
          "INVALID_CONTINUATION_STATE",
          `Duplicate continuation frameId '${f.frameId}'`,
          {
            frameId: f.frameId,
            cardId: f.cardId ?? "",
            abilityId: f.abilityId ?? "",
            stepIndex: i,
          },
        );
      }
      seenFrameIds[f.frameId] = true;
      frames.push(f);
    }
  }
  return { frames };
}

/**
 * Returns the top continuation frame on `stack` without removing it, or `null` if empty.
 */
export function peekContinuationFrame(
  stack: ContinuationStack,
): ContinuationFrame | null {
  if (!Array.isArray(stack?.frames) || stack.frames.length === 0) {
    return null;
  }
  return stack.frames[stack.frames.length - 1]!;
}

/**
 * Pushes a continuation frame (or frame config) onto the top of a `ContinuationStack`,
 * enforcing a configurable maximum stack depth (`DEFAULT_MAX_CONTINUATION_FRAMES = 64`).
 */
export function pushContinuationFrame(
  stack: ContinuationStack,
  frameOrParams:
    | ContinuationFrame
    | {
        frameId: string;
        sourceRef: EntityRef;
        controllerSeat: number;
        cardId: string;
        abilityId: string;
        steps: EffectStep[];
        initialBindings?: Record<string, unknown>;
      },
  maxDepth = DEFAULT_MAX_CONTINUATION_FRAMES,
): ContinuationFrame {
  const frame =
    "remaining" in frameOrParams
      ? frameOrParams
      : createContinuationFrame(frameOrParams);
  if (!isFiniteInt(maxDepth) || maxDepth < 1) {
    throw createContinuationError(
      "INVALID_CONTINUATION_STATE",
      `maxDepth must be a positive integer, got ${String(maxDepth)}`,
      {
        frameId: frame.frameId,
        cardId: frame.cardId,
        abilityId: frame.abilityId,
        stepIndex: 0,
      },
    );
  }
  if (stack.frames.length >= maxDepth) {
    throw createContinuationError(
      "STACK_DEPTH_EXCEEDED",
      `Continuation stack depth (${stack.frames.length}) reached limit (${maxDepth})`,
      {
        frameId: frame.frameId,
        cardId: frame.cardId,
        abilityId: frame.abilityId,
        stepIndex: 0,
      },
    );
  }
  stack.frames.push(frame);
  return frame;
}

/**
 * Advances the top frame of a `ContinuationStack` in LIFO order, yielding
 * transparently if an effect op pushes a nested child frame and enforcing one
 * combined step cap (`maxTotalSteps`) across frames.
 */
export function advanceContinuationStack<TState>(
  stack: ContinuationStack,
  ctx: ContinuationRunnerContext<TState>,
  maxTotalSteps = MAX_CONTINUATION_STEPS,
): { done: boolean; prompt: PromptSpec | null; activeFrameId: string | null } {
  if (!isFiniteInt(maxTotalSteps) || maxTotalSteps < 1) {
    throw createContinuationError(
      "INVALID_CONTINUATION_STATE",
      `maxTotalSteps must be a positive integer, got ${String(maxTotalSteps)}`,
      {
        frameId: stack.frames[stack.frames.length - 1]?.frameId ?? "",
        cardId: stack.frames[stack.frames.length - 1]?.cardId ?? "",
        abilityId: stack.frames[stack.frames.length - 1]?.abilityId ?? "",
        stepIndex: 0,
      },
    );
  }
  let totalSteps = 0;
  while (stack.frames.length > 0) {
    const top = stack.frames[stack.frames.length - 1]!;
    if (top.waitingPrompt) {
      return {
        done: false,
        prompt: top.waitingPrompt,
        activeFrameId: top.frameId,
      };
    }
    const res = advanceFrameInternal(
      top,
      ctx,
      maxTotalSteps - totalSteps,
      () => stack.frames[stack.frames.length - 1] !== top,
    );
    totalSteps += res.stepsExecuted;
    if (res.prompt) {
      return {
        done: false,
        prompt: res.prompt,
        activeFrameId: top.frameId,
      };
    }
    if (res.yielded) continue;
    if (stack.frames[stack.frames.length - 1] === top) {
      stack.frames.pop();
    }
  }
  return { done: true, prompt: null, activeFrameId: null };
}

/**
 * Delivers a player prompt answer to the top waiting frame of a `ContinuationStack`.
 */
export function resumeContinuationStack(
  stack: ContinuationStack,
  promptId: string,
  answer: unknown,
): boolean {
  if (stack.frames.length === 0) return false;
  const top = stack.frames[stack.frames.length - 1]!;
  return resumeContinuation(top, promptId, answer);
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
    orderedOrOptions: boolean | ChooseEntitiesOptions = false,
  ): EffectStep {
    if (typeof orderedOrOptions === "boolean") {
      return {
        step: "choose_entities",
        bind,
        seatIndex,
        label,
        min,
        max,
        ordered: orderedOrOptions,
        candidateRefs,
      };
    }
    const step: EffectStep = {
      step: "choose_entities",
      bind,
      seatIndex,
      label,
      min,
      max,
      ordered: orderedOrOptions.ordered === true,
      candidateRefs,
    };
    if (orderedOrOptions.strictMin !== undefined) {
      step.strictMin = orderedOrOptions.strictMin;
    }
    if (orderedOrOptions.cancelable !== undefined) {
      step.cancelable = orderedOrOptions.cancelable;
    }
    if (orderedOrOptions.abortOnCancel !== undefined) {
      step.abortOnCancel = orderedOrOptions.abortOnCancel;
    }
    return step;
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
    stepOptions?: ChooseOptionOptions,
  ): EffectStep {
    const step: EffectStep = {
      step: "choose_option",
      bind,
      seatIndex,
      label,
      options,
    };
    if (stepOptions?.cancelable !== undefined) {
      step.cancelable = stepOptions.cancelable;
    }
    if (stepOptions?.abortOnCancel !== undefined) {
      step.abortOnCancel = stepOptions.abortOnCancel;
    }
    return step;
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
  seq(
    ...items: (EffectStep | readonly EffectStep[] | false | null | undefined)[]
  ): EffectStep[] {
    const out: EffectStep[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      if (Array.isArray(item)) {
        for (let j = 0; j < item.length; j++) out.push(item[j]!);
      } else {
        out.push(item as EffectStep);
      }
    }
    return out;
  },
};
