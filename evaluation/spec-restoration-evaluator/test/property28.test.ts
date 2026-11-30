// Task 5.8. Property 28: Axes are scored independently from the same Prediction (R14.1, R14.3, R14.7, R14.8).
// Obtained under the provisional transition (R21.22). Synthetic, fictional data only; fixed seed.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scoreUnits, type Report, type RefStep, type ScoringUnit } from "../src/score/scoring.js";
import { claim, gt, inp, input, lit, qtyPath, unit } from "./scoreFixtures.js";

const SEED = 280028;
const statuses = [200, 201, 400, 409] as const;
const ref = (status: number, total: number): RefStep => ({ status, fields: [{ path: "data.total", value: total }] });
const refArb = fc.record({ status: fc.constantFrom(...statuses), total: fc.integer({ min: 0, max: 3 }) });
/** A Claim that always applies for qty 1 and predicts exactly (status, total). */
const predicting = (status: number, total: number) => claim("clm-0001-r1", gt(inp(qtyPath), lit(0)), lit(status), [{ path: "data.total", value: lit(total) }]);
const run = (u: ScoringUnit[], p: { status: number; total: number }): Report => {
  const o = scoreUnits(input(u, [predicting(p.status, p.total)]));
  if (o.status !== "scored") throw new Error("not scored");
  return o.report;
};
const expected = (p: { status: number; total: number }, r: { status: number; total: number }): "correct" | "incorrect" => (p.status === r.status && p.total === r.total ? "correct" : "incorrect");

describe("Property 28: independent axes from the same Prediction", () => {
  it("each axis equals exact comparison of the one Prediction with its own reference only", () => {
    fc.assert(fc.property(refArb, refArb, refArb, (p, a, b) => {
      const r = run([unit("U1", 1, ref(b.status, b.total), { axisA: { kind: "present", steps: [ref(a.status, a.total)] } })], p);
      expect(r.units[0]?.axisA.score).toBe(expected(p, a));
      expect(r.units[0]?.axisB.score).toBe(expected(p, b));
    }), { seed: SEED, numRuns: 400 });
  });
  it("changing the axis B reference never changes the axis A score, and the reverse", () => {
    fc.assert(fc.property(refArb, refArb, refArb, refArb, refArb, (p, a, b1, b2, a2) => {
      const mk = (ra: typeof a, rb: typeof b1) => run([unit("U1", 1, ref(rb.status, rb.total), { axisA: { kind: "present", steps: [ref(ra.status, ra.total)] } })], p).units[0];
      expect(mk(a, b1)?.axisA).toEqual(mk(a, b2)?.axisA);
      expect(mk(a, b1)?.axisB).toEqual(mk(a2, b1)?.axisB);
    }), { seed: SEED, numRuns: 400 });
  });
  it("swapping the two references swaps the two scores (same Prediction, symmetric treatment)", () => {
    fc.assert(fc.property(refArb, refArb, refArb, (p, a, b) => {
      const x = run([unit("U1", 1, ref(b.status, b.total), { axisA: { kind: "present", steps: [ref(a.status, a.total)] } })], p).units[0];
      const y = run([unit("U1", 1, ref(a.status, a.total), { axisA: { kind: "present", steps: [ref(b.status, b.total)] } })], p).units[0];
      expect(x?.axisA).toEqual(y?.axisB);
      expect(x?.axisB).toEqual(y?.axisA);
    }), { seed: SEED, numRuns: 300 });
  });
  it("Approved_Divergence: a Prediction that matches only the legacy response is A correct and B incorrect, and the reverse", () => {
    fc.assert(fc.property(refArb, refArb, (legacy, target) => {
      fc.pre(legacy.status !== target.status || legacy.total !== target.total);
      const u = unit("D1", 1, ref(target.status, target.total), { axisA: { kind: "present", steps: [ref(legacy.status, legacy.total)] }, approvedDivergenceDecisionId: "MD-001" });
      const onlyLegacy = run([u], legacy).approvedDivergences[0];
      const onlyTarget = run([u], target).approvedDivergences[0];
      expect([onlyLegacy?.axisAScore, onlyLegacy?.axisBScore]).toEqual(["correct", "incorrect"]);
      expect([onlyTarget?.axisAScore, onlyTarget?.axisBScore]).toEqual(["incorrect", "correct"]);
      expect(onlyLegacy?.decisionId).toBe("MD-001");
      expect(onlyLegacy?.axisAReference).toEqual([ref(legacy.status, legacy.total)]);
      expect(onlyLegacy?.axisBReference).toEqual([ref(target.status, target.total)]);
    }), { seed: SEED, numRuns: 300 });
  });
  it("the per-axis counts and denominators follow from the per-unit scores; baseline_not_covered touches axis A only", () => {
    fc.assert(fc.property(fc.array(fc.record({ a: refArb, b: refArb, noBaseline: fc.boolean(), noClaim: fc.boolean() }), { minLength: 1, maxLength: 10 }), refArb, (rows, p) => {
      const units = rows.map((r, i) => unit(`U${String(i).padStart(2, "0")}`, r.noClaim ? undefined : 1, ref(r.b.status, r.b.total),
        { axisA: r.noBaseline ? { kind: "absent" } : { kind: "present", steps: [ref(r.a.status, r.a.total)] } }));
      const rep = run(units, p);
      const expA = { correct: 0, incorrect: 0, uncovered: 0, baselineNotCovered: 0 };
      const expB = { correct: 0, incorrect: 0, uncovered: 0, baselineNotCovered: 0 };
      rows.forEach((r) => {
        if (r.noBaseline) expA.baselineNotCovered += 1; else if (r.noClaim) expA.uncovered += 1; else expA[expected(p, r.a)] += 1;
        if (r.noClaim) expB.uncovered += 1; else expB[expected(p, r.b)] += 1;
      });
      expect(rep.axisA).toMatchObject({ ...expA, denominator: rows.length - expA.baselineNotCovered });
      expect(rep.axisB).toMatchObject({ ...expB, denominator: rows.length, baselineNotCovered: 0 });
      expect(rep.axisA.baselineNotCoveredUnitIds.length).toBe(expA.baselineNotCovered);
      expect(rep.axisA.correct + rep.axisA.incorrect + rep.axisA.uncovered).toBe(rep.axisA.denominator);
      expect(rep.axisB.correct + rep.axisB.incorrect + rep.axisB.uncovered).toBe(rep.axisB.denominator);
    }), { seed: SEED, numRuns: 300 });
  });
  it("an Approved_Divergence entry is created once per decided unit and no more", () => {
    const a = unit("U1", 1, ref(200, 1));
    const d = unit("U2", 1, ref(400, 0), { approvedDivergenceDecisionId: "MD-002" });
    expect(run([a, d], { status: 200, total: 1 }).approvedDivergences.map((x) => x.unitId)).toEqual(["U2"]);
  });
});
