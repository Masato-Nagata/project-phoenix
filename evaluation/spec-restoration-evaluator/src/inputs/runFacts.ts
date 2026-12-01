// Run facts from a VERIFIED Run (task 5.6 residual; R14.4, R14.10, R6.x, R13.x). Obtained under the provisional transition (R21.22).
// Called only after `verifyFirst` succeeded. It still re-checks that the bytes it reads are the verified ones (the records
// file hash equals the Run_Manifest entry; the Approval_Store chain verifies again on the bytes read here).
//
// Contracts used (design: "Independent_Evaluator" step 3, record envelope, "Evidence record", R6.5/R6.6, Property 33):
//  * final Hypothesis = the `hypothesis_revision` record whose payload `hypothesisId` equals `finalHypothesisRevision` of the manifest
//    (R11.18: the last accepted revision; the record id is not accepted). `none` is refused, not scored (the Spec defines no score for it).
//  * Origin is read from the stored Claim revision and nothing else.
//  * `source` Evidence: each Citation result is one outcome (`verified` supports, `failed` contradicts), ids `<evidenceId>.c<index>`.
//    `experiment` Evidence: its `outcome`. Approval and Origin never take part in an Evidence status.
//  * Approval status = decision of the record with the highest seq for the target (claim_revision, this run, this revision); `none` if none.
//  * `providerIsMock` = `provider.isMock` of the manifest; a missing or non-boolean value is refused (no guess either way).
import { sha256Hex, parseCanonicalText } from "../canonical.js";
import type { EvaluatorConfig } from "../config.js";
import { isPlainObject, type Json } from "../json.js";
import type { ClaimForPrediction, HypothesisForPrediction } from "../score/prediction.js";
import type { ApprovalStatus, ClaimFacts, EvidenceItem, Origin } from "../score/scoring.js";
import { verifyApprovalStore } from "../verify/approvalChain.js";
import { joinPath, type ReadOnlyFs } from "../verify/fsPort.js";
import type { DerivedDecl, LookupTable } from "../expr/types.js";
export type RunFactsIssueCode =
  | "records_unreadable" | "records_changed" | "record_malformed" | "no_hypothesis_revision" | "no_final_hypothesis" | "final_mismatch"
  | "hypothesis_malformed" | "claim_malformed" | "duplicate_claim" | "evidence_malformed" | "evidence_unknown_claim" | "duplicate_evidence"
  | "provider_unknown" | "run_id_missing" | "approvals_unreadable" | "approvals_invalid" | "approval_malformed";
