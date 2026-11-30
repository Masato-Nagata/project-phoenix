// M5-1c additions (obtained under the provisional transition (R21.22)). Synthetic values only.
//  * authoring status contract: meta.authoring.status, approved value "approved" (from the limited structure extraction)
//  * static limits are a validation-stage check (limits.ts); `evaluate` does not enforce them
import { describe, expect, it } from "vitest";
import { checkDocumentConsistency, GROUND_TRUTH_APPROVED_STATUS, parseBaseline, parseDecisions, parseGroundTruth, readAuthoringStatusField } from "../src/inputs/contracts.js";
import { evaluate } from "../src/expr/evaluate.js";
import { staticLimitProblem } from "../src/expr/limits.js";

const gt = (authoring: unknown) => ({
  schema_version: 1,
  meta: { kind: "expected_specification", non_deterministic_fields: ["a.b"], authoring },
  boundary_cases: [{ id: "b-1" }],
  scenarios: [{ id: "s-1" }],
});
const baseline = {
  schema_version: 1, kind: "ground_truth_conformance_of_legacy_app", inputs: { non_deterministic_fields: ["a.b"] },
  approved_divergences: { count: 0, items: [] }, scenarios: [{ id: "s-1", classification: "match" }], boundary_cases: [{ id: "b-1" }],
};
const decisions = { schema_version: 1, allowed_decisions: ["follow_expected_specification", "pending"], decisions: [] };
const check = (authoring: unknown) =>
  checkDocumentConsistency(parseGroundTruth(gt(authoring)), parseBaseline(baseline), parseDecisions(decisions), GROUND_TRUTH_APPROVED_STATUS);

describe("authoring status (meta.authoring.status)", () => {
  it("accepts the approved value", () => expect(check({ status: "approved", approved_by: "x", approved_at: "y" })).toEqual([]));
  it("refuses other management values, a missing field, and other shapes", () => {
    for (const a of [{ status: "draft" }, { status: "" }, { status: 1 }, {}, null, "approved", ["approved"], undefined]) {
      expect(check(a), JSON.stringify(a)).toContainEqual({ artifact: "ground_truth", kind: "input_invalid" });
    }
  });
  it("reads only the status field of meta.authoring", () => {
    expect(readAuthoringStatusField({ authoring: { status: "approved" } })).toBe("approved");
    expect(readAuthoringStatusField({ status: "approved" })).toBeUndefined();
  });
});

describe("static limits are a validation-stage check", () => {
  const chain = (n: number): unknown => (n <= 1 ? { op: "lit", value: true } : { op: "not", arg: chain(n - 1) });
  it("reports depth 13 and accepts depth 12", () => {
    expect(staticLimitProblem(chain(12))).toBeUndefined();
    expect(staticLimitProblem(chain(13))).toBe("depth_limit");
  });
  it("reports more than 200 nodes", () => {
    const lits = (n: number) => Array.from({ length: n }, () => ({ op: "lit", value: 1 }));
    const group = (k: number) => ({ op: "add", args: lits(k) });
    const make = (twoBig: boolean) => ({ op: "add", args: [...Array.from({ length: twoBig ? 11 : 12 }, () => group(14)), group(15), ...(twoBig ? [group(15)] : []), ...lits(3)] });
    expect(staticLimitProblem(make(false))).toBeUndefined();
    expect(staticLimitProblem(make(true))).toBe("node_limit");
  });
  it("evaluate does not enforce them (evaluation of a validated expression is not refused twice)", () => {
    const r = evaluate(chain(14), { input: {}, derived: [], tables: [] }); // depth 14 > 12, so only validation may refuse it
    expect(r).toEqual({ ok: true, value: false }); // 13 negations of true, evaluated without a limit check
  });
  it("does not treat non-objects as nodes", () => expect(staticLimitProblem(5)).toBeUndefined());
});
