// Task 5.3: the evaluator's own expression evaluator against the shared golden vectors (data only).
// Obtained under the provisional transition (R21.22). The vectors are read as files; no runtime module is imported.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluate } from "../src/expr/evaluate.js";
import type { DerivedDecl, EvalResult, LookupTable } from "../src/expr/types.js";
import type { Json } from "../src/json.js";

interface GoldenCase {
  id: string;
  input?: Json;
  derived?: DerivedDecl[];
  tables?: LookupTable[];
  expr: unknown;
  expect: { ok: true; value: Json } | { ok: false; error: { code: string; at: string; cause?: string } };
}
interface GoldenFile { input: Json; derived: DerivedDecl[]; tables: LookupTable[]; cases: GoldenCase[] }

const path = new URL("../../../packages/analyzer/test-vectors/expr-evaluation.json", import.meta.url);
const golden = JSON.parse(readFileSync(path, "utf8")) as GoldenFile;

describe("independent evaluator against the shared golden vectors (R4.6, R14.4)", () => {
  it("loads a non-trivial vector set", () => {
    expect(golden.cases.length).toBeGreaterThan(100);
  });
  for (const c of golden.cases) {
    it(c.id, () => {
      const got: EvalResult = evaluate(c.expr, {
        input: c.input ?? golden.input,
        derived: c.derived ?? golden.derived,
        tables: c.tables ?? golden.tables,
      });
      if (c.expect.ok) {
        expect(got).toEqual({ ok: true, value: c.expect.value });
      } else {
        expect(got.ok).toBe(false);
        if (!got.ok) {
          expect(got.error.code).toBe(c.expect.error.code);
          expect(got.error.at).toBe(c.expect.error.at);
          if (c.expect.error.cause !== undefined) expect(got.error.cause).toBe(c.expect.error.cause);
        }
      }
    });
  }
});

describe("totality of the independent evaluator", () => {
  const ctx = { input: {}, derived: [], tables: [] };
  it("returns an error object for non-AST values and never throws", () => {
    for (const bad of [undefined, null, 5, "x", [], {}, { op: 1 }, { op: "lit" }, { op: "lit", value: 1.5 }]) {
      const r = evaluate(bad, ctx);
      expect(r.ok).toBe(false);
    }
  });
  it("does not return negative zero", () => {
    const r = evaluate({ op: "mul", args: [{ op: "lit", value: 0 }, { op: "lit", value: -4 }] }, ctx);
    expect(r.ok && Object.is(r.value, -0)).toBe(false);
  });
});
