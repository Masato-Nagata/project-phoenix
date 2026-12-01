// Task 5.11. Property 35: Claim revisions without supporting evidence are listed by Evidence only (R6.10, R14.10).
// Obtained under the provisional transition (R21.22). Synthetic, fictional data only; fixed seed.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { scoreUnits, type ClaimFacts, type EvidenceItem, type Report } from "../src/score/scoring.js";
import { claim, gt, inp, input, lit, qtyPath, step, unit } from "./scoreFixtures.js";
const SEED = 350035;
const outcomes = ["supports", "contradicts", "inconclusive"] as const;
const evArb = fc.array(fc.record({ kind: fc.constantFrom<"source" | "experiment">("source", "experiment"), outcome: fc.constantFrom(...outcomes) }), { maxLength: 4 });
const factsArb = fc.record({
  origin: fc.constantFrom<"ai-inferred" | "human-authored">("ai-inferred", "human-authored"),
  approval: fc.constantFrom<"none" | "approved" | "rejected" | "needs_changes">("none", "approved", "rejected", "needs_changes"),
  ev: evArb,
});
const cid = (i: number): string => `clm-${String(i).padStart(4, "0")}-r1`;
function run(fs: { origin: ClaimFacts["origin"]; approval: ClaimFacts["approval"]; ev: { kind: "source" | "experiment"; outcome: EvidenceItem["outcome"] }[] }[]): Report {
  const claims = fs.map((_, i) => claim(cid(i), gt(inp(qtyPath), lit(0)), lit(200), [], 0));
  const facts: ClaimFacts[] = fs.map((f, i) => ({
    claimRevisionId: cid(i), origin: f.origin, approval: f.approval,
    evidence: f.ev.map((e, j) => ({ id: `ev-${i}-${j}`, kind: e.kind, outcome: e.outcome })),
  }));
  const o = scoreUnits(input([unit("U1", 1, step(200))], claims, { claimFacts: facts }));
  if (o.status !== "scored") throw new Error("not scored");
  return o.report;
}
const supported = (ev: { kind: string; outcome: string }[], kind: string): boolean => {
  const s = ev.some((e) => e.kind === kind && e.outcome === "supports");
  const c = ev.some((e) => e.kind === kind && e.outcome === "contradicts");
  return s && !c;
};
describe("Property 35: no-supporting-evidence list", () => {
  it("a revision is listed iff neither its source nor its experiment status is supported; Approval and Origin never take part", () => {
    fc.assert(fc.property(fc.array(factsArb, { minLength: 1, maxLength: 8 }), (fs) => {
      const rep = run(fs);
      const expected = fs.flatMap((f, i) => (!supported(f.ev, "source") && !supported(f.ev, "experiment") ? [cid(i)] : []));
      expect(rep.applyingClaimsWithoutSupportingEvidence).toEqual(expected);
      expect(rep.units[0]?.applyingClaimsWithoutSupportingEvidence).toEqual(expected);
    }), { seed: SEED, numRuns: 400 });
  });
  it("changing only Approval or Origin never changes the list", () => {
    fc.assert(fc.property(fc.array(factsArb, { minLength: 1, maxLength: 6 }), fc.constantFrom("none", "approved", "rejected", "needs_changes"), fc.constantFrom("ai-inferred", "human-authored"), (fs, ap, og) => {
      const base = run(fs).applyingClaimsWithoutSupportingEvidence;
      const changed = run(fs.map((f) => ({ ...f, approval: ap as typeof f.approval, origin: og as typeof f.origin }))).applyingClaimsWithoutSupportingEvidence;
      expect(changed).toEqual(base);
    }), { seed: SEED, numRuns: 200 });
  });
  it("each entry carries the four facts as four separate fields and no combined field", () => {
    fc.assert(fc.property(fc.array(factsArb, { minLength: 1, maxLength: 6 }), (fs) => {
      const rep = run(fs);
      fs.forEach((f, i) => {
        const e = rep.units[0]?.applyingClaims[i];
        expect(Object.keys(e ?? {}).sort()).toEqual(["approvalStatus", "claimRevisionId", "contradictingEvidenceIds", "experimentEvidenceStatus", "origin", "sourceEvidenceStatus", "supportingEvidenceIds"]);
        expect(e?.origin).toBe(f.origin);
        expect(e?.approvalStatus).toBe(f.approval);
        expect(e?.sourceEvidenceStatus).toBe(supported(f.ev, "source") ? "supported" : e?.sourceEvidenceStatus);
        expect(e?.supportingEvidenceIds.length).toBe(f.ev.filter((x) => x.outcome === "supports").length);
        expect(e?.contradictingEvidenceIds.length).toBe(f.ev.filter((x) => x.outcome === "contradicts").length);
      });
    }), { seed: SEED, numRuns: 200 });
  });
  it("Claims that do not apply are not listed", () => {
    const claims = [claim(cid(0), gt(inp(qtyPath), lit(99)), lit(200), [], 0)];
    const o = scoreUnits(input([unit("U1", 1, step(200))], claims));
    if (o.status !== "scored") throw new Error("not scored");
    expect(o.report.applyingClaimsWithoutSupportingEvidence).toEqual([]);
  });
});
