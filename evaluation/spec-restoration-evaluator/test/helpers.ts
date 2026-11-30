// Test helpers: an in-memory read-only file system and a synthetic Run builder. Fictional data only.
import { canonicalJson, sha256Hex } from "../src/canonical.js";
import { GENESIS_HASH } from "../src/verify/runVerify.js";
import type { ReadOnlyFs } from "../src/verify/fsPort.js";

export type Files = Map<string, Uint8Array>;
const enc = new TextEncoder();
export const bytes = (s: string): Uint8Array => enc.encode(s);

/** Read-only view over a path -> bytes map. Counts every call so tests can show what was opened. */
export function memoryFs(files: Files): ReadOnlyFs & { opened: string[] } {
  const opened: string[] = [];
  return {
    opened,
    async list(path: string): Promise<string[] | undefined> {
      const prefix = path.endsWith("/") ? path : `${path}/`;
      const names = new Set<string>();
      for (const k of files.keys()) if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split("/")[0] as string);
      return names.size === 0 ? undefined : [...names].sort();
    },
    async read(path: string): Promise<Uint8Array | undefined> {
      opened.push(path);
      return files.get(path);
    },
  };
}

export interface BuiltRun { files: Files; dir: string; manifestSha256: string }

/** Builds a consistent synthetic Run: three chained records, one blob, a manifest and a marker. */
export function buildRun(dir = "/in/run"): BuiltRun {
  const files: Files = new Map();
  const blobText = "synthetic blob";
  const blobHash = sha256Hex(blobText);
  files.set(`${dir}/blobs/${blobHash}`, bytes(blobText));
  let prev = GENESIS_HASH;
  const lines: string[] = [];
  for (let n = 1; n <= 3; n++) {
    const head: { [k: string]: unknown } = {
      id: `rec-${String(n).padStart(6, "0")}`,
      seq: n,
      prevHash: prev,
      type: "synthetic",
      payload: n === 2 ? { blob: blobHash } : { note: `record ${n}` },
    };
    const hash = sha256Hex(canonicalJson(head));
    lines.push(canonicalJson({ ...head, hash }));
    prev = hash;
  }
  const records = lines.join("\n") + "\n";
  files.set(`${dir}/records.jsonl`, bytes(records));
  const manifest = canonicalJson({
    artifacts: [
      { path: `blobs/${blobHash}`, sha256: blobHash },
      { path: "records.jsonl", sha256: sha256Hex(records) },
    ],
    chain: { lastHash: prev, records: 3 },
    runId: "run-0001",
    schemaVersion: 1,
  });
  files.set(`${dir}/manifest.json`, bytes(manifest));
  const manifestSha256 = sha256Hex(manifest);
  files.set(`${dir}/COMPLETE`, bytes(manifestSha256));
  return { files, dir, manifestSha256 };
}

export function cloneFiles(f: Files): Files {
  return new Map(f);
}
