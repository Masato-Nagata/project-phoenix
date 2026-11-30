// Verify-first check of a Run directory (task 5.2; R13.4 to R13.6). Written for the evaluator; no runtime module is
// imported. It recomputes every artifact hash and the record chain, compares the file list with the Run_Manifest, and
// checks the Completion_Marker. It reads only. Any problem refuses the Run (no score).
import { canonicalJson, sha256Hex } from "../canonical.js";
import { isPlainObject, type Json } from "../json.js";
import { isIncomingPath, joinPath, type ReadOnlyFs } from "./fsPort.js";

export const GENESIS_HASH = "0".repeat(64);
const MANIFEST_FILE = "manifest.json";
const RECORDS_FILE = "records.jsonl";
const MARKER_FILE = "COMPLETE";
const REASON_FILE = "REASON.json";
const UNLISTED_OK: ReadonlySet<string> = new Set([MANIFEST_FILE, MARKER_FILE, REASON_FILE]);
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_WALK_DEPTH = 16;

export type RunProblemKind =
  | "modified" | "missing" | "unlisted" | "chain_break"
  | "no_manifest" | "manifest_invalid" | "no_completion_marker" | "marker_mismatch" | "incoming_directory";

export interface RunProblem {
  /** Relative path, record id (`rec-000007`), or `manifest.chain`. */
  artifact: string;
  kind: RunProblemKind;
}

export type RunCheck =
  | { ok: true; manifestSha256: string; manifest: { [k: string]: Json } }
  | { ok: false; problems: RunProblem[] };

