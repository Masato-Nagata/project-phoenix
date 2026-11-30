// Property 26: the evaluator's expression implementation agrees with the runtime's (R4.6, R14.4; task 5.4).
// Obtained under the provisional transition (R21.22). This is the ONLY place that imports both implementations (design:
// "a third test location that imports both"). Neither package imports this directory.
//
// Reproducibility record: fixed fast-check seed and run counts, as in packages/analyzer/test/expr.property.test.ts.
//   SEED = 260026, MAIN_RUNS = 400, BOUNDARY_RUNS = 150
// A difference is a finding. Neither implementation and no expected value may be changed to make them agree.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluate as runtimeEvaluate, validateExpr, type EvalResult as RuntimeResult, type Expr, type ExprContext } from "../../packages/analyzer/src/expr/index.js";
import { evaluate as evaluatorEvaluate, staticLimitProblem, type EvalResult as EvaluatorResult } from "../../evaluation/spec-restoration-evaluator/src/index.js";

const SEED = 260026;
const MAIN_RUNS = 400;
const BOUNDARY_RUNS = 150;

const inputs = [
  { requests: [{ body: { count: 3, label: "a", ratio: 1.5, flag: true, nothing: null, items: [{ qty: 2 }, { qty: -1 }, { qty: 0 }], nums: [1, 2, 3], empty: [] } }] },
  { requests: [{ body: { count: 0, label: "b", ratio: 2, flag: false, items: [], nums: [9007199254740991, 1], big: 1e300 } }] },
  { requests: [{ body: { count: -7, label: "", items: [{ qty: 9007199254740991 }, { qty: 1 }], nums: [5] } }] },
] as const;
const derived = [
  { name: "d_one", expr: { op: "lit", value: 1 } },
  { name: "d_two", expr: { op: "add", args: [{ op: "derived", name: "d_one" }, { op: "lit", value: 1 }] } },
  { name: "d_bad", expr: { op: "idiv", left: { op: "lit", value: 1 }, right: { op: "lit", value: 0 }, round: "floor" } },
];
const tables = [{ name: "t1", entries: [{ key: "a", value: 7 }, { key: 5, value: 50 }, { key: "b", value: true }] }];
const shape = { derivedNames: derived.map((d) => d.name), tableNames: ["t1"] };
const ctxOf = (input: unknown): ExprContext => ({ input: input as ExprContext["input"], derived: derived as ExprContext["derived"], tables: tables as ExprContext["tables"] });

const paths = ["requests[0].body.count", "requests[0].body.label", "requests[0].body.ratio", "requests[0].body.flag", "requests[0].body.nothing", "requests[0].body.nope", "requests[0].body.items", "requests[0].body.big"];
const lit = fc.oneof(
  fc.integer({ min: -20, max: 20 }).map((value) => ({ op: "lit", value })),
  fc.constantFrom(9007199254740991, -9007199254740991, 4503599627370496).map((value) => ({ op: "lit", value })),
  fc.boolean().map((value) => ({ op: "lit", value })),
  fc.constantFrom("a", "b", "").map((value) => ({ op: "lit", value })),
  fc.constant({ op: "lit", value: null }),
);
const inputRef = fc.constantFrom(...paths).map((path) => ({ op: "input", path }));
const derivedRef = fc.constantFrom(...derived.map((d) => d.name)).map((name) => ({ op: "derived", name }));
const aggregate = fc.oneof(
  fc.record({ op: fc.constant("sum"), over: fc.constantFrom("requests[0].body.items", "requests[0].body.nums", "requests[0].body.nope", "requests[0].body.count"), each: fc.constantFrom({ op: "elem", path: "qty" }, { op: "elem", path: "" }, { op: "lit", value: 1 }) }),
  fc.record({ op: fc.constant("count"), over: fc.constantFrom("requests[0].body.items", "requests[0].body.nums", "requests[0].body.empty", "requests[0].body.count") }),
);

