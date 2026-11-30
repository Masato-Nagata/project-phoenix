// Deterministic Prediction derivation (task 5.5; R14.4). Obtained under the provisional transition (R21.22).
// No AI call, no I/O, no clock. Uses only the evaluator's own expression evaluator.
//
//  (a) A Claim applies iff its condition evaluates to the boolean true over the unit's recorded request inputs.
//  (b) The Prediction is the union of the effects (status and fields) of all applying Claims, evaluated over the same inputs.
//  (c) Two applying Claims with different values for one status or field make it `conflicting`.
//  (d) A Claim with an expression that cannot be evaluated for the unit (condition, status or any field) does not apply;
//      the reason code is recorded. A condition that is false is simply not applying (no reason is recorded).
import { evaluate } from "../expr/evaluate.js";
import type { DerivedDecl, EvalErrorCode, LookupTable, Scalar } from "../expr/types.js";
import type { Json } from "../json.js";

export interface EffectField { path: string; value: unknown }
/** A Claim revision of the final Hypothesis, reduced to what the derivation reads. */
export interface ClaimForPrediction {
  claimRevisionId: string;
  condition: unknown;
  /** "last" or an integer 0..9 (design: HypothesisProposal `effect.response.step`). */
  step: number | "last";
  status: unknown;
  fields: readonly EffectField[];
}
export interface HypothesisForPrediction {
  derived: readonly DerivedDecl[];
  tables: readonly LookupTable[];
  claims: readonly ClaimForPrediction[];
}

export type NotApplyingReason = EvalErrorCode | "condition_not_boolean" | "no_steps" | "no_request_inputs" | "bad_step" | "duplicate_claim_revision";
export interface NotApplying { claimRevisionId: string; reason: NotApplyingReason; where: "condition" | "status" | "field" | "step" }

export type PredictedValue = { state: "value"; value: Scalar } | { state: "conflicting" };
export interface PredictedField { path: string; result: PredictedValue }
export interface PredictedStep { step: number; status: PredictedValue | undefined; fields: PredictedField[] }
export interface Prediction {
  /** Claim revision ids that apply, in the order of the Hypothesis. */
  applying: string[];
  /** Claim revisions that did not apply because an expression could not be evaluated (R14.4 (d)). */
  notApplyingWithReason: NotApplying[];
  /** Steps in ascending order; fields sorted by path. */
  steps: PredictedStep[];
}

const scalarEq = (a: Scalar, b: Scalar): boolean => a === b;
function merge(prev: PredictedValue | undefined, next: Scalar): PredictedValue {
  if (prev === undefined) return { state: "value", value: next };
  if (prev.state === "conflicting") return prev;
  return scalarEq(prev.value, next) ? prev : { state: "conflicting" };
}

/**
 * Derives the Prediction of one unit. `stepCount` is the number of response steps of the unit's reference record; it
 * resolves the step "last". `requestInputs` is the unit's request input document from the Conformance_Baseline
 * (`undefined` when none is recorded: no Claim can then be evaluated).
 */
export function derivePrediction(h: HypothesisForPrediction, requestInputs: Json | undefined, stepCount: number): Prediction {
  const applying: string[] = [];
  const notApplying: NotApplying[] = [];
  const stepMap = new Map<number, { status: PredictedValue | undefined; fields: Map<string, PredictedValue> }>();
  const seen = new Set<string>();
  for (const c of h.claims) {
    if (seen.has(c.claimRevisionId)) {
      notApplying.push({ claimRevisionId: c.claimRevisionId, reason: "duplicate_claim_revision", where: "condition" });
      continue;
    }
    seen.add(c.claimRevisionId);
    if (requestInputs === undefined) {
      notApplying.push({ claimRevisionId: c.claimRevisionId, reason: "no_request_inputs", where: "condition" });
      continue;
    }
    const ctx = { input: requestInputs, derived: h.derived, tables: h.tables };
    const cond = evaluate(c.condition, ctx);
    if (!cond.ok) { notApplying.push({ claimRevisionId: c.claimRevisionId, reason: cond.error.code, where: "condition" }); continue; }
    if (typeof cond.value !== "boolean") { notApplying.push({ claimRevisionId: c.claimRevisionId, reason: "condition_not_boolean", where: "condition" }); continue; }
    if (!cond.value) continue;
    let step: number;
    if (c.step === "last") {
      if (stepCount < 1) { notApplying.push({ claimRevisionId: c.claimRevisionId, reason: "no_steps", where: "step" }); continue; }
      step = stepCount - 1;
    } else if (Number.isSafeInteger(c.step) && c.step >= 0 && c.step <= 9) step = c.step;
    else { notApplying.push({ claimRevisionId: c.claimRevisionId, reason: "bad_step", where: "step" }); continue; }
    // Evaluate the whole effect first; a Claim is added to the union only when every expression evaluates.
    const st = evaluate(c.status, ctx);
    if (!st.ok) { notApplying.push({ claimRevisionId: c.claimRevisionId, reason: st.error.code, where: "status" }); continue; }
    const fv: { path: string; value: Scalar }[] = [];
    let failed: NotApplying | undefined;
    for (const f of c.fields) {
      const r = evaluate(f.value, ctx);
      if (!r.ok) { failed = { claimRevisionId: c.claimRevisionId, reason: r.error.code, where: "field" }; break; }
      fv.push({ path: f.path, value: r.value });
    }
    if (failed !== undefined) { notApplying.push(failed); continue; }
    applying.push(c.claimRevisionId);
    const slot = stepMap.get(step) ?? { status: undefined, fields: new Map<string, PredictedValue>() };
    stepMap.set(step, slot);
    slot.status = merge(slot.status, st.value);
    for (const f of fv) slot.fields.set(f.path, merge(slot.fields.get(f.path), f.value));
  }
  const steps: PredictedStep[] = [...stepMap.keys()].sort((a, b) => a - b).map((k) => {
    const s = stepMap.get(k) as { status: PredictedValue | undefined; fields: Map<string, PredictedValue> };
    const fields = [...s.fields.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([path, result]) => ({ path, result }));
    return { step: k, status: s.status, fields };
  });
  return { applying, notApplyingWithReason: notApplying, steps };
}
