import type * as acorn from "acorn";

/**
 * Default soft warning threshold for compiled Goja `rules.es5.js` bundles (512 KiB).
 */
export const DEFAULT_RULES_BUNDLE_WARN_BYTES: number;

/**
 * Default soft warning threshold for compiled `client-pack.json` artifacts (8 MiB).
 */
export const DEFAULT_CLIENT_PACK_WARN_BYTES: number;

/**
 * Configuration options for ES5 Goja runtime stdlib AST validation.
 */
export type ValidateEs5RuntimeStdlibOptions = {
  /** Human-readable bundle label prefixed to thrown validation errors. */
  readonly label?: string;
  /** Optional bundle source text used to attach single-line error snippets. */
  readonly source?: string;
  /** Context character radius around violating spans (default `36`, clamped `8..120`). */
  readonly snippetRadius?: number;
};

/**
 * Extracts a single-line source diagnostic snippet highlighting `[node.start, node.end]`.
 */
export function extractAstSnippet(
  source: string | undefined,
  node: { readonly start?: number; readonly end?: number } | null | undefined,
  snippetRadius?: number,
): string | null;

/**
 * Shared Acorn parser options matching Nakama Goja strict ES5 scripts.
 */
export const ES5_PARSE_OPTIONS: Readonly<{
  ecmaVersion: 5;
  sourceType: "script";
  locations: true;
}>;

/**
 * Parser callback compatible with `acorn.parse`.
 */
export type Es5ParseFunction = (
  code: string,
  options: acorn.Options,
) => acorn.Program;

export type Es5AstIssue = {
  ok: false;
  code: "ES5_STDLIB_FORBIDDEN";
  message: string;
  line?: number;
  column?: number;
  snippet?: string;
};

/**
 * Configuration options for collecting multiple ES5 runtime stdlib issues.
 */
export type CollectEs5RuntimeStdlibOptions = ValidateEs5RuntimeStdlibOptions & {
  /** Maximum number of stdlib issues to collect before stopping (default `20`). */
  readonly maxIssues?: number;
};

/**
 * Structured diagnostic result from non-throwing ES5 Goja runtime stdlib checks.
 */
export type DiagnoseEs5RuntimeStdlibResult = { ok: true } | Es5AstIssue;

/**
 * Structured diagnostic result from non-throwing ES5 parsing + stdlib checks.
 */
export type DiagnoseEs5SourceResult =
  | { ok: true; issues: [] }
  | {
      ok: false;
      code: "ES5_SYNTAX_ERROR";
      message: string;
      line?: number;
      column?: number;
      snippet?: string;
      issues: [];
    }
  | (Es5AstIssue & { issues: Es5AstIssue[] });

/**
 * Walks the compiled ES5 AST and collects up to `maxIssues` structured
 * diagnostics for unguarded ES6+ runtime APIs or non-ES5 RegExp flags.
 */
export function collectEs5RuntimeStdlibIssues(
  ast: acorn.Program,
  options?: CollectEs5RuntimeStdlibOptions,
): Es5AstIssue[];

/**
 * Walks the compiled ES5 AST and returns structured diagnostics when unguarded
 * ES6+ runtime APIs or non-ES5 RegExp flags are found, without throwing.
 */
export function diagnoseEs5RuntimeStdlib(
  ast: acorn.Program,
  options?: ValidateEs5RuntimeStdlibOptions,
): DiagnoseEs5RuntimeStdlibResult;

/**
 * Parses ES5 script source and returns structured syntax or Goja runtime stdlib
 * diagnostics without throwing on invalid input source.
 */
export function diagnoseEs5Source(
  code: string,
  parseFn: Es5ParseFunction,
  options?: CollectEs5RuntimeStdlibOptions,
): DiagnoseEs5SourceResult;

/**
 * Walks the compiled ES5 AST and rejects unguarded ES6+ runtime globals,
 * static methods, prototype/instance methods, and non-ES5 RegExp flags
 * that fail under Nakama Goja ES5.
 */
export function validateEs5RuntimeStdlib(
  ast: acorn.Program,
  options?: ValidateEs5RuntimeStdlibOptions,
): void;

/**
 * Parses a strict ES5 script using `ES5_PARSE_OPTIONS`, verifies Goja ES5
 * runtime stdlib safety via `validateEs5RuntimeStdlib`, and returns the AST.
 */
export function parseAndValidateEs5(
  code: string,
  parseFn: Es5ParseFunction,
  options?: ValidateEs5RuntimeStdlibOptions,
): acorn.Program;
