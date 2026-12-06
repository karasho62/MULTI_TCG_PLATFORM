import { spawn } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import type { JobRecord } from "./studio-types.js";

const FORBIDDEN_SHELL_PATTERNS = [/[;&|`$<>]/, /\r|\n/];

export class StudioError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Array<{ field?: string; message: string; code?: string }>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Array<{ field?: string; message: string; code?: string }>,
  ) {
    super(message);
    this.name = "StudioError";
    this.statusCode = statusCode;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

/**
 * Ensures `targetPath` resolves strictly inside `baseDir` (or equals `baseDir`).
 * Throws StudioError(400, "PATH_TRAVERSAL") on escape attempts.
 */
export function resolveInsideDir(
  baseDir: string,
  ...segments: string[]
): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new StudioError(
      400,
      "PATH_TRAVERSAL",
      "Path escapes the permitted workspace directory",
    );
  }
  return resolvedTarget;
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
 * Rejects shell control metacharacters so plugin commands stay injection-safe.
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
 * Appends extra arguments cleanly; inserts "--" when forwarding flags through `npm run`.
 */
export function appendCommandArgs(
  parsed: { executable: string; args: string[] },
  extraArgs: string[],
): { executable: string; args: string[] } {
  if (extraArgs.length === 0) return parsed;
  const isNpmRun =
    (parsed.executable === "npm" || parsed.executable.endsWith("/npm")) &&
    parsed.args[0] === "run" &&
    !parsed.args.includes("--");
  return {
    executable: parsed.executable,
    args: isNpmRun
      ? [...parsed.args, "--", ...extraArgs]
      : [...parsed.args, ...extraArgs],
  };
}

export type SubprocessResult = {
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
    timeoutMs?: number;
  },
): Promise<SubprocessResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer =
      options.timeoutMs !== undefined && options.timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGTERM");
          }, options.timeoutMs)
        : null;

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: 127,
        stdout,
        stderr: stderr ? `${stderr}\n${err.message}` : err.message,
        durationMs: Date.now() - started,
      });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        exitCode: timedOut ? 124 : (code ?? 1),
        stdout,
        stderr: timedOut ? `${stderr}\n[process timed out]` : stderr,
        durationMs: Date.now() - started,
      });
    });
  });
}

export type JobEvent =
  | { type: "chunk"; chunk: string }
  | { type: "done"; status: JobRecord["status"]; exitCode: number };

type JobListener = (event: JobEvent) => void;

const MAX_JOB_HISTORY = 40;
const MAX_OUTPUT_CHARS = 250_000;

export class JobManager {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly order: string[] = [];
  private readonly listeners = new Map<string, Set<JobListener>>();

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
    task: string;
    label: string;
    executable: string;
    args: string[];
    cwd: string;
    env?: NodeJS.ProcessEnv;
  }): JobRecord {
    const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
    const command = [params.executable, ...params.args].join(" ");
    const record: JobRecord = {
      jobId,
      task: params.task,
      label: params.label,
      command,
      cwd: params.cwd,
      status: "running",
      exitCode: null,
      startedAt: new Date().toISOString(),
      output: `$ ${command}\n`,
    };

    this.jobs.set(jobId, record);
    this.order.push(jobId);
    while (this.order.length > MAX_JOB_HISTORY) {
      const oldest = this.order.shift();
      if (oldest) {
        this.jobs.delete(oldest);
        this.listeners.delete(oldest);
      }
    }

    const emit = (event: JobEvent): void => {
      const subs = this.listeners.get(jobId);
      if (!subs) return;
      for (const listener of subs) {
        listener(event);
      }
    };

    const append = (chunk: string): void => {
      if (record.output.length < MAX_OUTPUT_CHARS) {
        const remaining = MAX_OUTPUT_CHARS - record.output.length;
        record.output += chunk.slice(0, remaining);
      }
      emit({ type: "chunk", chunk });
    };

    const child = spawn(params.executable, params.args, {
      cwd: params.cwd,
      env: params.env ? { ...process.env, ...params.env } : process.env,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout.on("data", (buf: Buffer) => append(buf.toString("utf8")));
    child.stderr.on("data", (buf: Buffer) => append(buf.toString("utf8")));

    child.on("error", (err) => {
      append(`\n[spawn error] ${err.message}\n`);
      record.status = "failed";
      record.exitCode = 127;
      record.finishedAt = new Date().toISOString();
      emit({ type: "done", status: "failed", exitCode: 127 });
    });

    child.on("close", (code) => {
      const exitCode = code ?? 1;
      record.exitCode = exitCode;
      record.status = exitCode === 0 ? "succeeded" : "failed";
      record.finishedAt = new Date().toISOString();
      append(`\n[exit ${exitCode}]\n`);
      emit({ type: "done", status: record.status, exitCode });
    });

    return record;
  }
}
