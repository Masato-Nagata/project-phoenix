// Task 5.6 residual: classifyUncovered and the exclusive report writer. Obtained under the provisional transition (R21.22).
// Synthetic data only. The Node adapter below lives in the test, because src may not contain a write operation (independence.test).
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyUncovered } from "../src/score/classify.js";
import { writeReport, type ExclusiveWriter } from "../src/output/writeReport.js";
const known = new Set(["seed_product", "prep_order"]);
const json = { contentType: "application/json", bodyText: '{"a":1,"b":[true,null]}' };
describe("classifyUncovered", () => {
  it("no limitation for known setup and a canonical JSON body", () => {
    expect(classifyUncovered({ setupSteps: ["seed_product"], knownSetupSteps: known, request: json })).toEqual({ limitation: undefined });
  });
  it("an unknown setup step is fixture_not_reproducible and is named", () => {
    expect(classifyUncovered({ setupSteps: ["tmp_fixture", "seed_product", "tmp_fixture"], knownSetupSteps: known, request: json }))
      .toEqual({ limitation: "fixture_not_reproducible", unknownSetupSteps: ["tmp_fixture"] });
  });
  it("a non-JSON content type or a non-canonical body is unsupported_request_form", () => {
    for (const request of [
      { contentType: "text/plain", bodyText: "x" },
      { contentType: "application/json", bodyText: '{"a": 1}' },
      { contentType: "application/json", bodyText: '{"b":1,"a":2}' },
      { contentType: "application/json", bodyText: '{"a":5.0}' },
      { contentType: "application/json", bodyText: "not json" },
    ]) expect(classifyUncovered({ setupSteps: [], knownSetupSteps: known, request }).limitation).toBe("unsupported_request_form");
  });
  it("both causes: fixture_not_reproducible first, the second as secondary; the unit is one classification", () => {
    expect(classifyUncovered({ setupSteps: ["tmp_fixture"], knownSetupSteps: known, request: { contentType: "text/plain", bodyText: "x" } }))
      .toEqual({ limitation: "fixture_not_reproducible", secondary: "unsupported_request_form", unknownSetupSteps: ["tmp_fixture"] });
  });
  it("a request with neither body nor content type is not limited; a body-less request with a non-JSON type is", () => {
    expect(classifyUncovered({ setupSteps: [], knownSetupSteps: known, request: { contentType: "", bodyText: undefined } }).limitation).toBeUndefined();
    expect(classifyUncovered({ setupSteps: [], knownSetupSteps: known, request: { contentType: "text/plain", bodyText: undefined } }).limitation).toBe("unsupported_request_form");
  });
});
const nodeWriter: ExclusiveWriter = {
  async createExclusive(path, data) {
    try { await writeFile(path, data, { flag: "wx" }); return "created"; } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return "exists";
      throw e;
    }
  },
  async realDir(p) { return p; },
};
describe("writeReport", () => {
  it("creates one new file, never overwrites, and leaves other files untouched", async () => {
    const dir = mkdtempSync(join(tmpdir(), "phx-out-"));
    writeFileSync(join(dir, "other.json"), "keep");
    const a = await writeReport(nodeWriter, dir, ["/in/run"], "run-0001", '{"x":1}');
    expect(a).toEqual({ ok: true, fileName: "spec-restoration-run-0001.json" });
    const b = await writeReport(nodeWriter, dir, ["/in/run"], "run-0001", '{"x":2}');
    expect(b).toEqual({ ok: false, reason: "exists" });
    expect(readFileSync(join(dir, "spec-restoration-run-0001.json"), "utf8")).toBe('{"x":1}');
    expect(readFileSync(join(dir, "other.json"), "utf8")).toBe("keep");
    expect(readdirSync(dir).sort()).toEqual(["other.json", "spec-restoration-run-0001.json"]);
  });
  it("refuses a run id that could leave the directory, and an output directory that overlaps an input", async () => {
    const calls: string[] = [];
    const spy: ExclusiveWriter = { async createExclusive(p) { calls.push(p); return "created"; }, async realDir(p) { return p; } };
    for (const id of ["../x", "a/b", "a\\b", "", ".hidden", "a b", "x".repeat(65)]) expect(await writeReport(spy, "/out", [], id, "{}")).toEqual({ ok: false, reason: "bad_run_id" });
    expect(await writeReport(spy, "/in/run/sub", ["/in/run"], "run-1", "{}")).toEqual({ ok: false, reason: "output_overlaps_input" });
    expect(await writeReport(spy, "/in", ["/in/run"], "run-1", "{}")).toEqual({ ok: false, reason: "output_overlaps_input" });
    expect(calls).toEqual([]);
  });
});
