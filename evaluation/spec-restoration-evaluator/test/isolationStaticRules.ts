// Static import analysis for the isolation tests of task 5.13 (R13.3, R13.8, R15.1, R15.7).
// Obtained under the provisional transition (R21.22), M5-4B1. Test-support code only; it is not part of the evaluator `src/`.
//
// The analysis reads TypeScript syntax with the compiler API of the already pinned `typescript` (a devDependency of this package),
// so that comments and string contents never count as imports. It is a static check of the first-party sources it is given:
// - It does NOT scan third-party packages, compiled `dist/` files, or string literals that name a protected path.
// - It does NOT replace the access-denial verification under the runtime access rights (R15.8, R15.13) or the run-time import analysis.
import { posix } from "node:path";
import ts from "typescript";

export type RefKind = "import" | "export_from" | "import_equals" | "dynamic_import" | "require" | "import_type";

export interface ModuleRef {
  readonly kind: RefKind;
  /** `null` when the specifier is not a plain string literal (computed import or require). */
  readonly specifier: string | null;
  readonly line: number;
}

export interface CallFact {
  readonly name: string;
  readonly line: number;
}

export interface SourceFacts {
  readonly refs: readonly ModuleRef[];
  readonly calls: readonly CallFact[];
  readonly createRequireLines: readonly number[];
  readonly parseOk: boolean;
}

export type ViolationCode =
  | "parse_error"
  | "non_literal_specifier"
  | "forbidden_reference"
  | "forbidden_builtin"
  | "bare_not_allowed"
  | "forbidden_global"
  | "create_require"
  | "edge_leaves_allowlist";

export interface Violation {
  readonly file: string;
  readonly line: number;
  readonly code: ViolationCode;
  readonly detail: string;
}

export function extractFacts(fileName: string, text: string): SourceFacts {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  // `parseDiagnostics` is not in the public typing. If it is not an array, the file is not trusted (fail-closed).
  const diag = (sf as unknown as { parseDiagnostics?: unknown }).parseDiagnostics;
  const parseOk = Array.isArray(diag) && diag.length === 0;
  const refs: ModuleRef[] = [];
  const calls: CallFact[] = [];
  const createRequireLines: number[] = [];
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const literal = (e: ts.Node | undefined): string | null =>
    e !== undefined && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null;
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n)) {
      refs.push({ kind: "import", specifier: literal(n.moduleSpecifier), line: lineOf(n) });
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier !== undefined) {
      refs.push({ kind: "export_from", specifier: literal(n.moduleSpecifier), line: lineOf(n) });
    } else if (ts.isImportEqualsDeclaration(n) && ts.isExternalModuleReference(n.moduleReference)) {
      refs.push({ kind: "import_equals", specifier: literal(n.moduleReference.expression), line: lineOf(n) });
    } else if (ts.isCallExpression(n)) {
      if (n.expression.kind === ts.SyntaxKind.ImportKeyword) {
        refs.push({ kind: "dynamic_import", specifier: literal(n.arguments[0]), line: lineOf(n) });
      } else if (ts.isIdentifier(n.expression)) {
        if (n.expression.text === "require") refs.push({ kind: "require", specifier: literal(n.arguments[0]), line: lineOf(n) });
        else calls.push({ name: n.expression.text, line: lineOf(n) });
      }
    } else if (ts.isNewExpression(n) && ts.isIdentifier(n.expression)) {
      calls.push({ name: n.expression.text, line: lineOf(n) });
    } else if (ts.isImportTypeNode(n)) {
      const a = n.argument;
      refs.push({ kind: "import_type", specifier: ts.isLiteralTypeNode(a) ? literal(a.literal) : null, line: lineOf(n) });
    }
    if (ts.isIdentifier(n) && n.text === "createRequire") createRequireLines.push(lineOf(n));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return { refs, calls, createRequireLines, parseOk };
}

const EVALUATOR_NAME = "spec-restoration-evaluator";

