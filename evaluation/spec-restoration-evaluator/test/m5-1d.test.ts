// M5-1d additions (obtained under the provisional transition (R21.22)). Synthetic values only.
//  * human design decisions for the evaluation stage: elem outside an aggregate, nested aggregates, lookup order, elem path
//  * validation stage keeps refusing what validation must refuse
//  * Ground_Truth units with variants (Spec: a scenario with variants is replaced by its variants as units)
import { describe, expect, it } from "vitest";
import { evaluate } from "../src/expr/evaluate.js";
import { firstStructuralProblem, firstValidationProblem } from "../src/expr/validate.js";
import { checkDocumentConsistency, GROUND_TRUTH_APPROVED_STATUS, parseBaseline, parseDecisions, parseGroundTruth } from "../src/inputs/contracts.js";

const ctx = { input: { requests: [{ body: { nums: [1, 2, 3], items: [{ qty: 2 }] } }] }, derived: [], tables: [{ name: "t1", entries: [{ key: "a", value: 7 }] }] };

describe("evaluation stage (human decisions of M5-1d)", () => {
  it("elem outside an aggregate is a run-time unknown_reference, also inside is_type", () => {
    expect(evaluate({ op: "elem", path: "x" }, ctx)).toEqual({ ok: false, error: { code: "unknown_reference", at: "" } });
    expect(evaluate({ op: "is_type", ref: { op: "elem", path: "" }, type: "int" }, ctx)).toEqual({ ok: false, error: { code: "unknown_reference", at: "/ref" } });
  });
  it("a nested aggregate is evaluated, not refused", () => {
    const e = { op: "sum", over: "requests[0].body.nums", each: { op: "count", over: "requests[0].body.nums" } };
    expect(evaluate(e, ctx)).toEqual({ ok: true, value: 9 });
  });
  it("a missing table is reported before the key is evaluated", () => {
    expect(evaluate({ op: "lookup", table: "none", key: { op: "input", path: "requests[0].body.nope" } }, ctx)).toEqual({ ok: false, error: { code: "unknown_reference", at: "" } });
    expect(evaluate({ op: "lookup", table: "t1", key: { op: "input", path: "requests[0].body.nope" } }, ctx)).toEqual({ ok: false, error: { code: "input_missing", at: "/key" } });
  });
  it("an elem path that starts with an index is invalid_expression, in every position", () => {
    const e = { op: "sum", over: "requests[0].body.nums", each: { op: "elem", path: "[0]" } };
    expect(evaluate(e, ctx)).toEqual({ ok: false, error: { code: "invalid_expression", at: "/each", cause: "structural" } });
    expect(evaluate({ op: "elem", path: "[0]" }, ctx)).toEqual({ ok: false, error: { code: "invalid_expression", at: "", cause: "structural" } });
  });
});

describe("validation stage still refuses (not relaxed)", () => {
  const nested = { op: "sum", over: "a", each: { op: "count", over: "b" } };
  it("refuses elem outside an aggregate and nested aggregates, with the node pointer", () => {
    expect(firstValidationProblem({ op: "add", args: [{ op: "lit", value: 1 }, { op: "elem", path: "" }] })).toBe("/args/1");
    expect(firstValidationProblem({ op: "is_type", ref: { op: "elem", path: "" }, type: "int" })).toBe("/ref");
    expect(firstValidationProblem(nested)).toBe("/each");
    expect(firstValidationProblem({ op: "count", over: "a", where: { op: "gt", left: { op: "sum", over: "b", each: { op: "elem", path: "" } }, right: { op: "lit", value: 0 } } })).toBe("/where/left");
  });
  it("the evaluation-stage check does not refuse them", () => {
    expect(firstStructuralProblem(nested, "")).toBeUndefined();
    expect(firstStructuralProblem({ op: "elem", path: "x" }, "")).toBeUndefined();
  });
  it("accepts a valid aggregate", () => expect(firstValidationProblem({ op: "sum", over: "a", each: { op: "elem", path: "q" } })).toBeUndefined());
});

describe("Ground_Truth units with variants", () => {
  const gt = (scenarios: unknown) => ({
    schema_version: 1,
    meta: { kind: "expected_specification", non_deterministic_fields: ["a.b"], authoring: { status: "approved" } },
    boundary_cases: [],
    scenarios,
  });
  const baseline = (ids: string[]) => ({
    schema_version: 1, kind: "ground_truth_conformance_of_legacy_app", inputs: { non_deterministic_fields: ["a.b"] },
    approved_divergences: { count: 0, items: [] }, scenarios: ids.map((id) => ({ id, classification: "match" })), boundary_cases: [],
  });
  const decisions = { schema_version: 1, allowed_decisions: ["follow_expected_specification", "pending"], decisions: [] };
  const run = (g: unknown, b: unknown) => checkDocumentConsistency(parseGroundTruth(g), parseBaseline(b), parseDecisions(decisions), GROUND_TRUTH_APPROVED_STATUS);
  const g = gt([{ id: "u-1" }, { id: "u-2", variants: [{ id: "u-2-a" }, { id: "u-2-b" }] }]);
  it("a scenario with variants is replaced by its variants as units", () => {
    expect(run(g, baseline(["u-1", "u-2-a", "u-2-b"]))).toEqual([]);
    expect(run(g, baseline(["u-1", "u-2"])).length).toBeGreaterThan(0);
    expect(run(g, baseline(["u-1", "u-2-a"])).length).toBeGreaterThan(0);
  });
  it("refuses empty, malformed or duplicate variants", () => {
    for (const s of [[{ id: "u-1", variants: [] }], [{ id: "u-1", variants: [{}] }], [{ id: "u-1", variants: "x" }], [{ id: "u-1" }, { id: "u-2", variants: [{ id: "u-1" }] }]]) {
      expect(parseGroundTruth(gt(s)).state).toBe("invalid");
    }
  });
});