const expr: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
  e: fc.oneof(
    { depthSize: "small", maxDepth: 4 },
    lit, inputRef, derivedRef, aggregate,
    fc.record({ op: fc.constantFrom("add", "mul", "and", "or"), args: fc.array(tie("e"), { minLength: 2, maxLength: 3 }) }),
    fc.record({ op: fc.constantFrom("sub", "eq", "ne", "lt", "le", "gt", "ge"), left: tie("e"), right: tie("e") }),
    fc.record({ op: fc.constant("idiv"), left: tie("e"), right: tie("e"), round: fc.constantFrom("floor", "trunc", "ceil") }),
    fc.record({ op: fc.constant("not"), arg: tie("e") }),
    fc.record({ op: fc.constant("if"), cond: tie("e"), then: tie("e"), else: tie("e") }),
    fc.record({ op: fc.constant("lookup"), table: fc.constantFrom("t1"), key: tie("e") }),
    fc.record({ op: fc.constant("is_type"), ref: inputRef, type: fc.constantFrom("int", "real", "string", "bool", "null", "array", "object", "missing") }),
  ),
})).e;

type Outcome = { ok: true; value: unknown } | { ok: false; code: string; at: string };
const norm = (r: RuntimeResult | EvaluatorResult): Outcome => (r.ok ? { ok: true, value: r.value } : { ok: false, code: r.error.code, at: r.error.at });
const both = (e: unknown, input: unknown): { runtime: Outcome; evaluator: Outcome } => ({
  runtime: norm(runtimeEvaluate(e as Expr, ctxOf(input))),
  evaluator: norm(evaluatorEvaluate(e, ctxOf(input))),
});
/** Property 26 compares the result or the error code. The pointer is compared in a separate, reported check. */
const sameResult = (a: Outcome, b: Outcome): boolean => (a.ok && b.ok ? Object.is(a.value, b.value) : !a.ok && !b.ok && a.code === b.code);

describe("Property 26: evaluator and runtime expression implementations agree", () => {
  it(`valid expressions give the same value or the same error code (seed ${SEED}, ${MAIN_RUNS} runs)`, () => {
    let compared = 0;
    fc.assert(fc.property(expr, fc.constantFrom(0, 1, 2), (e, i) => {
      fc.pre(validateExpr(e, shape).ok);
      const r = both(e, inputs[i]);
      compared += 1;
      expect(sameResult(r.runtime, r.evaluator), JSON.stringify(r)).toBe(true);
    }), { seed: SEED, numRuns: MAIN_RUNS });
    expect(compared).toBeGreaterThan(50);
  });
  it(`valid expressions also give the same error pointer (seed ${SEED}, ${MAIN_RUNS} runs)`, () => {
    fc.assert(fc.property(expr, fc.constantFrom(0, 1, 2), (e, i) => {
      fc.pre(validateExpr(e, shape).ok);
      const r = both(e, inputs[i]);
      expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
    }), { seed: SEED, numRuns: MAIN_RUNS });
  });
});

