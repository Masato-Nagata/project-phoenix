// Independence checks of the evaluator source (R13.3, D4). Static text checks of `src/`; no container is involved.
// Obtained under the provisional transition (R21.22). Full isolation tests are task 5.13 and are not covered here.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ADAPTER_REL_PATH, writeApiViolations } from "./independenceRules.js";

const srcDir = new URL("../src", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });
}

const files = sources(srcDir).map((p) => ({ p, text: readFileSync(p, "utf8") }));
const specifiers = (text: string): string[] =>
  [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)["']([^"']+)["']/g)].map((m) => m[1] as string);

describe("evaluator source independence", () => {
  it("finds the evaluator sources", () => expect(files.length).toBeGreaterThan(8));
  it("imports only relative files inside src and a short list of Node built-ins", () => {
    const allowedBuiltins = new Set(["node:crypto", "node:fs/promises"]);
    for (const f of files) {
      for (const s of specifiers(f.text)) {
        if (s.startsWith("./") || s.startsWith("../")) {
          expect(s.includes("packages") || s.includes("evaluation") || s.includes("discovery"), `${f.p}: ${s}`).toBe(false);
          // relative imports may not leave src
          const depth = (f.p.slice(srcDir.length).match(/[\\/]/g) ?? []).length - 1;
          expect((s.match(/\.\.\//g) ?? []).length <= depth, `${f.p}: ${s}`).toBe(true);
        } else {
          expect(allowedBuiltins.has(s), `${f.p}: ${s}`).toBe(true);
        }
      }
    }
  });
  it("has no computed import or require", () => {
    for (const f of files) {
      expect(/\bimport\s*\(\s*[^"'\s]/.test(f.text), f.p).toBe(false);
      expect(/\brequire\s*\(\s*[^"'\s]/.test(f.text), f.p).toBe(false);
    }
  });
  it("has no Docker, process, network, or external-service access", () => {
    const forbidden = /child_process|node:net|node:http|node:https|node:dgram|node:dns|node:tls|worker_threads|\bfetch\s*\(|XMLHttpRequest|WebSocket|docker/i;
    for (const f of files) expect(forbidden.test(f.text), f.p).toBe(false);
  });
  it("uses no write operation of the file system, except the one output adapter with its one API", () => {
    for (const f of files) {
      const rel = f.p.slice(srcDir.length + 1).replace(/\\/g, "/");
      expect(writeApiViolations(rel, f.text), f.p).toEqual([]);
    }
    // the exception is real: the adapter exists and is the only file that names the allowed API
    const withApi = files.filter((f) => /writeFile/.test(f.text.replace(/\/\/.*$/gm, ""))).map((f) => f.p.slice(srcDir.length + 1).replace(/\\/g, "/"));
    expect(withApi).toEqual([ADAPTER_REL_PATH]);
  });  it("names no runtime package and no protected evaluation path", () => {
    for (const f of files) {
      expect(/@phoenix\/|packages\/(analyzer|ai-client|verifier|discovery-loop)|ground-truth|discovery\/(runs|approvals)/.test(f.text.replace(/\/\/.*$/gm, "")), f.p).toBe(false);
    }
  });
});
