// Synthetic scoring fixtures (fictional values only). Obtained under the provisional transition (R21.22).
import type { Json } from "../src/json.js";
import type { ClaimForPrediction, HypothesisForPrediction } from "../src/score/prediction.js";
import type { ClaimFacts, RefStep, ScoringInput, ScoringUnit } from "../src/score/scoring.js";

export const lit = (value: number | string | boolean | null): unknown => ({ op: "lit", value });
export const inp = (path: string): unknown => ({ op: "input", path });
export const gt = (left: unknown, right: unknown): unknown => ({ op: "gt", left, right });
export const le = (left: unknown, right: unknown): unknown => ({ op: "le", left, right });
export const mul = (...args: unknown[]): unknown => ({ op: "mul", args });
export const qtyPath = "requests[0].body.qty";
export const inputOf = (qty: number): Json => ({ requests: [{ body: { qty } }] });

export function claim(id: string, condition: unknown, status: unknown, fields: { path: string; value: unknown }[] = [], step: number | "last" = "last"): ClaimForPrediction {
  return { claimRevisionId: id, condition, status, fields, step };
}
export const hyp = (...claims: ClaimForPrediction[]): HypothesisForPrediction => ({ derived: [], tables: [], claims });
export const facts = (id: string, over: Partial<ClaimFacts> = {}): ClaimFacts => ({ claimRevisionId: id, origin: "ai-inferred", evidence: [], approval: "none", ...over });
export const step = (status: number, fields: { path: string; value: Json }[] = []): RefStep => ({ status, fields });

/** A unit whose single reference step is the same on axis B and (unless overridden) on axis A. */
export function unit(id: string, qty: number | undefined, b: RefStep, over: Partial<ScoringUnit> = {}): ScoringUnit {
  return {
    unitId: id, unitKind: "scenario", requestInputs: qty === undefined ? undefined : inputOf(qty),
    axisA: { kind: "present", steps: [b] }, axisB: { steps: [b] }, ...over,
  };
}
export function input(units: ScoringUnit[], claims: ClaimForPrediction[], over: Partial<ScoringInput> = {}): ScoringInput {
  return {
    providerIsMock: true, nonDeterministicFields: ["data.order_id"], hypothesis: hyp(...claims),
    claimFacts: claims.map((c) => facts(c.claimRevisionId)), units, ...over,
  };
}
/** claim "big": qty > 10 gives 201 and total = qty * 100. claim "small": qty <= 10 gives 400. */
export const big = (): ClaimForPrediction => claim("clm-0001-r1", gt(inp(qtyPath), lit(10)), lit(201), [{ path: "data.total", value: mul(inp(qtyPath), lit(100)) }, { path: "data.order_id", value: lit(1) }]);
export const small = (): ClaimForPrediction => claim("clm-0002-r1", le(inp(qtyPath), lit(10)), lit(400), [{ path: "data.error", value: lit("Invalid request") }]);
