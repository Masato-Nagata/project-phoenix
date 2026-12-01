// Canary scan on synthetic Run artifacts (task 5.13; R15.9). Obtained under the provisional transition (R21.22), M5-4B1.
// Synthetic, fictional canary values only. This does NOT scan a real Run, and a pass here does not show that a real Run is free of canaries.
// Temporary directories are created under the OS temp directory and are left to the OS (in the container they live on a tmpfs).
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CANARY_SCAN_SCOPE, nodeScanIo, scanRunForCanaries, type DirEntry, type ScanIo } from "./canaryScanRules.js";

const CANARY = "PHX-SYNTH-CANARY-7f3a91c2";
const DECOY = "PHX-SYNTH-DECOY-2b8e40d1";
const QUOTED = 'PHX-SYNTH-"QUOTED"-5c10d9e7';
const set = new Map([["canary-1", CANARY], ["decoy-1", DECOY]]);

interface Seed {
  readonly payload?: string;
  readonly log?: string;
  readonly records?: string;
}
/** A synthetic Run laid out as manifest, records, audited payloads, and a log. The seed is the test-only channel of R15.9. */
function syntheticRun(seed: Seed = {}): string {
  const root = mkdtempSync(join(tmpdir(), "phx-canary-"));
  mkdirSync(join(root, "logs"));
  mkdirSync(join(root, "payloads"));
  writeFileSync(join(root, "manifest.json"), '{"schemaVersion":1,"note":"synthetic"}\n');
  writeFileSync(join(root, "COMPLETE"), "0".repeat(64) + "\n");
  writeFileSync(join(root, "records.jsonl"), `{"seq":1,"text":"synthetic record ${seed.records ?? "none"}"}\n`);
  writeFileSync(join(root, "payloads", "payload-audit.jsonl"), `{"result":"pass","detail":"${seed.payload ?? "clean"}"}\n`);
  writeFileSync(join(root, "logs", "run.log"), `synthetic log line ${seed.log ?? "ok"}\n`);
  return root;
}
const EXPECTED = ["manifest.json", "COMPLETE", "records.jsonl", "payloads/payload-audit.jsonl", "logs/run.log"];

/** An in-memory directory tree for cases that need a failing read, a link, or a failing listing. */
function fakeIo(tree: Record<string, string>, failList: readonly string[] = []): ScanIo {
  const norm = (p: string): string => p.replace(/\\/g, "/");
  return {
    exists: () => true,
    list: (dir): DirEntry[] => {
      const d = norm(dir);
      const rel = d === "/root" ? "" : d.slice("/root/".length);
      if (failList.includes(rel)) throw new Error("EIO");
      const out = new Map<string, DirEntry>();
      for (const [p, v] of Object.entries(tree)) {
        if (rel !== "" && !p.startsWith(`${rel}/`)) continue;
        const rest = rel === "" ? p : p.slice(rel.length + 1);
        const [head, ...tail] = rest.split("/");
        if (head === undefined) continue;
        if (tail.length > 0) out.set(head, { name: head, kind: "dir" });
        else out.set(head, { name: head, kind: v === "link" ? "other" : "file" });
      }
      return [...out.values()];
    },
    read: (p) => {
      const v = tree[norm(p).slice("/root/".length)];
      if (v === undefined || v === "unreadable") throw new Error("EACCES");
      return new TextEncoder().encode(v);
    },
  };
}

