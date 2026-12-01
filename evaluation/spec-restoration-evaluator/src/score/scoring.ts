// Two-axis scoring and the report (task 5.6; R14.1 to R14.3, R14.5 to R14.10, R14.12 to R14.15, R3.14, R6.10, R6.12, R6.13,
// R13.11, R13.12). Obtained under the provisional transition (R21.22).
//
// Pure function over an already verified input (verify-first is done by `runEvaluation`, never here). No clock, no
// process id, no host path, no randomness; units are reported in unit-id order, so the same input gives the same bytes.
//
// Adapter boundary (UNVERIFIED against the real files, OD-5): `ScoringInput` is the evaluator's own normalized form. The code
// that projects the real Conformance_Baseline (request inputs, observed fields), the Ground_Truth references and the Run
// records (final Hypothesis, Evidence, Approvals) into it is NOT part of this task.
import { canonicalJson } from "../canonical.js";
import { parseMaskPath, type MaskPattern, type MaskStep } from "../mask.js";
import { classifyReference, matchReference } from "../inputs/matcher.js";
import type { Json } from "../json.js";
import { derivePrediction, type HypothesisForPrediction, type NotApplying, type Prediction, type PredictedStep } from "./prediction.js";

export const REPORT_LABEL = "Spec_Restoration_Evaluation" as const;
export type Score = "correct" | "incorrect" | "uncovered" | "baseline_not_covered";
export type LimitationCode = "fixture_not_reproducible" | "unsupported_request_form";
export type ReasonCode = "no_applying_claim" | LimitationCode;
export const REASON_CODES: readonly ReasonCode[] = ["no_applying_claim", "fixture_not_reproducible", "unsupported_request_form"];
export type Origin = "ai-inferred" | "human-authored";
export type EvidenceStatus = "absent" | "supported" | "contradicted" | "mixed";
export type ApprovalStatus = "none" | "approved" | "rejected" | "needs_changes";
export interface EvidenceItem { id: string; kind: "source" | "experiment"; outcome: "supports" | "contradicts" | "inconclusive" }
export interface ClaimFacts { claimRevisionId: string; origin: Origin; evidence: readonly EvidenceItem[]; approval: ApprovalStatus }
/** A reference field. `absent` is an observation of its own: the observed response had no value at the path (never null). */
export type RefField = { path: string; value: Json } | { path: string; absent: true };
/** `stepIndex` is the position in the full recorded step list (setup steps included); it defaults to the position in `steps`. */
export interface RefStep { status: number; fields: readonly RefField[]; stepIndex?: number }
export type AxisAReference = { kind: "absent" } | { kind: "present"; steps: readonly RefStep[] };
export interface ScoringUnit {
  unitId: string;
  unitKind: "scenario" | "boundary_case";
  requestInputs: Json | undefined;
  /** Number of recorded steps (setup included). It resolves the step `last`. Defaults to the number of axis B reference steps. */
  recordedStepCount?: number;
  limitation?: LimitationCode;
  /** Observed legacy behavior of the Conformance_Baseline. Values are literals. */
  axisA: AxisAReference;
  /** Ground_Truth expectation, or the approved target of the decision for a covered unit. Values may be matchers. */
  axisB: { steps: readonly RefStep[] };
  /** Present only for an Approved_Divergence. */
  approvedDivergenceDecisionId?: string;
}
export interface ScoringInput {
  providerIsMock: boolean;
  /** Ground_Truth non-deterministic field list (mask paths). */
  nonDeterministicFields: readonly string[];
  hypothesis: HypothesisForPrediction;
  claimFacts: readonly ClaimFacts[];
  units: readonly ScoringUnit[];
}

export type ScoringRefusalCode =
  | "bad_mask_path" | "duplicate_unit" | "duplicate_claim_facts" | "claim_facts_missing" | "claim_facts_unknown" | "duplicate_evidence"
  | "empty_reference" | "absent_in_axis_b" | "unknown_matcher" | "bad_limitation" | "bad_divergence" | "no_units";
