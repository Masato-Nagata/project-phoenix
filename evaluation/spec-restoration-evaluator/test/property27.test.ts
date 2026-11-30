// Task 5.7. Property 27: The evaluator is verify-first and deterministic (R13.4, R13.5, R13.6, R13.11, R14.12).
// Obtained under the provisional transition (R21.22). Synthetic, fictional data only; fixed seed.
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { canonicalJson, sha256Hex } from "../src/canonical.js";
import type { EvaluatorConfig } from "../src/config.js";
import { runEvaluation } from "../src/score/run.js";
import type { ScoringInput } from "../src/score/scoring.js";
import { GENESIS_HASH } from "../src/verify/runVerify.js";
import type { InputViews } from "../src/verify/verifyFirst.js";
import { buildRun, bytes, cloneFiles, memoryFs, type Files } from "./helpers.js";
import { big, input, small, step, unit } from "./scoreFixtures.js";

const SEED = 270027;
const cfg: EvaluatorConfig = {
  maskToken: "<evaluator-masked:v1>", runDir: "/in/run", groundTruthPath: "/in/gt.json", decisionsPath: "/in/decisions.json",
  baselinePath: "/in/baseline.json", approvalsPath: "/in/approvals", outputDir: "/out",
};
const goodViews: InputViews = {
  groundTruth: { state: "ok", value: { authoringStatus: "approved", unitIds: ["u1"], approvedDivergenceCount: 0 } },
  baseline: { state: "ok", value: { unitIds: ["u1"] } },
  decisions: { state: "ok", value: { unitIds: [], followExpectedSpecificationCount: 0 } },
};
const storeText = (() => {
  const head = { approver: "Alice Example", decision: "approved", prev_hash: GENESIS_HASH, rationale: "Synthetic.", recorded_by: "human", seq: 1, target: { kind: "run", run_id: "run-0001" }, timestamp: "2025-01-01T12:00:00Z", type: "approval" };
  return canonicalJson({ ...head, hash: sha256Hex(canonicalJson(head)) }) + "\n";
})();
const APPROVALS = "/in/approvals/approvals.jsonl";
const world = (): Files => {
  const files = cloneFiles(buildRun().files);
  files.set(APPROVALS, bytes(storeText));
  return files;
};
const ref = step(201, [{ path: "data.total", value: 2000 }]);
const scoring = (qtys: number[]): ScoringInput => input(qtys.map((q, i) => unit(`U${String(i).padStart(3, "0")}`, q, ref)), [big(), small()]);
const digest = (f: Files): Map<string, string> => new Map([...f].map(([k, v]) => [k, sha256Hex(v)]));

type Mutation =
  | { kind: "modify"; pick: number; extra: number[] }
  | { kind: "delete"; pick: number }
  | { kind: "unlisted"; name: string }
  | { kind: "approvals_char"; pick: number }
  | { kind: "approvals_missing" }
  | { kind: "view"; which: "gt_draft" | "gt_missing" | "baseline_missing" | "baseline_ids" | "decisions_count" | "decisions_invalid" };
const mutation: fc.Arbitrary<Mutation> = fc.oneof(
  fc.record({ kind: fc.constant("modify" as const), pick: fc.nat(1000), extra: fc.array(fc.integer({ min: 33, max: 126 }), { minLength: 1, maxLength: 8 }) }),
  fc.record({ kind: fc.constant("delete" as const), pick: fc.nat(1000) }),
  fc.record({ kind: fc.constant("unlisted" as const), name: fc.stringMatching(/^[a-z]{1,8}(\.[a-z]{1,3})?$/).filter((n) => n !== "manifest.json" && n !== "records.jsonl") }),
  fc.record({ kind: fc.constant("approvals_char" as const), pick: fc.nat(1000) }),
  fc.constant({ kind: "approvals_missing" as const }),
  fc.record({ kind: fc.constant("view" as const), which: fc.constantFrom(...(["gt_draft", "gt_missing", "baseline_missing", "baseline_ids", "decisions_count", "decisions_invalid"] as const)) }),
);

