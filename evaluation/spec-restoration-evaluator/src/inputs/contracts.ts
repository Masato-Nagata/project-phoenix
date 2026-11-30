// Input contracts for the three evaluation inputs (task 5.2; R13.7, R14.11). Obtained under the provisional
// transition (R21.22). Written from the STRUCTURE of the real files (key names, JSON types and management enum values
// only, extracted by a read-only script; no value was read) and from the Spec.
//
// NOT implemented, on purpose (the structure extraction could not show them safely):
//  * the field that carries the Ground_Truth authoring status (it sits inside a part that the extractor suppressed);
//    a reader function must be injected, and without it the Ground_Truth is refused (fail closed);
//  * (resolved in M5-2) the matcher kinds of reference values are classified in matcher.ts; parseGroundTruth refuses an
//    unknown matcher. The mapping of Baseline units to scoring input (request inputs, observed fields) stays UNVERIFIED.
import { isPlainObject, type Json } from "../json.js";
import { parseMaskPath } from "../mask.js";
import { classifyReference } from "./matcher.js";
import type { RefusalError } from "../verify/verifyFirst.js";

export type ParsedInput<T> = { state: "ok"; value: T } | { state: "invalid"; reason: string };

export const GROUND_TRUTH_KIND = "expected_specification";
/** Management value of `meta.authoring.status` that means "approved" (from the M5-1c structure extraction). */
export const GROUND_TRUTH_APPROVED_STATUS = "approved";

/** Reads `meta.authoring.status` (a string). Any other shape gives undefined, which the consistency check refuses. */
export function readAuthoringStatusField(meta: { [k: string]: unknown }): string | undefined {
  const a = meta["authoring"];
  if (!isPlainObject(a)) return undefined;
  const s = a["status"];
  return typeof s === "string" ? s : undefined;
}
export const BASELINE_KIND = "ground_truth_conformance_of_legacy_app";
export const DECISION_FOLLOW_EXPECTED = "follow_expected_specification";
export const BASELINE_CLASS_DIVERGENCE = "approved_divergence";

export interface GroundTruthDoc {
  scenarioIds: readonly string[];
  boundaryIds: readonly string[];
  nonDeterministicFields: readonly string[];
  /** Value read by the injected reader, or undefined when no reader was given or it found nothing. */
  authoringStatus: string | undefined;
}
export interface BaselineDoc {
  scenarioIds: readonly string[];
  boundaryIds: readonly string[];
  nonDeterministicFields: readonly string[];
  divergenceItems: readonly { scenario: string; decisionId: string; decision: string }[];
  divergenceClassifiedScenarioIds: readonly string[];
}
export interface DecisionsDoc {
  allowed: readonly string[];
  decisions: readonly { id: string; scenario: string; decision: string }[];
}

const bad = (reason: string): { state: "invalid"; reason: string } => ({ state: "invalid", reason });
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function idsOf(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const x of v) {
    if (!isPlainObject(x) || !isStr(x["id"])) return undefined;
    out.push(x["id"]);
  }
  return new Set(out).size === out.length ? out : undefined;
}

/**
 * Scenario units of the Ground_Truth. Spec (legacy-sample design, "scenarios"): a scenario that has `variants` is not a unit
 * itself; each variant is (SCN-017 with variants a to d gives 4 of the 20 units). A scenario without variants is one unit.
 * Unit ids must be unique over the whole list. Anything else is invalid.
 */
function groundTruthUnitIds(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: string[] = [];
  for (const x of v) {
    if (!isPlainObject(x) || !isStr(x["id"])) return undefined;
    const variants = x["variants"];
    if (variants === undefined) out.push(x["id"]);
    else {
      const ids = Array.isArray(variants) && variants.length > 0 ? idsOf(variants) : undefined;
      if (ids === undefined) return undefined;
      out.push(...ids);
    }
  }
  return new Set(out).size === out.length ? out : undefined;
}

