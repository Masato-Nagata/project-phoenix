// Task 5.2: verify-first input checking, including the Approval_Store chain. Synthetic fixtures only.
// Obtained under the provisional transition (R21.22). The approval tamper vectors are shared data files.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonicalJson, parseCanonicalText, sha256Hex } from "../src/canonical.js";
import { parseEvaluatorConfig, pathsOverlap, type EvaluatorConfig } from "../src/config.js";
import { verifyApprovalStore } from "../src/verify/approvalChain.js";
import { verifyRun } from "../src/verify/runVerify.js";
import { checkInputConsistency, verifyExitCode, verifyFirst, type InputViews } from "../src/verify/verifyFirst.js";
import { GENESIS_HASH } from "../src/verify/runVerify.js";
import { buildRun, bytes, cloneFiles, memoryFs } from "./helpers.js";

describe("canonical JSON (own implementation)", () => {
  it("sorts keys, drops whitespace and normalizes -0", () => {
    expect(canonicalJson({ b: 1, a: [true, null, -0, "x\n\u0001"] })).toBe('{"a":[true,null,0,"x\\n\\u0001"],"b":1}');
  });
  it("refuses lone surrogates, unsafe integers, non-finite numbers and non-plain values", () => {
    for (const bad of ["\ud800", 9007199254740993, Infinity, NaN, undefined, () => 1, new Date(0), 10n]) {
      expect(() => canonicalJson({ v: bad })).toThrow();
    }
  });
  it("accepts only text that is already canonical", () => {
    expect(parseCanonicalText('{"a":1}').ok).toBe(true);
    for (const t of ['{"a": 1}', '{"a":1,"a":2}', '{"b":1,"a":1}', '{"a":1}\n', "x", '{"a":1.0}']) expect(parseCanonicalText(t).ok).toBe(false);
  });
});

describe("Run verification (R13.4 to R13.6)", () => {
  it("accepts a consistent Run and reads only the Run directory", async () => {
    const r = buildRun();
    const fs = memoryFs(r.files);
    const res = await verifyRun(fs, r.dir);
    expect(res).toMatchObject({ ok: true, manifestSha256: r.manifestSha256 });
  });
  const mutate = async (f: (files: ReturnType<typeof cloneFiles>, dir: string) => void) => {
    const r = buildRun();
    const files = cloneFiles(r.files);
    f(files, r.dir);
    return verifyRun(memoryFs(files), r.dir);
  };
  it("refuses a modified artifact", async () => {
    const res = await mutate((f, d) => f.set(`${d}/records.jsonl`, bytes("tampered\n")));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.problems.some((p) => p.artifact === "records.jsonl" && p.kind === "modified")).toBe(true);
  });
  it("refuses a missing artifact", async () => {
    const res = await mutate((f, d) => { for (const k of [...f.keys()]) if (k.startsWith(`${d}/blobs/`)) f.delete(k); });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.problems.some((p) => p.kind === "missing")).toBe(true);
  });
  it("refuses an unlisted artifact, including a stale tmp file", async () => {
    for (const name of ["extra.txt", "records.jsonl.tmp", "sub/dir/x"]) {
      const res = await mutate((f, d) => f.set(`${d}/${name}`, bytes("x")));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.problems).toContainEqual({ artifact: name, kind: "unlisted" });
    }
  });
  it("refuses a missing manifest and a missing or wrong marker", async () => {
    const a = await mutate((f, d) => f.delete(`${d}/manifest.json`));
    expect(a).toEqual({ ok: false, problems: [{ artifact: "manifest.json", kind: "no_manifest" }] });
    const b = await mutate((f, d) => f.delete(`${d}/COMPLETE`));
    expect(b).toEqual({ ok: false, problems: [{ artifact: "COMPLETE", kind: "no_completion_marker" }] });
    const c = await mutate((f, d) => f.set(`${d}/COMPLETE`, bytes("0".repeat(64))));
    expect(c.ok).toBe(false);
    if (!c.ok) expect(c.problems).toContainEqual({ artifact: "COMPLETE", kind: "marker_mismatch" });
  });
  it("refuses an invalid manifest", async () => {
    for (const text of ["not json", "[]", '{"artifacts":[],"chain":{"records":-1,"lastHash":"x"}}', '{"artifacts":[{"path":"../x","sha256":"' + "a".repeat(64) + '"}],"chain":{"records":0,"lastHash":"' + "0".repeat(64) + '"}}']) {
      const res = await mutate((f, d) => { f.set(`${d}/manifest.json`, bytes(text)); f.set(`${d}/COMPLETE`, bytes(sha256Hex(text))); });
      expect(res).toEqual({ ok: false, problems: [{ artifact: "manifest.json", kind: "manifest_invalid" }] });
    }
  });
  it("detects a record altered and re-hashed (the chain breaks at the next record and in the manifest)", async () => {
    const res = await mutate((f, d) => {
      const lines = new TextDecoder().decode(f.get(`${d}/records.jsonl`)).trimEnd().split("\n");
      const rec = JSON.parse(lines[0] as string) as { [k: string]: unknown };
      rec["payload"] = { note: "changed" };
      delete rec["hash"];
      lines[0] = canonicalJson({ ...rec, hash: sha256Hex(canonicalJson(rec)) });
      const text = lines.join("\n") + "\n";
      f.set(`${d}/records.jsonl`, bytes(text));
    });
    expect(res.ok).toBe(false);
  });
  it("never reads a directory under .incoming", async () => {
    const r = buildRun("/runs/.incoming/run-0001");
    const fs = memoryFs(r.files);
    const res = await verifyRun(fs, r.dir);
    expect(res).toEqual({ ok: false, problems: [{ artifact: r.dir, kind: "incoming_directory" }] });
    expect(fs.opened).toEqual([]);
  });
});

