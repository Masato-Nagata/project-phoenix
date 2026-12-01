// Verify-first evaluation entry (tasks 5.2, 5.6, 5.7; R13.4 to R13.6, R13.11, R14.12). Obtained under the provisional
// transition (R21.22). Nothing reaches scoring unless the Run, the Approval_Store chain and the input consistency all verified.
// Scoring input is supplied by a callback that is called ONLY after verification, so an input that failed verification is
// never handed to scoring. This function writes nothing (the output writer is not part of this task).
import type { EvaluatorConfig } from "../config.js";
import type { Json } from "../json.js";
import type { ReadOnlyFs } from "../verify/fsPort.js";
import { verifyFirst, type InputViews, type RefusalError } from "../verify/verifyFirst.js";
import { scoreUnits, type ScoringInput, type ScoringRefusal } from "./scoring.js";

export type EvaluationOutcome =
  | { status: "refused"; exitCode: 1; errors: RefusalError[]; scoringErrors: ScoringRefusal[] }
  | { status: "scored"; exitCode: 0; reportJson: string };

export async function runEvaluation(
  cfg: EvaluatorConfig, fs: ReadOnlyFs, views: InputViews, approvedStatus: string,
  supplyScoringInput: (verified: { manifest: { [k: string]: Json }; manifestSha256: string }) => ScoringInput | undefined | Promise<ScoringInput | undefined>,
): Promise<EvaluationOutcome> {
  const v = await verifyFirst(cfg, fs, views, approvedStatus);
  if (v.status !== "verified") return { status: "refused", exitCode: 1, errors: v.errors, scoringErrors: [] };
  const input = await supplyScoringInput({ manifest: v.manifest, manifestSha256: v.manifestSha256 });
  if (input === undefined) return { status: "refused", exitCode: 1, errors: [{ artifact: "scoring_input", kind: "input_invalid" }], scoringErrors: [] };
  const s = scoreUnits(input);
  if (s.status === "refused") return { status: "refused", exitCode: 1, errors: [{ artifact: "scoring_input", kind: "input_invalid" }], scoringErrors: s.errors };
  return { status: "scored", exitCode: 0, reportJson: s.reportJson };
}
