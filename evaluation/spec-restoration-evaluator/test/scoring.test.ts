// Task 5.6: two-axis scoring and the report. Synthetic data only (obtained under the provisional transition (R21.22)).
import { describe, expect, it } from "vitest";
import { scoreUnits, type Report, type ScoringInput, type ScoringOutcome } from "../src/score/scoring.js";
import { big, claim, facts, gt, inp, input, lit, qtyPath, small, step, unit } from "./scoreFixtures.js";

const ok = (o: ScoringOutcome): Report => {
  if (o.status !== "scored") throw new Error(`refused: ${JSON.stringify(o.errors)}`);
  return o.report;
};
const bigRef = step(201, [{ path: "data.total", value: 2000 }, { path: "data.order_id", value: { $type: "integer" } }]);

describe("axis scoring (R14.1, R14.3, R14.5, R14.6)", () => {
  it("correct: status and every reference field equal (type-only and masked fields accepted)", () => {
    const r = ok(scoreUnits(input([unit("U1", 20, bigRef)], [big(), small()])));
    expect(r.units[0]?.axisA.score).toBe("correct");
    expect(r.units[0]?.axisB.score).toBe("correct");
    expect(r.axisA).toMatchObject({ correct: 1, incorrect: 0, uncovered: 0, baselineNotCovered: 0, denominator: 1 });
    expect(r.axisB).toMatchObject({ correct: 1, denominator: 1 });
  });
  it("incorrect: an applying Claim whose value, status or a missing field differs", () => {
    const wrongValue = step(201, [{ path: "data.total", value: 2001 }]);
    const wrongStatus = step(200, [{ path: "data.total", value: 2000 }]);
    const missingField = step(201, [{ path: "data.total", value: 2000 }, { path: "data.absent", value: 1 }]);
    for (const ref of [wrongValue, wrongStatus, missingField]) {
      const r = ok(scoreUnits(input([unit("U1", 20, ref)], [big()])));
      expect([r.units[0]?.axisA.score, r.units[0]?.axisB.score]).toEqual(["incorrect", "incorrect"]);
    }
  });
  it("exact comparison: a string \"2000\" or true is not the integer 2000, and a type-only matcher refuses a string", () => {
    const strClaim = claim("s-r1", gt(inp(qtyPath), lit(0)), lit(201), [{ path: "data.total", value: lit("2000") }, { path: "data.code", value: lit("7") }]);
    expect(ok(scoreUnits(input([unit("U1", 1, step(201, [{ path: "data.total", value: 2000 }]))], [strClaim]))).units[0]?.axisB.score).toBe("incorrect");
    expect(ok(scoreUnits(input([unit("U1", 1, step(201, [{ path: "data.code", value: { $type: "integer" } }]))], [strClaim]))).units[0]?.axisB.score).toBe("incorrect");
  });
  it("a masked (non-deterministic) field needs to be present but its value is free; a missing one is still incorrect", () => {
    const diff = claim("d-r1", gt(inp(qtyPath), lit(0)), lit(201), [{ path: "data.order_id", value: lit(999) }]);
    const none = claim("n-r1", gt(inp(qtyPath), lit(0)), lit(201), []);
    const ref = step(201, [{ path: "data.order_id", value: 1 }]);
    expect(ok(scoreUnits(input([unit("U1", 1, ref)], [diff]))).units[0]?.axisA.score).toBe("correct");
    expect(ok(scoreUnits(input([unit("U1", 1, ref)], [none]))).units[0]?.axisA.score).toBe("incorrect");
  });
  it("a conflicting status or field is correct on neither axis", () => {
    const a = claim("a-r1", gt(inp(qtyPath), lit(0)), lit(201), [{ path: "data.total", value: lit(2000) }]);
    const b = claim("b-r1", gt(inp(qtyPath), lit(0)), lit(201), [{ path: "data.total", value: lit(1) }]);
    const r = ok(scoreUnits(input([unit("U1", 1, step(201, [{ path: "data.total", value: 2000 }]))], [a, b])));
    expect([r.units[0]?.axisA.score, r.units[0]?.axisB.score]).toEqual(["incorrect", "incorrect"]);
    expect(r.units[0]?.conflicting).toEqual(["0:data.total"]);
  });
  it("uncovered with no_applying_claim stays in the denominator of both axes and is never correct (R14.6)", () => {
    const r = ok(scoreUnits(input([unit("U1", 5, bigRef)], [big()])));
    expect(r.units[0]).toMatchObject({ axisA: { score: "uncovered", reasonCode: "no_applying_claim" }, axisB: { score: "uncovered", reasonCode: "no_applying_claim" } });
    expect(r.axisA).toMatchObject({ uncovered: 1, denominator: 1, correct: 0 });
    expect(r.axisB.uncoveredByReason).toEqual({ no_applying_claim: 1, fixture_not_reproducible: 0, unsupported_request_form: 0 });
  });
  it("a unit whose claims are all unevaluable is uncovered and carries the recorded reason (R14.4 (d))", () => {
    const missing = claim("m-r1", gt(inp("requests[0].body.nope"), lit(1)), lit(200));
    const r = ok(scoreUnits(input([unit("U1", 5, bigRef)], [missing])));
    expect(r.units[0]?.axisB.score).toBe("uncovered");
    expect(r.units[0]?.notApplyingWithReason).toEqual([{ claimRevisionId: "m-r1", reason: "input_missing", where: "condition" }]);
  });
});

