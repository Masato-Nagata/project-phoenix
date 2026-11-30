// Structural check of an expression AST, written for the evaluator. It returns the JSON pointer of the first node
// (traversal order) that is structurally invalid, or undefined. A pointer names a node, not a field of a node,
// because the evaluator reports `invalid_expression` at the node. The checks are: node shape and exact key set,
// operator vocabulary, arity, literal range, path syntax, name syntax, `elem` only inside an aggregate,
// no nested aggregate. The static node and depth limits are NOT checked here (design: a validation issue; see limits.ts). Whether a derived value or table exists is NOT checked here;
// that is a run-time `unknown_reference`.
import { MAX_SAFE_INTEGER, isPlainObject } from "../json.js";
import { LIMITS, OPERATORS, ROUND_MODES, TYPE_NAMES } from "./types.js";
import { parsePath } from "./paths.js";

const NAME = /^[a-z][a-z0-9_]{0,31}$/;

const KEYS: Readonly<Record<string, readonly string[]>> = {
  lit: ["op", "value"],
  input: ["op", "path"],
  elem: ["op", "path"],
  derived: ["op", "name"],
  lookup: ["op", "table", "key"],
  add: ["op", "args"],
  mul: ["op", "args"],
  and: ["op", "args"],
  or: ["op", "args"],
  sub: ["op", "left", "right"],
  eq: ["op", "left", "right"],
  ne: ["op", "left", "right"],
  lt: ["op", "left", "right"],
  le: ["op", "left", "right"],
  gt: ["op", "left", "right"],
  ge: ["op", "left", "right"],
  idiv: ["op", "left", "right", "round"],
  not: ["op", "arg"],
  if: ["op", "cond", "then", "else"],
  is_type: ["op", "ref", "type"],
  sum: ["op", "over", "each"],
  count: ["op", "over"], // `where` is optional
};

interface Counter { nodes: number; root: string; strict: boolean }

function keysMatch(o: { [k: string]: unknown }, op: string): boolean {
  const required = KEYS[op];
  if (required === undefined) return false;
  const allowed = new Set(required);
  if (op === "count") allowed.add("where");
  const own = Object.keys(o);
  if (own.some((k) => !allowed.has(k))) return false;
  return required.every((k) => Object.prototype.hasOwnProperty.call(o, k));
}

function check(n: unknown, ptr: string, depth: number, inAgg: boolean, c: Counter): string | undefined {
  if (!isPlainObject(n)) return ptr;
  c.nodes += 1; // static size and depth limits belong to the validation stage (limits.ts), not to evaluation
  const op = n["op"];
  if (typeof op !== "string" || !OPERATORS.has(op) || !keysMatch(n, op)) return ptr;
  const child = (k: string, agg: boolean = inAgg): string | undefined => check(n[k], `${ptr}/${k}`, depth + 1, agg, c);
  switch (op) {
    case "lit": {
      const v = n["value"];
      if (v === null || typeof v === "boolean") return undefined;
      if (typeof v === "string") return v.length <= LIMITS.maxStringLength ? undefined : ptr;
      if (typeof v === "number" && Number.isSafeInteger(v) && Math.abs(v) <= MAX_SAFE_INTEGER) return undefined;
      return ptr;
    }
    case "input": {
      const p = n["path"];
      return typeof p === "string" && parsePath(p, "input") !== undefined ? undefined : ptr;
    }
    case "elem": {
      const p = n["path"];
      if (!inAgg && c.strict) return ptr; // evaluation stage: run-time `unknown_reference` (human decision, M5-1d)
      return typeof p === "string" && parsePath(p, "elem") !== undefined ? undefined : ptr;
    }
    case "derived": {
      const name = n["name"];
      return typeof name === "string" && NAME.test(name) ? undefined : ptr;
    }
    case "lookup": {
      const t = n["table"];
      if (typeof t !== "string" || !NAME.test(t)) return ptr;
      return child("key");
    }
    case "add": case "mul": case "and": case "or": {
      const args = n["args"];
      if (!Array.isArray(args) || args.length < LIMITS.minNaryArgs || args.length > LIMITS.maxNaryArgs) return ptr;
      for (let i = 0; i < args.length; i++) {
        const r = check(args[i], `${ptr}/args/${i}`, depth + 1, inAgg, c);
        if (r !== undefined) return r;
      }
      return undefined;
    }
    case "idiv": {
      const m = n["round"];
      if (typeof m !== "string" || !ROUND_MODES.has(m)) return ptr;
      return child("left") ?? child("right");
    }
    case "sub": case "eq": case "ne": case "lt": case "le": case "gt": case "ge":
      return child("left") ?? child("right");
    case "not":
      return child("arg");
    case "if":
      return child("cond") ?? child("then") ?? child("else");
    case "is_type": {
      const t = n["type"];
      if (typeof t !== "string" || !TYPE_NAMES.has(t)) return ptr;
      const ref = n["ref"];
      if (!isPlainObject(ref) || (ref["op"] !== "input" && ref["op"] !== "elem")) return ptr;
      return child("ref");
    }
    case "sum": case "count": {
      if (inAgg && c.strict) return ptr; // validation stage only: aggregates cannot be nested (evaluation stage does not refuse them)
      const over = n["over"];
      if (typeof over !== "string" || parsePath(over, "input") === undefined) return ptr;
      if (op === "sum") return child("each", true);
      if (Object.prototype.hasOwnProperty.call(n, "where")) return child("where", true);
      return undefined;
    }
    default:
      return ptr;
  }
}

/** Pointer of the first structurally invalid node of `expr`, or undefined. A limit violation is reported at `basePtr`. */
export function firstStructuralProblem(expr: unknown, basePtr: string): string | undefined {
  return check(expr, basePtr, 1, false, { nodes: 0, root: basePtr, strict: false });
}

/**
 * VALIDATION-stage check: everything `firstStructuralProblem` checks, plus `elem` only inside an aggregate and no nested
 * aggregate. Returns the pointer of the first node that validation refuses, or undefined. `evaluate` does not use it.
 */
export function firstValidationProblem(expr: unknown, basePtr: string = ""): string | undefined {
  return check(expr, basePtr, 1, false, { nodes: 0, root: basePtr, strict: true });
}
