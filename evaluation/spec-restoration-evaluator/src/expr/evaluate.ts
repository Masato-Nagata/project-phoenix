// Independent expression evaluator of the Independent_Evaluator (D4, OD-5; task 5.3). Written from the design text
// "Rule_Expression_Language" and tied to the runtime only through the shared golden vectors (data). It imports no
// runtime module. It never throws: every outcome is `{ok:true,value}` or `{ok:false,error}`.
//
// Order of work for one node: children are evaluated first, in field order; then the operand types are checked
// left to right; then the arithmetic runs with an exact range check after every step (BigInt).
import { isPlainObject, MAX_SAFE_INTEGER, type Json } from "../json.js";
import { firstStructuralProblem } from "./validate.js";
import { parsePath, resolve, type PathSegment } from "./paths.js";
import { LIMITS, type EvalError, type EvalErrorCode, type EvalResult, type ExprContext, type Scalar } from "./types.js";

const MAX = BigInt(MAX_SAFE_INTEGER);

class Fail extends Error {
  constructor(readonly err: EvalError) {
    super(err.code);
    this.name = "Fail";
  }
}

function fail(code: EvalErrorCode, at: string): never {
  throw new Fail({ code, at });
}

function structural(at: string): never {
  throw new Fail({ code: "invalid_expression", at, cause: "structural" });
}

type Node = { [k: string]: unknown };

interface State {
  ctx: ExprContext;
  steps: number;
  memo: Map<number, { ok: true; value: Scalar } | { ok: false; err: EvalError }>;
}

type Elem = { value: Json } | undefined;

const norm0 = (n: number): number => (Object.is(n, -0) ? 0 : n);

function typeNameOf(v: Json): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isSafeInteger(v) ? "int" : "real";
  if (typeof v === "string") return "string";
  return Array.isArray(v) ? "array" : "object";
}

function str(n: Node, k: string): string {
  const v = n[k];
  if (typeof v !== "string") structural("");
  return v;
}

function asInt(v: Scalar, at: string): bigint {
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  return fail("type_error", at);
}

function asBool(v: Scalar, at: string): boolean {
  if (typeof v === "boolean") return v;
  return fail("type_error", at);
}

function inRange(x: bigint, at: string): bigint {
  if (x > MAX || x < -MAX) fail("overflow", at);
  return x;
}

function toNumber(x: bigint): number {
  return norm0(Number(x));
}

function readRef(n: Node, ptr: string, elem: Elem, s: State): { found: false } | { found: true; value: Json } {
  const op = n["op"];
  const segs = parsePath(str(n, "path"), op === "elem" ? "elem" : "input");
  if (segs === undefined) return structural(ptr);
  if (op === "elem") {
    if (elem === undefined) return fail("unknown_reference", ptr);
    return resolve(elem.value, segs);
  }
  return resolve(s.ctx.input, segs);
}

function scalarOf(v: Json, ptr: string): Scalar {
  if (v === null || typeof v === "boolean" || typeof v === "string") return v;
  if (typeof v === "number") return norm0(v);
  return fail("type_error", ptr);
}