describe("Approval_Store chain against the shared tamper vectors (R13.13, C10)", () => {
  interface Tamper { name: string; storeText: string; anchor?: { seq: number; hash: string }; expectedOk: boolean; expectedMismatches?: { seq: number; kind: string }[]; expectedRuleViolations?: { seq: number; rule: string }[] }
  const file = new URL("../../../packages/discovery-loop/test-vectors/approval/tamper-cases.json", import.meta.url);
  const vectors = (JSON.parse(readFileSync(file, "utf8")) as { cases: Tamper[] }).cases;
  it("loads the vector set", () => expect(vectors.length).toBeGreaterThanOrEqual(17));
  for (const v of vectors) {
    it(v.name, () => {
      const r = verifyApprovalStore(v.storeText, v.anchor !== undefined ? { anchor: v.anchor } : {});
      expect(r.ok).toBe(v.expectedOk);
      expect(r.mismatches).toEqual(v.expectedMismatches ?? []);
      expect(r.ruleViolations).toEqual(v.expectedRuleViolations ?? []);
    });
  }
  it("accepts the valid chains and states that the tail is not checked without an anchor", () => {
    const valid = JSON.parse(readFileSync(new URL("../../../packages/discovery-loop/test-vectors/approval/valid-chains.json", import.meta.url), "utf8")) as { cases: { storeText: string }[] };
    for (const c of valid.cases) {
      const r = verifyApprovalStore(c.storeText);
      expect(r.ok).toBe(true);
      expect(r.tailTruncation).toBe("not_checked");
    }
  });
  it("refuses bytes that are not UTF-8", () => {
    expect(verifyApprovalStore(new Uint8Array([0xff, 0xfe, 0x00])).ok).toBe(false);
  });
});

describe("input consistency (R13.7, R14.11)", () => {
  const ok: InputViews = {
    groundTruth: { state: "ok", value: { authoringStatus: "approved", unitIds: ["u1", "u2"], approvedDivergenceCount: 1 } },
    baseline: { state: "ok", value: { unitIds: ["u2", "u1"] } },
    decisions: { state: "ok", value: { unitIds: ["u1"], followExpectedSpecificationCount: 1 } },
  };
  it("accepts consistent views", () => expect(checkInputConsistency(ok, "approved")).toEqual([]));
  it("refuses a Ground_Truth that is missing, unreadable, invalid or not approved", () => {
    for (const state of ["missing", "unreadable", "invalid"] as const) expect(checkInputConsistency({ ...ok, groundTruth: { state } }, "approved").length).toBeGreaterThan(0);
    const draft: InputViews = { ...ok, groundTruth: { state: "ok", value: { authoringStatus: "draft", unitIds: ["u1", "u2"], approvedDivergenceCount: 1 } } };
    expect(checkInputConsistency(draft, "approved")).toContainEqual({ artifact: "ground_truth", kind: "input_invalid" });
  });
  it("refuses a missing or malformed Baseline and Decisions", () => {
    expect(checkInputConsistency({ ...ok, baseline: { state: "missing" } }, "approved")).toContainEqual({ artifact: "baseline", kind: "missing" });
    expect(checkInputConsistency({ ...ok, decisions: { state: "invalid" } }, "approved")).toContainEqual({ artifact: "decisions", kind: "input_invalid" });
  });
  it("refuses differing unit ids and differing Approved_Divergence counts", () => {
    expect(checkInputConsistency({ ...ok, baseline: { state: "ok", value: { unitIds: ["u1"] } } }, "approved").length).toBeGreaterThan(0);
    expect(checkInputConsistency({ ...ok, baseline: { state: "ok", value: { unitIds: ["u1", "u1"] } } }, "approved").length).toBeGreaterThan(0);
    expect(checkInputConsistency({ ...ok, decisions: { state: "ok", value: { unitIds: ["u9"], followExpectedSpecificationCount: 1 } } }, "approved").length).toBeGreaterThan(0);
    expect(checkInputConsistency({ ...ok, decisions: { state: "ok", value: { unitIds: ["u1"], followExpectedSpecificationCount: 2 } } }, "approved").length).toBeGreaterThan(0);
  });
});

