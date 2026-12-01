// Canary scan of Run artifacts for the isolation tests of task 5.13 (R15.9; design test table "Canary scan (R15.9)").
// Obtained under the provisional transition (R21.22), M5-4B1. Test-support code only; it is not part of the evaluator `src/`.
//
// Contract of the scan, stated so that a pass is not read as more than it is:
// - Input: a directory (a Run, its audited payload files, and its logs, as the caller lays them out), and a set of canary and decoy values.
// - Detection rule: an exact byte match of a value as UTF-8 text, or of its JSON-escaped form, in any regular file below the directory.
// - Result `clean` requires: a valid canary set, an existing directory, at least one scanned file, every expected file present,
//   and every entry readable. A missing target, an empty target, and an entry that cannot be read are NEVER `clean`.
// - Not covered: encoded or transformed copies (base64, hashes, n-gram fingerprints; those belong to the Payload_Audit checks),
//   locations the caller does not hand in (container logs outside the directory), links (reported, not followed), and any real Run.
//   A pass on synthetic input does not show that a real Run is free of canaries.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface DirEntry {
  readonly name: string;
  readonly kind: "file" | "dir" | "other";
}
export interface ScanIo {
  exists(path: string): boolean;
  list(dir: string): DirEntry[];
  read(path: string): Uint8Array;
}
export const nodeScanIo: ScanIo = {
  exists: (p) => existsSync(p) && lstatSync(p).isDirectory(),
  list: (d) =>
    readdirSync(d, { withFileTypes: true }).map((e): DirEntry => ({ name: e.name, kind: e.isDirectory() ? "dir" : e.isFile() ? "file" : "other" })),
  read: (p) => readFileSync(p),
};

export const MIN_CANARY_LENGTH = 8;
export type ScanStatus = "clean" | "detected" | "target_missing" | "not_scannable";
export interface ScanFinding {
  readonly file: string;
  readonly canaryId: string;
}
export interface ScanProblem {
  readonly file: string;
  readonly reason: "directory_missing" | "no_file_scanned" | "expected_file_missing" | "unreadable" | "link_or_special" | "invalid_canary_set";
}
export interface ScanOutcome {
  readonly status: ScanStatus;
  readonly filesScanned: number;
  readonly findings: readonly ScanFinding[];
  readonly problems: readonly ScanProblem[];
}

export const CANARY_SCAN_SCOPE = {
  covered: ["exact UTF-8 match", "JSON-escaped match", "every regular file below the given directory", "nested directories"],
  notCovered: [
    "base64 or other encoded copies",
    "hashes and n-gram fingerprints (Payload_Audit)",
    "locations that are not handed in, such as container logs outside the directory",
    "links and special files (reported as not scannable, not followed)",
    "any real Run, real Ground_Truth, or real canary value",
  ],
} as const;

/** `canaries` maps an identifier to a value. Findings carry the identifier only, never the value. */
export function scanRunForCanaries(
  root: string,
  canaries: ReadonlyMap<string, string>,
  io: ScanIo = nodeScanIo,
  expectedFiles: readonly string[] = [],
): ScanOutcome {
  const problems: ScanProblem[] = [];
  const findings: ScanFinding[] = [];
  const values = [...canaries.values()];
  if (canaries.size === 0 || values.some((v) => v.length < MIN_CANARY_LENGTH) || new Set(values).size !== values.length) {
    return { status: "not_scannable", filesScanned: 0, findings, problems: [{ file: "", reason: "invalid_canary_set" }] };
  }
  const patterns = [...canaries].map(([id, v]) => ({
    id,
    forms: [...new Set([v, JSON.stringify(v).slice(1, -1)])].map((f) => Buffer.from(f, "utf8")),
  }));
  if (!io.exists(root)) {
    return { status: "target_missing", filesScanned: 0, findings, problems: [{ file: "", reason: "directory_missing" }] };
  }
  const seen: string[] = [];
  const walk = (rel: string): void => {
    let entries: DirEntry[];
    try {
      entries = io.list(rel === "" ? root : join(root, rel));
    } catch {
      problems.push({ file: rel, reason: "unreadable" });
      return;
    }
    for (const e of entries) {
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.kind === "dir") walk(r);
      else if (e.kind === "other") problems.push({ file: r, reason: "link_or_special" });
      else {
        let bytes: Buffer;
        try {
          bytes = Buffer.from(io.read(join(root, r)));
        } catch {
          problems.push({ file: r, reason: "unreadable" });
          continue;
        }
        seen.push(r);
        for (const p of patterns) if (p.forms.some((f) => bytes.includes(f))) findings.push({ file: r, canaryId: p.id });
      }
    }
  };
  walk("");
  for (const f of expectedFiles) if (!seen.includes(f)) problems.push({ file: f, reason: "expected_file_missing" });
  if (seen.length === 0) problems.push({ file: "", reason: "no_file_scanned" });
  const status: ScanStatus =
    findings.length > 0
      ? "detected"
      : problems.some((p) => p.reason === "unreadable" || p.reason === "link_or_special")
        ? "not_scannable"
        : problems.length > 0
          ? "target_missing"
          : "clean";
  return { status, filesScanned: seen.length, findings, problems };
}