/**
 * Runtime side (R15.1, R13.8): true when a specifier names the evaluator package, or a path that resolves to the repository-level
 * `evaluation/` directory. `fromRel` is the repository-relative path of the importing file, with forward slashes.
 */
export function isEvaluationSpecifier(fromRel: string, spec: string): boolean {
  const lower = spec.toLowerCase();
  if (lower.includes(EVALUATOR_NAME)) return true;
  const segments = lower.split(/[\\/]/);
  if (spec.startsWith(".")) {
    const resolved = posix.normalize(posix.join(posix.dirname(fromRel), spec.replace(/\\/g, "/"))).toLowerCase();
    return resolved === "evaluation" || resolved.startsWith("evaluation/") || resolved.includes(EVALUATOR_NAME);
  }
  if (spec.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(spec)) return segments.includes("evaluation");
  return segments[0] === "evaluation";
}

/** Resolves a relative specifier to a known repository-relative path (TypeScript sources import with a `.js` suffix). */
export function resolveRelative(fromRel: string, spec: string, known: ReadonlySet<string>): string | null {
  const base = posix.normalize(posix.join(posix.dirname(fromRel), spec.replace(/\\/g, "/")));
  const candidates = [base, base.replace(/\.[cm]?js$/, ".ts"), `${base}.ts`, `${base}/index.ts`, base.replace(/\.js$/, "/index.ts")];
  for (const c of candidates) if (known.has(c)) return c;
  return null;
}

export interface RuntimeRules {
  /** The explicit allowlist of runtime source files (repository-relative, forward slashes). */
  readonly allowlist: ReadonlySet<string>;
  /** Names of first-party workspace packages (`@phoenix/<name>`) that are inside the allowlist. */
  readonly firstPartyPackages: ReadonlySet<string>;
}

function firstPartyTarget(spec: string, rules: RuntimeRules): { pkg: string; sub: string } | null {
  const m = /^@phoenix\/([^/]+)(?:\/(.*))?$/.exec(spec);
  if (m === null) return null;
  const pkg = m[1] as string;
  return rules.firstPartyPackages.has(pkg) ? { pkg, sub: m[2] ?? "" } : null;
}

function runtimeEdge(file: string, spec: string, rules: RuntimeRules): string | "external" | "outside" {
  if (spec.startsWith(".")) return resolveRelative(file, spec, rules.allowlist) ?? "outside";
  const fp = firstPartyTarget(spec, rules);
  if (fp !== null) {
    const from = `packages/${fp.pkg}/src/_virtual.ts`;
    return resolveRelative(from, fp.sub === "" ? "./index.js" : `./${fp.sub}`, rules.allowlist) ?? "outside";
  }
  if (spec.startsWith("@phoenix/")) return "outside";
  return "external";
}

/** Direct violations of the runtime-to-evaluation rule (R15.1, R13.8). The analysis covers every file given. */
export function analyzeRuntimeSources(files: ReadonlyMap<string, string>, rules: RuntimeRules): Violation[] {
  const out: Violation[] = [];
  for (const [file, text] of files) {
    const facts = extractFacts(file, text);
    if (!facts.parseOk) out.push({ file, line: 0, code: "parse_error", detail: "the file could not be parsed" });
    for (const l of facts.createRequireLines) out.push({ file, line: l, code: "create_require", detail: "createRequire is not analysable" });
    for (const r of facts.refs) {
      if (r.specifier === null) {
        out.push({ file, line: r.line, code: "non_literal_specifier", detail: r.kind });
      } else if (isEvaluationSpecifier(file, r.specifier)) {
        out.push({ file, line: r.line, code: "forbidden_reference", detail: `${r.kind}: ${r.specifier}` });
      } else if (runtimeEdge(file, r.specifier, rules) === "outside") {
        out.push({ file, line: r.line, code: "edge_leaves_allowlist", detail: `${r.kind}: ${r.specifier}` });
      }
    }
  }
  return out;
}

