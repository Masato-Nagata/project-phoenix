// Synthetic world for the Run facts and CLI tests: a Run, an Approval_Store, the three inputs and a config. Fictional data only.
import { canonicalJson, sha256Hex } from "../src/canonical.js";
import type { ExclusiveWriter } from "../src/output/writeReport.js";
import { GENESIS_HASH } from "../src/verify/runVerify.js";
import { bytes, memoryFs, type Files } from "./helpers.js";
export const CONFIG_PATH = "/in/config.json";
export const config = { maskToken: "<evaluator-masked:v1>", runDir: "/in/run", groundTruthPath: "/in/gt.json", decisionsPath: "/in/decisions.json", baselinePath: "/in/baseline.json", approvalsPath: "/in/approvals", outputDir: "/out" };
const expr = (op: string, ...a: unknown[]): unknown => ({ op, left: a[0], right: a[1] });
const lit = (value: unknown): unknown => ({ op: "lit", value });
const inp = (path: string): unknown => ({ op: "input", path });
export const storedClaim = (id: string, total: number, over: { [k: string]: unknown } = {}): unknown => ({
  claimRevisionId: id, origin: "ai-inferred", revision: 1,
  claim: { condition: { description: "d", expression: expr("gt", inp("requests[1].body.qty"), lit(0)) },
    effect: { description: "e", response: { step: "last", status: lit(201), fields: [{ path: "data.total", value: lit(total) }, { path: "data.id", value: lit(1) }] } } },
  ...over,
});
export interface WorldOptions {
  isMock?: boolean | "missing"; final?: string; claimR2?: unknown; extraEvidence?: unknown[]; approvals?: { decision: string; claim: string }[];
  breakRecords?: boolean; origin2?: string; trailing?: boolean;
}
function chainRecords(items: { kind: string; payload: unknown }[]): { text: string; last: string } {
  let prev = GENESIS_HASH;
  const lines = items.map((it, i) => {
    const seq = i + 1;
    const head = { schemaVersion: 1, seq, id: `rec-${String(seq).padStart(6, "0")}`, kind: it.kind, prevHash: prev, payload: it.payload };
    const hash = sha256Hex(canonicalJson(head));
    prev = hash;
    return canonicalJson({ ...head, hash });
  });
  return { text: lines.join("\n") + "\n", last: prev };
}
export function approvalsText(list: { decision: string; claim: string }[]): string {
  let prev = GENESIS_HASH;
  const lines = list.map((a, i) => {
    const head = { approver: "Alice Example", decision: a.decision, prev_hash: prev, rationale: "Synthetic.", recorded_by: "human", seq: i + 1, target: { kind: "claim_revision", run_id: "run-0001", claim_revision_id: a.claim }, timestamp: "2025-01-01T12:00:00Z", type: "approval" };
    const hash = sha256Hex(canonicalJson(head));
    prev = hash;
    return canonicalJson({ ...head, hash });
  });
  return lines.join("\n") + (lines.length > 0 ? "\n" : "");
}
export function world(o: WorldOptions = {}): Files {
  const files: Files = new Map();
  const rec = chainRecords([
    { kind: "run_started", payload: { note: "synthetic" } },
    { kind: "hypothesis_revision", payload: { hypothesisId: "hyp-1", revision: 1, derived: [], tables: [], claims: [storedClaim("clm-0001-r1", 5)] } },
    { kind: "evidence", payload: { evidenceId: "evd-1", kind: "source", claimRevisionId: "clm-0001-r1", citationRecordId: "rec-000009", citations: [{ index: 0, result: "verified" }] } },
    { kind: "hypothesis_revision", payload: { hypothesisId: "hyp-2", revision: 2, predecessor: "hyp-1", derived: [], tables: [], claims: [o.claimR2 ?? storedClaim("clm-0001-r2", 8, o.origin2 === undefined ? {} : { origin: o.origin2 })] } },
    { kind: "evidence", payload: { evidenceId: "evd-2", kind: "source", claimRevisionId: "clm-0001-r2", citationRecordId: "rec-000009", citations: [{ index: 0, result: "verified" }, { index: 1, result: "failed", reason: "quote_not_found" }] } },
    { kind: "evidence", payload: { evidenceId: "evd-3", kind: "experiment", claimRevisionId: "clm-0001-r2", outcome: "supports", experimentId: "exp-1-1", comparisonRecordId: "rec-000010", observationRecordId: "rec-000011", predictionRecordId: "rec-000012" } },
    ...(o.extraEvidence ?? []).map((p) => ({ kind: "evidence", payload: p })),
    // a revision record written before its Citation verification finished: present in the records, but not the final accepted revision
    ...(o.trailing === true ? [{ kind: "hypothesis_revision", payload: { hypothesisId: "hyp-3", revision: 3, predecessor: "hyp-2", derived: [], tables: [], claims: [storedClaim("clm-0001-r3", 1)] } }] : []),
  ]);
  const recText = o.breakRecords === true ? rec.text.replace("synthetic", "synthetiC") : rec.text;
  const provider = o.isMock === "missing" ? { id: "mock", version: "1", model: "m" } : { id: "mock", version: "1", model: "m", isMock: o.isMock ?? true };
  const manifest = canonicalJson({ schemaVersion: 1, runId: "run-0001", provider, finalHypothesisRevision: o.final ?? "hyp-2",
    artifacts: [{ path: "records.jsonl", sha256: sha256Hex(rec.text) }], chain: { lastHash: rec.last, records: recText.split("\n").length - 1 } });
  files.set("/in/run/records.jsonl", bytes(recText));
  files.set("/in/run/manifest.json", bytes(manifest));
  files.set("/in/run/COMPLETE", bytes(sha256Hex(manifest)));
  files.set("/in/approvals/approvals.jsonl", bytes(approvalsText(o.approvals ?? [{ decision: "approved", claim: "clm-0001-r2" }])));
  files.set("/in/gt.json", bytes(JSON.stringify({
    meta: { authoring: { status: "approved" }, non_deterministic_fields: ["data.id"] }, boundary_cases: [{ id: "BC-001" }],
    scenarios: [{ id: "SCN-001", defect_candidates: ["DC-001"], steps: [{ id: "a", role: "setup", request: { method: "POST", path: "/p", body: { qty: 3 } } }, { id: "b", role: "action", request: { method: "POST", path: "/o", body: { qty: 3 } } }],
      expected_specification: { step_expectations: { b: { status: 201, fields: { "data.total": 9, "data.id": { $type: "integer" } } } } } }],
  })));
  files.set("/in/baseline.json", bytes(JSON.stringify({
    scenarios: [{ id: "SCN-001", observed_legacy_behavior: { steps: [
      { step: "a", role: "setup", request: { method: "POST", path: "/p", body: { qty: 3 } }, response: { status: 201, body: { data: { id: 7 } } } },
      { step: "b", role: "action", request: { method: "POST", path: "/o", body: { qty: 3 } }, response: { status: 201, body: { data: { total: 8, id: 1 } } } } ] } }],
    boundary_cases: [{ id: "BC-001", observed: null }], approved_divergences: { count: 1, items: [{ scenario: "SCN-001", decision_id: "MD-001", defect_candidates: ["DC-001"] }] },
  })));
  files.set("/in/decisions.json", bytes(JSON.stringify({ decisions: [{ id: "MD-001", scenario: "SCN-001", decision: "follow_expected_specification", defect_candidates: ["DC-001"] }] })));
  files.set(CONFIG_PATH, bytes(JSON.stringify(config)));
  return files;
}
export function memoryWriter(out: Map<string, Uint8Array>): ExclusiveWriter {
  return {
    async createExclusive(path, data) { if (out.has(path)) return "exists"; out.set(path, data); return "created"; },
    async realDir(path) { return path; },
  };
}
export function io(files: Files, out: Map<string, Uint8Array> = new Map()) {
  const lines: string[] = [];
  const fs = memoryFs(files);
  return { io: { fs, writer: memoryWriter(out), stderr: (l: string) => { lines.push(l); } }, lines, out, fs };
}