function apply(m: Mutation): { files: Files; views: InputViews } {
  const files = world();
  let views = goodViews;
  const runKeys = [...files.keys()].filter((k) => k.startsWith("/in/run/")).sort();
  switch (m.kind) {
    case "modify": { const k = runKeys[m.pick % runKeys.length] as string; files.set(k, new Uint8Array([...(files.get(k) as Uint8Array), ...m.extra])); break; }
    case "delete": files.delete(runKeys[m.pick % runKeys.length] as string); break;
    case "unlisted": files.set(`/in/run/${m.name}`, bytes("x")); break;
    case "approvals_char": {
      const t = storeText;
      const i = m.pick % (t.length - 1);
      const c = t.charAt(i) === "z" ? "y" : "z";
      files.set(APPROVALS, bytes(t.slice(0, i) + c + t.slice(i + 1)));
      break;
    }
    case "approvals_missing": files.delete(APPROVALS); break;
    case "view":
      views = m.which === "gt_draft" ? { ...goodViews, groundTruth: { state: "ok", value: { authoringStatus: "draft", unitIds: ["u1"], approvedDivergenceCount: 0 } } }
        : m.which === "gt_missing" ? { ...goodViews, groundTruth: { state: "missing" } }
        : m.which === "baseline_missing" ? { ...goodViews, baseline: { state: "missing" } }
        : m.which === "baseline_ids" ? { ...goodViews, baseline: { state: "ok", value: { unitIds: ["other"] } } }
        : m.which === "decisions_count" ? { ...goodViews, decisions: { state: "ok", value: { unitIds: [], followExpectedSpecificationCount: 1 } } }
        : { ...goodViews, decisions: { state: "invalid" } };
      break;
  }
  return { files, views };
}

describe("Property 27: verify-first", () => {
  it("baseline: the unmodified world is scored", async () => {
    const o = await runEvaluation(cfg, memoryFs(world()), goodViews, "approved", () => scoring([20, 5]));
    expect(o.status).toBe("scored");
    expect(o.exitCode).toBe(0);
  });
  it("any single failure of the Run, the Approval_Store or the inputs: non-zero exit, no score, scoring input never requested", async () => {
    await fc.assert(fc.asyncProperty(mutation, async (m) => {
      const { files, views } = apply(m);
      let requested = 0;
      const o = await runEvaluation(cfg, memoryFs(files), views, "approved", () => { requested += 1; return scoring([20]); });
      expect(o.status).toBe("refused");
      expect(o.exitCode).toBe(1);
      expect(o).not.toHaveProperty("reportJson");
      expect(requested).toBe(0);
      if (o.status === "refused") expect(o.errors.length).toBeGreaterThan(0);
    }), { seed: SEED, numRuns: 300 });
  });
  it("scoring input that fails its own validation gives no score and a non-zero exit", async () => {
    const bad = { ...scoring([20]), claimFacts: [] };
    const o = await runEvaluation(cfg, memoryFs(world()), goodViews, "approved", () => bad);
    expect(o).toMatchObject({ status: "refused", exitCode: 1 });
    expect(o).not.toHaveProperty("reportJson");
    const none = await runEvaluation(cfg, memoryFs(world()), goodViews, "approved", () => undefined);
    expect(none).toMatchObject({ status: "refused", exitCode: 1 });
  });
});

describe("Property 27: determinism and no side effect", () => {
  it("identical inputs give byte-identical output, also when the units come in another order; no input changes", async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 30 }), { minLength: 1, maxLength: 12 }), fc.boolean(), async (qtys, mock) => {
      const files = world();
      const before = digest(files);
      const s1 = { ...scoring(qtys), providerIsMock: mock };
      const s2 = { ...s1, units: [...s1.units].reverse() };
      const fs1 = memoryFs(files);
      const a = await runEvaluation(cfg, fs1, goodViews, "approved", () => s1);
      const b = await runEvaluation(cfg, memoryFs(files), goodViews, "approved", () => s1);
      const c = await runEvaluation(cfg, memoryFs(files), goodViews, "approved", () => s2);
      if (a.status !== "scored" || b.status !== "scored" || c.status !== "scored") throw new Error("expected scored");
      expect(b.reportJson).toBe(a.reportJson);
      expect(c.reportJson).toBe(a.reportJson);
      expect(digest(files)).toEqual(before);
      expect(fs1.opened.every((p) => p.startsWith("/in/run/") || p === APPROVALS)).toBe(true);
    }), { seed: SEED, numRuns: 150 });
  });
});