describe("verifyFirst end to end (no score is produced)", () => {
  const cfg: EvaluatorConfig = {
    maskToken: "<evaluator-masked:v1>", runDir: "/in/run", groundTruthPath: "/in/gt.json", decisionsPath: "/in/decisions.json",
    baselinePath: "/in/baseline.json", approvalsPath: "/in/approvals", outputDir: "/out",
  };
  const views: InputViews = {
    groundTruth: { state: "ok", value: { authoringStatus: "approved", unitIds: ["u1"], approvedDivergenceCount: 0 } },
    baseline: { state: "ok", value: { unitIds: ["u1"] } },
    decisions: { state: "ok", value: { unitIds: [], followExpectedSpecificationCount: 0 } },
  };
  const storeText = (() => {
    const head = { approver: "Alice Example", decision: "approved", prev_hash: GENESIS_HASH, rationale: "Synthetic.", recorded_by: "human", seq: 1, target: { kind: "run", run_id: "run-0001" }, timestamp: "2025-01-01T12:00:00Z", type: "approval" };
    return canonicalJson({ ...head, hash: sha256Hex(canonicalJson(head)) }) + "\n";
  })();
  const world = () => {
    const r = buildRun();
    const files = cloneFiles(r.files);
    files.set("/in/approvals/approvals.jsonl", bytes(storeText));
    return files;
  };
  it("verifies a consistent world, exit code 0, and opens only permitted paths", async () => {
    const fs = memoryFs(world());
    const o = await verifyFirst(cfg, fs, views, "approved");
    expect(o.status).toBe("verified");
    expect(verifyExitCode(o)).toBe(0);
    expect(fs.opened.every((p) => p.startsWith("/in/run/") || p === "/in/approvals/approvals.jsonl")).toBe(true);
  });
  it("refuses with a non-zero exit code when the Approval_Store is missing, tampered or broken", async () => {
    const missing = world(); missing.delete("/in/approvals/approvals.jsonl");
    const tampered = world(); tampered.set("/in/approvals/approvals.jsonl", bytes(storeText.replace("Synthetic.", "Changed.")));
    for (const files of [missing, tampered]) {
      const o = await verifyFirst(cfg, memoryFs(files), views, "approved");
      expect(o.status).toBe("refused");
      expect(verifyExitCode(o)).toBe(1);
      if (o.status === "refused") expect(o.errors).toContainEqual({ artifact: "approvals.jsonl", kind: "approval_store_invalid" });
    }
  });
  it("names every problem and does not stop at the first", async () => {
    const files = world();
    files.set("/in/run/records.jsonl", bytes("x\n"));
    files.set("/in/run/stray", bytes("x"));
    files.delete("/in/approvals/approvals.jsonl");
    const o = await verifyFirst(cfg, memoryFs(files), { ...views, baseline: { state: "missing" } }, "approved");
    expect(o.status).toBe("refused");
    if (o.status === "refused") {
      const kinds = o.errors.map((e) => `${e.artifact}:${e.kind}`);
      expect(kinds).toEqual(expect.arrayContaining(["records.jsonl:modified", "stray:unlisted", "approvals.jsonl:approval_store_invalid", "baseline:missing"]));
    }
  });
  it("does not change any input", async () => {
    const files = world();
    const before = new Map([...files].map(([k, v]) => [k, sha256Hex(v)]));
    await verifyFirst(cfg, memoryFs(files), views, "approved");
    expect(new Map([...files].map(([k, v]) => [k, sha256Hex(v)]))).toEqual(before);
  });
});

describe("EvaluatorConfig", () => {
  const good = { maskToken: "<evaluator-masked:v1>", runDir: "/in/run", groundTruthPath: "/in/gt.json", decisionsPath: "/in/decisions.json", baselinePath: "/in/baseline.json", approvalsPath: "/in/approvals", outputDir: "/out" };
  it("accepts a complete config", () => expect(parseEvaluatorConfig(good).ok).toBe(true));
  it("refuses unknown, missing and malformed fields", () => {
    expect(parseEvaluatorConfig({ ...good, extra: 1 }).ok).toBe(false);
    expect(parseEvaluatorConfig({ ...good, runDir: undefined }).ok).toBe(false);
    expect(parseEvaluatorConfig({ ...good, maskToken: "" }).ok).toBe(false);
    expect(parseEvaluatorConfig({ ...good, maskToken: "a\nb" }).ok).toBe(false);
    expect(parseEvaluatorConfig(null).ok).toBe(false);
    expect(parseEvaluatorConfig([]).ok).toBe(false);
  });
  it("refuses an output directory that overlaps an input", () => {
    expect(parseEvaluatorConfig({ ...good, outputDir: "/in/run/out" }).ok).toBe(false);
    expect(parseEvaluatorConfig({ ...good, outputDir: "/in" }).ok).toBe(false);
    expect(pathsOverlap("/a/b", "/a/bc")).toBe(false);
    expect(pathsOverlap("/a/b/", "/a/b")).toBe(true);
  });
});