/** True when every `fields` value of the unit's expected_specification is a known reference form (literal, type-only, placeholder). */
function unitFieldsKnown(unit: { [k: string]: unknown }): boolean {
  const es = unit["expected_specification"];
  if (es === undefined) return true;
  if (!isPlainObject(es)) return false;
  const fieldsOk = (f: unknown): boolean => {
    if (f === undefined) return true;
    if (!isPlainObject(f)) return false;
    return Object.keys(f).every((k) => classifyReference(f[k] as Json, true).ok);
  };
  const se = es["step_expectations"];
  if (se !== undefined) {
    if (!isPlainObject(se)) return false;
    for (const k of Object.keys(se)) {
      const step = se[k];
      if (!isPlainObject(step) || !fieldsOk(step["fields"])) return false;
    }
  }
  const sc = es["state_checks"];
  if (sc !== undefined) {
    if (!Array.isArray(sc)) return false;
    for (const c of sc) if (!isPlainObject(c) || !fieldsOk(c["fields"])) return false;
  }
  return true;
}

function allReferenceFieldsKnown(scenarios: unknown): boolean {
  if (!Array.isArray(scenarios)) return false;
  for (const s of scenarios) {
    if (!isPlainObject(s) || !unitFieldsKnown(s)) return false;
    const vs = s["variants"];
    if (vs !== undefined) {
      if (!Array.isArray(vs)) return false;
      for (const v of vs) if (!isPlainObject(v) || !unitFieldsKnown(v)) return false;
    }
  }
  return true;
}

function stringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || !v.every(isStr)) return undefined;
  const list = v as string[];
  return list.every((p) => parseMaskPath(p).ok) ? list : undefined;
}

export function parseGroundTruth(raw: unknown, readAuthoringStatus: (meta: { [k: string]: unknown }) => string | undefined = readAuthoringStatusField): ParsedInput<GroundTruthDoc> {
  if (!isPlainObject(raw)) return bad("not_object");
  if (typeof raw["schema_version"] !== "number") return bad("schema_version");
  const meta = raw["meta"];
  if (!isPlainObject(meta) || meta["kind"] !== GROUND_TRUTH_KIND) return bad("meta");
  const nd = stringList(meta["non_deterministic_fields"]);
  const scenarioIds = groundTruthUnitIds(raw["scenarios"]);
  const boundaryIds = idsOf(raw["boundary_cases"]);
  if (nd === undefined) return bad("non_deterministic_fields");
  if (scenarioIds === undefined) return bad("scenarios");
  if (boundaryIds === undefined) return bad("boundary_cases");
  if (!allReferenceFieldsKnown(raw["scenarios"])) return bad("unknown_matcher");
  const authoringStatus = readAuthoringStatus(meta);
  return { state: "ok", value: { scenarioIds, boundaryIds, nonDeterministicFields: nd, authoringStatus } };
}

export function parseBaseline(raw: unknown): ParsedInput<BaselineDoc> {
  if (!isPlainObject(raw)) return bad("not_object");
  if (typeof raw["schema_version"] !== "number" || raw["kind"] !== BASELINE_KIND) return bad("header");
  const inputs = raw["inputs"];
  if (!isPlainObject(inputs)) return bad("inputs");
  const nd = stringList(inputs["non_deterministic_fields"]);
  if (nd === undefined) return bad("non_deterministic_fields");
  const scenarioIds = idsOf(raw["scenarios"]);
  const boundaryIds = idsOf(raw["boundary_cases"]);
  if (scenarioIds === undefined || boundaryIds === undefined) return bad("units");
  const classified: string[] = [];
  for (const s of raw["scenarios"] as unknown[]) {
    const o = s as { [k: string]: unknown };
    if (!isStr(o["classification"])) return bad("classification");
    if (o["classification"] === BASELINE_CLASS_DIVERGENCE) classified.push(o["id"] as string);
  }
  const ad = raw["approved_divergences"];
  if (!isPlainObject(ad) || !isCount(ad["count"]) || !Array.isArray(ad["items"])) return bad("approved_divergences");
  const items: { scenario: string; decisionId: string; decision: string }[] = [];
  for (const it of ad["items"]) {
    if (!isPlainObject(it) || !isStr(it["scenario"]) || !isStr(it["decision_id"]) || !isStr(it["decision"])) return bad("approved_divergence_item");
    items.push({ scenario: it["scenario"], decisionId: it["decision_id"], decision: it["decision"] });
  }
  if (ad["count"] !== items.length) return bad("approved_divergence_count");
  return { state: "ok", value: { scenarioIds, boundaryIds, nonDeterministicFields: nd, divergenceItems: items, divergenceClassifiedScenarioIds: classified } };
}

