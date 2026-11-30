// EvaluatorConfig (design: "Independent_Evaluator"). Strict parse of the mounted `evaluator-config.json`.
// OD-14, option (a): `maskToken` is the evaluator's own token. It is used to display a masked position and never takes
// part in equality (see mask.ts), so it may not be derived from, or be compared with, the runtime constant.
import { isPlainObject, type Result } from "./json.js";

export interface EvaluatorConfig {
  maskToken: string;
  runDir: string;
  groundTruthPath: string;
  decisionsPath: string;
  baselinePath: string;
  /** Read-only directory holding the Approval_Store (`approvals.jsonl`). Verified first (R13.2, R13.13). */
  approvalsPath: string;
  /** The one writable directory. It may not overlap any input (R13.9). */
  outputDir: string;
}

const FIELDS = ["maskToken", "runDir", "groundTruthPath", "decisionsPath", "baselinePath", "approvalsPath", "outputDir"] as const;

export type ConfigIssue = { field: string; reason: "not_object" | "missing" | "unknown_field" | "bad_value" | "output_overlaps_input" };

const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** True when one path equals or contains the other. Textual check on normalized absolute paths. */
export function pathsOverlap(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

export function parseEvaluatorConfig(raw: unknown): Result<EvaluatorConfig, ConfigIssue[]> {
  if (!isPlainObject(raw)) return { ok: false, error: [{ field: "", reason: "not_object" }] };
  const issues: ConfigIssue[] = [];
  for (const k of Object.keys(raw)) if (!(FIELDS as readonly string[]).includes(k)) issues.push({ field: k, reason: "unknown_field" });
  const out: { [k: string]: string } = {};
  for (const f of FIELDS) {
    const v = raw[f];
    if (v === undefined) issues.push({ field: f, reason: "missing" });
    else if (typeof v !== "string" || v.length === 0 || v.length > 4096 || v.includes("\0")) issues.push({ field: f, reason: "bad_value" });
    else out[f] = v;
  }
  const token = out["maskToken"];
  if (token !== undefined && (token.length > 64 || /[\u0000-\u001f\u007f]/.test(token))) issues.push({ field: "maskToken", reason: "bad_value" });
  const outDir = out["outputDir"];
  if (outDir !== undefined) {
    for (const f of ["runDir", "groundTruthPath", "decisionsPath", "baselinePath", "approvalsPath"] as const) {
      const p = out[f];
      if (p !== undefined && pathsOverlap(outDir, p)) issues.push({ field: "outputDir", reason: "output_overlaps_input" });
    }
  }
  if (issues.length > 0) return { ok: false, error: issues };
  return { ok: true, value: out as unknown as EvaluatorConfig };
}
