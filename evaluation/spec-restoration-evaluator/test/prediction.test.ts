// Task 5.5: deterministic Prediction derivation. Synthetic data only (obtained under the provisional transition (R21.22)).
import { describe, expect, it } from "vitest";
import { derivePrediction } from "../src/score/prediction.js";
import { big, claim, gt, hyp, inp, inputOf, lit, mul, qtyPath, small } from "./scoreFixtures.js";

describe("Prediction derivation (R14.4)", () => {
  it("(a) applies a Claim iff the condition is true, and (b) evaluates the effect over the same inputs", () => {
    const p = derivePrediction(hyp(big(), small()), inputOf(20), 1);
    expect(p.applying).toEqual(["clm-0001-r1"]);
    expect(p.notApplyingWithReason).toEqual([]);
    expect(p.steps).toEqual([{ step: 0, status: { state: "value", value: 201 }, fields: [
      { path: "data.order_id", result: { state: "value", value: 1 } },
      { path: "data.total", result: { state: "value", value: 2000 } },
    ] }]);
  });
  it("(b) takes the union of the effects of every applying Claim", () => {
    const extra = claim("clm-0003-r1", gt(inp(qtyPath), lit(0)), lit(201), [{ path: "data.note", value: lit("ok") }]);
    const p = derivePrediction(hyp(big(), extra), inputOf(20), 1);
    expect(p.applying).toEqual(["clm-0001-r1", "clm-0003-r1"]);
    expect(p.steps[0]?.status).toEqual({ state: "value", value: 201 });
    expect(p.steps[0]?.fields.map((f) => f.path)).toEqual(["data.note", "data.order_id", "data.total"]);
  });
  it("(c) marks differing values for one status or field as conflicting, and keeps equal values", () => {
    const other = claim("clm-0004-r1", gt(inp(qtyPath), lit(0)), lit(200), [{ path: "data.total", value: lit(1) }, { path: "data.order_id", value: lit(1) }]);
    const p = derivePrediction(hyp(big(), other), inputOf(20), 1);
    expect(p.steps[0]?.status).toEqual({ state: "conflicting" });
    const byPath = Object.fromEntries((p.steps[0]?.fields ?? []).map((f) => [f.path, f.result]));
    expect(byPath["data.total"]).toEqual({ state: "conflicting" });
    expect(byPath["data.order_id"]).toEqual({ state: "value", value: 1 });
  });
  it("a value of another type is a different value (1 versus true versus \"1\")", () => {
    const a = claim("a-r1", gt(inp(qtyPath), lit(0)), lit(200), [{ path: "f", value: lit(1) }]);
    const b = claim("b-r1", gt(inp(qtyPath), lit(0)), lit(200), [{ path: "f", value: lit(true) }]);
    const c = claim("c-r1", gt(inp(qtyPath), lit(0)), lit(200), [{ path: "f", value: lit("1") }]);
    expect(derivePrediction(hyp(a, b), inputOf(1), 1).steps[0]?.fields[0]?.result).toEqual({ state: "conflicting" });
    expect(derivePrediction(hyp(a, c), inputOf(1), 1).steps[0]?.fields[0]?.result).toEqual({ state: "conflicting" });
  });
  it("(d) a Claim whose condition cannot be evaluated does not apply, and the reason is recorded", () => {
    const missing = claim("m-r1", gt(inp("requests[0].body.nope"), lit(1)), lit(200));
    const p = derivePrediction(hyp(missing, big()), inputOf(20), 1);
    expect(p.applying).toEqual(["clm-0001-r1"]);
    expect(p.notApplyingWithReason).toEqual([{ claimRevisionId: "m-r1", reason: "input_missing", where: "condition" }]);
  });
  it("(d) a lookup without an entry for the input is lookup_miss", () => {
    const h = { derived: [], tables: [{ name: "t", entries: [{ key: 1, value: 5 }] }], claims: [claim("l-r1", gt({ op: "lookup", table: "t", key: inp(qtyPath) }, lit(0)), lit(200))] };
    expect(derivePrediction(h, inputOf(2), 1).notApplyingWithReason).toEqual([{ claimRevisionId: "l-r1", reason: "lookup_miss", where: "condition" }]);
    expect(derivePrediction(h, inputOf(1), 1).applying).toEqual(["l-r1"]);
  });
  it("(d) an effect expression that cannot be evaluated makes the whole Claim not apply (no partial union)", () => {
    const bad = claim("e-r1", gt(inp(qtyPath), lit(0)), lit(200), [{ path: "ok", value: lit(1) }, { path: "bad", value: inp("requests[0].body.nope") }]);
    const p = derivePrediction(hyp(bad), inputOf(5), 1);
    expect(p.applying).toEqual([]);
    expect(p.steps).toEqual([]);
    expect(p.notApplyingWithReason).toEqual([{ claimRevisionId: "e-r1", reason: "input_missing", where: "field" }]);
    const badStatus = claim("s-r1", gt(inp(qtyPath), lit(0)), inp("requests[0].body.nope"));
    expect(derivePrediction(hyp(badStatus), inputOf(5), 1).notApplyingWithReason).toEqual([{ claimRevisionId: "s-r1", reason: "input_missing", where: "status" }]);
  });
  it("a condition that is not a boolean, a malformed expression and missing request inputs never apply", () => {
    const num = claim("n-r1", lit(1), lit(200));
    const malformed = claim("x-r1", { op: "nope" }, lit(200));
    const p = derivePrediction(hyp(num, malformed), inputOf(1), 1);
    expect(p.applying).toEqual([]);
    expect(p.notApplyingWithReason).toEqual([
      { claimRevisionId: "n-r1", reason: "condition_not_boolean", where: "condition" },
      { claimRevisionId: "x-r1", reason: "invalid_expression", where: "condition" },
    ]);
    expect(derivePrediction(hyp(big()), undefined, 1).notApplyingWithReason).toEqual([{ claimRevisionId: "clm-0001-r1", reason: "no_request_inputs", where: "condition" }]);
  });
  it("a condition that is false is not applying and has no recorded reason", () => {
    const p = derivePrediction(hyp(small()), inputOf(20), 1);
    expect(p).toEqual({ applying: [], notApplyingWithReason: [], steps: [] });
  });
  it("resolves the step 'last' against the reference step count and keeps explicit steps apart", () => {
    const first = claim("f-r1", gt(inp(qtyPath), lit(0)), lit(201), [], 0);
    const last = claim("l-r1", gt(inp(qtyPath), lit(0)), lit(200), [], "last");
    const p = derivePrediction(hyp(first, last), inputOf(1), 3);
    expect(p.steps.map((s) => [s.step, s.status])).toEqual([[0, { state: "value", value: 201 }], [2, { state: "value", value: 200 }]]);
    expect(derivePrediction(hyp(last), inputOf(1), 0).notApplyingWithReason).toEqual([{ claimRevisionId: "l-r1", reason: "no_steps", where: "step" }]);
    const outOfRange = claim("o-r1", gt(inp(qtyPath), lit(0)), lit(200), [], 10);
    expect(derivePrediction(hyp(outOfRange), inputOf(1), 1).notApplyingWithReason).toEqual([{ claimRevisionId: "o-r1", reason: "bad_step", where: "step" }]);
  });
  it("a repeated Claim revision id is not applied twice", () => {
    const p = derivePrediction(hyp(big(), big()), inputOf(20), 1);
    expect(p.applying).toEqual(["clm-0001-r1"]);
    expect(p.notApplyingWithReason).toEqual([{ claimRevisionId: "clm-0001-r1", reason: "duplicate_claim_revision", where: "condition" }]);
  });
  it("does not depend on the order of the Claims and does not modify its inputs", () => {
    const extra = claim("clm-0003-r1", gt(inp(qtyPath), lit(0)), lit(201), [{ path: "data.total", value: mul(lit(2), lit(1000)) }]);
    const h1 = hyp(big(), extra);
    const h2 = hyp(extra, big());
    const before = JSON.stringify(h1);
    const a = derivePrediction(h1, inputOf(20), 1);
    const b = derivePrediction(h2, inputOf(20), 1);
    expect(JSON.stringify(a.steps)).toBe(JSON.stringify(b.steps));
    expect([...a.applying].sort()).toEqual([...b.applying].sort());
    expect(JSON.stringify(h1)).toBe(before);
  });
});
