// Evaluator-own masking (OD-14, option (a)). Obtained under the provisional transition (R21.22).
//
// The evaluator does not import the runtime constant MASK_TOKEN. It masks both sides of a comparison with the same
// rule and compares the normalized forms. A masked position becomes the unique `MASKED` marker object, not a string.
// Equality treats the marker as equal only to itself, so:
//  * a value that is already masked at a masked position compares correctly (the position is replaced on both sides);
//  * a real value whose text equals any token text (the evaluator token or the runtime token) stays an ordinary
//    string and is never equal to a masked position, so a token collision cannot make two different values equal.
// The token string is used only to display a masked position in a report. It never takes part in equality.
import { hasOwn, isPlainObject, type Json, type Result } from "./json.js";

export const EVALUATOR_MASK_TOKEN = "<evaluator-masked:v1>" as const;

declare const maskedBrand: unique symbol;
export interface MaskedMarker {
  readonly [maskedBrand]: true;
}
export const MASKED: MaskedMarker = Object.freeze({}) as MaskedMarker;

export type Norm = null | boolean | number | string | MaskedMarker | Norm[] | { [k: string]: Norm };

/** One step of a mask path: an object key, an array index, or every array element. */
export type MaskStep = { key: string } | { index: number } | { all: true };
export type MaskPattern = readonly MaskStep[];

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Syntax: `a.b`, `a[0]`, `a[*].b`, `[0].x`. An empty pattern or a malformed one is refused. */
export function parseMaskPath(path: string): Result<MaskPattern, string> {
  if (path.length === 0 || path.length > 256) return { ok: false, error: "empty_or_too_long" };
  const steps: MaskStep[] = [];
  let i = 0;
  let first = true;
  while (i < path.length) {
    const c = path.charAt(i);
    if (c === "[") {
      const close = path.indexOf("]", i);
      if (close < 0) return { ok: false, error: "unclosed_bracket" };
      const inner = path.slice(i + 1, close);
      if (inner === "*") steps.push({ all: true });
      else if (/^(0|[1-9][0-9]{0,8})$/.test(inner)) steps.push({ index: Number(inner) });
      else return { ok: false, error: "bad_index" };
      i = close + 1;
    } else {
      if (c === ".") {
        if (first) return { ok: false, error: "leading_dot" };
        i += 1;
      } else if (!first) {
        return { ok: false, error: "missing_dot" };
      }
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(path.slice(i));
      if (m === null || !NAME.test(m[0])) return { ok: false, error: "bad_name" };
      steps.push({ key: m[0] });
      i += m[0].length;
    }
    first = false;
  }
  return { ok: true, value: steps };
}

export function parseMaskPaths(paths: readonly string[]): Result<MaskPattern[], { path: string; reason: string }> {
  const out: MaskPattern[] = [];
  for (const p of paths) {
    const r = parseMaskPath(p);
    if (!r.ok) return { ok: false, error: { path: p, reason: r.error } };
    out.push(r.value);
  }
  return { ok: true, value: out };
}

function covered(patterns: readonly MaskPattern[], concrete: readonly (string | number)[]): boolean {
  return patterns.some((p) => {
    if (p.length !== concrete.length) return false;
    return p.every((step, i) => {
      const c = concrete[i];
      if ("all" in step) return typeof c === "number";
      if ("index" in step) return c === step.index;
      return c === step.key;
    });
  });
}

function walk(v: Json, patterns: readonly MaskPattern[], at: (string | number)[]): Norm {
  if (at.length > 0 && covered(patterns, at)) return MASKED;
  if (Array.isArray(v)) return v.map((x, i) => walk(x, patterns, [...at, i]));
  if (isPlainObject(v)) {
    const out: { [k: string]: Norm } = {};
    for (const k of Object.keys(v)) out[k] = walk(v[k] as Json, patterns, [...at, k]);
    return out;
  }
  return v as null | boolean | number | string;
}

/** Normalizes a value with the evaluator's mask rule. Does not modify the input. */
export function normalizeMasked(value: Json, patterns: readonly MaskPattern[]): Norm {
  return walk(value, patterns, []);
}

export function normEqual(a: Norm, b: Norm): boolean {
  if (a === MASKED || b === MASKED) return a === b;
  if (a === null || b === null) return a === b;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => normEqual(x, b[i] as Norm));
  }
  if (typeof a === "object") {
    if (typeof b !== "object" || Array.isArray(b)) return false;
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
    return ka.every((k) => hasOwn(b, k) && normEqual((a as { [k: string]: Norm })[k] as Norm, (b as { [k: string]: Norm })[k] as Norm));
  }
  return typeof a === typeof b && a === b;
}

/** Compares two values after masking both sides with the same patterns. */
export function maskedEqual(a: Json, b: Json, patterns: readonly MaskPattern[]): boolean {
  return normEqual(normalizeMasked(a, patterns), normalizeMasked(b, patterns));
}

/** Display form for a report. Not used for equality. */
export function renderNorm(n: Norm, token: string = EVALUATOR_MASK_TOKEN): Json {
  if (n === MASKED) return token;
  if (Array.isArray(n)) return n.map((x) => renderNorm(x, token));
  if (n !== null && typeof n === "object") {
    const out: { [k: string]: Json } = {};
    for (const k of Object.keys(n)) out[k] = renderNorm((n as { [k: string]: Norm })[k] as Norm, token);
    return out;
  }
  return n as Json;
}