describe("baseline_not_covered (R14.2)", () => {
  it("is excluded from the axis A numerator and denominator, listed by id, never inferred; axis B is scored", () => {
    const u2 = unit("U2", 20, bigRef, { axisA: { kind: "absent" } });
    const r = ok(scoreUnits(input([unit("U1", 20, bigRef), u2], [big()])));
    expect(r.axisA).toMatchObject({ correct: 1, denominator: 1, baselineNotCovered: 1, baselineNotCoveredUnitIds: ["U2"] });
    expect(r.axisB).toMatchObject({ correct: 2, denominator: 2, baselineNotCovered: 0 });
    expect(r.units[1]?.axisA).toEqual({ score: "baseline_not_covered" });
  });
});

describe("independent axes from the same Prediction; Approved_Divergence list (R14.7, R14.8)", () => {
  const legacy = step(201, [{ path: "data.total", value: 2000 }]);
  const target = step(400, [{ path: "data.error", value: "Invalid request" }]);
  const div = (id: string, over = {}) => unit(id, 20, target, { axisA: { kind: "present", steps: [legacy] }, approvedDivergenceDecisionId: `MD-${id}`, ...over });
  it("a Prediction that matches only the legacy response scores A correct and B incorrect; the reverse for the target", () => {
    const legacyClaim = claim("l-r1", gt(inp(qtyPath), lit(0)), lit(201), [{ path: "data.total", value: lit(2000) }]);
    const targetClaim = claim("t-r1", gt(inp(qtyPath), lit(0)), lit(400), [{ path: "data.error", value: lit("Invalid request") }]);
    const a = ok(scoreUnits(input([div("D1")], [legacyClaim])));
    expect([a.units[0]?.axisA.score, a.units[0]?.axisB.score]).toEqual(["correct", "incorrect"]);
    const b = ok(scoreUnits(input([div("D1")], [targetClaim])));
    expect([b.units[0]?.axisA.score, b.units[0]?.axisB.score]).toEqual(["incorrect", "correct"]);
    expect(b.approvedDivergences).toEqual([{ unitId: "D1", decisionId: "MD-D1", axisAScore: "incorrect", axisBScore: "correct", axisAReference: [legacy], axisBReference: [target] }]);
  });
  it("a unit without a decision is not in the divergence list", () => {
    expect(ok(scoreUnits(input([unit("U1", 20, bigRef)], [big()]))).approvedDivergences).toEqual([]);
  });
  it("the report carries no merged score key", () => {
    const text = JSON.stringify(ok(scoreUnits(input([unit("U1", 20, bigRef)], [big()]))));
    expect(text).not.toMatch(/merged|combined|overall|total_score|totalScore/i);
  });
});

