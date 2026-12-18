import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import type {
  JobRecord,
  StudioErrorCode,
  StudioJobSseEvent,
  TerminalJobStatus,
} from "./studio-types.js";

const FORBIDDEN_SHELL_PATTERNS = [/[;&|`$<>]/, /\r|\n|\0/];

export const STUDIO_SECRET_ENV_KEYS = [
  "NAKAMA_SERVER_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "ANTHROPIC_API_KEY",
  "STUDIO_LLM_API_KEY",
] as const;

export function buildIsolatedHookEnv(
  extraEnv?: NodeJS.ProcessEnv,
  extraSecretKeys: ReadonlyArray<string> = [],
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...process.env };
  for (const key of STUDIO_SECRET_ENV_KEYS) {
    delete clean[key];
  }
  for (const key of extraSecretKeys) {
    const trimmed = key.trim();
    if (trimmed) delete clean[trimmed];
  }
  if (extraEnv) {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (v === undefined) delete clean[k];
      else clean[k] = v;
    }
  }
  return clean;
}

export function formatSseFrame(ev: StudioJobSseEvent): string {
  const prefix = ev.id !== undefined ? `id: ${ev.id}\n` : "";
  return `${prefix}event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`;
}

const PROTO_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Returns true if any nested plain object owns a prototype-polluting key. */
export function hasProtoKey(
  value: unknown,
  seen: Set<object> = new Set(),
): boolean {
  if (!value || typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasProtoKey(item, seen));
  }
  for (const key of Object.keys(value)) {
    if (PROTO_POLLUTION_KEYS.has(key)) return true;
    if (hasProtoKey((value as Record<string, unknown>)[key], seen)) return true;
  }
  return false;
}

/** Recursively copies plain objects and arrays while stripping prototype-polluting keys. */
export function stripProtoKeys<T>(
  value: T,
  seen: Map<object, unknown> = new Map(),
): T {
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value) as T;
  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    seen.set(value, arr);
    for (const item of value) {
      arr.push(stripProtoKeys(item, seen));
    }
    return arr as unknown as T;
  }
  const clean: Record<string, unknown> = {};
  seen.set(value, clean);
  for (const key of Object.keys(value)) {
    if (PROTO_POLLUTION_KEYS.has(key)) continue;
    clean[key] = stripProtoKeys((value as Record<string, unknown>)[key], seen);
  }
  return clean as T;
}

export class StudioError extends Error {
  readonly statusCode: number;
  readonly code: StudioErrorCode;
  readonly details?: Array<{ field?: string; message: string; code?: string }>;
  readonly headers?: Record<string, string>;

  constructor(
    statusCode: number,
    code: StudioErrorCode,
    message: string,
    details?: Array<{ field?: string; message: string; code?: string }>,
    headers?: Record<string, string>,
    cause?: unknown,
  ) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "StudioError";
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
    if (headers !== undefined) {
      this.headers = headers;
    }
  }
}

function traversal(
  message = "Path escapes the permitted workspace directory",
): never {
  throw new StudioError(400, "PATH_TRAVERSAL", message);
}

function inside(base: string, target: string) {
  const rel = path.relative(base, target);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    traversal();
  return rel;
}

function resolveRealTargetPath(
  base: string,
  segments: string[],
  write: boolean,
  returnReal = false,
) {
  const root = path.resolve(base);
  const target = path.resolve(root, ...segments);
  const relative = inside(root, target);
  let ancestor = root;
  while (!fs.lstatSync(ancestor, { throwIfNoEntry: false })) {
    if (path.dirname(ancestor) === ancestor) traversal();
    ancestor = path.dirname(ancestor);
  }
  const realBase = path.resolve(
    fs.realpathSync(ancestor),
    path.relative(ancestor, root),
  );
  let current = realBase;
  let pending = relative.split(path.sep);
  let hops = 0;
  while (pending.length) {
    const next = path.resolve(current, pending.shift()!);
    inside(realBase, next);
    if (!fs.lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
      current = next;
      continue;
    }
    if (write) traversal("Symlink write targets are not permitted");
    if (++hops > 40) traversal("Too many symbolic links");
    const link = fs.readlinkSync(next);
    // Preserve '..' until preceding links have been followed.
    if (path.isAbsolute(link)) {
      const prefix = [realBase, root].find(
        (dir) => link === dir || link.startsWith(dir + path.sep),
      );
      if (!prefix) traversal();
      current = realBase;
      pending = link.slice(prefix.length).split(path.sep).concat(pending);
    } else pending = link.split(path.sep).concat(pending);
  }
  return returnReal ? current : target;
}

export function resolveInsideDir(base: string, ...segments: string[]) {
  return resolveRealTargetPath(base, segments, false);
}

export function resolveInsideDirReal(base: string, ...segments: string[]) {
  return resolveRealTargetPath(base, segments, false, true);
}

export function resolveInsideDirForWrite(base: string, ...segments: string[]) {
  return resolveRealTargetPath(base, segments, true);
}

export function atomicWriteFileSync(
  target: string,
  content: string | Buffer,
  options?: { mode?: number; fsync?: boolean },
) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink())
    traversal("Symlink write targets are not permitted");
  const tmp =
    target +
    "." +
    process.pid +
    "." +
    crypto.randomBytes(6).toString("hex") +
    ".tmp";
  const fd = fs.openSync(tmp, "wx", options?.mode ?? 0o644);
  try {
    try {
      fs.writeFileSync(fd, content);
      if (options?.fsync !== false) {
        fs.fsyncSync(fd);
      }
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

export function isDirWritable(dir: string): boolean {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function isPathWritableOrCreatable(targetPath: string): boolean {
  try {
    const resolved = path.resolve(targetPath);
    const exists = fs.existsSync(resolved);
    if (exists) {
      fs.accessSync(resolved, fs.constants.W_OK);
    }
    // atomicWriteFileSync + quarantine backups also write and rename in the parent directory
    let parentProbe = exists ? path.dirname(resolved) : resolved;
    while (!fs.existsSync(parentProbe)) {
      const parent = path.dirname(parentProbe);
      if (parent === parentProbe) return false;
      parentProbe = parent;
    }
    fs.accessSync(parentProbe, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function rethrowMappedReadOnlyError(packId: string, err: unknown): never {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
    throw new StudioError(
      403,
      "READ_ONLY_PACK",
      `Pack '${packId}' is mounted read-only and cannot be modified`,
    );
  }
  throw err;
}

export function withReadOnlyPackGuard<T>(packId: string, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    rethrowMappedReadOnlyError(packId, err);
  }
}

export async function withReadOnlyPackGuardAsync<T>(
  packId: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    rethrowMappedReadOnlyError(packId, err);
  }
}

export class KeyedAsyncMutex {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly depths = new Map<string, number>();

  async withLock<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key);
    this.depths.set(key, (this.depths.get(key) ?? 0) + 1);
    let release!: () => void;
    const tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(key, tail);
    try {
      if (previous) await previous;
      return await fn();
    } finally {
      const nextDepth = (this.depths.get(key) ?? 1) - 1;
      if (nextDepth <= 0) this.depths.delete(key);
      else this.depths.set(key, nextDepth);
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }

  getStats(): { activeLocks: number; waitingCount: number } {
    let waitingCount = 0;
    for (const depth of this.depths.values()) {
      if (depth > 1) waitingCount += depth - 1;
    }
    return { activeLocks: this.depths.size, waitingCount };
  }
}

export const packMutex = new KeyedAsyncMutex();
export function packLockKey(packDir: string): string {
  try {
    return fs.realpathSync(packDir);
  } catch {
    return path.resolve(packDir);
  }
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

export function isStringArray(val: unknown): val is string[] {
  return Array.isArray(val) && val.every((item) => typeof item === "string");
}

/**
 * Redacts credentials, auth headers, and control characters from error text
 * before returning diagnostics to HTTP clients.
 */
export function sanitizeErrorText(
  text: string,
  secrets: ReadonlyArray<string | undefined> = [],
): string {
  let clean = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  for (const secret of secrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 3) {
      clean = clean.split(trimmed).join("[REDACTED]");
    }
  }
  clean = clean
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, "$1 [REDACTED]")
    .replace(
      /([?&](?:http_key|key|api_key|apiKey|token|access_token)=)[^&\s]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /("?)(api[_-]?key|apiKey|x-api-key|x-goog-api-key|authorization|token|refresh_token|serverKey|secret|password)\1\s*[:=]\s*("?)[^"\s,;}\]]+\3/gi,
      "$1$2$1=[REDACTED]",
    );
  return clean;
}

export function validateHttpUrl(raw: string, field: string) {
  if (typeof raw !== "string" || /[\r\n\0]/.test(raw)) {
    throw new StudioError(
      422,
      "INVALID_URL",
      field + " requires an HTTP or HTTPS URL",
    );
  }
  try {
    const url = new URL(raw);
    if (["http:", "https:"].includes(url.protocol) && url.hostname)
      return raw.trim().replace(/\/+$/, "");
  } catch {}
  throw new StudioError(
    422,
    "INVALID_URL",
    field + " requires an HTTP or HTTPS URL",
  );
}

export async function readBoundedResponseText(res: Response, maxBytes: number) {
  const contentLenHeader = res.headers?.get?.("content-length");
  if (contentLenHeader && /^\d+$/.test(contentLenHeader.trim())) {
    const declared = Number.parseInt(contentLenHeader.trim(), 10);
    if (declared > maxBytes) {
      void res.body?.cancel?.().catch(() => {});
      throw new StudioError(
        502,
        "UPSTREAM_TOO_LARGE",
        "Upstream response exceeds size limit",
      );
    }
  }
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString("utf8");
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new StudioError(
          502,
          "UPSTREAM_TOO_LARGE",
          "Upstream response exceeds size limit",
        );
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof StudioError) throw err;
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new StudioError(
        504,
        "UPSTREAM_TIMEOUT",
        "Upstream response timed out",
        undefined,
        undefined,
        err,
      );
    }
    if (err instanceof Error && err.name === "AbortError") {
      throw new StudioError(
        408,
        "REQUEST_ABORTED",
        "Upstream request was aborted",
        undefined,
        undefined,
        err,
      );
    }
    throw new StudioError(
      502,
      "UPSTREAM_READ_FAILED",
      "Unable to read upstream response",
      undefined,
      undefined,
      err,
    );
  } finally {
    reader.releaseLock();
  }
}

export function parseUpstreamJson(
  text: string,
  code: StudioErrorCode,
): unknown {
  let parseErr: unknown;
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value))
      return value;
  } catch (err) {
    parseErr = err;
  }
  throw new StudioError(
    502,
    code,
    "Expected a JSON object from upstream",
    undefined,
    undefined,
    parseErr,
  );
}

/**
 * Validates and returns a safe single-segment filename without directory separators.
 */
export function sanitizeFilename(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") {
    throw new StudioError(400, "INVALID_FILENAME", "Filename is required");
  }
  if (
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes("..")
  ) {
    throw new StudioError(
      400,
      "INVALID_FILENAME",
      "Filename must not contain path separators or traversal sequences",
    );
  }
  return trimmed;
}

/**
 * Parses a command string into argv tokens without invoking a shell.
 * Rejects shell control metacharacters and NUL bytes so plugin commands stay injection-safe.
 */
export function parseCommandString(command: string): {
  executable: string;
  args: string[];
} {
  const trimmed = command.trim();
  if (!trimmed) {
    throw new StudioError(
      400,
      "INVALID_COMMAND",
      "Command string cannot be empty",
    );
  }
  for (const pattern of FORBIDDEN_SHELL_PATTERNS) {
    if (pattern.test(trimmed)) {
      throw new StudioError(
        400,
        "UNSAFE_COMMAND",
        "Command contains disallowed shell metacharacters",
      );
    }
  }

  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (quote !== null) {
    throw new StudioError(
      400,
      "INVALID_COMMAND",
      "Command contains an unterminated quote",
    );
  }
  if (current.length > 0) {
    tokens.push(current);
  }

  const executable = tokens[0];
  if (!executable) {
    throw new StudioError(
      400,
      "INVALID_COMMAND",
      "Command string cannot be empty",
    );
  }
  return { executable, args: tokens.slice(1) };
}

/**
 * Appends extra arguments cleanly; inserts "--" when forwarding flags through
 * `npm run <script>` or `npm test` / `npm t`.
 */
export function appendCommandArgs(
  parsed: { executable: string; args: string[] },
  extraArgs: string[],
): { executable: string; args: string[] } {
  if (extraArgs.length === 0) return parsed;
  const isNpm =
    parsed.executable === "npm" || parsed.executable.endsWith("/npm");
  const sub = parsed.args[0];
  const needsDoubleDash =
    isNpm &&
    (sub === "run" || sub === "test" || sub === "t") &&
    !parsed.args.includes("--");
  return {
    executable: parsed.executable,
    args: needsDoubleDash
      ? [...parsed.args, "--", ...extraArgs]
      : [...parsed.args, ...extraArgs],
  };
}

const detached = process.platform !== "win32";
function signalChild(child: ChildProcess, signal: NodeJS.Signals) {
  try {
    if (detached && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    /* already exited */
  }
}

function trimIncompleteTrailingUtf8(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  let i = buf.length - 1;
  let cont = 0;
  while (i >= 0 && cont < 3 && (buf[i]! & 0xc0) === 0x80) {
    i--;
    cont++;
  }
  if (i < 0) return buf;
  const lead = buf[i]!;
  if (lead < 0x80) return buf;
  const expectedLen =
    lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  const actualLen = buf.length - i;
  return actualLen < expectedLen ? buf.subarray(0, i) : buf;
}

function capture(limit: number) {
  const chunks: Buffer[] = [];
  let remaining = limit;
  return {
    append(chunk: Buffer) {
      if (remaining < 0) return;
      if (chunk.length > remaining) {
        const sliced = trimIncompleteTrailingUtf8(chunk.subarray(0, remaining));
        chunks.push(sliced);
        chunks.push(Buffer.from("\n[output truncated]"));
        remaining = -1;
        return;
      }
      chunks.push(chunk);
      remaining -= chunk.length;
    },
    toString() {
      return Buffer.concat(chunks).toString("utf8");
    },
  };
}

export type SubprocessResult = {
  timedOut: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
};

export function runSubprocess(
  executable: string,
  args: string[],
  options: {
    cwd: string;
    env?: NodeJS.ProcessEnv;
    stripStudioSecrets?: boolean;
    extraSecretEnvKeys?: ReadonlyArray<string>;
    timeoutMs?: number;
    maxOutputBytes?: number;
    signal?: AbortSignal;
  },
): Promise<SubprocessResult> {
  const started = Date.now();
  if (options.signal?.aborted) {
    return Promise.resolve({
      exitCode: 130,
      timedOut: false,
      stdout: "",
      stderr: "[process aborted]",
      durationMs: 0,
    });
  }
  return new Promise((resolve) => {
    const childEnv = options.stripStudioSecrets
      ? buildIsolatedHookEnv(options.env, options.extraSecretEnvKeys)
      : options.env
        ? { ...process.env, ...options.env }
        : process.env;
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: childEnv,
      shell: false,
      detached,
      stdio: ["ignore", "pipe", "pipe"],
    });

    const limit = options.maxOutputBytes ?? 2 * 1024 * 1024;
    const stdout = capture(limit),
      stderr = capture(limit);
    let killTimer: NodeJS.Timeout | null = null;
    let timedOut = false,
      aborted = false,
      settled = false;
    const onAbort = () => {
      if (settled || aborted) return;
      aborted = true;
      signalChild(child, "SIGTERM");
      if (!killTimer) {
        killTimer = setTimeout(() => {
          signalChild(child, "SIGKILL");
          finish(130);
        }, 2000);
        killTimer.unref();
      }
    };
    const finish = (exitCode: number, tail = "") => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      options.signal?.removeEventListener("abort", onAbort);
      const suffix = timedOut
        ? "\n[process timed out]"
        : aborted
          ? "\n[process aborted]"
          : tail;
      resolve({
        exitCode: timedOut ? 124 : aborted ? 130 : exitCode,
        timedOut,
        stdout: stdout.toString(),
        stderr: stderr.toString() + suffix,
        durationMs: Date.now() - started,
      });
    };
    const timer =
      options.timeoutMs &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            signalChild(child, "SIGTERM");
            killTimer = setTimeout(() => {
              signalChild(child, "SIGKILL");
              finish(124);
            }, 2000);
            killTimer.unref();
          }, options.timeoutMs)
        : null;
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", stdout.append);
    child.stderr.on("data", stderr.append);
    child.on("error", (err) => finish(127, err.message));
    child.on("close", (code) => finish(code ?? 1));
  });
}

export type JobEvent =
  | { type: "chunk"; chunk: string; offset: number }
  | { type: "done"; status: TerminalJobStatus; exitCode: number };

type JobListener = (event: JobEvent) => void;

const MAX_JOB_HISTORY = 40;
const MIN_RETAINED_FINISHED_JOBS = 10;
const DEFAULT_FINISHED_JOB_RETENTION_MS = 60 * 60 * 1000;
const MAX_CONCURRENT_JOBS = 4;
const HEAD_KEEP_CHARS = 32_768;
const TAIL_KEEP_CHARS = 218_000;
const TRUNC_MARKER = "\n[output truncated]\n";

export class JobManager {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly order: string[] = [];
  private readonly listeners = new Map<string, Set<JobListener>>();

  private readonly children = new Map<string, ChildProcess>();
  private readonly stops = new Map<string, (reason: string) => void>();
  private truncatedJobsCount = 0;
  private reapedOrphanJobsCount = 0;
  private closed = false;
  cancelJob(id: string) {
    const record = this.getJob(id);
    this.stops.get(id)?.("cancelled");
    return record;
  }
  shutdown() {
    this.closed = true;
    for (const stop of this.stops.values()) stop("shutdown");
  }
  reapStaleJobs(
    nowMs = Date.now(),
    retentionMs = DEFAULT_FINISHED_JOB_RETENTION_MS,
  ): number {
    let reaped = 0;
    for (const [id, child] of Array.from(this.children.entries())) {
      const pid = child.pid;
      if (pid === undefined || child.exitCode !== null) continue;
      try {
        process.kill(pid, 0);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ESRCH") {
          this.stops.get(id)?.("orphan_reaped");
          reaped++;
        }
      }
    }
    this.trimHistory(nowMs, retentionMs);
    this.reapedOrphanJobsCount += reaped;
    return reaped;
  }
  private trimHistory(
    nowMs = Date.now(),
    retentionMs = DEFAULT_FINISHED_JOB_RETENTION_MS,
  ) {
    let finishedCount = 0;
    for (const id of this.order) {
      if (this.jobs.get(id)?.status !== "running") finishedCount++;
    }
    while (finishedCount > MIN_RETAINED_FINISHED_JOBS) {
      const expiredIdx = this.order.findIndex((id) => {
        const rec = this.jobs.get(id);
        if (!rec || rec.status === "running" || !rec.finishedAt) return false;
        const finishedMs = Date.parse(rec.finishedAt);
        return Number.isFinite(finishedMs) && nowMs - finishedMs > retentionMs;
      });
      if (expiredIdx < 0) break;
      const id = this.order.splice(expiredIdx, 1)[0]!;
      this.jobs.delete(id);
      this.listeners.delete(id);
      finishedCount--;
    }
    while (this.order.length > MAX_JOB_HISTORY) {
      const index = this.order.findIndex(
        (id) => this.jobs.get(id)?.status !== "running",
      );
      if (index < 0) break;
      const id = this.order.splice(index, 1)[0]!;
      this.jobs.delete(id);
      this.listeners.delete(id);
    }
  }
  listJobs(): JobRecord[] {
    return this.order
      .slice()
      .reverse()
      .map((id) => this.jobs.get(id))
      .filter((job): job is JobRecord => job !== undefined);
  }

  getJob(jobId: string): JobRecord | null {
    return this.jobs.get(jobId) ?? null;
  }

  getRuntimeStats(nowMs = Date.now()): {
    activeJobs: number;
    historyJobs: number;
    oldestRunningJobAgeMs?: number;
    truncatedJobs: number;
    reapedOrphanJobs: number;
  } {
    this.reapStaleJobs(nowMs);
    let oldestRunningJobAgeMs: number | undefined;
    for (const id of this.children.keys()) {
      const rec = this.jobs.get(id);
      if (!rec || rec.status !== "running") continue;
      const startedMs = Date.parse(rec.startedAt);
      if (!Number.isFinite(startedMs)) continue;
      const ageMs = Math.max(0, nowMs - startedMs);
      if (
        oldestRunningJobAgeMs === undefined ||
        ageMs > oldestRunningJobAgeMs
      ) {
        oldestRunningJobAgeMs = ageMs;
      }
    }
    return {
      activeJobs: this.children.size,
      historyJobs: this.jobs.size,
      ...(oldestRunningJobAgeMs !== undefined ? { oldestRunningJobAgeMs } : {}),
      truncatedJobs: this.truncatedJobsCount,
      reapedOrphanJobs: this.reapedOrphanJobsCount,
    };
  }

  subscribe(jobId: string, listener: JobListener): () => void {
    let set = this.listeners.get(jobId);
    if (!set) {
      set = new Set();
      this.listeners.set(jobId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.listeners.delete(jobId);
      }
    };
  }

  startJob(params: {
    timeoutMs?: number;
    task: string;
    label: string;
    executable: string;
    args: string[];
    cwd: string;
    env?: NodeJS.ProcessEnv;
  }): JobRecord {
    if (this.closed)
      throw new StudioError(503, "SHUTDOWN", "Job manager closed");
    this.reapStaleJobs();
    if (this.children.size >= MAX_CONCURRENT_JOBS) {
      throw new StudioError(
        429,
        "JOB_CONCURRENCY_LIMIT",
        `Concurrent job limit (${MAX_CONCURRENT_JOBS}) exceeded`,
      );
    }

    const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const command = [params.executable, ...params.args].join(" ");
    const initialOutput = `$ ${command}\n`;
    let head = initialOutput.slice(0, HEAD_KEEP_CHARS);
    let tail = "";
    let tailOverflow = false;
    let totalOffset = head.length;
    const record: JobRecord = {
      jobId,
      task: params.task,
      label: params.label,
      command,
      cwd: params.cwd,
      status: "running",
      exitCode: null,
      startedAt: new Date().toISOString(),
      output: head,
      outputOffset: totalOffset,
      tailStartOffset: 0,
    };

    const emit = (event: JobEvent): void => {
      const subs = this.listeners.get(jobId);
      if (!subs) return;
      for (const listener of subs) {
        listener(event);
      }
    };

    let settled = false;
    let outputTruncated = false;
    const append = (chunk: string, force = false) => {
      if ((settled && !force) || !chunk) return;
      let rest = chunk;
      if (head.length < HEAD_KEEP_CHARS) {
        const headRoom = HEAD_KEEP_CHARS - head.length;
        const headPart = rest.slice(0, headRoom);
        head += headPart;
        rest = rest.slice(headPart.length);
      }
      let emittedTrunc = false;
      if (rest.length > 0) {
        tail += rest;
        if (tail.length > TAIL_KEEP_CHARS) {
          tail = tail.slice(tail.length - TAIL_KEEP_CHARS);
          if (!tailOverflow) {
            tailOverflow = true;
            emittedTrunc = true;
            if (!outputTruncated) {
              outputTruncated = true;
              this.truncatedJobsCount++;
            }
          }
        }
      }
      totalOffset += chunk.length;
      record.outputOffset = totalOffset;
      record.tailStartOffset = tailOverflow ? totalOffset - tail.length : 0;
      record.output = tailOverflow
        ? `${head}${TRUNC_MARKER}${tail}`
        : `${head}${tail}`;
      if (emittedTrunc) {
        emit({ type: "chunk", chunk: TRUNC_MARKER, offset: totalOffset });
      }
      emit({ type: "chunk", chunk, offset: totalOffset });
    };
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let timer: NodeJS.Timeout | undefined;
    const settle = (
      status: TerminalJobStatus,
      exitCode: number,
      tailMsg?: string,
    ): void => {
      if (settled) return;
      const stdoutRemainder = stdoutDecoder.end();
      const stderrRemainder = stderrDecoder.end();
      if (stdoutRemainder) append(stdoutRemainder, true);
      if (stderrRemainder) append(stderrRemainder, true);
      if (tailMsg) {
        append(tailMsg, true);
      }
      settled = true;
      clearTimeout(timer);
      this.children.delete(jobId);
      this.stops.delete(jobId);
      record.exitCode = exitCode;
      record.status = status;
      record.finishedAt = new Date().toISOString();
      emit({ type: "done", status, exitCode });
      this.listeners.delete(jobId);
      this.trimHistory();
    };

    const child = spawn(params.executable, params.args, {
      cwd: params.cwd,
      env: params.env ? { ...process.env, ...params.env } : process.env,
      shell: false,
      detached,
      stdio: ["ignore", "pipe", "pipe"],
    });

    this.jobs.set(jobId, record);
    this.order.push(jobId);
    this.trimHistory();
    this.children.set(jobId, child);
    const stop = (reason: string) => {
      const active = this.children.get(jobId);
      if (!active) return;
      signalChild(active, "SIGTERM");
      const killEscalation = setTimeout(() => {
        if (active.exitCode === null) {
          signalChild(active, "SIGKILL");
        }
      }, 2000);
      killEscalation.unref();
      active.once("close", () => clearTimeout(killEscalation));
      settle("failed", reason === "timeout" ? 124 : 1, "\n[" + reason + "]\n");
    };
    this.stops.set(jobId, stop);
    const timeout = params.timeoutMs ?? 600000;
    if (Number.isFinite(timeout) && timeout > 0) {
      timer = setTimeout(() => stop("timeout"), timeout);
      timer.unref();
    }
    child.stdout.on("data", (buf: Buffer) => append(stdoutDecoder.write(buf)));
    child.stderr.on("data", (buf: Buffer) => append(stderrDecoder.write(buf)));

    child.on("error", (err) => {
      settle("failed", 127, `\n[spawn error] ${err.message}\n`);
    });

    child.on("close", (code) => {
      const exitCode = code ?? 1;
      settle(
        exitCode === 0 ? "succeeded" : "failed",
        exitCode,
        `\n[exit ${exitCode}]\n`,
      );
    });

    return record;
  }
}