describe("Property 26 boundary cases for the assumptions of the independent evaluator", () => {
  const input = inputs[1];
  const tree = (nodes: number): unknown => (nodes <= 1 ? { op: "lit", value: 1 } : { op: "add", args: [{ op: "lit", value: 1 }, tree(nodes - 2)] });
  const chain = (depth: number): unknown => (depth <= 1 ? { op: "lit", value: true } : { op: "not", arg: chain(depth - 1) });
  const wide = (n: number): unknown => ({ op: "add", args: Array.from({ length: n }, () => ({ op: "lit", value: 1 })) });
  const cases: { name: string; e: unknown; input?: unknown }[] = [
    { name: "depth 12 is accepted", e: chain(12) },
    { name: "depth 13 exceeds the limit (pointer of the limit error)", e: chain(13) },
    { name: "200 nodes are accepted", e: { op: "and", args: [chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), chain(12), { op: "lit", value: true }, { op: "lit", value: true }] } },
    { name: "201 nodes exceed the limit (pointer of the limit error)", e: { op: "add", args: Array.from({ length: 16 }, () => wide(16)) } },
    { name: "elem outside an aggregate", e: { op: "add", args: [{ op: "lit", value: 1 }, { op: "elem", path: "" }] } },
    { name: "elem inside is_type outside an aggregate", e: { op: "is_type", ref: { op: "elem", path: "x" }, type: "int" } },
    { name: "nested aggregate", e: { op: "sum", over: "requests[0].body.nums", each: { op: "count", over: "requests[0].body.nums" } } },
    { name: "integer-valued number outside the safe range read from input (add)", e: { op: "add", args: [{ op: "input", path: "requests[0].body.big" }, { op: "lit", value: 1 }] } },
    { name: "integer-valued number outside the safe range read from input (eq)", e: { op: "eq", left: { op: "input", path: "requests[0].body.big" }, right: { op: "lit", value: 1 } } },
    { name: "integer-valued number outside the safe range, is_type int", e: { op: "is_type", ref: { op: "input", path: "requests[0].body.big" }, type: "int" } },
    { name: "integer-valued number outside the safe range, is_type real", e: { op: "is_type", ref: { op: "input", path: "requests[0].body.big" }, type: "real" } },
    { name: "lookup: erroring key and unknown table (evaluation order)", e: { op: "lookup", table: "no_such", key: { op: "input", path: "requests[0].body.nope" } } },
    { name: "lookup: erroring key and known table", e: { op: "lookup", table: "t1", key: { op: "input", path: "requests[0].body.nope" } } },
    { name: "lookup: unknown table and good key", e: { op: "lookup", table: "no_such", key: { op: "lit", value: "a" } } },
    { name: "add: type error before overflow", e: { op: "add", args: [{ op: "lit", value: 9007199254740991 }, { op: "lit", value: 1 }, { op: "lit", value: "x" }] } },
    { name: "add: type error and a later evaluation error", e: { op: "add", args: [{ op: "lit", value: "x" }, { op: "input", path: "requests[0].body.nope" }] } },
    { name: "derived: error inside a declaration", e: { op: "derived", name: "d_bad" } },
    { name: "elem path with an index", e: { op: "sum", over: "requests[0].body.nums", each: { op: "elem", path: "[0]" } } },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const r = both(c.e, c.input ?? input);
      expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
    });
  }
  for (const n of [45, 47, 49, 51, 53, 63]) {
    it(`step count: a sum over 1000 elements whose each-expression has ${n} nodes`, () => {
      const big = { requests: [{ body: { nums: Array.from({ length: 1000 }, () => 1) } }] };
      const e = { op: "sum", over: "requests[0].body.nums", each: tree(n) };
      const r = both(e, big);
      expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
    });
  }
  it("step count: a count whose where-expression has about 51 nodes", () => {
    const big = { requests: [{ body: { nums: Array.from({ length: 1000 }, () => 1) } }] };
    const e = { op: "count", over: "requests[0].body.nums", where: { op: "gt", left: tree(49), right: { op: "lit", value: 0 } } };
    const r = both(e, big);
    expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
  });
  it("an aggregate over 1001 elements", () => {
    const big = { requests: [{ body: { nums: Array.from({ length: 1001 }, () => 1) } }] };
    const r = both({ op: "count", over: "requests[0].body.nums" }, big);
    expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
  });
  it(`arbitrary values for structure-level mutations (seed ${SEED}, ${BOUNDARY_RUNS} runs)`, () => {
    const junk = fc.oneof(fc.constant(null), fc.integer(), fc.string({ maxLength: 4 }), fc.array(fc.integer(), { maxLength: 2 }), fc.constantFrom({}, { op: "lit" }, { op: "add", args: [] }, { op: "zzz" }));
    fc.assert(fc.property(junk, fc.constantFrom(0, 1, 2), (e, i) => {
      const r = both(e, inputs[i]);
      expect(sameResult(r.runtime, r.evaluator), JSON.stringify(r)).toBe(true);
    }), { seed: SEED, numRuns: BOUNDARY_RUNS });
  });
});