export interface RunFactsIssue { code: RunFactsIssueCode; id?: string }
export interface RunFacts { runId: string; providerIsMock: boolean; hypothesis: HypothesisForPrediction; claimFacts: ClaimFacts[] }
export type RunFactsResult = { ok: true; value: RunFacts } | { ok: false; issues: RunFactsIssue[] };
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const obj = (v: unknown): { [k: string]: unknown } | undefined => (isPlainObject(v) ? v : undefined);
const fail = (code: RunFactsIssueCode, id?: string): RunFactsResult => ({ ok: false, issues: [id === undefined ? { code } : { code, id }] });
interface Rec { id: string; kind: string; payload: { [k: string]: unknown } }
function parseRecords(bytes: Uint8Array): Rec[] | undefined {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return undefined; }
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const out: Rec[] = [];
  for (const l of lines) {
    let v: unknown;
    try { v = JSON.parse(l); } catch { return undefined; }
    const o = obj(v);
    const p = obj(o?.["payload"]);
    if (o === undefined || p === undefined || typeof o["id"] !== "string" || typeof o["kind"] !== "string") return undefined;
    out.push({ id: o["id"], kind: o["kind"], payload: p });
  }
  return out;
}
function claimOf(c: unknown): { claim: ClaimForPrediction; origin: Origin } | undefined {
  const o = obj(c);
  const id = o?.["claimRevisionId"];
  const origin = o?.["origin"];
  const cl = obj(o?.["claim"]);
  const cond = obj(cl?.["condition"]);
  const resp = obj(obj(cl?.["effect"])?.["response"]);
  if (o === undefined || typeof id !== "string" || !ID.test(id) || (origin !== "ai-inferred" && origin !== "human-authored")) return undefined;
  if (cond === undefined || !("expression" in cond) || resp === undefined || !("status" in resp) || !Array.isArray(resp["fields"])) return undefined;
  const step = resp["step"] === undefined ? "last" : resp["step"];
  if (step !== "last" && !(typeof step === "number" && Number.isSafeInteger(step))) return undefined;
  const fields: { path: string; value: unknown }[] = [];
  for (const f of resp["fields"] as unknown[]) {
    const fo = obj(f);
    if (fo === undefined || typeof fo["path"] !== "string" || !("value" in fo)) return undefined;
    fields.push({ path: fo["path"], value: fo["value"] });
  }
  return { claim: { claimRevisionId: id, condition: cond["expression"], step, status: resp["status"], fields }, origin };
}
function evidenceItems(p: { [k: string]: unknown }): { claimRevisionId: string; items: EvidenceItem[] } | undefined {
  const id = p["evidenceId"];
  const cid = p["claimRevisionId"];
  if (typeof id !== "string" || !ID.test(id) || typeof cid !== "string") return undefined;
  if (p["kind"] === "source") {
    if (!Array.isArray(p["citations"]) || p["citations"].length === 0) return undefined;
    const items: EvidenceItem[] = [];
    for (const c of p["citations"] as unknown[]) {
      const co = obj(c);
      if (co === undefined || !Number.isSafeInteger(co["index"]) || (co["result"] !== "verified" && co["result"] !== "failed")) return undefined;
      items.push({ id: `${id}.c${co["index"] as number}`, kind: "source", outcome: co["result"] === "verified" ? "supports" : "contradicts" });
    }
    return { claimRevisionId: cid, items };
  }
  if (p["kind"] === "experiment") {
    const o = p["outcome"];
    if (o !== "supports" && o !== "contradicts" && o !== "inconclusive") return undefined;
    return { claimRevisionId: cid, items: [{ id, kind: "experiment", outcome: o }] };
  }
  return undefined;
}
export async function extractRunFacts(cfg: EvaluatorConfig, fs: ReadOnlyFs, manifest: { [k: string]: Json }): Promise<RunFactsResult> {
  const runId = manifest["runId"];
  if (typeof runId !== "string" || !ID.test(runId)) return fail("run_id_missing");
  const prov = obj(manifest["provider"]);
  if (prov === undefined || typeof prov["isMock"] !== "boolean") return fail("provider_unknown");
  const listed = (Array.isArray(manifest["artifacts"]) ? (manifest["artifacts"] as unknown[]) : []).map(obj).find((a) => a?.["path"] === "records.jsonl");
  const bytes = await fs.read(joinPath(cfg.runDir, "records.jsonl"));
  if (bytes === undefined) return fail("records_unreadable");
  if (listed === undefined || listed["sha256"] !== sha256Hex(bytes)) return fail("records_changed");
  const recs = parseRecords(bytes);
  if (recs === undefined) return fail("record_malformed");
  const revs = recs.filter((r) => r.kind === "hypothesis_revision");
  if (revs.length === 0) return fail("no_hypothesis_revision");
  // The manifest names the final revision by its `hypothesisId` (the last ACCEPTED one). A hypothesis_revision record is written
  // before Citation verification, so the last record is not necessarily the final revision: select by hypothesisId, exactly one.
  const named = manifest["finalHypothesisRevision"];
  if (typeof named !== "string" || named === "none") return fail("no_final_hypothesis");
  const matching = revs.filter((r) => r.payload["hypothesisId"] === named);
  const last = matching[0];
  if (matching.length !== 1 || last === undefined) return fail("final_mismatch");
  const derived = last.payload["derived"] ?? [];
  const tables = last.payload["tables"] ?? [];
  if (!Array.isArray(derived) || !Array.isArray(tables) || !Array.isArray(last.payload["claims"])) return fail("hypothesis_malformed", last.id);
  const claims: ClaimForPrediction[] = [];
  const origins = new Map<string, Origin>();
  for (const c of last.payload["claims"] as unknown[]) {
    const r = claimOf(c);
    if (r === undefined) return fail("claim_malformed", last.id);
    if (origins.has(r.claim.claimRevisionId)) return fail("duplicate_claim", r.claim.claimRevisionId);
    origins.set(r.claim.claimRevisionId, r.origin);
    claims.push(r.claim);
  }
  // Claim revision ids of every revision of this Run: Evidence must name a known one.
  const allIds = new Set<string>();
  for (const r of revs) for (const c of Array.isArray(r.payload["claims"]) ? (r.payload["claims"] as unknown[]) : []) {
    const id = obj(c)?.["claimRevisionId"];
    if (typeof id === "string") allIds.add(id);
  }
  const evidence = new Map<string, EvidenceItem[]>();
  const seenEv = new Set<string>();
  for (const r of recs) {
    if (r.kind !== "evidence") continue;
    const e = evidenceItems(r.payload);
    if (e === undefined) return fail("evidence_malformed", r.id);
    const eid = r.payload["evidenceId"] as string;
    if (seenEv.has(eid)) return fail("duplicate_evidence", eid);
    seenEv.add(eid);
    if (!allIds.has(e.claimRevisionId)) return fail("evidence_unknown_claim", eid);
    if (!origins.has(e.claimRevisionId)) continue; // belongs to an earlier revision; Evidence is never carried over
    evidence.set(e.claimRevisionId, [...(evidence.get(e.claimRevisionId) ?? []), ...e.items]);
  }
  // Approval status from the Approval_Store, verified again on the bytes read here.
  const ab = await fs.read(joinPath(cfg.approvalsPath, "approvals.jsonl"));
  if (ab === undefined) return fail("approvals_unreadable");
  if (!verifyApprovalStore(ab).ok) return fail("approvals_invalid");
  const status = new Map<string, { seq: number; decision: ApprovalStatus }>();
  for (const line of new TextDecoder().decode(ab).split("\n")) {
    if (line === "") continue;
    const p = parseCanonicalText(line);
    const o = p.ok ? obj(p.value) : undefined;
    if (o === undefined) return fail("approval_malformed");
    if (o["type"] !== "approval") continue;
    const t = obj(o["target"]);
    if (t === undefined || t["kind"] !== "claim_revision" || t["run_id"] !== runId || typeof t["claim_revision_id"] !== "string") continue;
    const cid = t["claim_revision_id"];
    const seq = o["seq"];
    const dec = o["decision"];
    if (typeof seq !== "number" || (dec !== "approved" && dec !== "rejected" && dec !== "needs_changes")) return fail("approval_malformed");
    const prev = status.get(cid);
    if (prev === undefined || seq > prev.seq) status.set(cid, { seq, decision: dec });
  }
  const claimFacts: ClaimFacts[] = claims.map((c) => ({
    claimRevisionId: c.claimRevisionId, origin: origins.get(c.claimRevisionId) as Origin,
    evidence: evidence.get(c.claimRevisionId) ?? [], approval: status.get(c.claimRevisionId)?.decision ?? "none",
  }));
  return { ok: true, value: { runId, providerIsMock: prov["isMock"], hypothesis: { derived: derived as DerivedDecl[], tables: tables as LookupTable[], claims }, claimFacts } };
}
