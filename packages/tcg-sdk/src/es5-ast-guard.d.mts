import type * as acorn from "acorn";

/**
 * Configuration options for ES5 Goja runtime stdlib AST validation.
 */
export type ValidateEs5RuntimeStdlibOptions = {
  /** Human-readable bundle label prefixed to thrown validation errors. */
  readonly label?: string;
};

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
