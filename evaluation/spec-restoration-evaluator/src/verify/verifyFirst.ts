// Verify-first orchestration (task 5.2; R13.2, R13.4 to R13.7, R13.13, R14.11, C10). Nothing is scored here.
// A refusal carries one error per problem. Missing, malformed, unverifiable or inconsistent input is never success.
import type { EvaluatorConfig } from "../config.js";
import type { Json } from "../json.js";
import { isIncomingPath, joinPath, type ReadOnlyFs } from "./fsPort.js";
import { verifyApprovalStore, type ApprovalVerification } from "./approvalChain.js";
import { verifyRun } from "./runVerify.js";

export type RefusalKind =
  | "modified" | "missing" | "unlisted" | "chain_break"
  | "no_manifest" | "manifest_invalid" | "no_completion_marker" | "marker_mismatch" | "incoming_directory"
  | "input_invalid" | "approval_store_invalid";

export interface RefusalError { artifact: string; kind: RefusalKind }

/** The evaluator's reading of an evaluation input that it does not parse itself (adapters come with task 5.5+). */
export type Loaded<T> = { state: "ok"; value: T } | { state: "missing" | "unreadable" | "invalid" };

export interface GroundTruthView {
  /** Value of the authoring status field as stored. */
  authoringStatus: string;
  unitIds: readonly string[];
  approvedDivergenceCount: number;
}
export interface BaselineView { unitIds: readonly string[] }
export interface DecisionsView {
  unitIds: readonly string[];
  /** Number of decided `follow_expected_specification` decisions. */
  followExpectedSpecificationCount: number;
}
export interface InputViews {
  groundTruth: Loaded<GroundTruthView>;
  baseline: Loaded<BaselineView>;
  decisions: Loaded<DecisionsView>;
}

export type VerifyFirstOutcome =
  | { status: "verified"; manifestSha256: string; approval: ApprovalVerification; manifest: { [k: string]: Json } }
  | { status: "refused"; errors: RefusalError[] };

const APPROVALS_FILE = "approvals.jsonl";

/** Cross-input checks (R13.7, R14.11). `approvedStatus` is the stored value that means "approved authoring state". */
export function checkInputConsistency(views: InputViews, approvedStatus: string): RefusalError[] {
  const errors: RefusalError[] = [];
  const gt = views.groundTruth;
  const bl = views.baseline;
  const dc = views.decisions;
  if (gt.state !== "ok") errors.push({ artifact: "ground_truth", kind: gt.state === "missing" ? "missing" : "input_invalid" });
  else if (gt.value.authoringStatus !== approvedStatus) errors.push({ artifact: "ground_truth", kind: "input_invalid" });
  if (bl.state !== "ok") errors.push({ artifact: "baseline", kind: bl.state === "missing" ? "missing" : "input_invalid" });
  if (dc.state !== "ok") errors.push({ artifact: "decisions", kind: dc.state === "missing" ? "missing" : "input_invalid" });
  if (gt.state === "ok" && bl.state === "ok") {
    const g = new Set(gt.value.unitIds);
    const b = new Set(bl.value.unitIds);
    if (g.size !== gt.value.unitIds.length || b.size !== bl.value.unitIds.length) errors.push({ artifact: "baseline", kind: "input_invalid" });
    else if (g.size !== b.size || [...g].some((id) => !b.has(id))) errors.push({ artifact: "baseline", kind: "input_invalid" });
  }
  if (gt.state === "ok" && dc.state === "ok") {
    const g = new Set(gt.value.unitIds);
    if (dc.value.unitIds.some((id) => !g.has(id))) errors.push({ artifact: "decisions", kind: "input_invalid" });
    if (dc.value.followExpectedSpecificationCount !== gt.value.approvedDivergenceCount) errors.push({ artifact: "decisions", kind: "input_invalid" });
  }
  return errors;
}

/** Recomputes the Run hashes and chain, verifies the Approval_Store chain, then checks the inputs. Opens only the permitted files. */
export async function verifyFirst(cfg: EvaluatorConfig, fs: ReadOnlyFs, views: InputViews, approvedStatus: string): Promise<VerifyFirstOutcome> {
  const errors: RefusalError[] = [];

  const run = await verifyRun(fs, cfg.runDir);
  if (!run.ok) for (const p of run.problems) errors.push({ artifact: p.artifact, kind: p.kind });

  let approval: ApprovalVerification | undefined;
  if (isIncomingPath(cfg.approvalsPath)) {
    errors.push({ artifact: APPROVALS_FILE, kind: "approval_store_invalid" });
  } else {
    const bytes = await fs.read(joinPath(cfg.approvalsPath, APPROVALS_FILE));
    if (bytes === undefined) errors.push({ artifact: APPROVALS_FILE, kind: "approval_store_invalid" });
    else {
      approval = verifyApprovalStore(bytes);
      if (!approval.ok) errors.push({ artifact: APPROVALS_FILE, kind: "approval_store_invalid" });
    }
  }

  errors.push(...checkInputConsistency(views, approvedStatus));

  if (errors.length > 0 || !run.ok || approval === undefined) return { status: "refused", errors };
  return { status: "verified", manifestSha256: run.manifestSha256, approval, manifest: run.manifest };
}

/** Exit code policy (R13.4): zero only when verification succeeded. Scoring (5.5+) adds its own condition. */
export function verifyExitCode(o: VerifyFirstOutcome): 0 | 1 {
  return o.status === "verified" ? 0 : 1;
}