export function parseDecisions(raw: unknown): ParsedInput<DecisionsDoc> {
  if (!isPlainObject(raw)) return bad("not_object");
  if (typeof raw["schema_version"] !== "number") return bad("schema_version");
  const allowed = raw["allowed_decisions"];
  if (!Array.isArray(allowed) || !allowed.every(isStr)) return bad("allowed_decisions");
  const ids = idsOf(raw["decisions"]);
  if (ids === undefined) return bad("decisions");
  const out: { id: string; scenario: string; decision: string }[] = [];
  for (const d of raw["decisions"] as unknown[]) {
    const o = d as { [k: string]: unknown };
    if (!isStr(o["scenario"]) || !isStr(o["decision"]) || !(allowed as string[]).includes(o["decision"])) return bad("decision_entry");
    out.push({ id: o["id"] as string, scenario: o["scenario"], decision: o["decision"] });
  }
  return { state: "ok", value: { allowed: allowed as string[], decisions: out } };
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && new Set([...a, ...b]).size === a.length;
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** Cross-document checks (R13.7, R14.11). `approvedStatus` is the value that means "approved authoring state". */
export function checkDocumentConsistency(
  gt: ParsedInput<GroundTruthDoc>, baseline: ParsedInput<BaselineDoc>, decisions: ParsedInput<DecisionsDoc>, approvedStatus: string,
): RefusalError[] {
  const errors: RefusalError[] = [];
  if (gt.state !== "ok") errors.push({ artifact: "ground_truth", kind: "input_invalid" });
  else if (gt.value.authoringStatus === undefined || gt.value.authoringStatus !== approvedStatus) errors.push({ artifact: "ground_truth", kind: "input_invalid" });
  if (baseline.state !== "ok") errors.push({ artifact: "baseline", kind: "input_invalid" });
  if (decisions.state !== "ok") errors.push({ artifact: "decisions", kind: "input_invalid" });
  if (gt.state === "ok" && baseline.state === "ok") {
    const g = gt.value;
    const b = baseline.value;
    if (!sameSet(g.scenarioIds, b.scenarioIds) || !sameSet(g.boundaryIds, b.boundaryIds)) errors.push({ artifact: "baseline", kind: "input_invalid" });
    if (!sameList(g.nonDeterministicFields, b.nonDeterministicFields)) errors.push({ artifact: "baseline", kind: "input_invalid" });
  }
  if (baseline.state === "ok") {
    const b = baseline.value;
    const itemScenarios = b.divergenceItems.map((i) => i.scenario);
    if (!sameSet(itemScenarios, b.divergenceClassifiedScenarioIds)) errors.push({ artifact: "baseline", kind: "input_invalid" });
    if (itemScenarios.some((s) => !b.scenarioIds.includes(s))) errors.push({ artifact: "baseline", kind: "input_invalid" });
  }
  if (decisions.state === "ok") {
    if (gt.state === "ok" && decisions.value.decisions.some((d) => !gt.value.scenarioIds.includes(d.scenario))) {
      errors.push({ artifact: "decisions", kind: "input_invalid" });
    }
    if (baseline.state === "ok") {
      const follow = decisions.value.decisions.filter((d) => d.decision === DECISION_FOLLOW_EXPECTED);
      if (follow.length !== baseline.value.divergenceItems.length) errors.push({ artifact: "decisions", kind: "input_invalid" });
      for (const it of baseline.value.divergenceItems) {
        const d = decisions.value.decisions.find((x) => x.id === it.decisionId);
        if (d === undefined || d.decision !== it.decision || d.decision !== DECISION_FOLLOW_EXPECTED || d.scenario !== it.scenario) {
          errors.push({ artifact: "decisions", kind: "input_invalid" });
        }
      }
    }
  }
  return errors;
}
