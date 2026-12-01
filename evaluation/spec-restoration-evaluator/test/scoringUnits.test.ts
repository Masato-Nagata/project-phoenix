// Tests of the UnitSource -> ScoringUnit conversion and the human design decisions (a) to (d) (M5-3a-resume, R21.22).
// Synthetic, fictional data only.
import { describe, expect, it } from "vitest";
import { buildUnitSources, parseBaselineUnits, parseDecisionEntries, parseGroundTruthUnits } from "../src/inputs/realViews.js";
import { buildScoringUnits } from "../src/inputs/scoringUnits.js";
import { scoreUnits, type Report } from "../src/score/scoring.js";
import { claim, gt, inp, input, lit } from "./scoreFixtures.js";
const GT_BODY = { data: { total: 9, id: { $type: "integer" }, msg: "x" } };
const gtRaw = () => ({
  meta: { authoring: { status: "approved" }, non_deterministic_fields: ["data.id"] },
  boundary_cases: [{ id: "BC-001" }, { id: "BC-002" }],
  scenarios: [
    { id: "SCN-001", defect_candidates: ["DC-001"], steps: [
      { id: "a", role: "setup", request: { method: "POST", path: "/p", body: { qty: 3 } } },
      { id: "b", role: "action", request: { method: "POST", path: "/o", body: { qty: 3 } } },
    ], expected_specification: { step_expectations: { b: { status: 201, fields: { "data.total": 9, "data.id": { $type: "integer" }, "data.msg": "x" } } } } },
    { id: "SCN-002", steps: [{ id: "a", role: "action", request: { method: "GET", path: "/q" } }],
      expected_specification: { step_expectations: { a: { status: 200, fields: { "data.flag": null } } } } },
  ],
});
const baseRaw = () => ({
  scenarios: [
    { id: "SCN-001", observed_legacy_behavior: { steps: [
      { step: "a", role: "setup", request: { method: "POST", path: "/p", body: { qty: 3 } }, response: { status: 201, body: { data: { id: 7 } } } },
      { step: "b", role: "action", request: { method: "POST", path: "/o", body: { qty: 3 } }, response: { status: 201, body: { data: { total: 8, id: 1 } } } },
    ] } },
    { id: "SCN-002", observed_legacy_behavior: { steps: [{ step: "a", role: "action", request: { method: "GET", path: "/q", body: null }, response: { status: 200, body: { data: {} } } }] } },
  ],
  boundary_cases: [{ id: "BC-001", observed: null }, { id: "BC-002", observed: { status: 200, body: {} } }], approved_divergences: { count: 1, items: [{ scenario: "SCN-001", decision_id: "MD-001", defect_candidates: ["DC-001"] }] },
});
const decRaw = () => ({ decisions: [{ id: "MD-001", scenario: "SCN-001", decision: "follow_expected_specification", defect_candidates: ["DC-001"] }] });
function units(g: unknown = gtRaw(), b: unknown = baseRaw(), d: unknown = decRaw()) {
  const a = parseGroundTruthUnits(g); const c = parseBaselineUnits(b); const e = parseDecisionEntries(d);
  if (!a.ok || !c.ok || !e.ok) throw new Error("parse");
  const j = buildUnitSources(a.value, c.value, e.value);
  if (!j.ok) throw new Error("join");
  return { sources: j.value, notices: j.notices, nd: a.value.nonDeterministicFields, built: buildScoringUnits(j.value) };
}
const claimWith = (step: number | "last", total: number, id = 1) => claim("clm-0001-r1", gt({ op: "input", path: "requests[1].body.qty" }, lit(0)), lit(201), [{ path: "data.total", value: lit(total) }, { path: "data.id", value: lit(id) }], step);
function score(us: ReturnType<typeof units>, claims = [claimWith("last", 8)]): Report {
  if (!us.built.ok) throw new Error("not built");
  const o = scoreUnits(input(us.built.value, claims, { nonDeterministicFields: us.nd }));
  if (o.status !== "scored") throw new Error(`not scored ${JSON.stringify(o.errors)}`);
  return o.report;
}
describe("(c) requests keep every recorded step; (a) setup is not a scoring target", () => {
  it("requests hold the setup step first, in order, and the scored step keeps its position", () => {
    const u = units();
    expect(u.sources[0]?.requestInputs).toEqual({ requests: [{ method: "POST", path: "/p", body: { qty: 3 } }, { method: "POST", path: "/o", body: { qty: 3 } }] });
    if (!u.built.ok) throw new Error("built");
    const s1 = u.built.value.find((x) => x.unitId === "SCN-001");
    expect(s1?.axisB.steps.map((s) => s.stepIndex)).toEqual([1]);
    expect(s1?.axisA.kind === "present" ? s1.axisA.steps.map((s) => s.stepIndex) : []).toEqual([1]);
    expect(s1?.recordedStepCount).toBe(2);
    expect(JSON.stringify(s1?.requestInputs)).toContain("/p");
  });
  it("`last` resolves against all recorded steps (setup included); an explicit number is a position in that full list", () => {
    const u = units();
    expect(score(u, [claimWith("last", 8)]).units.find((x) => x.unitId === "SCN-001")?.axisA.score).toBe("correct");
    expect(score(u, [claimWith(1, 8)]).units.find((x) => x.unitId === "SCN-001")?.axisA.score).toBe("correct");
    expect(score(u, [claimWith(0, 8)]).units.find((x) => x.unitId === "SCN-001")?.axisA.score).toBe("incorrect");
  });
  it("a unit with no step that has an expectation is refused, not scored", () => {
    const g = gtRaw() as { scenarios: { expected_specification: { step_expectations: Record<string, unknown> } }[] };
    g.scenarios[0]!.expected_specification.step_expectations = {};
    const a = units(g);
    expect(a.built.ok).toBe(false);
  });
});
describe("(b) axis A and B use the same paths with independent values", () => {
  it("the path lists are equal; axis A holds observed values, never Ground_Truth values", () => {
    const u = units();
    if (!u.built.ok) throw new Error("built");
    const s1 = u.built.value.find((x) => x.unitId === "SCN-001");
    const a = s1?.axisA.kind === "present" ? s1.axisA.steps[0]?.fields : undefined;
    const b = s1?.axisB.steps[0]?.fields;
    expect(a?.map((f) => f.path)).toEqual(b?.map((f) => f.path));
    expect(a).toEqual([{ path: "data.id", value: 1 }, { path: "data.msg", absent: true }, { path: "data.total", value: 8 }]);
    expect(b?.map((f) => ("value" in f ? f.value : "absent"))).toEqual([{ $type: "integer" }, "x", 9]);
    expect(JSON.stringify(a)).not.toContain("$type");
    expect(s1?.axisA.kind === "present" ? s1.axisA.steps[0]?.status : undefined).toBe(201);
  });
  it("the same Prediction scores differently on the two axes (A observed 8, B expected 9)", () => {
    const r = score(units(), [claimWith("last", 8)]).units.find((x) => x.unitId === "SCN-001");
    // Prediction: total 8, id 1, no msg. Axis A observed matches it; axis B expects total 9 and msg "x".
    expect([r?.axisA.score, r?.axisB.score]).toEqual(["correct", "incorrect"]);
  });
});
describe("absent is not null", () => {
  it("an observed absent field is correct only when the Prediction gives no value there", () => {
    const u = units();
    const withMsg = claim("clm-0001-r1", gt(inp("requests[1].body.qty"), lit(0)), lit(201), [{ path: "data.total", value: lit(8) }, { path: "data.id", value: lit(1) }, { path: "data.msg", value: lit("x") }], "last");
    const without = claimWith("last", 8);
    expect(score(u, [without]).units.find((x) => x.unitId === "SCN-001")?.axisA.score).toBe("correct");
    expect(score(u, [withMsg]).units.find((x) => x.unitId === "SCN-001")?.axisA.score).toBe("incorrect");
  });
  it("an observed null is a value: a Prediction of null is correct, no Prediction is incorrect", () => {
    const g = gtRaw() as { scenarios: { expected_specification: { step_expectations: Record<string, unknown> } }[] };
    const b = baseRaw() as { scenarios: { observed_legacy_behavior: { steps: { response: { body: unknown } }[] } }[] };
    b.scenarios[1]!.observed_legacy_behavior.steps[0]!.response.body = { data: { flag: null } };
    const u = units(g, b);
    if (!u.built.ok) throw new Error("built");
    const s2 = u.built.value.find((x) => x.unitId === "SCN-002");
    expect(s2?.axisA.kind === "present" ? s2.axisA.steps[0]?.fields : undefined).toEqual([{ path: "data.flag", value: null }]);
    const cNull = claim("clm-0002-r1", lit(true), lit(200), [{ path: "data.flag", value: lit(null) }], "last");
    const cNone = claim("clm-0003-r1", lit(true), lit(200), [], "last");
    expect(score(u, [cNull]).units.find((x) => x.unitId === "SCN-002")?.axisA.score).toBe("correct");
    expect(score(u, [cNone]).units.find((x) => x.unitId === "SCN-002")?.axisA.score).toBe("incorrect");
    // and with the flag missing from the body, the roles swap: absent needs no value
    const u2 = units();
    expect(score(u2, [cNone]).units.find((x) => x.unitId === "SCN-002")?.axisA.score).toBe("correct");
    expect(score(u2, [cNull]).units.find((x) => x.unitId === "SCN-002")?.axisA.score).toBe("incorrect");
  });
  it("an `absent` reference on axis B is refused", () => {
    const u = units();
    if (!u.built.ok) throw new Error("built");
    const bad = u.built.value.map((x) => (x.unitId === "SCN-001" ? { ...x, axisB: { steps: [{ status: 201, stepIndex: 1, fields: [{ path: "data.total", absent: true as const }] }] } } : x));
    const o = scoreUnits(input(bad, [claimWith("last", 8)]));
    expect(o.status === "refused" && o.errors.some((e) => e.code === "absent_in_axis_b")).toBe(true);
  });
});
describe("(d) baseline_not_covered, limitation, denominators, reason codes", () => {
  it("a boundary case without a Baseline observation: axis A baseline_not_covered (listed), axis B uncovered with the limitation code, limitation kept", () => {
    const r = score(units());
    const bc1 = r.units.find((x) => x.unitId === "BC-001");
    expect([bc1?.axisA.score, bc1?.axisB.score, bc1?.axisB.reasonCode]).toEqual(["baseline_not_covered", "uncovered", "fixture_not_reproducible"]);
    expect(r.axisA.baselineNotCoveredUnitIds).toEqual(["BC-001"]);
    expect(r.evaluationLimitations.map((l) => l.unitId)).toEqual(["BC-001", "BC-002"]);
  });
  it("a boundary case with an observation is uncovered with the limitation code on both axes (never incorrect)", () => {
    const bc2 = score(units()).units.find((x) => x.unitId === "BC-002");
    expect([bc2?.axisA.score, bc2?.axisA.reasonCode, bc2?.axisB.score, bc2?.axisB.reasonCode]).toEqual(["uncovered", "fixture_not_reproducible", "uncovered", "fixture_not_reproducible"]);
  });
  it("denominators and reason-code counts add up on both axes", () => {
    const r = score(units());
    expect(r.axisA.denominator).toBe(r.units.length - 1);
    expect(r.axisB.denominator).toBe(r.units.length);
    for (const s of [r.axisA, r.axisB]) {
      expect(s.correct + s.incorrect + s.uncovered + s.baselineNotCovered).toBe(r.units.length);
      expect(s.uncoveredByReason.fixture_not_reproducible + s.uncoveredByReason.unsupported_request_form + s.uncoveredByReason.no_applying_claim).toBe(s.uncovered);
    }
    expect(r.axisB.uncoveredByReason.fixture_not_reproducible).toBe(2);
    expect(r.axisA.uncoveredByReason.fixture_not_reproducible).toBe(1);
  });
  it("axis B does not depend on the Baseline: removing the observation of a scenario step is refused at the join, not turned into a score", () => {
    const b = baseRaw() as { scenarios: { observed_legacy_behavior: { steps: unknown[] } }[] };
    b.scenarios[0]!.observed_legacy_behavior.steps.pop();
    expect(() => units(gtRaw(), b)).toThrow("join");
  });
  it("an empty reference is refused for a unit that is not a limited boundary case", () => {
    const u = units();
    if (!u.built.ok) throw new Error("built");
    const bad = u.built.value.map((x) => (x.unitId === "SCN-002" ? { ...x, axisB: { steps: [] } } : x));
    const o = scoreUnits(input(bad, [claimWith("last", 8)]));
    expect(o.status === "refused" && o.errors.some((e) => e.code === "empty_reference")).toBe(true);
  });
  it("an invalid field path in the Ground_Truth is a conversion issue, not a limitation", () => {
    const g = gtRaw() as { scenarios: { expected_specification: { step_expectations: { b: { fields: Record<string, unknown> } } } }[] };
    g.scenarios[0]!.expected_specification.step_expectations.b.fields["data..x"] = 1;
    const u = units(g);
    expect(u.built.ok).toBe(false);
  });
});
describe("approved divergence", () => {
  it("only the unit with a decided follow decision is listed, with both references", () => {
    const r = score(units());
    expect(r.approvedDivergences.map((d) => [d.unitId, d.decisionId])).toEqual([["SCN-001", "MD-001"]]);
    expect(r.approvedDivergences[0]?.axisAReference?.[0]?.stepIndex).toBe(1);
  });
});
void GT_BODY;
