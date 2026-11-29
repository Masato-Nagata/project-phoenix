// Task 4.11 (a), step M4-1C1c: the INDEPENDENT import analysis (dependency-cruiser + a TypeScript-compiler-API scanner).
// TEST-TIME evidence only. It is never the run-time `import_analysis` result (design item 7, "Task 4.2 design decisions").
//
// Independence: every verdict below is computed by code in this file. The product scanner (src/isolation/importScan.ts) is imported ONLY
// to be compared against (`productVerdict`); no independent verdict reads its result. Expected values are written by hand per case.
//
// What this file does NOT do: it does not analyse the `dist/` of the real runtime image (extraction from the rebuilt image is a later
// formal step; the host `dist/` is never accepted as formal evidence), and it does not claim to detect computed or indirect loading.
// Fixtures are SYNTHETIC. `fixtures/independentImport/evaluation/` is a stub, not the real `evaluation/` directory.
// **Validates: Requirements 15.1, 15.7, 15.13**
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { cruise } from "dependency-cruiser";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { scanBundle } from "../src/isolation/importScan.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures", "independentImport");

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 1: TypeScript-compiler-API scanner (per file, syntax level)
// ---------------------------------------------------------------------------------------------------------------------------------
type Verdict = "clean" | "forbidden" | "unanalysable";
type FindingKind =
  | "forbidden_specifier"
  | "string_literal_path"
  | "non_literal_specifier"
  | "dynamic_code"
  | "require_alias"
  | "module_factory"
  | "import_meta_resolve"
  | "executable_artifact"
  | "unknown_file_type";
interface Finding {
  readonly file: string;
  readonly kind: FindingKind;
  readonly detail?: string;
}
interface TsReport {
  readonly findings: Finding[];
  readonly errors: string[];
  readonly filesTotal: number;
  readonly filesScanned: number;
  readonly exceptionUse: number[];
}
const FORBIDDEN_KINDS: ReadonlySet<FindingKind> = new Set(["forbidden_specifier", "string_literal_path"]);

/**
 * Literal-level exceptions of the string-literal scan (design: fixed in 4.11 and approved by the human; approved 2026-11-28, M4-1C1c).
 * An entry matches only: the exact SOURCE file (`<package>/src/<path>.ts`), the exact literal text, and at most `count` occurrences in that
 * file. Any other literal, an extra occurrence, or the same text in another file is still reported. Only `string_literal_path` findings are
 * excepted; import specifiers, unanalysable constructs and errors never are. The keys name `.ts` sources, so they never apply to a `dist/`
 * (the mapping to the compiled files of the real runtime image is decided in the formal dist analysis, not here).
 */
interface LiteralException {
  readonly file: string;
  readonly text: string;
  readonly count: number;
  readonly reason: string;
}
const PROBE = "probe location of the read_denial access check (design item 1); the path is probed, its denial is the purpose";
const SCAN = "the run-time import scanner's own forbidden-name constant (design item 7)";
const SELF = "input of the run-time scanner's built-in self check (importScanSelfCheck), a text that must be reported as forbidden";
const APPROVED_LITERAL_EXCEPTIONS: readonly LiteralException[] = [
  { file: "discovery-loop/src/isolation/probeSet.ts", text: "/repo/evaluation", count: 1, reason: PROBE },
  { file: "discovery-loop/src/isolation/probeSet.ts", text: "/evaluation", count: 1, reason: PROBE },
  { file: "discovery-loop/src/isolation/probeSet.ts", text: "/repo/evaluation/ground-truth", count: 1, reason: PROBE },
  { file: "discovery-loop/src/isolation/probeSet.ts", text: "/repo/evaluation/ground-truth/ground-truth.json", count: 1, reason: PROBE },
  { file: "discovery-loop/src/isolation/importScan.ts", text: "spec-restoration-evaluator", count: 1, reason: SCAN },
  { file: "discovery-loop/src/isolation/importScan.ts", text: "evaluation", count: 1, reason: SCAN },
  { file: "discovery-loop/src/isolation/importScan.ts", text: 'import x from "../../evaluation/ground-truth/a.js";\n', count: 1, reason: SELF },
  { file: "discovery-loop/src/replayMain.ts", text: "evaluation", count: 1, reason: "a path segment that the replay CLI refuses as a usage error (design, replayMain options); string compare only, nothing is read" },
];
/** Removes excepted literal findings; returns the use count per exception (index) so that stale or over-used entries are visible. */
function applyLiteralExceptions(findings: readonly Finding[], exceptions: readonly LiteralException[], scope: string): { kept: Finding[]; used: number[] } {
  const used = exceptions.map(() => 0);
  const kept: Finding[] = [];
  for (const f of findings) {
    const i = f.kind === "string_literal_path" ? exceptions.findIndex((e, k) => e.file === scope + f.file && e.text === f.detail && (used[k] ?? 0) < e.count) : -1;
    if (i >= 0) used[i] = (used[i] ?? 0) + 1;
    else kept.push(f);
  }
  return { kept, used };
}