function evalNode(node: unknown, ptr: string, s: State, elem: Elem, derivedLimit: number): Scalar {
  s.steps += 1;
  if (s.steps > LIMITS.maxSteps) fail("limit_exceeded", ptr);
  if (!isPlainObject(node)) return structural(ptr);
  const n: Node = node;
  const op = n["op"];
  const sub = (k: string, e: Elem = elem): Scalar => evalNode(n[k], `${ptr}/${k}`, s, e, derivedLimit);

  switch (op) {
    case "lit": {
      const v = n["value"];
      if (v === null || typeof v === "boolean" || typeof v === "string") return v;
      if (typeof v === "number") return norm0(v);
      return structural(ptr);
    }
    case "input":
    case "elem": {
      const r = readRef(n, ptr, elem, s);
      if (!r.found) return fail("input_missing", ptr);
      return scalarOf(r.value, ptr);
    }
    case "derived": {
      const name = str(n, "name");
      let idx = -1;
      for (let i = 0; i < derivedLimit && i < s.ctx.derived.length; i++) {
        if (s.ctx.derived[i]?.name === name) {
          idx = i;
          break;
        }
      }
      if (idx < 0) return fail("unknown_reference", ptr);
      const hit = s.memo.get(idx);
      if (hit !== undefined) {
        if (hit.ok) return hit.value;
        throw new Fail(hit.err);
      }
      const declPtr = `/derived/${idx}/expr`;
      try {
        const decl = s.ctx.derived[idx];
        const problem = firstStructuralProblem(decl?.expr, declPtr);
        if (problem !== undefined) structural(problem);
        const value = evalNode(decl?.expr, declPtr, s, undefined, idx);
        s.memo.set(idx, { ok: true, value });
        return value;
      } catch (e) {
        if (e instanceof Fail) s.memo.set(idx, { ok: false, err: e.err });
        throw e;
      }
    }
    case "lookup": {
      const tname = str(n, "table");
      const table = s.ctx.tables.find((t) => t.name === tname);
      if (table === undefined) return fail("unknown_reference", ptr); // the table is checked before the key is evaluated (human decision, M5-1d)
      const key = sub("key");
      for (const e of table.entries) {
        if (typeof e.key === "number" && typeof key === "number" && Number.isSafeInteger(key) && e.key === key) return entryValue(e.value);
        if (typeof e.key === "string" && typeof key === "string" && e.key === key) return entryValue(e.value);
      }
      return fail("lookup_miss", ptr);
    }
    case "add":
    case "mul": {
      const args = n["args"];
      if (!Array.isArray(args)) return structural(ptr);
      const vals: Scalar[] = args.map((_a, i) => evalNode(args[i], `${ptr}/args/${i}`, s, elem, derivedLimit));
      const ints = vals.map((v, i) => asInt(v, `${ptr}/args/${i}`));
      let acc = ints[0] as bigint;
      for (let i = 1; i < ints.length; i++) {
        const x = ints[i] as bigint;
        acc = inRange(op === "add" ? acc + x : acc * x, ptr);
      }
      return toNumber(inRange(acc, ptr));
    }
    case "sub": {
      const l = sub("left");
      const r = sub("right");
      const a = asInt(l, `${ptr}/left`);
      const b = asInt(r, `${ptr}/right`);
      return toNumber(inRange(a - b, ptr));
    }
    case "idiv": {
      const l = sub("left");
      const r = sub("right");
      const a = asInt(l, `${ptr}/left`);
      const b = asInt(r, `${ptr}/right`);
      if (b === 0n) return fail("division_by_zero", ptr);
      let q = a / b;
      const rem = a % b;
      const mode = n["round"];
      if (rem !== 0n) {
        const negative = rem < 0n !== b < 0n;
        if (mode === "floor" && negative) q -= 1n;
        else if (mode === "ceil" && !negative) q += 1n;
        else if (mode !== "floor" && mode !== "ceil" && mode !== "trunc") return structural(ptr);
      }
      return toNumber(inRange(q, ptr));
    }
    case "eq":
    case "ne": {
      const l = sub("left");
      const r = sub("right");
      if (typeof l === "number" && !Number.isSafeInteger(l)) return fail("type_error", `${ptr}/left`);
      if (typeof r === "number" && !Number.isSafeInteger(r)) return fail("type_error", `${ptr}/right`);
      const same = typeof l === typeof r && l === r;
      return op === "eq" ? same : !same;
    }
    case "lt":
    case "le":
    case "gt":
    case "ge": {
      const l = sub("left");
      const r = sub("right");
      const a = asInt(l, `${ptr}/left`);
      const b = asInt(r, `${ptr}/right`);
      return op === "lt" ? a < b : op === "le" ? a <= b : op === "gt" ? a > b : a >= b;
    }
    case "and":
    case "or": {
      const args = n["args"];
      if (!Array.isArray(args)) return structural(ptr);
      for (let i = 0; i < args.length; i++) {
        const b = asBool(evalNode(args[i], `${ptr}/args/${i}`, s, elem, derivedLimit), `${ptr}/args/${i}`);
        if (op === "and" && !b) return false;
        if (op === "or" && b) return true;
      }
      return op === "and";
    }
    case "not":
      return !asBool(sub("arg"), `${ptr}/arg`);
    case "if": {
      const c = asBool(sub("cond"), `${ptr}/cond`);
      return sub(c ? "then" : "else");
    }
    case "is_type": {
      const ref = n["ref"];
      if (!isPlainObject(ref)) return structural(ptr);
      s.steps += 1;
      if (s.steps > LIMITS.maxSteps) fail("limit_exceeded", `${ptr}/ref`);
      const r = readRef(ref, `${ptr}/ref`, elem, s);
      const actual = r.found ? typeNameOf(r.value) : "missing";
      return actual === n["type"];
    }
    case "sum":
    case "count": {
      const segs = parsePath(str(n, "over"), "input");
      if (segs === undefined) return structural(ptr);
      const r = resolve(s.ctx.input, segs as PathSegment[]);
      if (!r.found) return fail("input_missing", `${ptr}/over`);
      const arr = r.value;
      if (!Array.isArray(arr)) return fail("array_expected", `${ptr}/over`);
      if (arr.length > LIMITS.maxAggregateElements) return fail("limit_exceeded", `${ptr}/over`);
      let acc = 0n;
      for (const item of arr) {
        const e: Elem = { value: item };
        if (op === "sum") {
          const v = evalNode(n["each"], `${ptr}/each`, s, e, derivedLimit);
          acc = inRange(acc + asInt(v, `${ptr}/each`), ptr);
        } else if (Object.prototype.hasOwnProperty.call(n, "where")) {
          const w = evalNode(n["where"], `${ptr}/where`, s, e, derivedLimit);
          if (asBool(w, `${ptr}/where`)) acc += 1n;
        } else {
          acc += 1n;
        }
      }
      return toNumber(acc);
    }
    default:
      return structural(ptr);
  }
}

function entryValue(v: Scalar): Scalar {
  return typeof v === "number" ? norm0(v) : v;
}

/** Evaluates `expr` against the context. Never throws. */
export function evaluate(expr: unknown, ctx: ExprContext): EvalResult {
  try {
    const problem = firstStructuralProblem(expr, "");
    if (problem !== undefined) return { ok: false, error: { code: "invalid_expression", at: problem, cause: "structural" } };
    const state: State = { ctx, steps: 0, memo: new Map() };
    const value = evalNode(expr, "", state, undefined, ctx.derived.length);
    return { ok: true, value: typeof value === "number" ? norm0(value) : value };
  } catch (e) {
    if (e instanceof Fail) return { ok: false, error: e.err };
    return { ok: false, error: { code: "internal_error", at: "", cause: "internal_fault" } };
  }
}
