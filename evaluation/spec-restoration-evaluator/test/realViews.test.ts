// Tests of the typed input readers and the unit join (M5-3a, R21.22). Synthetic, fictional data only.
import { describe, expect, it } from "vitest";
import { buildUnitSources, parseBaselineUnits, parseDecisionEntries, parseGroundTruthUnits } from "../src/inputs/realViews.js";
const req = (method: string, path: string, body?: unknown) => (body === undefined ? { method, path } : { method, path, body });
const gtRaw = () => ({
  meta: { authoring: { status: "approved" }, non_deterministic_fields: ["data.order_id"] },
  boundary_cases: [{ id: "BC-001" }, { id: "BC-002" }],
  scenarios: [
    { id: "SCN-001", steps: [{ id: "s1", role: "action", request: req("POST", "/x", { qty: 2 }) }], expected_specification: { step_expectations: { s1: { status: 201, fields: { "data.total": 10, "data.id": { $type: "integer" } } } } } },
    { id: "SCN-002", steps: [{ id: "a", role: "setup", request: req("POST", "/y", { qty: 1 }) }, { id: "b", role: "action", request: req("GET", "/y/1") }], expected_specification: { step_expectations: { b: { status: 200 } } } },
    { id: "SCN-003", variants: [
      { id: "SCN-003-a", defect_candidates: ["DC-001"], steps: [{ id: "s1", role: "action", request: req("POST", "/x", { qty: 0 }) }], expected_specification: { step_expectations: { s1: { status: 400, fields: { error: "bad" } } } } },
      { id: "SCN-003-b", steps: [{ id: "s1", role: "action", request: req("POST", "/x", { qty: "5" }) }], expected_specification: { step_expectations: { s1: { status: 400 } } } },
    ] },
  ],
});
const obsStep = (step: string, role: string, request: unknown, status: number) => ({ step, role, request, response: { status, body: { a: 1 } } });
const baseRaw = () => ({
  scenarios: [
    { id: "SCN-001", observed_legacy_behavior: { steps: [obsStep("s1", "action", { ...req("POST", "/x", { qty: 2 }) }, 201)] } },
    { id: "SCN-002", observed_legacy_behavior: { steps: [obsStep("a", "setup", req("POST", "/y", { qty: 1 }), 201), obsStep("b", "action", { method: "GET", path: "/y/1", body: null }, 200)] } },
    { id: "SCN-003-a", observed_legacy_behavior: { steps: [obsStep("s1", "action", req("POST", "/x", { qty: 0 }), 409)] } },
    { id: "SCN-003-b", observed_legacy_behavior: { steps: [obsStep("s1", "action", req("POST", "/x", { qty: "5" }), 201)] } },
  ],
  boundary_cases: [{ id: "BC-001", observed: null }, { id: "BC-002", observed: { status: 200, body: {} } }], approved_divergences: { count: 1, items: [{ scenario: "SCN-003-a", decision_id: "MD-001", defect_candidates: ["DC-001"] }] },
});
const decRaw = () => ({ decisions: [{ id: "MD-001", scenario: "SCN-003-a", decision: "follow_expected_specification", defect_candidates: ["DC-001"] }, { id: "MD-002", scenario: "SCN-001", decision: "pending" }] });
function build(g: unknown = gtRaw(), b: unknown = baseRaw(), d: unknown = decRaw()) {
  const gt = parseGroundTruthUnits(g); const base = parseBaselineUnits(b); const dec = parseDecisionEntries(d);
  if (!gt.ok) return { stage: "gt", issues: gt.issues };
  if (!base.ok) return { stage: "baseline", issues: base.issues };
  if (!dec.ok) return { stage: "decisions", issues: dec.issues };
  const r = buildUnitSources(gt.value, base.value, dec.value);
  return r.ok ? { stage: "ok", sources: r.value, notices: r.notices } : { stage: "join", issues: r.issues };
}
describe("readers and join: normal case", () => {
  it("units are scenarios without variants plus variants; a parent with variants is not a unit; boundary cases are separate units", () => {
    const r = build();
    if (r.stage !== "ok") throw new Error(r.stage);
    expect(r.sources?.map((s) => `${s.unitKind}:${s.unitId}`)).toEqual(["scenario:SCN-001", "scenario:SCN-002", "scenario:SCN-003-a", "scenario:SCN-003-b", "boundary_case:BC-001", "boundary_case:BC-002"]);
  });
  it("request inputs are the recorded requests of every step in order, as recorded (a missing body is null, pathParams is never invented)", () => {
    const r = build();
    if (r.stage !== "ok") throw new Error(r.stage);
    expect(r.sources?.[1]?.requestInputs).toEqual({ requests: [{ method: "POST", path: "/y", body: { qty: 1 } }, { method: "GET", path: "/y/1", body: null }] });
    expect(JSON.stringify(r.sources?.[0]?.requestInputs)).not.toContain("pathParams");
  });
  it("only a decided follow_expected_specification decision makes an Approved_Divergence", () => {
    const r = build();
    if (r.stage !== "ok") throw new Error(r.stage);
    expect(r.sources?.filter((s) => s.approvedDivergenceDecisionId !== undefined).map((s) => [s.unitId, s.approvedDivergenceDecisionId])).toEqual([["SCN-003-a", "MD-001"]]);
  });
  it("a boundary case is fixture_not_reproducible, has no request inputs, and records whether the Baseline observed it", () => {
    const r = build();
    if (r.stage !== "ok") throw new Error(r.stage);
    const bc = r.sources?.filter((s) => s.unitKind === "boundary_case");
    expect(bc?.map((s) => [s.limitation, s.requestInputs, s.boundaryObserved])).toEqual([["fixture_not_reproducible", undefined, false], ["fixture_not_reproducible", undefined, true]]);
  });
  it("the expectations keep fields sorted by path and keep matcher objects as recorded", () => {
    const r = build();
    if (r.stage !== "ok") throw new Error(r.stage);
    expect(r.sources?.[0]?.gt?.expectations.get("s1")).toEqual({ status: 201, fields: [{ path: "data.id", value: { $type: "integer" } }, { path: "data.total", value: 10 }] });
  });
});
describe("readers and join: no guessing", () => {
  const mutate = (f: (g: any, b: any, d: any) => void) => { const g = gtRaw() as any, b = baseRaw() as any, d = decRaw() as any; f(g, b, d); return build(g, b, d); };
  it.each([
    ["GT unit without steps", (g: any) => { delete g.scenarios[0].steps; }, "gt"],
    ["GT step with an unknown role", (g: any) => { g.scenarios[0].steps[0].role = "other"; }, "gt"],
    ["GT expectation for an unknown step", (g: any) => { g.scenarios[0].expected_specification.step_expectations.zz = { status: 200 }; }, "gt"],
    ["GT expectation without integer status", (g: any) => { g.scenarios[0].expected_specification.step_expectations.s1.status = "201"; }, "gt"],
    ["GT unit id of another form", (g: any) => { g.scenarios[0].id = "unit-1"; }, "gt"],
    ["GT duplicate unit", (g: any) => { g.scenarios[1].id = "SCN-001"; }, "gt"],
    ["GT boundary id of another form", (g: any) => { g.boundary_cases[0].id = "X1"; }, "gt"],
    ["Baseline step without a response", (_g: any, b: any) => { delete b.scenarios[0].observed_legacy_behavior.steps[0].response; }, "baseline"],
    ["Baseline boundary observed of another type", (_g: any, b: any) => { b.boundary_cases[0].observed = 5; }, "baseline"],
    ["Decision with an unknown value", (_g: any, _b: any, d: any) => { d.decisions[0].decision = "maybe"; }, "decisions"],
    ["Decision id of another form", (_g: any, _b: any, d: any) => { d.decisions[0].id = "D1"; }, "decisions"],
  ])("%s is refused at its own stage", (_n, f, stage) => { expect(mutate(f as never).stage).toBe(stage); });
  it.each([
    ["a unit only in the Ground_Truth", (_g: any, b: any) => { b.scenarios.pop(); }],
    ["a unit only in the Baseline", (g: any) => { g.scenarios.pop(); }],
    ["a different step order or id", (_g: any, b: any) => { b.scenarios[1].observed_legacy_behavior.steps.reverse(); }],
    ["a different recorded request", (_g: any, b: any) => { b.scenarios[0].observed_legacy_behavior.steps[0].request.body.qty = 3; }],
    ["a missing boundary case", (_g: any, b: any) => { b.boundary_cases.pop(); }],
    ["a decision for an unknown unit", (_g: any, _b: any, d: any) => { d.decisions[1].scenario = "SCN-099"; }],
    ["two follow decisions on one unit", (_g: any, _b: any, d: any) => { d.decisions.push({ id: "MD-003", scenario: "SCN-003-a", decision: "follow_expected_specification", defect_candidates: ["DC-001"] }); }],
    ["Baseline count and items changed together (an extra entry the Decisions do not have)", (_g: any, b: any) => { b.approved_divergences.items.push({ scenario: "SCN-001", decision_id: "MD-002", defect_candidates: [] }); b.approved_divergences.count = 2; }],
    ["Baseline entry and count removed together while the Decisions still follow", (_g: any, b: any) => { b.approved_divergences.items = []; b.approved_divergences.count = 0; }],
    ["Baseline count differs from its items", (_g: any, b: any) => { b.approved_divergences.count = 5; }],
    ["Baseline entry names another decision id", (_g: any, b: any) => { b.approved_divergences.items[0].decision_id = "MD-002"; }],
    ["Baseline entry names another unit", (_g: any, b: any) => { b.approved_divergences.items[0].scenario = "SCN-001"; }],
    ["Baseline defect candidates differ from the Ground_Truth", (_g: any, b: any) => { b.approved_divergences.items[0].defect_candidates = ["DC-002"]; }],
    ["Decision defect candidates differ from the Ground_Truth", (_g: any, _b: any, d: any) => { d.decisions[0].defect_candidates = ["DC-002"]; }],
    ["Ground_Truth defect candidates differ from the Decisions and the Baseline", (g: any) => { g.scenarios[2].variants[0].defect_candidates = ["DC-002"]; }],
    ["a followed decision without defect candidates", (_g: any, _b: any, d: any) => { delete d.decisions[0].defect_candidates; }],
  ])("%s is refused at the join", (_n, f) => { expect(mutate(f as never).stage).toBe("join"); });
  it("an issue names the place and a fixed code, never the offending value", () => {
    const r = mutate((g: any) => { g.scenarios[0].steps[0].request.path = 42; });
    expect(JSON.stringify(r)).not.toContain("42");
  });
});
