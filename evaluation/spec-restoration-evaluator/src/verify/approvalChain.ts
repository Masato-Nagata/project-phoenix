// Approval_Store chain verification, re-implemented for the evaluator (task 5.2; R13.2, R13.13, C10).
// Read-only and pure: it takes the store text and returns findings. It is tamper DETECTION only. Removal of the
// last lines is not detectable without an external anchor; the evaluator is given none, so `tailTruncation` is
// always `not_checked` and the report must say so. `recorded_by` is a declaration, not an authenticated identity.
import { canonicalJson, parseCanonicalText, sha256Hex } from "../canonical.js";
import { isPlainObject, type Json } from "../json.js";
import { GENESIS_HASH } from "./runVerify.js";

export type ApprovalMismatchKind = "modified" | "missing" | "chain_break";
export interface ApprovalMismatch { seq: number; kind: ApprovalMismatchKind }
export type ApprovalRule = "supersedes_unknown" | "supersedes_not_approval" | "supersedes_target_differs" | "supersedes_already_superseded";
export interface ApprovalRuleViolation { seq: number; rule: ApprovalRule }
export interface ApprovalAnchor { seq: number; hash: string }

export interface ApprovalVerification {
  ok: boolean;
  lineCount: number;
  mismatches: ApprovalMismatch[];
  ruleViolations: ApprovalRuleViolation[];
  tailTruncation: "not_checked" | "excluded_by_anchor";
}

const HEX64 = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const DECISIONS: ReadonlySet<string> = new Set(["approved", "rejected", "needs_changes"]);
const ACTORS: ReadonlySet<string> = new Set(["human", "kiro-development-agent"]);

interface Line {
  seq: number;
  prevHash: string;
  hash: string;
  type: "approval" | "store_rejection";
  target?: Json;
  supersedes?: number;
}

const onlyKeys = (o: { [k: string]: unknown }, required: readonly string[], optional: readonly string[]): boolean => {
  const allowed = new Set([...required, ...optional]);
  return Object.keys(o).every((k) => allowed.has(k)) && required.every((k) => Object.prototype.hasOwnProperty.call(o, k));
};
const isSeq = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function validTarget(t: unknown): boolean {
  if (!isPlainObject(t)) return false;
  if (t["kind"] === "claim_revision") return onlyKeys(t, ["kind", "run_id", "claim_revision_id"], []) && nonEmpty(t["run_id"]) && nonEmpty(t["claim_revision_id"]);
  if (t["kind"] === "run") return onlyKeys(t, ["kind", "run_id"], []) && nonEmpty(t["run_id"]);
  if (t["kind"] === "gate") return onlyKeys(t, ["kind", "gate_id"], []) && nonEmpty(t["gate_id"]);
  return false;
}

/** Shape check of one stored line. Returns the fields the chain logic needs, or undefined. */
function readLine(v: Json): Line | undefined {
  if (!isPlainObject(v)) return undefined;
  const { seq, prev_hash: prevHash, hash } = v as { [k: string]: unknown };
  if (!isSeq(seq) || typeof prevHash !== "string" || !HEX64.test(prevHash) || typeof hash !== "string" || !HEX64.test(hash)) return undefined;
  if (v["type"] === "approval") {
    if (!onlyKeys(v, ["type", "seq", "prev_hash", "hash", "approver", "timestamp", "target", "decision", "rationale", "recorded_by"], ["supersedes"])) return undefined;
    if (!nonEmpty(v["approver"]) || typeof v["timestamp"] !== "string" || !TIMESTAMP.test(v["timestamp"])) return undefined;
    if (typeof v["rationale"] !== "string" || typeof v["decision"] !== "string" || !DECISIONS.has(v["decision"])) return undefined;
    if (typeof v["recorded_by"] !== "string" || !ACTORS.has(v["recorded_by"]) || !validTarget(v["target"])) return undefined;
    const sup = v["supersedes"];
    if (sup !== undefined && !isSeq(sup)) return undefined;
    return { seq, prevHash, hash, type: "approval", target: v["target"] as Json, ...(sup !== undefined ? { supersedes: sup } : {}) };
  }
  if (v["type"] === "store_rejection") {
    if (!onlyKeys(v, ["type", "seq", "prev_hash", "hash", "reason"], ["attempted_seq"])) return undefined;
    if (typeof v["reason"] !== "string") return undefined;
    if (v["attempted_seq"] !== undefined && !isSeq(v["attempted_seq"])) return undefined;
    return { seq, prevHash, hash, type: "store_rejection" };
  }
  return undefined;
}

