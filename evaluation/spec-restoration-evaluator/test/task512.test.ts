// Task 5.12 (synthetic part). Evaluator unit tests on a saved synthetic Run, through the one verify-first entry.
// Obtained under the provisional transition (R21.22). Fictional data only.
// NOT covered here: the golden test on the committed Baseline. It needs the real Baseline and is not approved for this work.
import { describe, expect, it } from "vitest";
import { canonicalJson, sha256Hex } from "../src/canonical.js";
import type { EvaluatorConfig } from "../src/config.js";
import { runEvaluation } from "../src/score/run.js";
import type { Report, ScoringInput } from "../src/score/scoring.js";
import { GENESIS_HASH } from "../src/verify/runVerify.js";
import type { InputViews } from "../src/verify/verifyFirst.js";
import { buildRun, bytes, cloneFiles, memoryFs, type Files } from "./helpers.js";
import { big, claim, gt, inp, input, lit, qtyPath, small, step, unit } from "./scoreFixtures.js";
const cfg: EvaluatorConfig = {
  maskToken: "<evaluator-masked:v1>", runDir: "/in/run", groundTruthPath: "/in/gt.json", decisionsPath: "/in/decisions.json",
  baselinePath: "/in/baseline.json", approvalsPath: "/in/approvals", outputDir: "/out",
};
const views: InputViews = {
  groundTruth: { state: "ok", value: { authoringStatus: "approved", unitIds: ["u1"], approvedDivergenceCount: 0 } },
  baseline: { state: "ok", value: { unitIds: ["u1"] } },
  decisions: { state: "ok", value: { unitIds: [], followExpectedSpecificationCount: 0 } },
};
const APPROVALS = "/in/approvals/approvals.jsonl";
const storeText = (() => {
  const head = { approver: "Alice Example", decision: "approved", prev_hash: GENESIS_HASH, rationale: "Synthetic.", recorded_by: "human", seq: 1, target: { kind: "run", run_id: "run-0001" }, timestamp: "2025-01-01T12:00:00Z", type: "approval" };
  return canonicalJson({ ...head, hash: sha256Hex(canonicalJson(head)) }) + "\n";
})();
const world = (): Files => { const f = cloneFiles(buildRun().files); f.set(APPROVALS, bytes(storeText)); return f; };
const ref = step(201, [{ path: "data.total", value: 2000 }]);
/** Seven units: correct, incorrect, no_applying_claim, both limitation codes, baseline_not_covered, and an Approved_Divergence. */
function scoring(): ScoringInput {
  const units = [
    unit("U01", 20, ref),
    unit("U02", 20, step(201, [{ path: "data.total", value: 1 }])),
    unit("U03", undefined, ref),
    unit("U04", 20, ref, { limitation: "fixture_not_reproducible" }),
    unit("U05", 20, ref, { limitation: "unsupported_request_form" }),
    unit("U06", 20, ref, { axisA: { kind: "absent" } }),
    unit("U07", 20, step(400), { axisA: { kind: "present", steps: [ref] }, approvedDivergenceDecisionId: "MD-001" }),
  ];
  return input(units, [big(), small(), claim("clm-0003-r1", gt(inp(qtyPath), lit(1000)), lit(500))]);
}
async function evaluate(files: Files, v: InputViews = views) {
  const fs = memoryFs(files);
  return runEvaluation(cfg, fs, v, "approved", () => scoring());
}
const parse = (json: string): Report => JSON.parse(json) as Report;
describe("task 5.12: saved Run, refusals", () => {
  it("a Run with a modified hash, a missing artifact, an unlisted artifact, or a missing manifest is refused with no score", async () => {
    const keys = [...world().keys()].filter((k) => k.startsWith("/in/run/")).sort();
    const cases: [string, (f: Files) => void][] = [
      ["modified", (f) => f.set("/in/run/records.jsonl", bytes("x" + new TextDecoder().decode(f.get("/in/run/records.jsonl")))) ],
      ["missing", (f) => f.delete(keys.find((k) => k.includes("/blobs/")) as string)],
      ["unlisted", (f) => f.set("/in/run/extra.txt", bytes("x"))],
      ["no manifest", (f) => f.delete("/in/run/manifest.json")],
    ];
    for (const [, mut] of cases) {
      const f = world();
      mut(f);
      const o = await evaluate(f);
      expect(o.status).toBe("refused");
      expect(o.exitCode).not.toBe(0);
      expect("reportJson" in o).toBe(false);
    }
  });
  it("an Approval_Store with a broken chain is refused with no score", async () => {
    const f = world();
    f.set(APPROVALS, bytes(storeText.replace("Alice", "Bob")));
    const o = await evaluate(f);
    expect(o.status).toBe("refused");
    expect("reportJson" in o).toBe(false);
  });
});
describe("task 5.12: saved Run, scored output", () => {
  it("separate axis values, divergence list, every reason code, baseline_not_covered, limitations section, Mock flag", async () => {
    const o = await evaluate(world());
    if (o.status !== "scored") throw new Error("not scored");
    const r = parse(o.reportJson);
    expect(r.axisA.denominator).toBe(6);
    expect(r.axisB.denominator).toBe(7);
    expect(r.axisA.baselineNotCoveredUnitIds).toEqual(["U06"]);
    expect(r.axisA.uncoveredByReason).toEqual({ no_applying_claim: 1, fixture_not_reproducible: 1, unsupported_request_form: 1 });
    expect(r.axisB.uncoveredByReason).toEqual({ no_applying_claim: 1, fixture_not_reproducible: 1, unsupported_request_form: 1 });
    expect(r.approvedDivergences.map((d) => d.unitId)).toEqual(["U07"]);
    expect(r.evaluationLimitations).toEqual([{ unitId: "U04", reasonCode: "fixture_not_reproducible" }, { unitId: "U05", reasonCode: "unsupported_request_form" }]);
    expect(r.provider).toEqual({ isMock: true, notEvidenceOfAiCapability: true });
    expect(r.label).toBe("Spec_Restoration_Evaluation");
    expect(r.axisA).not.toEqual(r.axisB);
    expect(Object.keys(r)).not.toContain("score");
  });
  it("two executions give byte-identical output, and the saved inputs are unchanged and unwritten", async () => {
    const f = world();
    const before = new Map([...f].map(([k, v]) => [k, sha256Hex(v)]));
    const a = await evaluate(f);
    const b = await evaluate(f);
    if (a.status !== "scored" || b.status !== "scored") throw new Error("not scored");
    expect(a.reportJson).toBe(b.reportJson);
    expect(new Map([...f].map(([k, v]) => [k, sha256Hex(v)]))).toEqual(before);
    expect(a.reportJson).not.toMatch(/\/in\/|\/out|T\d\d:\d\d/);
  });
});