export interface ScoringRefusal { code: ScoringRefusalCode; id?: string }
export type ScoringOutcome = { status: "refused"; errors: ScoringRefusal[] } | { status: "scored"; report: Report; reportJson: string };

export interface AxisSummary {
  correct: number; incorrect: number; uncovered: number; baselineNotCovered: number; denominator: number;
  uncoveredByReason: { [code in ReasonCode]: number };
  baselineNotCoveredUnitIds: string[];
}
export interface ApplyingClaimReport {
  claimRevisionId: string;
  origin: Origin;
  sourceEvidenceStatus: EvidenceStatus;
  experimentEvidenceStatus: EvidenceStatus;
  approvalStatus: ApprovalStatus;
  supportingEvidenceIds: string[];
  contradictingEvidenceIds: string[];
}
export interface UnitReport {
  unitId: string;
  unitKind: "scenario" | "boundary_case";
  axisA: { score: Score; reasonCode?: ReasonCode };
  axisB: { score: Score; reasonCode?: ReasonCode };
  applyingClaims: ApplyingClaimReport[];
  applyingClaimsWithoutSupportingEvidence: string[];
  notApplyingWithReason: NotApplying[];
  conflicting: string[];
}
export interface Report {
  label: typeof REPORT_LABEL;
  provider: { isMock: boolean; notEvidenceOfAiCapability: boolean };
  axisA: AxisSummary;
  axisB: AxisSummary;
  units: UnitReport[];
  approvedDivergences: { unitId: string; decisionId: string; axisAScore: Score; axisBScore: Score; axisAReference: RefStep[] | null; axisBReference: RefStep[] }[];
  evaluationLimitations: { unitId: string; reasonCode: LimitationCode }[];
  applyingClaimsWithoutSupportingEvidence: string[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function evidenceStatus(items: readonly EvidenceItem[], kind: "source" | "experiment"): EvidenceStatus {
  let s = 0;
  let c = 0;
  for (const e of items) {
    if (e.kind !== kind) continue;
    if (e.outcome === "supports") s += 1;
    else if (e.outcome === "contradicts") c += 1;
  }
  return s === 0 && c === 0 ? "absent" : c === 0 ? "supported" : s === 0 ? "contradicted" : "mixed";
}

function stepsMatch(mask: MaskStep, f: MaskStep): boolean {
  if ("all" in mask) return "all" in f || "index" in f;
  if ("index" in mask) return "index" in f && f.index === mask.index;
  return "key" in f && f.key === mask.key;
}
/** A field path is masked when a mask pattern equals it or one of its ancestors (the masked node covers its subtree). */
function isMasked(path: string, patterns: readonly MaskPattern[]): boolean {
  const p = parseMaskPath(path);
  if (!p.ok) return false;
  const steps = p.value;
  return patterns.some((m) => m.length <= steps.length && m.every((s, i) => stepsMatch(s, steps[i] as MaskStep)));
}

type Eval = { score: "correct" | "incorrect"; unknownMatcher: boolean };

function scoreAgainst(pred: Prediction, steps: readonly RefStep[], patterns: readonly MaskPattern[], allowMatchers: boolean): Eval {
  let ok = true;
  const byStep = new Map<number, PredictedStep>(pred.steps.map((s) => [s.step, s]));
  for (let i = 0; i < steps.length; i++) {
    const ref = steps[i] as RefStep;
    const ps = byStep.get(ref.stepIndex ?? i);
    const st = ps?.status;
    if (st === undefined || st.state !== "value" || st.value !== ref.status) ok = false;
    for (const f of ref.fields) {
      const pf = ps?.fields.find((x) => x.path === f.path);
      const present = pf !== undefined && pf.result.state === "value";
      if ("absent" in f) { if (pf !== undefined) ok = false; continue; }
      if (pf !== undefined && pf.result.state === "conflicting") { ok = false; continue; }
      const value = present ? (pf.result as { state: "value"; value: number | string | boolean | null }).value : undefined;
      if (isMasked(f.path, patterns)) { if (!present) ok = false; continue; }
      const m = matchReference(f.value, value, allowMatchers);
      if (m === "unknown_matcher") return { score: "incorrect", unknownMatcher: true };
      if (m !== "match") ok = false;
    }
  }
  return { score: ok ? "correct" : "incorrect", unknownMatcher: false };
}

function emptySummary(): AxisSummary {
  return { correct: 0, incorrect: 0, uncovered: 0, baselineNotCovered: 0, denominator: 0, uncoveredByReason: { no_applying_claim: 0, fixture_not_reproducible: 0, unsupported_request_form: 0 }, baselineNotCoveredUnitIds: [] };
}

function validate(input: ScoringInput): { errors: ScoringRefusal[]; patterns: MaskPattern[] } {
  const errors: ScoringRefusal[] = [];
  const patterns: MaskPattern[] = [];
  for (const p of input.nonDeterministicFields) {
    const r = parseMaskPath(p);
    if (r.ok) patterns.push(r.value); else errors.push({ code: "bad_mask_path" });
  }
  if (input.units.length === 0) errors.push({ code: "no_units" });
  const ids = new Set<string>();
  for (const u of input.units) {
    if (ids.has(u.unitId)) errors.push({ code: "duplicate_unit", id: u.unitId });
    ids.add(u.unitId);
    if (u.limitation !== undefined && u.limitation !== "fixture_not_reproducible" && u.limitation !== "unsupported_request_form") errors.push({ code: "bad_limitation", id: u.unitId });
    // An empty reference is allowed only for a limited boundary case: it has no response step and its reference is never read.
    const emptyOk = u.unitKind === "boundary_case" && u.limitation !== undefined;
    if ((u.axisB.steps.length === 0 && !emptyOk) || (u.axisA.kind === "present" && u.axisA.steps.length === 0 && !emptyOk)) errors.push({ code: "empty_reference", id: u.unitId });
    for (const s of u.axisB.steps) for (const f of s.fields) {
      if ("absent" in f) errors.push({ code: "absent_in_axis_b", id: u.unitId });
      else if (!classifyReference(f.value, true).ok) errors.push({ code: "unknown_matcher", id: u.unitId });
    }
    if (u.approvedDivergenceDecisionId !== undefined && u.approvedDivergenceDecisionId.length === 0) errors.push({ code: "bad_divergence", id: u.unitId });
  }
  const facts = new Map<string, ClaimFacts>();
  for (const f of input.claimFacts) {
    if (facts.has(f.claimRevisionId)) errors.push({ code: "duplicate_claim_facts", id: f.claimRevisionId });
    facts.set(f.claimRevisionId, f);
    const evIds = new Set<string>();
    for (const e of f.evidence) {
      if (evIds.has(e.id)) errors.push({ code: "duplicate_evidence", id: f.claimRevisionId });
      evIds.add(e.id);
    }
  }
  const claimIds = new Set(input.hypothesis.claims.map((c) => c.claimRevisionId));
  for (const id of claimIds) if (!facts.has(id)) errors.push({ code: "claim_facts_missing", id });
  for (const id of facts.keys()) if (!claimIds.has(id)) errors.push({ code: "claim_facts_unknown", id });
  return { errors, patterns };
}

/** Scores every unit on both axes from one Prediction per unit and builds the report. Refuses (no score) on invalid input. */
export function scoreUnits(input: ScoringInput): ScoringOutcome {
  const v = validate(input);
  if (v.errors.length > 0) return { status: "refused", errors: v.errors };
  const facts = new Map(input.claimFacts.map((f) => [f.claimRevisionId, f] as const));
  const units = [...input.units].sort((a, b) => cmp(a.unitId, b.unitId));
  const sumA = emptySummary();
  const sumB = emptySummary();
  const reports: UnitReport[] = [];
  const divergences: Report["approvedDivergences"] = [];
  const limitations: Report["evaluationLimitations"] = [];
  const noSupportAll = new Set<string>();
  const tally = (s: AxisSummary, score: Score, reason: ReasonCode | undefined, unitId: string): void => {
    if (score === "correct") s.correct += 1;
    else if (score === "incorrect") s.incorrect += 1;
    else if (score === "uncovered") { s.uncovered += 1; s.uncoveredByReason[reason as ReasonCode] += 1; }
    else { s.baselineNotCovered += 1; s.baselineNotCoveredUnitIds.push(unitId); }
  };
  for (const u of units) {
    // One Prediction per unit; both axes read the same object (R14.7). The step "last" is resolved against the axis B reference.
    const pred = derivePrediction(input.hypothesis, u.requestInputs, u.recordedStepCount ?? u.axisB.steps.length);
    const hasApplying = pred.applying.length > 0;
    const scoreAxis = (kind: "A" | "B"): { score: Score; reasonCode?: ReasonCode } => {
      if (kind === "A" && u.axisA.kind === "absent") return { score: "baseline_not_covered" };
      if (u.limitation !== undefined) return { score: "uncovered", reasonCode: u.limitation };
      if (!hasApplying) return { score: "uncovered", reasonCode: "no_applying_claim" };
      const steps = kind === "A" ? (u.axisA as { kind: "present"; steps: readonly RefStep[] }).steps : u.axisB.steps;
      const r = scoreAgainst(pred, steps, v.patterns, kind === "B");
      return { score: r.score };
    };
    const a = scoreAxis("A");
    const b = scoreAxis("B");
    tally(sumA, a.score, a.reasonCode, u.unitId);
    tally(sumB, b.score, b.reasonCode, u.unitId);
    const applyingClaims: ApplyingClaimReport[] = pred.applying.map((id) => {
      const f = facts.get(id) as ClaimFacts;
      return {
        claimRevisionId: id,
        origin: f.origin,
        sourceEvidenceStatus: evidenceStatus(f.evidence, "source"),
        experimentEvidenceStatus: evidenceStatus(f.evidence, "experiment"),
        approvalStatus: f.approval,
        supportingEvidenceIds: f.evidence.filter((e) => e.outcome === "supports").map((e) => e.id).sort(cmp),
        contradictingEvidenceIds: f.evidence.filter((e) => e.outcome === "contradicts").map((e) => e.id).sort(cmp),
      };
    });
    // R14.10: neither Evidence_Status is `supported`. Origin and Approval never take part.
    const without = applyingClaims.filter((c) => c.sourceEvidenceStatus !== "supported" && c.experimentEvidenceStatus !== "supported").map((c) => c.claimRevisionId);
    for (const id of without) noSupportAll.add(id);
    const conflicting: string[] = [];
    for (const s of pred.steps) {
      if (s.status?.state === "conflicting") conflicting.push(`${s.step}:status`);
      for (const f of s.fields) if (f.result.state === "conflicting") conflicting.push(`${s.step}:${f.path}`);
    }
    reports.push({
      unitId: u.unitId, unitKind: u.unitKind, axisA: a, axisB: b, applyingClaims,
      applyingClaimsWithoutSupportingEvidence: without,
      notApplyingWithReason: [...pred.notApplyingWithReason].sort((x, y) => cmp(x.claimRevisionId, y.claimRevisionId)),
      conflicting: conflicting.sort(cmp),
    });
    if (u.limitation !== undefined) limitations.push({ unitId: u.unitId, reasonCode: u.limitation });
    if (u.approvedDivergenceDecisionId !== undefined) {
      divergences.push({
        unitId: u.unitId, decisionId: u.approvedDivergenceDecisionId, axisAScore: a.score, axisBScore: b.score,
        axisAReference: u.axisA.kind === "present" ? [...u.axisA.steps] : null, axisBReference: [...u.axisB.steps],
      });
    }
  }
  sumA.denominator = units.length - sumA.baselineNotCovered;
  sumB.denominator = units.length;
  const report: Report = {
    label: REPORT_LABEL,
    provider: { isMock: input.providerIsMock, notEvidenceOfAiCapability: input.providerIsMock },
    axisA: sumA, axisB: sumB, units: reports, approvedDivergences: divergences, evaluationLimitations: limitations,
    applyingClaimsWithoutSupportingEvidence: [...noSupportAll].sort(cmp),
  };
  return { status: "scored", report, reportJson: canonicalJson(report) };
}
