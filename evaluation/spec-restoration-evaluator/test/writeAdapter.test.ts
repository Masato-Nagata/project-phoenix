// Task 5.6 residual (M5-3a): negative and positive controls of the write rule, and the output adapter. R21.22. Synthetic only.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeExclusiveWriter } from "../src/output/nodeExclusiveWriter.js";
import { writeReport } from "../src/output/writeReport.js";
import { ADAPTER_REL_PATH, writeApiViolations } from "./independenceRules.js";
const adapterOk = `import { realpath, writeFile } from "node:fs/promises";\nexport const w = async (p: string, d: Uint8Array) => { await writeFile(p, d, { flag: "wx" }); await realpath(p); };\n`;
describe("write rule: negative and positive controls", () => {
  it("positive control: the real adapter text passes the rule", () => {
    expect(writeApiViolations(ADAPTER_REL_PATH, adapterOk)).toEqual([]);
  });
  it("Core (any file but the adapter) using a write API is rejected, also in a comment", () => {
    expect(writeApiViolations("score/scoring.ts", 'import { writeFile } from "node:fs/promises"; await writeFile(p, d, { flag: "wx" });')).not.toEqual([]);
    expect(writeApiViolations("verify/runVerify.ts", "const x = 1; // writeFile later")).not.toEqual([]);
  });
  it("a file other than the adapter is rejected even with the adapter's exact code, and a lookalike path is not the adapter", () => {
    expect(writeApiViolations("output/writeReport.ts", adapterOk)).not.toEqual([]);
    expect(writeApiViolations("output/nodeExclusiveWriter2.ts", adapterOk)).not.toEqual([]);
    expect(writeApiViolations("x/output/nodeExclusiveWriter.ts", adapterOk)).not.toEqual([]);
  });
  it("the adapter with an unapproved API is rejected", () => {
    for (const api of ["appendFile", "mkdir", "unlink", "rename(", "copyFile", "createWriteStream", "chmod", "symlink", "truncate", "rm("]) {
      expect(writeApiViolations(ADAPTER_REL_PATH, `${adapterOk}\nawait ${api}(p);`), api).not.toEqual([]);
    }
  });
  it("the adapter's writeFile without the wx flag, with another flag, or called twice is rejected", () => {
    expect(writeApiViolations(ADAPTER_REL_PATH, 'await writeFile(p, d);')).toContain("writeFile_without_wx");
    expect(writeApiViolations(ADAPTER_REL_PATH, 'await writeFile(p, d, { flag: "w" });')).toContain("writeFile_without_wx");
    expect(writeApiViolations(ADAPTER_REL_PATH, 'await writeFile(p, d, { flag: "wx" }); await writeFile(q, d, { flag: "wx" });')).toContain("writeFile_without_wx");
  });
});
describe("output adapter (real file system in a temporary directory)", () => {
  const tmp = (): string => mkdtempSync(join(tmpdir(), "phx-w-"));
  it("creates the report file and never overwrites an existing one", async () => {
    const out = tmp();
    const inp = tmp();
    expect(await writeReport(nodeExclusiveWriter, out, [inp], "run-1", '{"a":1}')).toEqual({ ok: true, fileName: "spec-restoration-run-1.json" });
    expect(await writeReport(nodeExclusiveWriter, out, [inp], "run-1", '{"a":2}')).toEqual({ ok: false, reason: "exists" });
    expect(readFileSync(join(out, "spec-restoration-run-1.json"), "utf8")).toBe('{"a":1}');
    expect(readdirSync(inp)).toEqual([]);
  });
  it("refuses an output directory inside an input directory, and one that contains it", async () => {
    const inp = tmp();
    mkdirSync(join(inp, "sub"));
    expect(await writeReport(nodeExclusiveWriter, join(inp, "sub"), [inp], "run-1", "{}")).toEqual({ ok: false, reason: "output_overlaps_input" });
    expect(readdirSync(join(inp, "sub"))).toEqual([]);
  });
  it("refuses an output directory that is a link into an input directory (checked after resolution)", async () => {
    const inp = tmp();
    const base = tmp();
    const link = join(base, "outlink");
    symlinkSync(inp, link, "dir");
    expect(await writeReport(nodeExclusiveWriter, link, [inp], "run-1", "{}")).toEqual({ ok: false, reason: "output_overlaps_input" });
    expect(readdirSync(inp)).toEqual([]);
  });
  it("refuses an input given as a link that points to the output directory", async () => {
    const out = tmp();
    const base = tmp();
    const link = join(base, "inlink");
    symlinkSync(out, link, "dir");
    expect(await writeReport(nodeExclusiveWriter, out, [link], "run-1", "{}")).toEqual({ ok: false, reason: "output_overlaps_input" });
    expect(readdirSync(out)).toEqual([]);
  });
  it("a pre-placed link at the target file name is not followed (exclusive create fails)", async () => {
    const out = tmp();
    const inp = tmp();
    writeFileSync(join(inp, "victim.txt"), "keep");
    symlinkSync(join(inp, "victim.txt"), join(out, "spec-restoration-run-1.json"));
    expect(await writeReport(nodeExclusiveWriter, out, [inp], "run-1", "overwritten")).toEqual({ ok: false, reason: "exists" });
    expect(readFileSync(join(inp, "victim.txt"), "utf8")).toBe("keep");
  });
  it("a missing output directory is refused and nothing is created", async () => {
    expect(await writeReport(nodeExclusiveWriter, join(tmp(), "nope"), [], "run-1", "{}")).toEqual({ ok: false, reason: "output_unresolvable" });
  });
  it("a run id that could leave the directory is refused", async () => {
    expect(await writeReport(nodeExclusiveWriter, tmp(), [], "../x", "{}")).toEqual({ ok: false, reason: "bad_run_id" });
  });
});
