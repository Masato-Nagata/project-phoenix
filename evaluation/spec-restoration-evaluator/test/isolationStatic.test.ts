// Static import isolation, both directions (task 5.13; R13.3, R13.8, R15.1, R15.7). Static analysis of sources; no container is involved.
// Obtained under the provisional transition (R21.22), M5-4B1. This is NOT the container check, the read-denial check, or a formal 5.13 result.
// The positive controls use synthetic in-memory sources. No product file is changed to make a control.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RUNTIME_SOURCE_ALLOWLIST, RUNTIME_SOURCE_ROOTS } from "./isolationRuntimeAllowlist.js";
import {
  analyzeEvaluatorSources,
  analyzeRuntimeSources,
  evaluationChains,
  type RuntimeRules,
  type Violation,
} from "./isolationStaticRules.js";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const evaluatorSrc = fileURLToPath(new URL("../src", import.meta.url));

interface Listing {
  readonly files: string[];
  readonly others: string[];
}
/** Recursive listing with forward-slash relative paths. Anything that is not a plain file or directory is reported, not followed. */
function list(root: string, rel = ""): Listing {
  const out: Listing = { files: [], others: [] };
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const r = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) {
      const sub = list(root, r);
      out.files.push(...sub.files);
      out.others.push(...sub.others);
    } else if (e.isFile()) out.files.push(r);
    else out.others.push(r);
  }
  return out;
}
const codes = (v: readonly Violation[]): string[] => v.map((x) => x.code).sort();

const rules: RuntimeRules = {
  allowlist: new Set(RUNTIME_SOURCE_ALLOWLIST),
  firstPartyPackages: new Set(["ai-client", "analyzer", "verifier", "discovery-loop"]),
};

// ---- synthetic runtime-side fixtures (positive controls: each one must be reported) ----
const A = "packages/discovery-loop/src/a.ts";
const B = "packages/discovery-loop/src/b.ts";
const synthRules: RuntimeRules = { allowlist: new Set([A, B, "packages/analyzer/src/index.ts"]), firstPartyPackages: rules.firstPartyPackages };
const runtimeControls: ReadonlyArray<readonly [string, string, string]> = [
  ["relative path into evaluation/", 'import { x } from "../../../evaluation/spec-restoration-evaluator/src/index.js";\n', "forbidden_reference"],
  ["relative path into evaluation/ (type-only)", 'import type { T } from "../../../evaluation/results/r.js";\nexport type U = T;\n', "forbidden_reference"],
  ["re-export from the evaluator package name", 'export * from "phoenix-spec-restoration-evaluator";\n', "forbidden_reference"],
  ["dynamic import of an evaluation path", 'export const f = () => import("../../../evaluation/ground-truth/x.js");\n', "forbidden_reference"],
  ["require of an evaluation path", 'const m = require("../../../evaluation/review/x");\nexport { m };\n', "forbidden_reference"],
  ["import-equals of an evaluation path", 'import m = require("../../../evaluation/x");\nexport { m };\n', "forbidden_reference"],
  ["import type node of an evaluation path", 'export type T = import("../../../evaluation/x.js").Y;\n', "forbidden_reference"],
  ["computed dynamic import", "export const f = (n: string) => import(n);\n", "non_literal_specifier"],
  ["computed require", "declare const n: string;\nexport const m = require(n);\n", "non_literal_specifier"],
  ["createRequire", 'import { createRequire } from "node:module";\nexport const r = createRequire(import.meta.url);\n', "create_require"],
  ["edge that leaves the allowlist", 'import { x } from "../../other/src/x.js";\nexport { x };\n', "edge_leaves_allowlist"],
  ["unlisted workspace package", 'import { x } from "@phoenix/unlisted";\nexport { x };\n', "edge_leaves_allowlist"],
];

describe("runtime to evaluator direction: positive controls on synthetic sources (R15.7)", () => {
  it.each(runtimeControls)("reports: %s", (_name, text, code) => {
    const v = analyzeRuntimeSources(new Map([[A, text]]), synthRules);
    expect(codes(v)).toContain(code);
  });
  it("accepts a clean synthetic file (negative control against over-detection)", () => {
    const text =
      '// import x from "../../../evaluation/y.js"  (a comment is not an import)\n' +
      'const s = "../../../evaluation/spec-restoration-evaluator";\n' +
      'import { createHash } from "node:crypto";\nimport { b } from "./b.js";\nimport { i } from "@phoenix/analyzer";\nexport const v = [createHash, b, i, s];\n';
    const v = analyzeRuntimeSources(new Map([[A, text], [B, "export const b = 1;\n"]]), synthRules);
    expect(v).toEqual([]);
  });
  it("reports a transitive chain A -> B -> evaluation (R15.1 'direct or transitive')", () => {
    const files = new Map([
      [A, 'import { b } from "./b.js";\nexport const a = b;\n'],
      [B, 'import { x } from "../../../evaluation/review/z.js";\nexport const b = x;\n'],
    ]);
    expect(evaluationChains(files, synthRules)).toContainEqual([A, B, "evaluation"]);
    expect(evaluationChains(new Map([[A, 'import { b } from "./b.js";\nexport const a = b;\n'], [B, "export const b = 1;\n"]]), synthRules)).toEqual([]);
  });
  it("treats an unparsable file as a violation, not as clean", () => {
    expect(codes(analyzeRuntimeSources(new Map([[A, "import { from ;;; ((("]]), synthRules))).toContain("parse_error");
  });
});

