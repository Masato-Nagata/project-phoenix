// Run facts extraction and CLI integration on a synthetic world (M5-3b, R21.22). Fictional data only.
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/canonical.js";
import { runCli } from "../src/cli/evaluate.js";
import { parseEvaluatorConfig } from "../src/config.js";
import { extractRunFacts } from "../src/inputs/runFacts.js";
import { verifyRun } from "../src/verify/runVerify.js";
import { memoryFs, bytes } from "./helpers.js";
import { CONFIG_PATH, approvalsText, config, io, storedClaim, world, type WorldOptions } from "./cliWorld.js";
const cfg = (() => { const r = parseEvaluatorConfig(config); if (!r.ok) throw new Error("cfg"); return r.value; })();
async function facts(o: WorldOptions = {}) {
  const files = world(o);
  const fs = memoryFs(files);
  const run = await verifyRun(fs, cfg.runDir);
  if (!run.ok) throw new Error("run not verified");
  return extractRunFacts(cfg, fs, run.manifest);
}
describe("Run facts from a verified Run", () => {
  it("takes the last hypothesis_revision (cross-checked with the manifest) and does not carry Evidence over from the earlier revision", async () => {
    const r = await facts();
    if (!r.ok) throw new Error(JSON.stringify(r.issues));
    expect(r.value.hypothesis.claims.map((c) => c.claimRevisionId)).toEqual(["clm-0001-r2"]);
    expect(r.value.claimFacts).toEqual([{ claimRevisionId: "clm-0001-r2", origin: "ai-inferred", approval: "approved", evidence: [
      { id: "evd-2.c0", kind: "source", outcome: "supports" }, { id: "evd-2.c1", kind: "source", outcome: "contradicts" }, { id: "evd-3", kind: "experiment", outcome: "supports" }] }]);
    expect(r.value.runId).toBe("run-0001");
  });
  it("Mock identity comes from the manifest only; a missing flag is refused and neither guessed as real nor as Mock", async () => {
    const real = await facts({ isMock: false });
    expect(real.ok && real.value.providerIsMock).toBe(false);
    const missing = await facts({ isMock: "missing" });
    expect(!missing.ok && missing.issues[0]?.code).toBe("provider_unknown");
  });
  it("`none`, or a name that does not match the last revision, is refused", async () => {
    const none = await facts({ final: "none" });
    expect(!none.ok && none.issues[0]?.code).toBe("no_final_hypothesis");
    const other = await facts({ final: "hyp-9" });
    expect(!other.ok && other.issues[0]?.code).toBe("final_mismatch");
    const byRecordId = await facts({ final: "rec-000004" });
    expect(!byRecordId.ok && byRecordId.issues[0]?.code).toBe("final_mismatch");
  });
  it("the final revision is selected by hypothesisId, not by record position: a trailing record that was never accepted is ignored", async () => {
    const t = await facts({ trailing: true });
    expect(t.ok && t.value.hypothesis.claims.map((c) => c.claimRevisionId)).toEqual(["clm-0001-r2"]);
    const first = await facts({ final: "hyp-1" });
    expect(first.ok && first.value.hypothesis.claims.map((c) => c.claimRevisionId)).toEqual(["clm-0001-r1"]);
  });
  it("Approval and Origin never change an Evidence status; the highest-seq Approval record wins; no record means none", async () => {
    const a = await facts({ origin2: "human-authored", approvals: [{ decision: "needs_changes", claim: "clm-0001-r2" }, { decision: "rejected", claim: "clm-0001-r2" }, { decision: "approved", claim: "clm-0001-r1" }] });
    if (!a.ok) throw new Error(JSON.stringify(a.issues));
    expect(a.value.claimFacts[0]).toMatchObject({ origin: "human-authored", approval: "rejected" });
    expect(a.value.claimFacts[0]?.evidence.map((e) => e.outcome)).toEqual(["supports", "contradicts", "supports"]);
    const none = await facts({ approvals: [] });
    expect(none.ok && none.value.claimFacts[0]?.approval).toBe("none");
  });
  it("malformed claim, evidence for an unknown claim, duplicate evidence and a malformed evidence record are refused", async () => {
    const bad = await facts({ claimR2: storedClaim("clm-0001-r2", 8, { origin: "someone" }) });
    expect(!bad.ok && bad.issues[0]?.code).toBe("claim_malformed");
    const unk = await facts({ extraEvidence: [{ evidenceId: "evd-9", kind: "experiment", claimRevisionId: "clm-0009-r1", outcome: "supports" }] });
    expect(!unk.ok && unk.issues[0]?.code).toBe("evidence_unknown_claim");
    const dup = await facts({ extraEvidence: [{ evidenceId: "evd-3", kind: "experiment", claimRevisionId: "clm-0001-r2", outcome: "supports" }] });
    expect(!dup.ok && dup.issues[0]?.code).toBe("duplicate_evidence");
    const mal = await facts({ extraEvidence: [{ evidenceId: "evd-8", kind: "experiment", claimRevisionId: "clm-0001-r2", outcome: "maybe" }] });
    expect(!mal.ok && mal.issues[0]?.code).toBe("evidence_malformed");
  });
  it("records that are not the verified bytes are refused", async () => {
    const files = world();
    const fs = memoryFs(files);
    const run = await verifyRun(fs, cfg.runDir);
    if (!run.ok) throw new Error("run");
    files.set("/in/run/records.jsonl", bytes("{}\n"));
    const r = await extractRunFacts(cfg, fs, run.manifest);
    expect(!r.ok && r.issues[0]?.code).toBe("records_changed");
  });
});
describe("CLI integration", () => {
  const digest = (f: Map<string, Uint8Array>) => new Map([...f].map(([k, v]) => [k, sha256Hex(v)]));
  it("a synthetic Run gives one result file with the fixed name, label, Mock flag, separate axes and no merged score", async () => {
    const w = io(world());
    const r = await runCli(w.io, []);
    expect(r.exitCode).toBe(0);
    expect([...w.out.keys()]).toEqual(["/out/spec-restoration-run-0001.json"]);
    const rep = JSON.parse(new TextDecoder().decode(w.out.get("/out/spec-restoration-run-0001.json"))) as { label: string; provider: { isMock: boolean }; axisA: { correct: number; baselineNotCovered: number }; axisB: { incorrect: number; uncovered: number }; units: { unitId: string; applyingClaims: { approvalStatus: string; sourceEvidenceStatus: string; experimentEvidenceStatus: string; origin: string }[] }[] };
    expect(rep.label).toBe("Spec_Restoration_Evaluation");
    expect(rep.provider.isMock).toBe(true);
    expect(rep.axisA.correct).toBe(1);
    expect(rep.axisA.baselineNotCovered).toBe(1);
    expect(rep.axisB.incorrect).toBe(1);
    expect(rep.axisB.uncovered).toBe(1);
    expect(rep.units.find((u) => u.unitId === "SCN-001")?.applyingClaims[0]).toMatchObject({ origin: "ai-inferred", sourceEvidenceStatus: "mixed", experimentEvidenceStatus: "supported", approvalStatus: "approved" });
    expect(Object.keys(rep)).not.toContain("score");
    expect(w.lines).toEqual([]);
  });
  it("two executions give byte-identical output and the inputs are unchanged", async () => {
    const files = world();
    const before = digest(files);
    const a = io(files);
    const b = io(files);
    expect((await runCli(a.io, [])).exitCode).toBe(0);
    expect((await runCli(b.io, [])).exitCode).toBe(0);
    expect(a.out.get("/out/spec-restoration-run-0001.json")).toEqual(b.out.get("/out/spec-restoration-run-0001.json"));
    expect(digest(files)).toEqual(before);
  });
  it("verification failure: exit 1, no output, and no scoring input is built (only verify-stage reports)", async () => {
    for (const o of [{ breakRecords: true }, { approvals: [] as { decision: string; claim: string }[] }] as WorldOptions[]) {
      const files = world(o);
      if (o.approvals !== undefined) files.set("/in/approvals/approvals.jsonl", bytes(approvalsText([{ decision: "approved", claim: "clm-0001-r2" }]).replace("Alice", "Mallory")));
      const w = io(files);
      expect((await runCli(w.io, [])).exitCode).toBe(1);
      expect(w.out.size).toBe(0);
      expect(w.lines.length).toBeGreaterThan(0);
      for (const l of w.lines) expect(JSON.parse(l).stage).toBe("verify");
    }
  });
  it("a verified Run whose facts are unusable (no final Hypothesis) is refused after verification with a Run-stage report and no output", async () => {
    const w = io(world({ final: "none" }));
    expect((await runCli(w.io, [])).exitCode).toBe(1);
    expect(w.out.size).toBe(0);
    expect(w.lines.map((l) => JSON.parse(l).stage)).toEqual(["verify", "run"]);
  });
  it("an inconsistent input (different recorded request) is refused at the join with no output", async () => {
    const files = world();
    files.set("/in/baseline.json", bytes(new TextDecoder().decode(files.get("/in/baseline.json")).replace('"qty":3}},"response":{"status":201,"body":{"data":{"total"', '"qty":4}},"response":{"status":201,"body":{"data":{"total"')));
    const w = io(files);
    expect((await runCli(w.io, [])).exitCode).toBe(1);
    expect(w.out.size).toBe(0);
    expect(w.lines.some((l) => JSON.parse(l).stage === "join")).toBe(true);
  });
  it("an existing result file is never overwritten", async () => {
    const out = new Map<string, Uint8Array>([["/out/spec-restoration-run-0001.json", bytes("old")]]);
    const w = io(world(), out);
    expect((await runCli(w.io, [])).exitCode).toBe(1);
    expect(new TextDecoder().decode(out.get("/out/spec-restoration-run-0001.json"))).toBe("old");
  });
  it("usage, config and output-location problems give exit 2 and read nothing of the Run", async () => {
    for (const argv of [["--scoring-input", "x"], ["x"], ["--config"]]) {
      const w = io(world());
      expect((await runCli(w.io, argv)).exitCode).toBe(2);
      expect(w.out.size).toBe(0);
    }
    const bad = world();
    bad.set(CONFIG_PATH, bytes(JSON.stringify({ ...config, extra: 1 })));
    const w1 = io(bad);
    expect((await runCli(w1.io, [])).exitCode).toBe(2);
    const ov = world();
    ov.set(CONFIG_PATH, bytes(JSON.stringify({ ...config, outputDir: "/in/run/out" })));
    const w2 = io(ov);
    expect((await runCli(w2.io, [])).exitCode).toBe(2);
    expect(w2.fs.opened.some((p) => p.startsWith("/in/run/"))).toBe(false);
    const w3 = io(new Map());
    expect((await runCli(w3.io, [])).exitCode).toBe(2);
  });
  it("there is no way to supply a scoring input: the CLI accepts only an optional --config path", async () => {
    const w = io(world());
    expect((await runCli(w.io, ["--config", CONFIG_PATH])).exitCode).toBe(0);
  });
});
