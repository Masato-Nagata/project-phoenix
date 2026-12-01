// Report output (task 5.6 residual; R13.9, R13.11). Obtained under the provisional transition (R21.22).
// The only write the evaluator makes: one new file `spec-restoration-<runId>.json` in the one output directory.
// It never overwrites: the port creates the file exclusively and reports `exists` when it is already there.
import { pathsOverlap } from "../config.js";
export interface ExclusiveWriter {
  /** Creates the file only when it does not exist. Never shortens or replaces an existing file. */
  createExclusive(path: string, data: Uint8Array): Promise<"created" | "exists">;
  /** Resolves a directory to its real path (links and reparse points followed); undefined when it cannot be resolved. */
  realDir(path: string): Promise<string | undefined>;
}
export type WriteReportResult = { ok: true; fileName: string } | { ok: false; reason: "bad_run_id" | "output_overlaps_input" | "output_unresolvable" | "exists" };
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/**
 * Writes the report bytes (already produced by a scored evaluation) into `outputDir`. The file name comes only from the run
 * id after a strict check, so it cannot contain a path separator or `..`. The output directory may not overlap any input,
 * neither as given nor after links are resolved. An input directory that cannot be resolved is compared as given.
 */
/** Output-side safety check, run BEFORE any verification or scoring. Returns the resolved output directory. */
export async function checkOutputDir(w: ExclusiveWriter, outputDir: string, inputDirs: readonly string[]): Promise<{ ok: true; realOut: string } | { ok: false; reason: "output_overlaps_input" | "output_unresolvable" }> {
  if (inputDirs.some((d) => pathsOverlap(outputDir, d))) return { ok: false, reason: "output_overlaps_input" };
  const realOut = await w.realDir(outputDir);
  if (realOut === undefined) return { ok: false, reason: "output_unresolvable" };
  for (const d of inputDirs) {
    const realIn = (await w.realDir(d)) ?? d;
    if (pathsOverlap(realOut, realIn)) return { ok: false, reason: "output_overlaps_input" };
  }
  return { ok: true, realOut };
}
export async function writeReport(w: ExclusiveWriter, outputDir: string, inputDirs: readonly string[], runId: string, reportJson: string): Promise<WriteReportResult> {
  if (!RUN_ID.test(runId)) return { ok: false, reason: "bad_run_id" };
  const chk = await checkOutputDir(w, outputDir, inputDirs);
  if (!chk.ok) return chk;
  const realOut = chk.realOut;
  const fileName = `spec-restoration-${runId}.json`;
  const r = await w.createExclusive(`${realOut.replace(/[\\/]+$/, "")}/${fileName}`, new TextEncoder().encode(reportJson));
  return r === "created" ? { ok: true, fileName } : { ok: false, reason: "exists" };
}
