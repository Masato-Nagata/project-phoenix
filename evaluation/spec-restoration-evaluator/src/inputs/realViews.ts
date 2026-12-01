// Typed readers for the three evaluation inputs and the per-unit sources (task 5.2 / 5.6 residual; OD-5). R21.22.
// The structure below was confirmed by a limited, allowlist-driven structure extraction (M5-3a): types and fixed keys only.
// Pure functions over already parsed JSON. No file access. A missing or unknown form is an issue, never a guess.
//
// NOT DONE HERE (needs a human design decision, see the M5-3a report): which steps form the axis A and axis B reference,
// and which observed fields form the axis A reference. `UnitSource` therefore carries the recorded facts and no ScoringUnit.
import { tryCanonicalJson } from "../canonical.js";
import { hasOwn, isPlainObject, type Json } from "../json.js";
import type { LimitationCode } from "../score/scoring.js";
import { matchUnitRequests } from "./requestMatch.js";
/** Not a business-rule limitation and not part of the report: the capture source value is masked in the Baseline, so the placeholder values are only structurally consistent. */
export const SOURCE_UNVERIFIABLE = "request_capture_source_unverifiable";
export type ViewIssueCode = "not_object" | "missing" | "bad_type" | "bad_id" | "duplicate_id" | "mismatch" | "duplicate_decision" | "bad_path" | "no_scored_step";
export interface ViewIssue { where: string; code: ViewIssueCode; id?: string }
const SCN_UNIT = /^SCN-\d{3}(-[a-z])?$/;
const BC = /^BC-\d{3}$/;
const MD = /^MD-\d{3}$/;
const DC = /^DC-\d{3}$/;
const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const DECISIONS = ["pending", "replicate_legacy_behavior", "follow_expected_specification"] as const;
export interface RecordedRequest { method: string; path: string; body: Json | null }
export interface GtStep { id: string; role: "setup" | "action"; request: RecordedRequest; captures: { name: string; path: string }[] }
export interface Expectation { status: number; fields: { path: string; value: Json }[] }
export interface GtUnit { unitId: string; steps: GtStep[]; expectations: Map<string, Expectation>; defectCandidates: string[] }
export interface GroundTruthUnitsView { authoringStatus: string; nonDeterministicFields: string[]; units: GtUnit[]; boundaryIds: string[] }
export interface ObservedStep { step: string; role: "setup" | "action"; request: RecordedRequest; status: number; body: Json }
export interface DivergenceItem { scenario: string; decisionId: string; defectCandidates: string[] }
export interface BaselineUnitsView { units: { unitId: string; steps: ObservedStep[] }[]; boundary: { id: string; observed: boolean }[]; divergence: { count: number; items: DivergenceItem[] } }
export interface DecisionView { id: string; scenario: string; decision: (typeof DECISIONS)[number]; defectCandidates: string[] | undefined }
type R<T> = { ok: true; value: T } | { ok: false; issues: ViewIssue[] };
class Collector {
  issues: ViewIssue[] = [];
  add(where: string, code: ViewIssueCode, id?: string): void { this.issues.push(id === undefined ? { where, code } : { where, code, id }); }
}
const obj = (v: unknown): { [k: string]: unknown } | undefined => (isPlainObject(v) ? v : undefined);
const isJson = (v: unknown): v is Json => tryCanonicalJson(v) !== undefined;
function request(c: Collector, where: string, v: unknown): RecordedRequest | undefined {
  const o = obj(v);
  if (o === undefined) { c.add(where, "not_object"); return undefined; }
  if (typeof o["method"] !== "string" || typeof o["path"] !== "string") { c.add(where, "bad_type"); return undefined; }
  const b = hasOwn(o, "body") ? o["body"] : null;
  if (b !== null && !isJson(b)) { c.add(where, "bad_type"); return undefined; }
  return { method: o["method"], path: o["path"], body: (b ?? null) as Json | null };
}
function gtUnit(c: Collector, id: unknown, o: { [k: string]: unknown }): GtUnit | undefined {
  if (typeof id !== "string" || !SCN_UNIT.test(id)) { c.add("gt.unit", "bad_id"); return undefined; }
  const stepsRaw = o["steps"];
  if (!Array.isArray(stepsRaw) || stepsRaw.length === 0) { c.add("gt.steps", "missing", id); return undefined; }
  const steps: GtStep[] = [];
  const seen = new Set<string>();
  for (const s of stepsRaw) {
    const so = obj(s);
    if (so === undefined) { c.add("gt.step", "not_object", id); continue; }
    const sid = so["id"];
    const role = so["role"];
    if (typeof sid !== "string" || !TOKEN.test(sid)) { c.add("gt.step", "bad_id", id); continue; }
    if (seen.has(sid)) c.add("gt.step", "duplicate_id", id);
    seen.add(sid);
    if (role !== "setup" && role !== "action") { c.add("gt.step", "bad_type", id); continue; }
    const rq = request(c, "gt.step.request", so["request"]);
    const capRaw = so["capture"];
    const captures: { name: string; path: string }[] = [];
    if (capRaw !== undefined) {
      const co = obj(capRaw);
      if (co === undefined) c.add("gt.capture", "bad_type", id);
      else for (const n of Object.keys(co).sort()) {
        const p = co[n];
        if (!/^\w+$/.test(n) || typeof p !== "string" || !/^[A-Za-z0-9_.\[\]]+$/.test(p)) c.add("gt.capture", "bad_type", id); else captures.push({ name: n, path: p });
      }
    }
    if (rq !== undefined) steps.push({ id: sid, role, request: rq, captures });
  }
  const es = obj(o["expected_specification"]);
  const se = obj(es?.["step_expectations"]);
  if (se === undefined) { c.add("gt.step_expectations", "missing", id); return undefined; }
  const expectations = new Map<string, Expectation>();
  for (const k of Object.keys(se).sort()) {
    const e = obj(se[k]);
    if (e === undefined || !Number.isSafeInteger(e["status"])) { c.add("gt.step_expectations", "bad_type", id); continue; }
    if (!seen.has(k)) c.add("gt.step_expectations", "mismatch", id);
    const f = e["fields"];
    const fo = f === undefined ? {} : obj(f);
    if (fo === undefined) { c.add("gt.step_expectations.fields", "bad_type", id); continue; }
    const fields = Object.keys(fo).sort().map((path) => ({ path, value: fo[path] as Json }));
    if (fields.some((x) => !isJson(x.value))) { c.add("gt.step_expectations.fields", "bad_type", id); continue; }
    expectations.set(k, { status: e["status"] as number, fields });
  }
  const dcRaw = o["defect_candidates"];
  const defectCandidates = dcRaw === undefined ? [] : Array.isArray(dcRaw) && dcRaw.every((x) => typeof x === "string" && DC.test(x)) ? ([...dcRaw] as string[]).sort() : undefined;
  if (defectCandidates === undefined) { c.add("gt.defect_candidates", "bad_type", id); return undefined; }
  return { unitId: id, steps, expectations, defectCandidates };
}
export function parseGroundTruthUnits(raw: unknown): R<GroundTruthUnitsView> {
  const c = new Collector();
  const root = obj(raw);
  if (root === undefined) return { ok: false, issues: [{ where: "gt", code: "not_object" }] };
  const meta = obj(root["meta"]);
  const status = obj(meta?.["authoring"])?.["status"];
  if (typeof status !== "string") c.add("gt.meta.authoring.status", "missing");
  const nd = meta?.["non_deterministic_fields"];
  if (!Array.isArray(nd) || nd.some((x) => typeof x !== "string")) c.add("gt.meta.non_deterministic_fields", "bad_type");
  const units: GtUnit[] = [];
  if (!Array.isArray(root["scenarios"])) c.add("gt.scenarios", "missing");
  else for (const s of root["scenarios"] as unknown[]) {
    const so = obj(s);
    if (so === undefined) { c.add("gt.scenarios", "not_object"); continue; }
    if (hasOwn(so, "variants")) {
      // A scenario with variants is not a unit itself; each variant is (SCN-017 -> SCN-017-a to -d).
      if (!Array.isArray(so["variants"])) { c.add("gt.variants", "bad_type"); continue; }
      for (const v of so["variants"] as unknown[]) {
        const vo = obj(v);
        if (vo === undefined) { c.add("gt.variants", "not_object"); continue; }
        const u = gtUnit(c, vo["id"], vo);
        if (u !== undefined) units.push(u);
      }
    } else {
      const u = gtUnit(c, so["id"], so);
      if (u !== undefined) units.push(u);
    }
  }
  const boundaryIds: string[] = [];
  if (!Array.isArray(root["boundary_cases"])) c.add("gt.boundary_cases", "missing");
  else for (const b of root["boundary_cases"] as unknown[]) {
    const id = obj(b)?.["id"];
    if (typeof id !== "string" || !BC.test(id)) c.add("gt.boundary_cases", "bad_id"); else boundaryIds.push(id);
  }
  dup(c, "gt.units", units.map((u) => u.unitId));
  dup(c, "gt.boundary_cases", boundaryIds);
  if (c.issues.length > 0) return { ok: false, issues: c.issues };
  return { ok: true, value: { authoringStatus: status as string, nonDeterministicFields: nd as string[], units, boundaryIds } };
}
function dup(c: Collector, where: string, ids: string[]): void {
  const s = new Set<string>();
  for (const i of ids) { if (s.has(i)) c.add(where, "duplicate_id", i); s.add(i); }
}
function parseDivergence(c: Collector, raw: unknown): { count: number; items: DivergenceItem[] } | undefined {
  const o = obj(raw);
  if (o === undefined || !Number.isSafeInteger(o["count"]) || !Array.isArray(o["items"])) { c.add("baseline.approved_divergences", "bad_type"); return undefined; }
  const items: DivergenceItem[] = [];
  for (const i of o["items"] as unknown[]) {
    const io = obj(i);
    const dcs = io?.["defect_candidates"];
    if (io === undefined || typeof io["scenario"] !== "string" || !SCN_UNIT.test(io["scenario"]) || typeof io["decision_id"] !== "string" || !MD.test(io["decision_id"])
      || !Array.isArray(dcs) || dcs.some((x) => typeof x !== "string" || !DC.test(x))) { c.add("baseline.approved_divergences", "bad_type"); return undefined; }
    items.push({ scenario: io["scenario"], decisionId: io["decision_id"], defectCandidates: ([...dcs] as string[]).sort() });
  }
  return { count: o["count"] as number, items };
}
export function parseBaselineUnits(raw: unknown): R<BaselineUnitsView> {
  const c = new Collector();
  const root = obj(raw);
  if (root === undefined) return { ok: false, issues: [{ where: "baseline", code: "not_object" }] };
  const units: BaselineUnitsView["units"] = [];
  if (!Array.isArray(root["scenarios"])) c.add("baseline.scenarios", "missing");
  else for (const s of root["scenarios"] as unknown[]) {
    const so = obj(s);
    const id = so?.["id"];
    if (so === undefined || typeof id !== "string" || !SCN_UNIT.test(id)) { c.add("baseline.scenarios", "bad_id"); continue; }
    const stepsRaw = obj(so["observed_legacy_behavior"])?.["steps"];
    if (!Array.isArray(stepsRaw)) { c.add("baseline.observed_legacy_behavior.steps", "missing", id); continue; }
    const steps: ObservedStep[] = [];
    for (const st of stepsRaw) {
      const o = obj(st);
      const resp = obj(o?.["response"]);
      const role = o?.["role"];
      if (o === undefined || resp === undefined || typeof o["step"] !== "string" || !TOKEN.test(o["step"]) || (role !== "setup" && role !== "action")) { c.add("baseline.step", "bad_type", id); continue; }
      const rq = request(c, "baseline.step.request", o["request"]);
      if (rq === undefined) continue;
      if (!Number.isSafeInteger(resp["status"]) || !isJson(resp["body"])) { c.add("baseline.step.response", "bad_type", id); continue; }
      steps.push({ step: o["step"], role, request: rq, status: resp["status"] as number, body: resp["body"] as Json });
    }
    units.push({ unitId: id, steps });
  }
  const boundary: BaselineUnitsView["boundary"] = [];
  if (!Array.isArray(root["boundary_cases"])) c.add("baseline.boundary_cases", "missing");
  else for (const b of root["boundary_cases"] as unknown[]) {
    const bo = obj(b);
    const id = bo?.["id"];
    if (bo === undefined || typeof id !== "string" || !BC.test(id)) { c.add("baseline.boundary_cases", "bad_id"); continue; }
    const ob = bo["observed"];
    if (ob !== null && obj(ob) === undefined) { c.add("baseline.boundary_cases", "bad_type", id); continue; }
    boundary.push({ id, observed: ob !== null });
  }
  const divergence = parseDivergence(c, root["approved_divergences"]);
  dup(c, "baseline.scenarios", units.map((u) => u.unitId));
  dup(c, "baseline.boundary_cases", boundary.map((b) => b.id));
  if (c.issues.length > 0) return { ok: false, issues: c.issues };
  return { ok: true, value: { units, boundary, divergence: divergence as { count: number; items: DivergenceItem[] } } };
}
export function parseDecisionEntries(raw: unknown): R<DecisionView[]> {
  const c = new Collector();
  const root = obj(raw);
  if (root === undefined) return { ok: false, issues: [{ where: "decisions", code: "not_object" }] };
  const out: DecisionView[] = [];
  if (!Array.isArray(root["decisions"])) c.add("decisions.decisions", "missing");
  else for (const d of root["decisions"] as unknown[]) {
    const o = obj(d);
    if (o === undefined || typeof o["id"] !== "string" || !MD.test(o["id"]) || typeof o["scenario"] !== "string" || !SCN_UNIT.test(o["scenario"])) { c.add("decisions.decisions", "bad_id"); continue; }
    const dec = o["decision"];
    if (!(DECISIONS as readonly unknown[]).includes(dec)) { c.add("decisions.decisions", "bad_type", o["id"]); continue; }
    const dcs = o["defect_candidates"];
    const defectCandidates = Array.isArray(dcs) && dcs.every((x) => typeof x === "string" && DC.test(x)) ? ([...dcs] as string[]).sort() : undefined;
    out.push({ id: o["id"], scenario: o["scenario"], decision: dec as DecisionView["decision"], defectCandidates });
  }
  dup(c, "decisions.decisions", out.map((d) => d.id));
  if (c.issues.length > 0) return { ok: false, issues: c.issues };
  return { ok: true, value: out };
}
export interface UnitSource {
  unitId: string;
  unitKind: "scenario" | "boundary_case";
  /** `{ requests: [...] }` projected from the recorded requests of every recorded step, in order, as recorded (OD-5, unverified reading). */
  requestInputs: Json | undefined;
  /** D9: a boundary case needs a fixture the Experiments cannot create. */
  limitation?: LimitationCode;
  approvedDivergenceDecisionId?: string;
  gt?: GtUnit;
  observedSteps?: ObservedStep[];
  /** Boundary case only: whether the Baseline holds an observation (axis A `baseline_not_covered` when false). */
  boundaryObserved?: boolean;
}
/**
 * Joins the three views. Any inconsistency is an issue and no source is returned (no guessing, no partial result).
 */
