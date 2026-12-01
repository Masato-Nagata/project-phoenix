// Evaluator CLI entry logic (task 5.1 / 5.2 / 5.6; design "Independent_Evaluator"). Obtained under the provisional transition (R21.22).
// One path: config -> output safety -> verify-first -> scoring input built from VERIFIED data only -> score -> exclusive write.
// There is no argument, option or file that supplies a scoring input. Exit codes: 0 scored and written, 1 refused (verification
// or input problem, nothing scored or written), 2 usage, config or output-location problem (nothing read from the Run).
import { parseEvaluatorConfig, type EvaluatorConfig } from "../config.js";
import type { Json } from "../json.js";
import { buildUnitSources, parseBaselineUnits, parseDecisionEntries, parseGroundTruthUnits, SOURCE_UNVERIFIABLE, type BaselineUnitsView, type DecisionView, type GroundTruthUnitsView } from "../inputs/realViews.js";
import { extractRunFacts } from "../inputs/runFacts.js";
import { buildScoringUnits } from "../inputs/scoringUnits.js";
import { checkOutputDir, writeReport, type ExclusiveWriter } from "../output/writeReport.js";
import { runEvaluation } from "../score/run.js";
import type { ScoringInput } from "../score/scoring.js";
import type { ReadOnlyFs } from "../verify/fsPort.js";
import type { InputViews, Loaded } from "../verify/verifyFirst.js";
export const DEFAULT_CONFIG_PATH = "/in/config.json";
export interface CliIo { fs: ReadOnlyFs; writer: ExclusiveWriter; stderr: (line: string) => void }
export interface CliResult { exitCode: 0 | 1 | 2 }
const report = (io: CliIo, o: { [k: string]: string | undefined }): void => io.stderr(JSON.stringify(o));
async function readJson(fs: ReadOnlyFs, path: string): Promise<{ state: "ok"; value: unknown } | { state: "missing" | "invalid" }> {
  const b = await fs.read(path);
  if (b === undefined) return { state: "missing" };
  try { return { state: "ok", value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(b)) }; } catch { return { state: "invalid" }; }
}
export async function runCli(io: CliIo, argv: readonly string[]): Promise<CliResult> {
  let configPath = DEFAULT_CONFIG_PATH;
  if (argv.length === 2 && argv[0] === "--config") configPath = argv[1] as string;
  else if (argv.length !== 0) { report(io, { error: "usage" }); return { exitCode: 2 }; }
  const rc = await readJson(io.fs, configPath);
  if (rc.state !== "ok") { report(io, { error: "config_" + rc.state }); return { exitCode: 2 }; }
  const pc = parseEvaluatorConfig(rc.value);
  if (!pc.ok) { for (const i of pc.error) report(io, { error: "config_invalid", field: i.field, reason: i.reason }); return { exitCode: 2 }; }
  const cfg: EvaluatorConfig = pc.value;
  const inputs = [cfg.runDir, cfg.approvalsPath, cfg.groundTruthPath, cfg.decisionsPath, cfg.baselinePath];
  const out = await checkOutputDir(io.writer, cfg.outputDir, inputs);
  if (!out.ok) { report(io, { error: out.reason }); return { exitCode: 2 }; }
  // Read and parse the three inputs. Nothing is scored from them before verification.
  const [g, b, d] = [await readJson(io.fs, cfg.groundTruthPath), await readJson(io.fs, cfg.baselinePath), await readJson(io.fs, cfg.decisionsPath)];
  let gt: GroundTruthUnitsView | undefined;
  let base: BaselineUnitsView | undefined;
  let dec: DecisionView[] | undefined;
  let baseDiv: number | undefined;
  if (g.state === "ok") { const r = parseGroundTruthUnits(g.value); if (r.ok) gt = r.value; }
  if (b.state === "ok") { const r = parseBaselineUnits(b.value); if (r.ok) { base = r.value; baseDiv = r.value.divergence.items.length; } }
  if (d.state === "ok") { const r = parseDecisionEntries(d.value); if (r.ok) dec = r.value; }
  const loaded = <T>(s: { state: string }, v: T | undefined): Loaded<T> => (v !== undefined ? { state: "ok", value: v } : { state: s.state === "missing" ? "missing" : "invalid" });
  const views: InputViews = {
    groundTruth: loaded(g, gt === undefined ? undefined : { authoringStatus: gt.authoringStatus, unitIds: gt.units.map((u) => u.unitId), approvedDivergenceCount: baseDiv ?? -1 }),
    baseline: loaded(b, base === undefined ? undefined : { unitIds: base.units.map((u) => u.unitId) }),
    decisions: loaded(d, dec === undefined ? undefined : { unitIds: dec.map((x) => x.scenario), followExpectedSpecificationCount: dec.filter((x) => x.decision === "follow_expected_specification").length }),
  };
  let runId: string | undefined;
  const problems: { [k: string]: string | undefined }[] = [];
  const outcome = await runEvaluation(cfg, io.fs, views, "approved", async (v): Promise<ScoringInput | undefined> => {
    // Reached only after the Run, the Approval_Store chain and the input consistency verified.
    const facts = await extractRunFacts(cfg, io.fs, v.manifest as { [k: string]: Json });
    if (!facts.ok) { for (const i of facts.issues) problems.push({ stage: "run", code: i.code, id: i.id }); return undefined; }
    runId = facts.value.runId;
    if (gt === undefined || base === undefined || dec === undefined) return undefined;
    const src = buildUnitSources(gt, base, dec);
    if (!src.ok) { for (const i of src.issues) problems.push({ stage: "join", code: i.code, where: i.where, id: i.id }); return undefined; }
    if (src.notices.includes(SOURCE_UNVERIFIABLE)) io.stderr(JSON.stringify({ stage: "notice", code: SOURCE_UNVERIFIABLE }));
    const units = buildScoringUnits(src.value);
    if (!units.ok) { for (const i of units.issues) problems.push({ stage: "units", code: i.code, where: i.where, id: i.id }); return undefined; }
    return { providerIsMock: facts.value.providerIsMock, nonDeterministicFields: gt.nonDeterministicFields, hypothesis: facts.value.hypothesis, claimFacts: facts.value.claimFacts, units: units.value };
  });
  if (outcome.status === "refused") {
    for (const e of outcome.errors) report(io, { stage: "verify", artifact: e.artifact, kind: e.kind });
    for (const e of outcome.scoringErrors) report(io, { stage: "scoring", code: e.code, id: e.id });
    for (const p of problems) report(io, p);
    return { exitCode: 1 };
  }
  if (runId === undefined) { report(io, { error: "run_id_missing" }); return { exitCode: 1 }; }
  const w = await writeReport(io.writer, cfg.outputDir, inputs, runId, outcome.reportJson);
  if (!w.ok) { report(io, { error: w.reason }); return { exitCode: 1 }; }
  return { exitCode: 0 };
}