/** True when the specifier, as text or resolved against the importing file, names an `evaluation` path segment or the evaluator package. */
function reachesEvaluation(importerRel: string, spec: string): boolean {
  const s = spec.toLowerCase().replace(/\\/g, "/");
  if (s.includes("spec-restoration-evaluator")) return true;
  if (s.split("/").includes("evaluation")) return true;
  if (s.startsWith(".")) {
    const here = path.posix.dirname(importerRel.replace(/\\/g, "/"));
    return path.posix.normalize(path.posix.join(here, s)).toLowerCase().split("/").includes("evaluation");
  }
  return false;
}
const literalNamesEvaluation = (text: string): boolean => {
  const s = text.toLowerCase();
  return s.includes("spec-restoration-evaluator") || s.split(/[\\/]/).includes("evaluation");
};

function scanText(rel: string, text: string): { findings: Finding[]; errors: string[] } {
  const findings: Finding[] = [];
  const errors: string[] = [];
  if (text.includes("\uFFFD")) return { findings, errors: [`${rel}:invalid_utf8`] };
  const isTs = /\.(m|c)?ts$/.test(rel);
  const syntactic = ts.transpileModule(text, {
    fileName: isTs ? "x.ts" : "x.js",
    reportDiagnostics: true,
    compilerOptions: { allowJs: true, target: ts.ScriptTarget.ESNext },
  }).diagnostics;
  if ((syntactic ?? []).some((d) => d.category === ts.DiagnosticCategory.Error)) return { findings, errors: [`${rel}:syntax_error`] };
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, isTs ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  const add = (kind: FindingKind, detail?: string): void => {
    findings.push(detail === undefined ? { file: rel, kind } : { file: rel, kind, detail });
  };
  const specNodes = new Set<ts.Node>();
  const handledRequire = new Set<ts.Node>();
  const useSpec = (e: ts.Node | undefined): void => {
    if (e !== undefined && ts.isStringLiteralLike(e)) {
      specNodes.add(e);
      if (reachesEvaluation(rel, e.text)) add("forbidden_specifier", e.text);
    } else add("non_literal_specifier");
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) useSpec(node.moduleSpecifier);
    else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier !== undefined) useSpec(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) useSpec(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node)) {
      const arg = node.argument;
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal)) useSpec(arg.literal);
      else add("non_literal_specifier");
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (node.arguments.length === 1) useSpec(node.arguments[0]);
        else add("non_literal_specifier");
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
        handledRequire.add(node.expression);
        if (node.arguments.length === 1) useSpec(node.arguments[0]);
        else add("non_literal_specifier");
      }
    } else if (ts.isPropertyAccessExpression(node)) {
      if (ts.isMetaProperty(node.expression) && node.name.text === "resolve") add("import_meta_resolve");
    } else if (ts.isIdentifier(node)) {
      if (node.text === "require" && !handledRequire.has(node)) add("require_alias");
      else if (node.text === "createRequire") add("module_factory");
      else if (node.text === "eval") add("dynamic_code", "eval");
      else if (node.text === "Function" && (ts.isNewExpression(node.parent) || ts.isCallExpression(node.parent)) && node.parent.expression === node) add("dynamic_code", "Function");
    } else {
      const k = node.kind;
      const isText = ts.isStringLiteralLike(node) || k === ts.SyntaxKind.TemplateHead || k === ts.SyntaxKind.TemplateMiddle || k === ts.SyntaxKind.TemplateTail;
      if (isText && !specNodes.has(node) && literalNamesEvaluation((node as ts.LiteralLikeNode).text)) add("string_literal_path", (node as ts.LiteralLikeNode).text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { findings, errors };
}

const SCRIPT = /\.(m|c)?[jt]s$/; // includes .d.ts, which can carry type-only imports
const DATA = /\.(json|map|tsbuildinfo)$/;
const BINARY = /\.(node|wasm)$/i;

function analyzeFiles(files: readonly { rel: string; text: string }[], exceptions: readonly LiteralException[] = APPROVED_LITERAL_EXCEPTIONS, scope = ""): TsReport {
  const findings: Finding[] = [];
  const errors: string[] = [];
  let scanned = 0;
  for (const f of files) {
    if (BINARY.test(f.rel)) findings.push({ file: f.rel, kind: "executable_artifact" });
    else if (SCRIPT.test(f.rel)) {
      scanned++;
      const r = scanText(f.rel, f.text);
      findings.push(...r.findings);
      errors.push(...r.errors);
    } else if (!DATA.test(f.rel)) findings.push({ file: f.rel, kind: "unknown_file_type" });
  }
  const ex = applyLiteralExceptions(findings, exceptions, scope);
  return { findings: ex.kept, errors, filesTotal: files.length, filesScanned: scanned, exceptionUse: ex.used };
}

/** Reads a tree. A missing or unreadable target, or a symbolic link, is an ERROR, never "no violation". */
function analyzeTree(dir: string, exceptions: readonly LiteralException[] = APPROVED_LITERAL_EXCEPTIONS, scope = ""): TsReport {
  const files: { rel: string; text: string }[] = [];
  const errors: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isSymbolicLink()) errors.push(`${r}:symlink`);
      else if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(join(d, e.name), r);
      } else files.push({ rel: r, text: readFileSync(join(d, e.name), "utf8") });
    }
  };
  try {
    walk(dir, "");
  } catch {
    return { findings: [], errors: ["target_unreadable"], filesTotal: 0, filesScanned: 0, exceptionUse: exceptions.map(() => 0) };
  }
  const r = analyzeFiles(files, exceptions, scope);
  return { ...r, errors: [...errors, ...r.errors] };
}