/**
 * Transitive check (R15.1 "direct or transitive"): follows the resolved first-party edges and returns every chain
 * that ends at a reference to the evaluation side. Every file of the allowlist is a start point.
 */
export function evaluationChains(files: ReadonlyMap<string, string>, rules: RuntimeRules): string[][] {
  const graph = new Map<string, string[]>();
  const sink = new Set<string>();
  for (const [file, text] of files) {
    const next: string[] = [];
    for (const r of extractFacts(file, text).refs) {
      if (r.specifier === null) continue;
      if (isEvaluationSpecifier(file, r.specifier)) {
        sink.add(file);
        continue;
      }
      const e = runtimeEdge(file, r.specifier, rules);
      if (e !== "outside" && e !== "external") next.push(e);
    }
    graph.set(file, next);
  }
  const chains: string[][] = [];
  const walk = (node: string, path: readonly string[], seen: ReadonlySet<string>): void => {
    if (sink.has(node)) chains.push([...path, "evaluation"]);
    for (const n of graph.get(node) ?? []) if (!seen.has(n)) walk(n, [...path, n], new Set([...seen, n]));
  };
  for (const start of files.keys()) walk(start, [start], new Set([start]));
  return chains;
}

/** Node.js built-ins that give process, network, or container access (R13.3). */
export const FORBIDDEN_BUILTINS: ReadonlySet<string> = new Set([
  "child_process", "cluster", "dgram", "dns", "http", "http2", "https", "net", "tls", "worker_threads", "vm", "inspector", "repl",
]);
const FORBIDDEN_GLOBAL_CALLS: ReadonlySet<string> = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]);

/** Evaluator side (R13.3, R13.8): the evaluator imports only files inside its own `src` and an explicit list of Node built-ins. */
export function analyzeEvaluatorSources(files: ReadonlyMap<string, string>, allowedBuiltins: ReadonlySet<string>): Violation[] {
  const known = new Set(files.keys());
  const out: Violation[] = [];
  for (const [file, text] of files) {
    const facts = extractFacts(file, text);
    if (!facts.parseOk) out.push({ file, line: 0, code: "parse_error", detail: "the file could not be parsed" });
    for (const l of facts.createRequireLines) out.push({ file, line: l, code: "create_require", detail: "createRequire is not analysable" });
    for (const c of facts.calls) {
      if (FORBIDDEN_GLOBAL_CALLS.has(c.name)) out.push({ file, line: c.line, code: "forbidden_global", detail: c.name });
    }
    for (const r of facts.refs) {
      const spec = r.specifier;
      if (spec === null) {
        out.push({ file, line: r.line, code: "non_literal_specifier", detail: r.kind });
        continue;
      }
      const lower = spec.toLowerCase();
      if (/docker/.test(lower) || (!spec.startsWith(".") && /legacy/.test(lower)) || /(^|[\\/])(packages|discovery)([\\/]|$)/.test(lower) || lower.startsWith("@phoenix/")) {
        out.push({ file, line: r.line, code: "forbidden_reference", detail: `${r.kind}: ${spec}` });
      } else if (spec.startsWith(".")) {
        if (resolveRelative(file, spec, known) === null) out.push({ file, line: r.line, code: "edge_leaves_allowlist", detail: `${r.kind}: ${spec}` });
      } else if (spec.startsWith("node:")) {
        if (FORBIDDEN_BUILTINS.has(spec.slice(5).split("/")[0] as string)) out.push({ file, line: r.line, code: "forbidden_builtin", detail: spec });
        else if (!allowedBuiltins.has(spec)) out.push({ file, line: r.line, code: "bare_not_allowed", detail: spec });
      } else if (FORBIDDEN_BUILTINS.has(spec.split("/")[0] as string)) {
        out.push({ file, line: r.line, code: "forbidden_builtin", detail: spec });
      } else {
        out.push({ file, line: r.line, code: "bare_not_allowed", detail: spec });
      }
    }
  }
  return out;
}