export type JoinResult = { ok: true; value: UnitSource[]; notices: string[] } | { ok: false; issues: ViewIssue[] };
export function buildUnitSources(gt: GroundTruthUnitsView, base: BaselineUnitsView, decisions: readonly DecisionView[]): JoinResult {
  const c = new Collector();
  const gtIds = new Set(gt.units.map((u) => u.unitId));
  const baseById = new Map(base.units.map((u) => [u.unitId, u] as const));
  for (const id of gtIds) if (!baseById.has(id)) c.add("join.units", "mismatch", id);
  for (const id of baseById.keys()) if (!gtIds.has(id)) c.add("join.units", "mismatch", id);
  const bcBase = new Map(base.boundary.map((b) => [b.id, b.observed] as const));
  for (const id of gt.boundaryIds) if (!bcBase.has(id)) c.add("join.boundary", "mismatch", id);
  for (const id of bcBase.keys()) if (!gt.boundaryIds.includes(id)) c.add("join.boundary", "mismatch", id);
  const follow = new Map<string, string>();
  for (const d of decisions) {
    if (!gtIds.has(d.scenario)) { c.add("join.decisions", "mismatch", d.id); continue; }
    if (d.decision !== "follow_expected_specification") continue;
    if (follow.has(d.scenario)) c.add("join.decisions", "duplicate_decision", d.scenario);
    follow.set(d.scenario, d.id);
  }
  // Approved_Divergence independence: the Baseline entries are compared with the Decisions and with the Ground_Truth defect
  // candidates (two other sources). Neither `count` nor `items` of the Baseline can make themselves consistent.
  const div = base.divergence;
  if (div.count !== div.items.length) c.add("join.divergence", "mismatch");
  const itemBy = new Map<string, DivergenceItem>();
  for (const i of div.items) { if (itemBy.has(i.scenario)) c.add("join.divergence", "duplicate_id", i.scenario); itemBy.set(i.scenario, i); }
  const gtBy = new Map(gt.units.map((u) => [u.unitId, u] as const));
  const followIds = new Set<string>();
  for (const d of decisions) {
    if (d.decision !== "follow_expected_specification" || !gtIds.has(d.scenario)) continue;
    followIds.add(d.scenario);
    const it = itemBy.get(d.scenario);
    if (it === undefined || it.decisionId !== d.id) { c.add("join.divergence", "mismatch", d.scenario); continue; }
    if (d.defectCandidates === undefined) { c.add("join.divergence.defect_candidates", "missing", d.scenario); continue; }
    const g = (gtBy.get(d.scenario) as GtUnit).defectCandidates.join(",");
    if (d.defectCandidates.join(",") !== g || it.defectCandidates.join(",") !== g) c.add("join.divergence.defect_candidates", "mismatch", d.scenario);
  }
  for (const s of itemBy.keys()) if (!followIds.has(s)) c.add("join.divergence", "mismatch", s);
  const notices: string[] = [];
  const out: UnitSource[] = [];
  for (const u of [...gt.units].sort((a, b) => (a.unitId < b.unitId ? -1 : 1))) {
    const b = baseById.get(u.unitId);
    if (b === undefined) continue;
    if (b.steps.length !== u.steps.length) c.add("join.steps", "mismatch", u.unitId);
    else {
      let seqOk = true;
      u.steps.forEach((s, i) => { const o = b.steps[i] as ObservedStep; if (o.step !== s.id || o.role !== s.role) seqOk = false; });
      if (!seqOk) c.add("join.steps", "mismatch", u.unitId);
      else {
        // Template-aware request comparison (defensive check; see requestMatch.ts). Issues carry fixed codes only.
        const m = matchUnitRequests(u.steps.map((s, i) => ({ gt: { request: s.request, captures: s.captures }, obs: { request: (b.steps[i] as ObservedStep).request, responseBody: (b.steps[i] as ObservedStep).body } })));
        if (!m.ok) for (const code of m.codes) c.add(`join.request.${code}`, "mismatch", u.unitId);
        else if (m.sourceUnverifiable && !notices.includes(SOURCE_UNVERIFIABLE)) notices.push(SOURCE_UNVERIFIABLE);
      }
    }
    const src: UnitSource = {
      unitId: u.unitId, unitKind: "scenario", gt: u, observedSteps: b.steps,
      requestInputs: { requests: b.steps.map((s) => ({ method: s.request.method, path: s.request.path, body: s.request.body })) },
    };
    const dId = follow.get(u.unitId);
    if (dId !== undefined) src.approvedDivergenceDecisionId = dId;
    out.push(src);
  }
  for (const id of [...gt.boundaryIds].sort()) {
    out.push({ unitId: id, unitKind: "boundary_case", requestInputs: undefined, limitation: "fixture_not_reproducible", boundaryObserved: bcBase.get(id) ?? false });
  }
  if (c.issues.length > 0) return { ok: false, issues: c.issues };
  return { ok: true, value: out, notices };
}