function safeRelative(p: string): boolean {
  if (p === "" || p.includes("\\") || p.includes("\0") || p.startsWith("/")) return false;
  return p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

interface ParsedManifest {
  manifest: { [k: string]: Json };
  artifacts: { path: string; sha256: string }[];
  records: number;
  lastHash: string;
}

function parseManifest(bytes: Uint8Array): ParsedManifest | undefined {
  if (bytes.length > MAX_MANIFEST_BYTES) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (!isPlainObject(v)) return undefined;
  const arts = v["artifacts"];
  const chain = v["chain"];
  if (!Array.isArray(arts) || !isPlainObject(chain)) return undefined;
  const artifacts: { path: string; sha256: string }[] = [];
  for (const a of arts) {
    if (!isPlainObject(a) || Object.keys(a).length !== 2) return undefined;
    const p = a["path"];
    const h = a["sha256"];
    if (typeof p !== "string" || typeof h !== "string" || !HEX64.test(h)) return undefined;
    artifacts.push({ path: p, sha256: h });
  }
  const records = chain["records"];
  const lastHash = chain["lastHash"];
  if (typeof records !== "number" || !Number.isSafeInteger(records) || records < 0) return undefined;
  if (typeof lastHash !== "string" || !HEX64.test(lastHash)) return undefined;
  return { manifest: v as { [k: string]: Json }, artifacts, records, lastHash };
}

async function walk(fs: ReadOnlyFs, root: string, rel: string, out: string[], depth: number): Promise<void> {
  const names = await fs.list(rel === "" ? root : joinPath(root, rel));
  if (names === undefined) return;
  for (const name of names) {
    const childRel = rel === "" ? name : `${rel}/${name}`;
    const sub = await fs.list(joinPath(root, childRel));
    if (sub === undefined) out.push(childRel);
    else if (depth >= MAX_WALK_DEPTH) out.push(`${childRel}/`);
    else await walk(fs, root, childRel, out, depth + 1);
  }
}

function collectBlobRefs(v: unknown, out: Set<string>): void {
  if (Array.isArray(v)) {
    for (const x of v) collectBlobRefs(x, out);
  } else if (isPlainObject(v)) {
    const b = v["blob"];
    if (typeof b === "string" && HEX64.test(b)) out.add(b);
    for (const k of Object.keys(v)) collectBlobRefs(v[k], out);
  }
}

/** Verifies a Run directory and accepts it only when the marker, the artifact hashes and the chain all agree. */
export async function verifyRun(fs: ReadOnlyFs, dir: string): Promise<RunCheck> {
  if (isIncomingPath(dir)) return { ok: false, problems: [{ artifact: dir, kind: "incoming_directory" }] };
  const manifestBytes = await fs.read(joinPath(dir, MANIFEST_FILE));
  if (manifestBytes === undefined) return { ok: false, problems: [{ artifact: MANIFEST_FILE, kind: "no_manifest" }] };
  const manifestSha = sha256Hex(manifestBytes);
  const markerBytes = await fs.read(joinPath(dir, MARKER_FILE));
  if (markerBytes === undefined) return { ok: false, problems: [{ artifact: MARKER_FILE, kind: "no_completion_marker" }] };
  const parsed = parseManifest(manifestBytes);
  if (parsed === undefined) return { ok: false, problems: [{ artifact: MANIFEST_FILE, kind: "manifest_invalid" }] };

  const listed = new Map<string, string>();
  for (const a of parsed.artifacts) {
    if (!safeRelative(a.path) || UNLISTED_OK.has(a.path) || listed.has(a.path)) {
      return { ok: false, problems: [{ artifact: MANIFEST_FILE, kind: "manifest_invalid" }] };
    }
    listed.set(a.path, a.sha256);
  }

  const found = new Map<string, RunProblem>();
  const flag = (artifact: string, kind: RunProblemKind): void => {
    found.set(`${kind}\0${artifact}`, { artifact, kind });
  };
  const cache = new Map<string, Uint8Array | undefined>();
  const read = async (rel: string): Promise<Uint8Array | undefined> => {
    if (!cache.has(rel)) cache.set(rel, await fs.read(joinPath(dir, rel)));
    return cache.get(rel);
  };

  const marker = new TextDecoder("utf-8").decode(markerBytes).replace(/\r?\n$/, "");
  if (marker !== manifestSha) flag(MARKER_FILE, "marker_mismatch");

  for (const [rel, expected] of listed) {
    const bytes = await read(rel);
    if (bytes === undefined) flag(rel, "missing");
    else if (sha256Hex(bytes) !== expected) flag(rel, "modified");
    else if (rel.startsWith("blobs/") && rel !== `blobs/${expected}`) flag(rel, "modified");
  }

  const present: string[] = [];
  await walk(fs, dir, "", present, 0);
  for (const rel of present) {
    if (listed.has(rel)) continue;
    if (!rel.includes("/") && UNLISTED_OK.has(rel)) continue;
    flag(rel, "unlisted");
  }

  const blobRefs = new Set<string>();
  const recordsBytes = await read(RECORDS_FILE);
  let count = 0;
  let lastStored = GENESIS_HASH;
  if (recordsBytes !== undefined) {
    const lines = new TextDecoder("utf-8").decode(recordsBytes).split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    else flag(`rec-${String(lines.length).padStart(6, "0")}`, "chain_break");
    let prev = GENESIS_HASH;
    for (let i = 0; i < lines.length; i++) {
      const seq = i + 1;
      const id = `rec-${String(seq).padStart(6, "0")}`;
      count = seq;
      let rec: unknown;
      try {
        rec = JSON.parse(lines[i] as string);
      } catch {
        flag(id, "chain_break");
        continue;
      }
      if (!isPlainObject(rec)) {
        flag(id, "chain_break");
        continue;
      }
      const hash = rec["hash"];
      if (rec["seq"] !== seq || rec["id"] !== id || typeof hash !== "string" || typeof rec["prevHash"] !== "string" || rec["prevHash"] !== prev) {
        flag(id, "chain_break");
      } else {
        const head: { [k: string]: unknown } = {};
        for (const k of Object.keys(rec)) if (k !== "hash") head[k] = rec[k];
        let recomputed: string | undefined;
        try {
          recomputed = sha256Hex(canonicalJson(head));
        } catch {
          recomputed = undefined;
        }
        if (recomputed !== hash) flag(id, "chain_break");
        collectBlobRefs(rec["payload"], blobRefs);
      }
      if (typeof hash === "string") {
        prev = hash;
        lastStored = hash;
      }
    }
  }
  if (parsed.records !== count || parsed.lastHash !== lastStored) flag("manifest.chain", "chain_break");
  for (const b of blobRefs) if (!listed.has(`blobs/${b}`)) flag(`blobs/${b}`, "missing");

  if (found.size > 0) {
    const problems = [...found.values()].sort((a, b) =>
      a.artifact < b.artifact ? -1 : a.artifact > b.artifact ? 1 : a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0);
    return { ok: false, problems };
  }
  return { ok: true, manifestSha256: manifestSha, manifest: parsed.manifest };
}