// ---- M5-1c additions. The cases above are kept unchanged (including the ones whose fixtures break the static limits).
describe("Property 26, validation stage: static limits are compared between validateExpr and the evaluator's staticLimitProblem", () => {
  const lits = (n: number) => Array.from({ length: n }, () => ({ op: "lit", value: 1 }));
  const group = (k: number) => ({ op: "add", args: lits(k) });
  const nodes200 = { op: "add", args: [...Array.from({ length: 12 }, () => group(14)), group(15), ...lits(3)] };
  const nodes201 = { op: "add", args: [...Array.from({ length: 11 }, () => group(14)), group(15), group(15), ...lits(3)] };
  const chain = (n: number): unknown => (n <= 1 ? { op: "lit", value: true } : { op: "not", arg: chain(n - 1) });
  const runtimeLimit = (e: unknown): string | undefined => {
    const v = validateExpr(e, shape);
    if (v.ok) return undefined;
    const c = v.error.map((i) => i.code).filter((x) => x === "node_limit" || x === "depth_limit");
    return c[0];
  };
  for (const [name, e, expected] of [["200 nodes", nodes200, undefined], ["201 nodes", nodes201, "node_limit"], ["depth 12", chain(12), undefined], ["depth 13", chain(13), "depth_limit"]] as const) {
    it(`${name}: both validation stages give the same limit verdict`, () => {
      expect(runtimeLimit(e)).toBe(expected);
      expect(staticLimitProblem(e)).toBe(expected);
    });
  }
  it("evaluation stage: expressions that pass validation agree (200 nodes, depth 12)", () => {
    for (const e of [nodes200, chain(12)]) {
      const r = both(e, inputs[0]);
      expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
    }
  });
});

describe("Property 26, step counting with synthetic expressions that respect every static limit", () => {
  // `f(n)` has exactly n nodes (n = 1, 3, 4, ... except 2 and 18), depth at most 4: add(15 literals, f(n - 16)) or add(n - 1 literals).
  const f = (n: number): unknown => (n === 1 ? { op: "lit", value: 1 } : n <= 16 ? { op: "add", args: Array.from({ length: n - 1 }, () => ({ op: "lit", value: 1 })) } : { op: "add", args: [...Array.from({ length: 15 }, () => ({ op: "lit", value: 1 })), f(n - 16)] });
  const arr = (len: number) => Array.from({ length: len }, () => 1);
  const world = (a: number, b: number) => ({ requests: [{ body: { a: arr(a), b: arr(b) } }] });
  it("the helper respects the static limits", () => {
    for (const n of [45, 47, 49, 51, 53, 63]) {
      expect(validateExpr({ op: "sum", over: "requests[0].body.a", each: f(n) }, shape).ok, String(n)).toBe(true);
      expect(staticLimitProblem(f(n))).toBeUndefined();
    }
  });
  for (const n of [45, 47, 49, 51, 53, 63]) {
    it(`sum over 1000 elements, each-expression of ${n} nodes`, () => {
      const r = both({ op: "sum", over: "requests[0].body.a", each: f(n) }, world(1000, 0));
      expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
    });
  }
  // add(sum(a, each = 49 nodes), sum(b, each = 1 node)): the total is 49 003 + len(b) node visits under one step per visit.
  for (const lenB of [996, 997, 998, 999]) {
    it(`exact step boundary: second aggregate over ${lenB} elements`, () => {
      const e = { op: "add", args: [{ op: "sum", over: "requests[0].body.a", each: f(49) }, { op: "sum", over: "requests[0].body.b", each: { op: "lit", value: 1 } }] };
      const r = both(e, world(1000, lenB));
      expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
    });
  }
  it("count with a where-expression of 51 nodes under a 1000-element array", () => {
    const e = { op: "count", over: "requests[0].body.a", where: { op: "gt", left: f(49), right: { op: "lit", value: 0 } } };
    const r = both(e, world(1000, 0));
    expect(r.runtime, JSON.stringify(r)).toEqual(r.evaluator);
  });
});