const kindOrder = (k: ApprovalMismatchKind): number => (k === "modified" ? 0 : k === "missing" ? 1 : 2);

export function verifyApprovalStore(input: string | Uint8Array, opts: { anchor?: ApprovalAnchor } = {}): ApprovalVerification {
  const mismatches: ApprovalMismatch[] = [];
  const violations: ApprovalRuleViolation[] = [];
  const seen = new Set<string>();
  const add = (seq: number, kind: ApprovalMismatchKind): void => {
    if (seen.has(`${seq}:${kind}`)) return;
    seen.add(`${seq}:${kind}`);
    mismatches.push({ seq, kind });
  };

  let text: string;
  if (typeof input === "string") text = input;
  else {
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input);
    } catch {
      add(1, "modified");
      return { ok: false, lineCount: 0, mismatches, ruleViolations: [], tailTruncation: "not_checked" };
    }
  }

  let lineTexts: string[] = [];
  let unterminated = false;
  if (text.length > 0) {
    lineTexts = text.split("\n");
    const last = lineTexts.pop() ?? "";
    if (last !== "") {
      lineTexts.push(last);
      unterminated = true;
    }
  }

  const lines: Line[] = [];
  const approvals = new Map<number, Line>();
  const supersededBy = new Map<number, number>();
  let expected = 1;
  let prevHash: string | undefined = GENESIS_HASH;
  for (let i = 0; i < lineTexts.length; i++) {
    const raw = lineTexts[i] as string;
    const parsed = parseCanonicalText(raw);
    const line = parsed.ok ? readLine(parsed.value) : undefined;
    if (!parsed.ok || line === undefined) {
      add(expected, "modified");
      prevHash = undefined;
      expected += 1;
      continue;
    }
    if (line.seq > expected) {
      add(expected, "missing");
      expected = line.seq;
    } else if (line.seq < expected) {
      add(line.seq, "chain_break");
    }
    const body = { ...(parsed.value as { [k: string]: Json }) };
    delete body["hash"];
    if (sha256Hex(canonicalJson(body)) !== line.hash) add(line.seq, "modified");
    if (unterminated && i === lineTexts.length - 1) add(line.seq, "modified");
    if (prevHash !== undefined && line.prevHash !== prevHash) add(line.seq, "chain_break");
    prevHash = line.hash;
    expected = Math.max(expected, line.seq + 1);
    lines.push(line);

    if (line.type === "approval") {
      if (line.supersedes !== undefined) {
        const target = approvals.get(line.supersedes);
        const earlier = lines.find((l) => l !== line && l.seq === line.supersedes);
        if (target === undefined) {
          violations.push({ seq: line.seq, rule: earlier !== undefined ? "supersedes_not_approval" : "supersedes_unknown" });
        } else if (canonicalJson(target.target) !== canonicalJson(line.target)) {
          violations.push({ seq: line.seq, rule: "supersedes_target_differs" });
        } else if (supersededBy.has(line.supersedes)) {
          violations.push({ seq: line.seq, rule: "supersedes_already_superseded" });
        } else {
          supersededBy.set(line.supersedes, line.seq);
        }
      }
      approvals.set(line.seq, line);
    }
  }

  const anchor = opts.anchor;
  if (anchor !== undefined) {
    const at = lines.find((l) => l.seq === anchor.seq);
    if (at === undefined) add(anchor.seq, "missing");
    else if (at.hash !== anchor.hash) add(anchor.seq, "modified");
  }

  mismatches.sort((a, b) => a.seq - b.seq || kindOrder(a.kind) - kindOrder(b.kind));
  violations.sort((a, b) => a.seq - b.seq);
  const ok = mismatches.length === 0 && violations.length === 0;
  return {
    ok,
    lineCount: lineTexts.length,
    mismatches,
    ruleViolations: violations,
    tailTruncation: anchor !== undefined && ok ? "excluded_by_anchor" : "not_checked",
  };
}
