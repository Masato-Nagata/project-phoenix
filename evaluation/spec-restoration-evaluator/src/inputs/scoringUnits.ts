// UnitSource -> ScoringUnit (task 5.2 / 5.6 residual; OD-5; human design decisions (a) to (d) of M5-3a-resume). R21.22.
// Pure. Called only with sources that `buildUnitSources` accepted, which in turn needs parsed inputs; the caller of the whole
// chain is the verify-first entry, so no scoring input exists before verification succeeded.
//
//  (a) the scored steps are the steps that have a Ground_Truth expectation; setup steps without one are not scored.
//  (b) axis B = Ground_Truth values; axis A = Baseline observed values at the SAME paths. An observed path that is not there
//      is `absent` (never null, never taken from the Ground_Truth, never dropped). Ground_Truth values never enter axis A.
//  (c) `requestInputs` already holds every recorded step; each scored step keeps its position (`stepIndex`) in that list and
//      `recordedStepCount` resolves `last`.
//  (d) a boundary case has no response step: axis A is `absent` when the Baseline holds no observation, and the limitation is kept.
import { parseMaskPath, type MaskStep } from "../mask.js";
import type { Json } from "../json.js";
import type { RefField, RefStep, ScoringUnit } from "../score/scoring.js";
import type { UnitSource, ViewIssue } from "./realViews.js";
type R<T> = { ok: true; value: T } | { ok: false; issues: ViewIssue[] };
type Found = { found: true; value: Json } | { found: false };
const isObj = (v: Json): v is { [k: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);
/** Resolves a field path (`a.b`, `[n]`, `[*]`) in an observed body. `[*]` collects every element into an array. */
function resolve(body: Json, steps: readonly MaskStep[]): Found {
  if (steps.length === 0) return { found: true, value: body };
  const [s, ...rest] = steps as [MaskStep, ...MaskStep[]];
  if ("key" in s) return isObj(body) && Object.prototype.hasOwnProperty.call(body, s.key) ? resolve(body[s.key] as Json, rest) : { found: false };
  if ("index" in s) return Array.isArray(body) && s.index < body.length ? resolve(body[s.index] as Json, rest) : { found: false };
  if (!Array.isArray(body)) return { found: false };
  const out: Json[] = [];
  for (const e of body) { const r = resolve(e, rest); if (!r.found) return { found: false }; out.push(r.value); }
  return { found: true, value: out };
}
export function buildScoringUnits(sources: readonly UnitSource[]): R<ScoringUnit[]> {
  const issues: ViewIssue[] = [];
  const units: ScoringUnit[] = [];
  for (const s of sources) {
    if (s.unitKind === "boundary_case") {
      // No response step is mapped. The axis B reference is empty and is never read because the unit is limited.
      if (s.limitation === undefined) { issues.push({ where: "scoring.boundary", code: "mismatch", id: s.unitId }); continue; }
      units.push({
        unitId: s.unitId, unitKind: "boundary_case", requestInputs: undefined, limitation: s.limitation,
        axisA: s.boundaryObserved === true ? { kind: "present", steps: [] } : { kind: "absent" }, axisB: { steps: [] },
      });
      continue;
    }
    if (s.gt === undefined || s.observedSteps === undefined) { issues.push({ where: "scoring.unit", code: "missing", id: s.unitId }); continue; }
    const axisB: RefStep[] = [];
    const axisA: RefStep[] = [];
    s.gt.steps.forEach((gs, idx) => {
      const exp = s.gt?.expectations.get(gs.id);
      if (exp === undefined) return; // not a scoring target (setup step without an expectation)
      const obs = s.observedSteps?.[idx];
      if (obs === undefined) { issues.push({ where: "scoring.observed_step", code: "missing", id: s.unitId }); return; }
      const bFields: RefField[] = [];
      const aFields: RefField[] = [];
      for (const f of exp.fields) {
        const p = parseMaskPath(f.path);
        if (!p.ok) { issues.push({ where: "scoring.field_path", code: "bad_path", id: s.unitId }); continue; }
        bFields.push({ path: f.path, value: f.value });
        const r = resolve(obs.body, p.value);
        aFields.push(r.found ? { path: f.path, value: r.value } : { path: f.path, absent: true });
      }
      axisB.push({ status: exp.status, fields: bFields, stepIndex: idx });
      axisA.push({ status: obs.status, fields: aFields, stepIndex: idx });
    });
    if (axisB.length === 0) { issues.push({ where: "scoring.scored_steps", code: "no_scored_step", id: s.unitId }); continue; }
    const u: ScoringUnit = {
      unitId: s.unitId, unitKind: "scenario", requestInputs: s.requestInputs, recordedStepCount: s.gt.steps.length,
      axisA: { kind: "present", steps: axisA }, axisB: { steps: axisB },
    };
    if (s.approvedDivergenceDecisionId !== undefined) u.approvedDivergenceDecisionId = s.approvedDivergenceDecisionId;
    units.push(u);
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: units };
}
