// Task 5.9. Property 29: Prediction derivation is a union with explicit conflicts (R14.4).
// Obtained under the provisional transition (R21.22). Synthetic, fictional data only; fixed seed.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { derivePrediction, type ClaimForPrediction } from "../src/score/prediction.js";
import { scoreUnits } from "../src/score/scoring.js";
import { claim, hyp, input, inputOf, lit, step, unit } from "./scoreFixtures.js";
const SEED = 290029;
type Cond = "true" | "false" | "broken";
interface Spec { cond: Cond; status: number; fields: { path: string; value: number }[] }
const PATHS = ["data.a", "data.b", "data.c"] as const;
const specArb = fc.record({
  cond: fc.constantFrom<Cond>("true", "false", "broken"),
  status: fc.constantFrom(200, 201, 400),
  fields: fc.uniqueArray(fc.record({ path: fc.constantFrom(...PATHS), value: fc.integer({ min: 0, max: 2 }) }), { selector: (f) => f.path, maxLength: 3 }),
});
const condExpr = (c: Cond): unknown => (c === "true" ? lit(true) : c === "false" ? lit(false) : { op: "no_such_operator" });
const build = (specs: Spec[]): ClaimForPrediction[] =>
  specs.map((s, i) => claim(`clm-${String(i).padStart(4, "0")}-r1`, condExpr(s.cond), lit(s.status), s.fields.map((f) => ({ path: f.path, value: lit(f.value) })), 0));
const IN = inputOf(1);
/** Independent oracle: the expected Prediction computed directly from the specs. */
function oracle(specs: Spec[]): { applying: string[]; notApplying: string[]; status: number | "conflicting" | undefined; fields: Map<string, number | "conflicting"> } {
  const applying: string[] = [];
  const notApplying: string[] = [];
  let status: number | "conflicting" | undefined;
  const fields = new Map<string, number | "conflicting">();
  specs.forEach((s, i) => {
    const id = `clm-${String(i).padStart(4, "0")}-r1`;
    if (s.cond === "broken") { notApplying.push(id); return; }
    if (s.cond === "false") return;
    applying.push(id);
    status = status === undefined ? s.status : status === s.status ? status : "conflicting";
    for (const f of s.fields) {
      const prev = fields.get(f.path);
      fields.set(f.path, prev === undefined ? f.value : prev === f.value ? prev : "conflicting");
    }
  });
  return { applying, notApplying, status, fields };
}
describe("Property 29: union with explicit conflicts", () => {
  it("applies exactly the Claims whose condition is true; broken expressions do not apply and carry a reason; false conditions carry none", () => {
    fc.assert(fc.property(fc.array(specArb, { maxLength: 8 }), (specs) => {
      const p = derivePrediction(hyp(...build(specs)), IN, 1);
      const o = oracle(specs);
      expect(p.applying).toEqual(o.applying);
      expect(p.notApplyingWithReason.map((n) => n.claimRevisionId)).toEqual(o.notApplying);
      for (const n of p.notApplyingWithReason) expect(n.reason.length).toBeGreaterThan(0);
    }), { seed: SEED, numRuns: 400 });
  });
  it("the Prediction is the union of the applying effects; differing values for one status or field are conflicting", () => {
    fc.assert(fc.property(fc.array(specArb, { maxLength: 8 }), (specs) => {
      const p = derivePrediction(hyp(...build(specs)), IN, 1);
      const o = oracle(specs);
      if (o.applying.length === 0) { expect(p.steps).toEqual([]); return; }
      expect(p.steps.length).toBe(1);
      const s0 = p.steps[0];
      const st = s0?.status;
      expect(st?.state === "conflicting" ? "conflicting" : st?.value).toEqual(o.status);
      const got = new Map((s0?.fields ?? []).map((f) => [f.path, f.result.state === "conflicting" ? "conflicting" : f.result.value] as const));
      expect([...got.entries()].sort()).toEqual([...o.fields.entries()].sort());
    }), { seed: SEED, numRuns: 400 });
  });
  it("a Claim that does not apply (false or unevaluable) never changes the Prediction", () => {
    fc.assert(fc.property(fc.array(specArb, { maxLength: 6 }), fc.array(specArb, { maxLength: 4 }), (base, extra) => {
      const keep = base.filter((s) => s.cond === "true");
      const noise = extra.map((s) => ({ ...s, cond: (s.cond === "true" ? "false" : s.cond) as Cond }));
      const a = derivePrediction(hyp(...build(keep)), IN, 1);
      const mixed = [...keep, ...noise];
      const b = derivePrediction(hyp(...build(mixed)), IN, 1);
      expect(b.steps).toEqual(a.steps);
      expect(b.applying.length).toBe(keep.length);
    }), { seed: SEED, numRuns: 300 });
  });
  it("a conflicting status or field is correct on neither axis, even when the reference equals one of the two values", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 5 }), fc.integer({ min: 0, max: 5 }), fc.boolean(), (v1, v2, pickFirst) => {
      fc.pre(v1 !== v2);
      const cs = [claim("clm-0001-r1", lit(true), lit(200), [{ path: "data.total", value: lit(v1) }]), claim("clm-0002-r1", lit(true), lit(200), [{ path: "data.total", value: lit(v2) }])];
      const ref = step(200, [{ path: "data.total", value: pickFirst ? v1 : v2 }]);
      const o = scoreUnits(input([unit("U1", 1, ref, { axisA: { kind: "present", steps: [ref] } })], cs));
      if (o.status !== "scored") throw new Error("not scored");
      expect(o.report.units[0]?.axisA.score).toBe("incorrect");
      expect(o.report.units[0]?.axisB.score).toBe("incorrect");
      expect(o.report.units[0]?.conflicting).toEqual(["0:data.total"]);
    }), { seed: SEED, numRuns: 200 });
  });
  it("two applying Claims with equal values are not conflicting", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 5 }), (v) => {
      const cs = [claim("clm-0001-r1", lit(true), lit(200), [{ path: "data.total", value: lit(v) }], 0), claim("clm-0002-r1", lit(true), lit(200), [{ path: "data.total", value: lit(v) }], 0)];
      const p = derivePrediction(hyp(...cs), IN, 1);
      expect(p.steps[0]?.fields[0]?.result).toEqual({ state: "value", value: v });
    }), { seed: SEED, numRuns: 100 });
  });
});
