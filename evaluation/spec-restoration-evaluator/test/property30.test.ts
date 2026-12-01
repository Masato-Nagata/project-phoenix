// Task 5.10. Property 30: Scoring is a partition with correct denominators (R14.2, R14.5, R14.6, R14.9, R14.13 to R14.15).
// Obtained under the provisional transition (R21.22). Synthetic, fictional data only; fixed seed.
// Not covered here because the Spec does not fix it: a unit that has both an absent baseline and a limitation (the
// implementation reports baseline_not_covered on axis A). Such rows are excluded from the generator.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scoreUnits, REASON_CODES, type LimitationCode, type Report, type Score } from "../src/score/scoring.js";
import { claim, gt, inp, input, lit, qtyPath, step, unit } from "./scoreFixtures.js";
const SEED = 300030;
interface Row { ref: "match" | "differ"; a: "match" | "differ" | "absent"; noClaim: boolean; limitation?: LimitationCode | undefined }
const rowArb: fc.Arbitrary<Row> = fc.record({
  ref: fc.constantFrom<"match" | "differ">("match", "differ"),
  a: fc.constantFrom<"match" | "differ" | "absent">("match", "differ", "absent"),
  noClaim: fc.boolean(),
  limitation: fc.option(fc.constantFrom<LimitationCode>("fixture_not_reproducible", "unsupported_request_form"), { nil: undefined }),
}).filter((r) => !(r.limitation !== undefined && r.a === "absent"));
/** The one Claim predicts (200, total 1) whenever qty > 0. */
const cl = claim("clm-0001-r1", gt(inp(qtyPath), lit(0)), lit(200), [{ path: "data.total", value: lit(1) }]);
const refStep = (m: "match" | "differ") => step(m === "match" ? 200 : 400, m === "match" ? [{ path: "data.total", value: 1 }] : []);
const id = (i: number): string => `U${String(i).padStart(3, "0")}`;
function run(rows: Row[]): Report {
  const units = rows.map((r, i) => unit(id(i), r.noClaim ? undefined : 1, refStep(r.ref), {
    axisA: r.a === "absent" ? { kind: "absent" } : { kind: "present", steps: [refStep(r.a)] },
    ...(r.limitation !== undefined ? { limitation: r.limitation } : {}),
  }));
  const o = scoreUnits(input(units, [cl]));
  if (o.status !== "scored") throw new Error("not scored");
  return o.report;
}
/** Independent oracle for one axis of one row. */
function oracle(r: Row, axis: "A" | "B"): { score: Score; reason?: string } {
  if (axis === "A" && r.a === "absent") return { score: "baseline_not_covered" };
  if (r.limitation !== undefined) return { score: "uncovered", reason: r.limitation };
  if (r.noClaim) return { score: "uncovered", reason: "no_applying_claim" };
  return { score: (axis === "A" ? r.a : r.ref) === "match" ? "correct" : "incorrect" };
}
describe("Property 30: partition, denominators, reason codes", () => {
  it("each unit on each axis is exactly the oracle's one of the four scores", () => {
    fc.assert(fc.property(fc.array(rowArb, { minLength: 1, maxLength: 12 }), (rows) => {
      const rep = run(rows);
      rep.units.forEach((u, i) => {
        const a = oracle(rows[i] as Row, "A");
        const b = oracle(rows[i] as Row, "B");
        expect(u.axisA.score).toBe(a.score);
        expect(u.axisA.reasonCode).toBe(a.reason);
        expect(u.axisB.score).toBe(b.score);
        expect(u.axisB.reasonCode).toBe(b.reason);
      });
    }), { seed: SEED, numRuns: 300 });
  });
  it("counts partition the units; baseline_not_covered is out of the axis A denominator and listed by id; uncovered stays in", () => {
    fc.assert(fc.property(fc.array(rowArb, { minLength: 1, maxLength: 12 }), (rows) => {
      const rep = run(rows);
      for (const [axis, s] of [["A", rep.axisA], ["B", rep.axisB]] as const) {
        expect(s.correct + s.incorrect + s.uncovered + s.baselineNotCovered).toBe(rows.length);
        expect(s.denominator).toBe(rows.length - s.baselineNotCovered);
        expect(s.denominator).toBe(s.correct + s.incorrect + s.uncovered);
        const expectIds = rows.flatMap((r, i) => (oracle(r, axis).score === "baseline_not_covered" ? [id(i)] : []));
        expect(s.baselineNotCoveredUnitIds).toEqual(expectIds);
      }
      expect(rep.axisB.baselineNotCovered).toBe(0);
    }), { seed: SEED, numRuns: 300 });
  });
  it("every uncovered unit has exactly one reason code; counts per code add up; limitation units are listed and never counted as no_applying_claim", () => {
    fc.assert(fc.property(fc.array(rowArb, { minLength: 1, maxLength: 12 }), (rows) => {
      const rep = run(rows);
      for (const s of [rep.axisA, rep.axisB]) expect(REASON_CODES.reduce((n, c) => n + s.uncoveredByReason[c], 0)).toBe(s.uncovered);
      for (const u of rep.units) for (const a of [u.axisA, u.axisB]) {
        if (a.score === "uncovered") expect(REASON_CODES).toContain(a.reasonCode);
        else expect(a.reasonCode).toBeUndefined();
      }
      const expectLim = rows.flatMap((r, i) => (r.limitation !== undefined ? [{ unitId: id(i), reasonCode: r.limitation }] : []));
      expect(rep.evaluationLimitations).toEqual(expectLim);
      const limB = expectLim.length;
      expect(rep.axisB.uncoveredByReason.fixture_not_reproducible + rep.axisB.uncoveredByReason.unsupported_request_form).toBe(limB);
      expect(rep.axisB.uncoveredByReason.no_applying_claim).toBe(rows.filter((r) => r.limitation === undefined && r.noClaim).length);
    }), { seed: SEED, numRuns: 300 });
  });
  it("a unit is incorrect only when at least one Claim applies", () => {
    fc.assert(fc.property(fc.array(rowArb, { minLength: 1, maxLength: 12 }), (rows) => {
      const rep = run(rows);
      for (const u of rep.units) for (const a of [u.axisA, u.axisB]) if (a.score === "incorrect") expect(u.applyingClaims.length).toBeGreaterThan(0);
    }), { seed: SEED, numRuns: 300 });
  });
  it("no merged score is reported: the report holds two separate axis summaries and no combined number", () => {
    fc.assert(fc.property(fc.array(rowArb, { minLength: 1, maxLength: 6 }), (rows) => {
      const rep = run(rows) as unknown as Record<string, unknown>;
      expect(Object.keys(rep).sort()).toEqual(["applyingClaimsWithoutSupportingEvidence", "approvedDivergences", "axisA", "axisB", "evaluationLimitations", "label", "provider", "units"]);
      expect(JSON.stringify(rep)).not.toMatch(/combined|merged|overall|total_?score/i);
    }), { seed: SEED, numRuns: 100 });
  });
});