describe("evaluator to runtime and Docker/Legacy direction: positive controls on synthetic sources (R13.3)", () => {
  const allowed = new Set(["node:crypto", "node:fs/promises"]);
  const ev: ReadonlyArray<readonly [string, string, string]> = [
    ["relative path into packages/", 'import { x } from "../../../packages/discovery-loop/src/index.js";\nexport { x };\n', "forbidden_reference"],
    ["workspace package", 'import { x } from "@phoenix/analyzer";\nexport { x };\n', "forbidden_reference"],
    ["docker client package", 'import D from "dockerode";\nexport { D };\n', "forbidden_reference"],
    ["child_process", 'import { spawn } from "node:child_process";\nexport { spawn };\n', "forbidden_builtin"],
    ["net without the node: prefix", 'import net from "net";\nexport { net };\n', "forbidden_builtin"],
    ["http", 'import h from "node:http";\nexport { h };\n', "forbidden_builtin"],
    ["unlisted built-in", 'import p from "node:path";\nexport { p };\n', "bare_not_allowed"],
    ["third-party package", 'import x from "lodash";\nexport { x };\n', "bare_not_allowed"],
    ["fetch call", 'export const f = () => fetch("http://127.0.0.1:8056/");\n', "forbidden_global"],
    ["WebSocket construction", 'export const w = () => new WebSocket("ws://x");\n', "forbidden_global"],
    ["file outside src", 'import { x } from "../../outside/x.js";\nexport { x };\n', "edge_leaves_allowlist"],
    ["computed dynamic import", "export const f = (n: string) => import(n);\n", "non_literal_specifier"],
  ];
  it.each(ev)("reports: %s", (_name, text, code) => {
    expect(codes(analyzeEvaluatorSources(new Map([["m.ts", text]]), allowed))).toContain(code);
  });
  it("accepts a clean synthetic evaluator file", () => {
    const files = new Map([
      ["m.ts", 'import { createHash } from "node:crypto";\nimport { writeFile } from "node:fs/promises";\nimport { k } from "./k.js";\nexport const v = [createHash, writeFile, k];\n'],
      ["k.ts", "export const k = 1;\n"],
    ]);
    expect(analyzeEvaluatorSources(files, allowed)).toEqual([]);
  });
});

describe("real runtime sources: explicit allowlist (R13.8, R15.1, R15.7)", () => {
  const present = RUNTIME_SOURCE_ROOTS.map((r) => ({ r, ok: existsSync(join(repoRoot, r)) }));
  it("every explicit root exists (a missing target is a failure, never a pass)", () => {
    expect(present.filter((p) => !p.ok).map((p) => p.r)).toEqual([]);
  });
  const allPresent = present.every((p) => p.ok);
  const disk = allPresent ? RUNTIME_SOURCE_ROOTS.map((r) => list(join(repoRoot, r)).files.map((f) => `${r}/${f}`)).flat().sort() : [];
  const others = allPresent ? RUNTIME_SOURCE_ROOTS.flatMap((r) => list(join(repoRoot, r)).others.map((f) => `${r}/${f}`)) : [];
  it("the allowlist equals the files on disk under the roots (no unlisted file, no missing file)", () => {
    const listed = new Set(RUNTIME_SOURCE_ALLOWLIST);
    const onDisk = new Set(disk);
    expect(RUNTIME_SOURCE_ALLOWLIST.length).toBe(listed.size);
    expect(disk.filter((f) => !listed.has(f))).toEqual([]);
    expect(RUNTIME_SOURCE_ALLOWLIST.filter((f) => !onDisk.has(f))).toEqual([]);
    expect(disk.length).toBeGreaterThan(100);
  });
  it("has only plain .ts files and no link or special file", () => {
    expect(disk.filter((f) => !f.endsWith(".ts"))).toEqual([]);
    expect(others).toEqual([]);
  });
  const files = new Map<string, string>();
  if (allPresent) for (const f of RUNTIME_SOURCE_ALLOWLIST) if (existsSync(join(repoRoot, f))) files.set(f, readFileSync(join(repoRoot, f), "utf8"));
  it("reads every listed file", () => expect(files.size).toBe(RUNTIME_SOURCE_ALLOWLIST.length));
  it("has no import path to the evaluator or to evaluation/ and no edge that leaves the allowlist", () => {
    expect(analyzeRuntimeSources(files, rules)).toEqual([]);
  });
  it("has no transitive chain to the evaluation side", () => {
    expect(evaluationChains(files, rules)).toEqual([]);
  });
});

describe("real evaluator sources (R13.3, R13.8)", () => {
  const l = list(evaluatorSrc);
  const files = new Map(l.files.map((f) => [f, readFileSync(join(evaluatorSrc, f), "utf8")] as const));
  it("finds the evaluator sources and only plain .ts files", () => {
    expect(files.size).toBeGreaterThan(8);
    expect(l.files.filter((f) => !f.endsWith(".ts"))).toEqual([]);
    expect(l.others).toEqual([]);
  });
  it("imports no runtime module, no Docker or Legacy client, and no process or network built-in", () => {
    expect(analyzeEvaluatorSources(files, new Set(["node:crypto", "node:fs/promises"]))).toEqual([]);
  });
});