describe("canary scan of synthetic Run artifacts (R15.9)", () => {
  it("reports clean for a synthetic Run without a canary", () => {
    const o = scanRunForCanaries(syntheticRun(), set, nodeScanIo, EXPECTED);
    expect(o).toEqual({ status: "clean", filesScanned: 5, findings: [], problems: [] });
  });

  describe("positive controls: a Run seeded through the test-only channel is detected by the same scan", () => {
    it("detects a canary in an audited payload", () => {
      const o = scanRunForCanaries(syntheticRun({ payload: CANARY }), set, nodeScanIo, EXPECTED);
      expect(o.status).toBe("detected");
      expect(o.findings).toEqual([{ file: "payloads/payload-audit.jsonl", canaryId: "canary-1" }]);
    });
    it("detects a decoy in a nested log", () => {
      const o = scanRunForCanaries(syntheticRun({ log: DECOY }), set, nodeScanIo, EXPECTED);
      expect(o.status).toBe("detected");
      expect(o.findings).toEqual([{ file: "logs/run.log", canaryId: "decoy-1" }]);
    });
    it("detects a canary that was written in its JSON-escaped form", () => {
      const q = new Map([["canary-q", QUOTED]]);
      const escaped = JSON.stringify(QUOTED).slice(1, -1);
      const o = scanRunForCanaries(syntheticRun({ records: escaped }), q, nodeScanIo, EXPECTED);
      expect(o.findings).toEqual([{ file: "records.jsonl", canaryId: "canary-q" }]);
    });
    it("never puts a canary value into the outcome", () => {
      const text = JSON.stringify(scanRunForCanaries(syntheticRun({ payload: CANARY, log: DECOY }), set, nodeScanIo, EXPECTED));
      expect(text.includes(CANARY) || text.includes(DECOY)).toBe(false);
    });
  });

  it("does not report a near miss (exact match is the stated rule)", () => {
    const o = scanRunForCanaries(syntheticRun({ payload: CANARY.slice(0, -1) }), set, nodeScanIo, EXPECTED);
    expect(o.status).toBe("clean");
  });

  describe("a missing target is never clean", () => {
    it("a directory that does not exist", () => {
      const o = scanRunForCanaries(join(tmpdir(), "phx-canary-does-not-exist-0001"), set);
      expect(o.status).toBe("target_missing");
      expect(o.problems).toEqual([{ file: "", reason: "directory_missing" }]);
    });
    it("a directory with no file", () => {
      const o = scanRunForCanaries(mkdtempSync(join(tmpdir(), "phx-canary-empty-")), set);
      expect(o.status).toBe("target_missing");
      expect(o.problems).toContainEqual({ file: "", reason: "no_file_scanned" });
    });
    it("an expected artifact that is absent", () => {
      const o = scanRunForCanaries(syntheticRun(), set, nodeScanIo, [...EXPECTED, "logs/missing.log"]);
      expect(o.status).toBe("target_missing");
      expect(o.problems).toEqual([{ file: "logs/missing.log", reason: "expected_file_missing" }]);
    });
  });

  describe("an input that cannot be scanned is never clean", () => {
    const ok = { "a.json": "synthetic", "dir/b.log": "synthetic" } as const;
    it("a file that cannot be read", () => {
      const o = scanRunForCanaries("/root", set, fakeIo({ ...ok, "dir/c.log": "unreadable" }));
      expect(o.status).toBe("not_scannable");
      expect(o.problems).toEqual([{ file: "dir/c.log", reason: "unreadable" }]);
    });
    it("a link or special file", () => {
      const o = scanRunForCanaries("/root", set, fakeIo({ ...ok, "dir/l": "link" }));
      expect(o.status).toBe("not_scannable");
      expect(o.problems).toEqual([{ file: "dir/l", reason: "link_or_special" }]);
    });
    it("a directory that cannot be listed", () => {
      const o = scanRunForCanaries("/root", set, fakeIo({ ...ok }, ["dir"]));
      expect(o.status).toBe("not_scannable");
      expect(o.problems).toEqual([{ file: "dir", reason: "unreadable" }]);
    });
    const badSets: ReadonlyArray<readonly [string, ReadonlyMap<string, string>]> = [
      ["empty set", new Map<string, string>()],
      ["a value shorter than 8 characters", new Map([["c", "short"]])],
      ["duplicate values", new Map([["a", CANARY], ["b", CANARY]])],
    ];
    it.each(badSets)("an invalid canary set: %s", (_n, bad) => {
      const o = scanRunForCanaries(syntheticRun(), bad, nodeScanIo, EXPECTED);
      expect(o.status).toBe("not_scannable");
      expect(o.problems).toEqual([{ file: "", reason: "invalid_canary_set" }]);
    });
  });

  it("reports a detection even when another file cannot be read, and keeps the problem", () => {
    const o = scanRunForCanaries("/root", set, fakeIo({ "a.json": CANARY, "b.log": "unreadable" }));
    expect(o.status).toBe("detected");
    expect(o.problems).toEqual([{ file: "b.log", reason: "unreadable" }]);
  });

  it("states what the scan covers and what it does not", () => {
    expect(CANARY_SCAN_SCOPE.covered.length).toBeGreaterThan(0);
    expect(CANARY_SCAN_SCOPE.notCovered.some((s) => s.includes("real Run"))).toBe(true);
    expect(CANARY_SCAN_SCOPE.notCovered.some((s) => s.includes("base64"))).toBe(true);
  });
});