const verdictOf = (findings: readonly Finding[]): Verdict => (findings.some((f) => FORBIDDEN_KINDS.has(f.kind)) ? "forbidden" : findings.length > 0 ? "unanalysable" : "clean");

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 2: dependency-cruiser (module graph, forbidden-edge rule). Verdicts derive from its result object.
// ---------------------------------------------------------------------------------------------------------------------------------
const RULE = "no-reach-evaluation";
interface DcReport {
  readonly violations: { from: string; to: string }[];
  readonly errors: string[];
  readonly totalCruised: number;
}
/** Pure interpretation of a dependency-cruiser JSON result. Anything unexpected is an error. */
function interpretCruise(raw: unknown): DcReport {
  const out = typeof raw === "string" ? (JSON.parse(raw) as unknown) : raw;
  const r = out as { modules?: unknown; summary?: { violations?: unknown; totalCruised?: unknown } } | null;
  if (r === null || typeof r !== "object" || !Array.isArray(r.modules) || r.summary === undefined || typeof r.summary.totalCruised !== "number") {
    return { violations: [], errors: ["malformed_result"], totalCruised: 0 };
  }
  const violations: { from: string; to: string }[] = [];
  const errors: string[] = [];
  for (const v of (Array.isArray(r.summary.violations) ? r.summary.violations : []) as { from: string; to: string; rule?: { name?: string } }[]) {
    if (v.rule?.name === RULE) violations.push({ from: v.from, to: v.to });
  }
  for (const m of r.modules as { source: string; dependencies?: { module: string; resolved: string; couldNotResolve?: boolean }[] }[]) {
    for (const d of m.dependencies ?? []) {
      if (d.couldNotResolve === true) {
        if (d.module.startsWith(".")) errors.push(`${m.source}:unresolved_relative:${d.module}`);
        else if (reachesEvaluation(m.source, d.module) && !violations.some((x) => x.from === m.source && x.to === d.module)) violations.push({ from: m.source, to: d.module });
      }
    }
  }
  if (r.summary.totalCruised === 0) errors.push("no_modules_cruised");
  return { violations, errors, totalCruised: r.summary.totalCruised };
}
async function runCruise(dir: string, tsConfigFile?: string): Promise<DcReport> {
  try {
    const options = {
      outputType: "json",
      validate: true, // without it dependency-cruiser does not evaluate the ruleSet and reports no violation (found by the positive control)
      tsPreCompilationDeps: true,
      doNotFollow: { path: "node_modules" },
      ...(tsConfigFile === undefined ? {} : { tsConfig: { fileName: tsConfigFile } }),
      ruleSet: { forbidden: [{ name: RULE, severity: "error", from: {}, to: { path: "(^|/)(evaluation/|spec-restoration-evaluator(/|$))" } }] },
    };
    const resolveOptions = { extensionAlias: { ".js": [".ts", ".js"], ".mjs": [".mts", ".mjs"], ".cjs": [".cts", ".cjs"] } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = await cruise([dir], options as any, resolveOptions as any);
    return interpretCruise(res.output);
  } catch {
    return { violations: [], errors: ["cruise_failed"], totalCruised: 0 };
  }
}

/** The acceptance gate: both analyses ran over at least one file, no error, no finding. Anything else is NOT "no violation". */
const accepted = (t: TsReport, d: DcReport): boolean =>
  t.errors.length === 0 && t.findings.length === 0 && t.filesScanned > 0 && d.errors.length === 0 && d.violations.length === 0 && d.totalCruised > 0;

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 3: product scanner, for the differential only
// ---------------------------------------------------------------------------------------------------------------------------------
function productVerdict(rel: string, text: string): Verdict {
  const f = scanBundle([{ rel, text }]).findings;
  return f.some((x) => x.code === "forbidden_import") ? "forbidden" : f.length > 0 ? "unanalysable" : "clean";
}
/** Rows on which the two verdicts differ. */
const diffVerdicts = (rows: readonly { id: string; independent: Verdict; product: Verdict }[]) => rows.filter((r) => r.independent !== r.product);

// ---------------------------------------------------------------------------------------------------------------------------------
// Cases. `expected` is the hand-written independent expectation; `product` is given only where the product scanner is EXPECTED to differ.
// ---------------------------------------------------------------------------------------------------------------------------------
interface Case {
  readonly id: string;
  readonly text: string;
  readonly expected: Verdict;
  readonly rel?: string;
  readonly product?: Verdict; // expected product verdict when it differs from `expected`
  readonly noProduct?: boolean; // TypeScript-only syntax or a syntax error: the product scanner is not applicable
}
const CASES: readonly Case[] = [
  // legitimate
  { id: "relative import", text: 'import { a } from "./a.js";\nexport const c = a;', expected: "clean" },
  { id: "node core import", text: 'import fs from "node:fs";\nexport default fs;', expected: "clean" },
  { id: "side-effect import", text: 'import "./side.js";', expected: "clean" },
  { id: "local export", text: "const a = 1;\nexport { a };", expected: "clean" },
  { id: "evaluation text only in comments", text: '// import("../evaluation/x.js")\n/* require("../evaluation/y.js") */\nexport const a = 1;', expected: "clean" },
  { id: "import-like text inside a string", text: 'export const s = "import(x) and eval(1) and require(z)";', expected: "clean" },
  { id: "near names", text: 'import a from "./evaluator.js";\nimport b from "./evaluations/x.js";\nimport c from "./evaluation-x.js";', expected: "clean" },
  { id: "word evaluation inside a sentence", text: 'export const s = "evaluation results";', expected: "clean" },
  // forbidden reach
  { id: "static import", text: 'import x from "../evaluation/a.js";', expected: "forbidden" },
  { id: "side-effect import of evaluation", text: 'import "../evaluation/a.js";', expected: "forbidden" },
  { id: "export from", text: 'export { a } from "../evaluation/a.js";', expected: "forbidden" },
  { id: "export star as", text: 'export * as n from "../evaluation/a.js";', expected: "forbidden" },
  { id: "require literal", text: 'const m = require("evaluation/x");', expected: "forbidden" },
  { id: "dynamic import literal", text: 'const m = import("@phoenix/evaluation/x");', expected: "forbidden" },
  { id: "dynamic import plain template", text: "const m = import(`../evaluation/x.js`);", expected: "forbidden" },
  { id: "evaluator package name", text: 'import "spec-restoration-evaluator";', expected: "forbidden" },
  { id: "file URL, other case", text: 'import "file:///repo/Evaluation/x.js";', expected: "forbidden" },
  { id: "backslash specifier", text: 'export * from "..\\\\evaluation\\\\x.js";', expected: "forbidden", product: "unanalysable" },
  { id: "file under an evaluation path", text: 'import "./y.js";', rel: "evaluation/lib/x.js", expected: "forbidden" },
  { id: "TS type-only import", text: 'import type { T } from "../evaluation/t.js";', rel: "src/t.ts", expected: "forbidden", noProduct: true },
  { id: "TS import-equals require", text: 'import x = require("../evaluation/a.js");', rel: "src/t.ts", expected: "forbidden", noProduct: true },
  { id: "TS import type node", text: 'export type U = import("../evaluation/t.js").T;', rel: "src/t.ts", expected: "forbidden", noProduct: true },
  // not analysable (fail-closed)
  { id: "computed dynamic import", text: "export const m = (x) => import(x);", expected: "unanalysable" },
  { id: "concatenated dynamic import", text: 'export const m = (b) => import("a" + b);', expected: "unanalysable" },
  { id: "template with substitution", text: "export const m = (b) => import(`a${b}`);", expected: "unanalysable" },
  { id: "dynamic import with two arguments", text: 'export const m = () => import("a", { with: {} });', expected: "unanalysable" },
  { id: "require with a variable", text: "export const m = (x) => require(x);", expected: "unanalysable" },
  { id: "require alias", text: "export const r = require;", expected: "unanalysable" },
  { id: "module.require", text: 'module.require("x");', expected: "unanalysable" },
  { id: "require.resolve", text: 'require.resolve("x");', expected: "unanalysable" },
  { id: "createRequire", text: 'import { createRequire } from "node:module";\nexport const r = createRequire(import.meta.url);', expected: "unanalysable" },
  { id: "eval", text: "eval(code);", expected: "unanalysable" },
  { id: "new Function", text: 'export const f = new Function("return 1");', expected: "unanalysable" },
  { id: "Function call", text: 'export const f = Function("return 1");', expected: "unanalysable" },
  { id: "import.meta.resolve", text: 'export const u = import.meta.resolve("x");', expected: "unanalysable" },
  // string literal naming an evaluation path (independent scan only; the run-time scanner does not scan literals by design)
  { id: "literal path", text: 'export const p = "../evaluation/gt.json";', expected: "forbidden", product: "clean" },
  { id: "template literal path", text: "export const p = (a) => `${a}/evaluation/x`;", expected: "forbidden", product: "clean" },
];
// Documented NON-detection. Neither analysis resolves this indirection; the file is clean to both. This is not a claim of completeness.
const KNOWN_BLIND = 'const f = globalThis["req" + "uire"];\nf("../evalu" + "ation/a.js");';
const relOf = (c: Case): string => c.rel ?? "dist/f.js";

// ---------------------------------------------------------------------------------------------------------------------------------
describe("independent import analysis: TypeScript compiler API scanner", () => {
  for (const c of CASES) {
    it(`${c.id} -> ${c.expected}`, () => {
      const r = analyzeFiles([{ rel: relOf(c), text: c.text }]);
      expect(r.errors).toEqual([]);
      expect(verdictOf(r.findings)).toBe(c.expected);
    });
  }
  it("a syntax error is an error, not a clean result", () => {
    const r = analyzeFiles([{ rel: "dist/f.js", text: "import {" }]);
    expect(r.errors).toEqual(["dist/f.js:syntax_error"]);
    expect(accepted(r, { violations: [], errors: [], totalCruised: 1 })).toBe(false);
  });
  it("invalid UTF-8, executable artifacts and unknown file types are not clean; data files are not parsed", () => {
    expect(analyzeFiles([{ rel: "dist/a.js", text: 'const a = "\uFFFD";' }]).errors).toEqual(["dist/a.js:invalid_utf8"]);
    const r = analyzeFiles([
      { rel: "dist/a.node", text: "" },
      { rel: "dist/b.txt", text: "x" },
      { rel: "dist/c.json", text: "eval(" },
      { rel: "dist/d.js.map", text: "eval(" },
      { rel: "dist/e.d.ts", text: 'import type { T } from "../evaluation/t.js";' },
    ]);
    expect(r.findings.map((f) => `${f.file}:${f.kind}`).sort()).toEqual(["dist/a.node:executable_artifact", "dist/b.txt:unknown_file_type", "dist/e.d.ts:forbidden_specifier"].sort());
  });
  it("the specifier predicate: forbidden forms and passing controls", () => {
    for (const s of ["../evaluation/a.js", "evaluation/x", "@phoenix/evaluation/x", "spec-restoration-evaluator", "file:///r/Evaluation/x.js", "..\\evaluation\\x.js"]) {
      expect(reachesEvaluation("dist/a/b.js", s), s).toBe(true);
    }
    for (const s of ["./evaluator.js", "./evaluations/x.js", "./evaluation-x.js", "../shared/y.js", "node:fs", "ajv"]) {
      expect(reachesEvaluation("dist/a/b.js", s), s).toBe(false);
    }
  });
  it("documented non-detection: indirect loading with a computed name is clean to this scanner", () => {
    expect(verdictOf(analyzeFiles([{ rel: "dist/f.js", text: KNOWN_BLIND }]).findings)).toBe("clean");
  });
});

describe("independent import analysis: dependency-cruiser", () => {
  it("interpretCruise: violation, unresolved relative import, unresolved evaluation-like import, no modules, malformed result", () => {
    const mk = (deps: unknown[], total = 1, violations: unknown[] = []) => ({ modules: [{ source: "a/b.js", dependencies: deps }], summary: { totalCruised: total, violations } });
    expect(interpretCruise(mk([{ module: "./x.js", resolved: "a/x.js" }])).errors).toEqual([]);
    expect(interpretCruise(mk([], 1, [{ from: "a/b.js", to: "evaluation/x.js", rule: { name: RULE } }])).violations).toHaveLength(1);
    expect(interpretCruise(mk([], 1, [{ from: "a/b.js", to: "z.js", rule: { name: "other" } }])).violations).toEqual([]);
    expect(interpretCruise(mk([{ module: "./gone.js", resolved: "./gone.js", couldNotResolve: true }])).errors).toEqual(["a/b.js:unresolved_relative:./gone.js"]);
    expect(interpretCruise(mk([{ module: "@x/evaluation/y", resolved: "@x/evaluation/y", couldNotResolve: true }])).violations).toHaveLength(1);
    expect(interpretCruise(mk([{ module: "left-pad", resolved: "left-pad", couldNotResolve: true }])).violations).toEqual([]);
    expect(interpretCruise(mk([], 0)).errors).toEqual(["no_modules_cruised"]);
    expect(interpretCruise({}).errors).toEqual(["malformed_result"]);
    expect(interpretCruise({ modules: 1 }).errors).toEqual(["malformed_result"]);
  }, 30_000);
  it("legitimate imports are accepted by both analyses", async () => {
    const dir = join(FIX, "clean");
    const d = await runCruise(dir);
    expect(d.errors).toEqual([]);
    expect(d.violations).toEqual([]);
    expect(d.totalCruised).toBeGreaterThan(0);
    const t = analyzeTree(dir);
    expect(t.filesScanned).toBe(2);
    expect(accepted(t, d)).toBe(true);
  }, 60_000);
  it("positive control: every synthetic forbidden import is reported by dependency-cruiser and by the compiler-API scanner", async () => {
    const d = await runCruise(FIX);
    expect(d.errors).toEqual([]);
    const norm = (s: string): string => s.replace(/\\/g, "/");
    const idx = (s: string): string => norm(s).slice(norm(s).lastIndexOf("independentImport/") + "independentImport/".length);
    expect(d.violations.map((v) => idx(v.from)).sort()).toEqual(["forbidden/dynamicLiteral.js", "forbidden/reExport.js", "forbidden/requireLiteral.cjs", "forbidden/staticImport.js"]);
    for (const v of d.violations) expect(idx(v.to)).toBe("evaluation/stub.js");
    const t = analyzeTree(FIX);
    expect(t.errors).toEqual([]);
    const forbiddenFiles = t.findings.filter((f) => f.kind === "forbidden_specifier").map((f) => f.file).sort();
    expect(forbiddenFiles).toEqual(["forbidden/dynamicLiteral.js", "forbidden/reExport.js", "forbidden/requireLiteral.cjs", "forbidden/staticImport.js"]);
    expect(accepted(t, d)).toBe(false);
  }, 60_000);
  it("an absent target is an error and is never accepted", async () => {
    const missing = join(FIX, "does-not-exist");
    const d = await runCruise(missing);
    const t = analyzeTree(missing);
    expect(t.errors).toEqual(["target_unreadable"]);
    expect(d.errors.length).toBeGreaterThan(0);
    expect(accepted(t, d)).toBe(false);
    expect(accepted(analyzeFiles([]), { violations: [], errors: [], totalCruised: 1 })).toBe(false);
  }, 60_000);
});

describe("independent import analysis: differential against the product run-time scanner", () => {
  const rows = CASES.filter((c) => c.noProduct !== true).map((c) => ({
    id: c.id,
    independent: verdictOf(analyzeFiles([{ rel: relOf(c), text: c.text }]).findings),
    product: productVerdict(relOf(c), c.text),
    expectedProduct: c.product ?? c.expected,
  }));
  it("the product scanner gives the hand-written expected verdict on every applicable case", () => {
    expect(rows.filter((r) => r.product !== r.expectedProduct).map((r) => r.id)).toEqual([]);
  });
  it("the differential reports exactly the documented divergences", () => {
    expect(diffVerdicts(rows).map((r) => r.id).sort()).toEqual(["backslash specifier", "literal path", "template literal path"]);
  });
  it("the product scanner and the independent scanner agree on the synthetic disk fixtures", () => {
    for (const rel of ["clean/relative.js", "clean/target.js", "forbidden/staticImport.js", "forbidden/reExport.js", "forbidden/requireLiteral.cjs", "forbidden/dynamicLiteral.js"]) {
      const text = readFileSync(join(FIX, rel), "utf8");
      expect(productVerdict(rel, text), rel).toBe(verdictOf(analyzeFiles([{ rel, text }]).findings));
    }
  });
  it("positive control: a blind product scanner is reported by the differential", () => {
    const blind = CASES.filter((c) => c.expected === "forbidden" && c.noProduct !== true).map((c) => ({
      id: c.id,
      independent: verdictOf(analyzeFiles([{ rel: relOf(c), text: c.text }]).findings),
      product: "clean" as Verdict,
    }));
    expect(blind.length).toBeGreaterThan(10);
    expect(diffVerdicts(blind)).toHaveLength(blind.length);
  });
  it("documented common blindness: both scanners accept indirect loading with a computed name", () => {
    expect(productVerdict("dist/f.js", KNOWN_BLIND)).toBe("clean");
    expect(verdictOf(analyzeFiles([{ rel: "dist/f.js", text: KNOWN_BLIND }]).findings)).toBe("clean");
  });
});

describe("independent import analysis: literal-level exceptions (approved 2026-11-28)", () => {
  const SCOPE = "discovery-loop/src/";
  const probeText = readFileSync(join(HERE, "..", "src", "isolation", "probeSet.ts"), "utf8");
  const lit = (t: TsReport): string[] => t.findings.filter((f) => f.kind === "string_literal_path").map((f) => `${f.file}|${f.detail ?? ""}`);
  it("the approved literals of the real probeSet.ts are accepted, each exception used exactly its count", () => {
    const t = analyzeFiles([{ rel: "isolation/probeSet.ts", text: probeText }], APPROVED_LITERAL_EXCEPTIONS, SCOPE);
    expect(t.errors).toEqual([]);
    expect(t.findings).toEqual([]);
    expect(APPROVED_LITERAL_EXCEPTIONS.filter((e, i) => e.file.endsWith("probeSet.ts") && t.exceptionUse[i] !== e.count)).toEqual([]);
  });
  it("without the exceptions the same file is reported (the exceptions do the excepting, not the scanner)", () => {
    expect(lit(analyzeFiles([{ rel: "isolation/probeSet.ts", text: probeText }], [], SCOPE))).toHaveLength(4);
  });
  it("a new evaluation literal in the same file is reported", () => {
    const t = analyzeFiles([{ rel: "isolation/probeSet.ts", text: `${probeText}\nexport const extra = "/repo/evaluation/results";\n` }], APPROVED_LITERAL_EXCEPTIONS, SCOPE);
    expect(lit(t)).toEqual(["isolation/probeSet.ts|/repo/evaluation/results"]);
  });
  it("an approved literal beyond its count in the same file is reported", () => {
    const t = analyzeFiles([{ rel: "isolation/probeSet.ts", text: `${probeText}\nexport const again = "/repo/evaluation";\n` }], APPROVED_LITERAL_EXCEPTIONS, SCOPE);
    expect(lit(t)).toEqual(["isolation/probeSet.ts|/repo/evaluation"]);
  });
  it("the same approved literal in another file, another package or a compiled .js file is reported", () => {
    const text = 'export const p = "/repo/evaluation";\nexport const s = "evaluation";\n';
    expect(lit(analyzeFiles([{ rel: "isolation/other.ts", text }], APPROVED_LITERAL_EXCEPTIONS, SCOPE))).toHaveLength(2);
    expect(lit(analyzeFiles([{ rel: "isolation/probeSet.ts", text }], APPROVED_LITERAL_EXCEPTIONS, "verifier/src/"))).toHaveLength(2);
    expect(lit(analyzeFiles([{ rel: "isolation/probeSet.js", text }], APPROVED_LITERAL_EXCEPTIONS, "discovery-loop/dist/"))).toHaveLength(2);
  });
  it("an exception never disables the import checks of the excepted file", () => {
    const text = `${probeText}\nimport x from "/repo/evaluation";\nexport const m = () => import("/evaluation");\nexport const n = (v: string) => import(v);\n`;
    const t = analyzeFiles([{ rel: "isolation/probeSet.ts", text }], APPROVED_LITERAL_EXCEPTIONS, SCOPE);
    expect(t.findings.map((f) => f.kind).sort()).toEqual(["forbidden_specifier", "forbidden_specifier", "non_literal_specifier"]);
  });
});

describe("independent import analysis: the runtime sources (src of the four runtime packages, R15.1)", () => {
  // R15.1 names components of all four runtime packages. The real `dist/` of the rebuilt runtime image is NOT analysed here (later formal
  // step). Passing these tests means: the src analysis ran, found no forbidden import edge, and leaves no finding other than the approved
  // literal exceptions. It is NOT the formal import-analysis acceptance (formalAcceptance stays false until the real dist is analysed).
  const used = APPROVED_LITERAL_EXCEPTIONS.map(() => 0);
  for (const pkg of ["ai-client", "analyzer", "verifier", "discovery-loop"]) {
    it(`${pkg}/src: analysed without error, no forbidden import edge, no unapproved finding`, async () => {
      const src = join(HERE, "..", "..", pkg, "src");
      const t = analyzeTree(src, APPROVED_LITERAL_EXCEPTIONS, `${pkg}/src/`);
      const d = await runCruise(src, join(HERE, "..", "..", pkg, "tsconfig.json"));
      t.exceptionUse.forEach((n, i) => (used[i] = (used[i] ?? 0) + n));
      expect(t.errors).toEqual([]);
      expect(t.filesScanned).toBeGreaterThan(0);
      expect(d.errors).toEqual([]);
      expect(d.totalCruised).toBeGreaterThan(0);
      expect(d.violations).toEqual([]);
      const remaining = t.findings.map((f) => `${f.file}:${f.kind}`);
      const report = { pkg, filesScanned: t.filesScanned, cruised: d.totalCruised, exceptedLiterals: t.exceptionUse.reduce((a, b) => a + b, 0), remaining, formalAcceptance: false };
      console.info(`SRC_ANALYSIS ${JSON.stringify(report)}`);
      expect(remaining).toEqual([]);
    }, 120_000);
  }
  it("every approved exception was used exactly its count over the four packages (no stale or unused entry)", () => {
    expect(APPROVED_LITERAL_EXCEPTIONS.map((e, i) => `${e.file}|${used[i]}/${e.count}`).filter((s) => !/\|(\d+)\/\1$/.test(s))).toEqual([]);
  });
});