describe("reason codes and evaluation limitations (R14.13 to R14.15)", () => {
  const lim = (id: string, code: "fixture_not_reproducible" | "unsupported_request_form") => unit(id, 20, bigRef, { limitation: code });
  it("limited units are uncovered with their own code, stay in the denominator and are listed", () => {
    const r = ok(scoreUnits(input([lim("L1", "fixture_not_reproducible"), lim("L2", "unsupported_request_form"), unit("U3", 5, bigRef)], [big()])));
    expect(r.axisB.uncoveredByReason).toEqual({ no_applying_claim: 1, fixture_not_reproducible: 1, unsupported_request_form: 1 });
    expect(r.axisA).toMatchObject({ uncovered: 3, denominator: 3 });
    expect(r.evaluationLimitations).toEqual([{ unitId: "L1", reasonCode: "fixture_not_reproducible" }, { unitId: "L2", reasonCode: "unsupported_request_form" }]);
    expect(r.units.find((u) => u.unitId === "L1")?.axisB).toEqual({ score: "uncovered", reasonCode: "fixture_not_reproducible" });
  });
  it("a limited unit is never scored incorrect, even when a Claim applies", () => {
    const r = ok(scoreUnits(input([lim("L1", "unsupported_request_form")], [big()])));
    expect(r.axisB.incorrect).toBe(0);
  });
  it("an empty limitations section is present when nothing is limited", () => {
    expect(ok(scoreUnits(input([unit("U1", 20, bigRef)], [big()]))).evaluationLimitations).toEqual([]);
  });
  it("flags the Mock_Provider identity so the result is not read as evidence of AI capability, and the label is fixed", () => {
    const m = ok(scoreUnits(input([unit("U1", 20, bigRef)], [big()], { providerIsMock: true })));
    expect(m.provider).toEqual({ isMock: true, notEvidenceOfAiCapability: true });
    expect(m.label).toBe("Spec_Restoration_Evaluation");
    expect(ok(scoreUnits(input([unit("U1", 20, bigRef)], [big()], { providerIsMock: false }))).provider).toEqual({ isMock: false, notEvidenceOfAiCapability: false });
  });
});

describe("four facts per applying Claim revision and the no-supporting-evidence list (R6.10, R6.13, R14.10)", () => {
  const ev = (id: string, kind: "source" | "experiment", outcome: "supports" | "contradicts" | "inconclusive") => ({ id, kind, outcome });
  it("reports Origin, source status, experiment status and Approval as four separate fields with the Evidence ids, contradiction in the same entry", () => {
    const inp1 = input([unit("U1", 20, bigRef)], [big()], { claimFacts: [facts("clm-0001-r1", {
      origin: "ai-inferred", approval: "approved",
      evidence: [ev("ev-2", "source", "supports"), ev("ev-1", "experiment", "supports"), ev("ev-3", "experiment", "contradicts"), ev("ev-4", "source", "inconclusive")],
    })] });
    const c = ok(scoreUnits(inp1)).units[0]?.applyingClaims[0];
    expect(c).toEqual({
      claimRevisionId: "clm-0001-r1", origin: "ai-inferred", sourceEvidenceStatus: "supported", experimentEvidenceStatus: "mixed", approvalStatus: "approved",
      supportingEvidenceIds: ["ev-1", "ev-2"], contradictingEvidenceIds: ["ev-3"],
    });
  });
  it("lists applying revisions without a supported status of either kind, regardless of Approval and Origin", () => {
    for (const approval of ["none", "approved", "rejected", "needs_changes"] as const) {
      for (const origin of ["ai-inferred", "human-authored"] as const) {
        const i = input([unit("U1", 20, bigRef)], [big()], { claimFacts: [facts("clm-0001-r1", { approval, origin, evidence: [ev("e1", "source", "contradicts"), ev("e2", "experiment", "inconclusive")] })] });
        const r = ok(scoreUnits(i));
        expect(r.units[0]?.applyingClaimsWithoutSupportingEvidence).toEqual(["clm-0001-r1"]);
        expect(r.applyingClaimsWithoutSupportingEvidence).toEqual(["clm-0001-r1"]);
      }
    }
  });
  it("a revision with one supported status is not in the list; a revision that does not apply is not reported", () => {
    const i = input([unit("U1", 20, bigRef)], [big(), small()], { claimFacts: [facts("clm-0001-r1", { evidence: [ev("e1", "experiment", "supports")] }), facts("clm-0002-r1")] });
    const r = ok(scoreUnits(i));
    expect(r.units[0]?.applyingClaimsWithoutSupportingEvidence).toEqual([]);
    expect(r.units[0]?.applyingClaims.map((c) => c.claimRevisionId)).toEqual(["clm-0001-r1"]);
  });
});

describe("invalid scoring input is refused, never scored", () => {
  const base = (): ScoringInput => input([unit("U1", 20, bigRef)], [big()]);
  const code = (i: ScoringInput): string[] => { const o = scoreUnits(i); return o.status === "refused" ? o.errors.map((e) => e.code) : ["SCORED"]; };
  it("unknown matcher in the axis B reference", () => {
    expect(code(input([unit("U1", 20, step(201, [{ path: "data.x", value: { $regex: "a" } }]))], [big()]))).toEqual(["unknown_matcher"]);
  });
  it("an observed value on axis A that looks like a matcher is a literal and not refused", () => {
    expect(code(input([unit("U1", 20, bigRef, { axisA: { kind: "present", steps: [step(201, [{ path: "data.x", value: { $regex: "a" } }])] } })], [big()]))).toEqual(["SCORED"]);
  });
  it("missing, unknown or duplicate Claim facts, duplicate units, empty references, bad mask path, no units", () => {
    expect(code({ ...base(), claimFacts: [] })).toEqual(["claim_facts_missing"]);
    expect(code({ ...base(), claimFacts: [facts("clm-0001-r1"), facts("zzz")] })).toEqual(["claim_facts_unknown"]);
    expect(code({ ...base(), claimFacts: [facts("clm-0001-r1"), facts("clm-0001-r1")] })).toEqual(["duplicate_claim_facts"]);
    expect(code(input([unit("U1", 20, bigRef), unit("U1", 20, bigRef)], [big()]))).toEqual(["duplicate_unit"]);
    expect(code(input([unit("U1", 20, bigRef, { axisB: { steps: [] } })], [big()]))).toEqual(["empty_reference"]);
    expect(code({ ...base(), nonDeterministicFields: ["data..x"] })).toEqual(["bad_mask_path"]);
    expect(code({ ...base(), units: [] })).toEqual(["no_units"]);
    expect(code({ ...base(), claimFacts: [facts("clm-0001-r1", { evidence: [{ id: "e", kind: "source", outcome: "supports" }, { id: "e", kind: "experiment", outcome: "supports" }] })] })).toEqual(["duplicate_evidence"]);
  });
  it("a refusal contains no report and no score", () => {
    const o = scoreUnits({ ...base(), claimFacts: [] });
    expect(o).not.toHaveProperty("report");
    expect(o).not.toHaveProperty("reportJson");
  });
});

describe("determinism (R14.12)", () => {
  it("gives byte-identical output for identical input and for any unit order, with no timestamp, pid or host path", () => {
    const units = [unit("U3", 20, bigRef), unit("U1", 5, bigRef), unit("U2", 20, bigRef, { axisA: { kind: "absent" } })];
    const a = scoreUnits(input(units, [big(), small()]));
    const b = scoreUnits(input([...units].reverse(), [big(), small()]));
    if (a.status !== "scored" || b.status !== "scored") throw new Error("not scored");
    expect(a.reportJson).toBe(b.reportJson);
    expect(a.reportJson).not.toMatch(/\d{4}-\d{2}-\d{2}T|\\\\|[A-Za-z]:[\\/]|\/home\/|\/in\/|pid/);
  });
});
