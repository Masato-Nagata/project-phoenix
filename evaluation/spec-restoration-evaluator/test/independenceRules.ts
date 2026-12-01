// Rule of the independence test for write APIs. Exactly one source file may create a file, with exactly one API.
export const ADAPTER_REL_PATH = "output/nodeExclusiveWriter.ts";
export const ALLOWED_ADAPTER_API = "writeFile";
const WRITE_APIS = /writeFile|appendFile|\bmkdir|\brm\(|\brmdir|unlink|rename\(|createWriteStream|copyFile|truncate|chmod|symlink|\bopen\(|\bfs\.write|\.write\(|utimes|\bcp\(|\bmkdtemp/g;
/** `rel` is the path inside src with forward slashes. Returns the write API names that are not permitted in that file. */
export function writeApiViolations(rel: string, text: string): string[] {
  // Every file except the adapter is scanned as raw text, comments included (as before). Only the adapter is scanned as code.
  if (rel !== ADAPTER_REL_PATH) return [...text.matchAll(WRITE_APIS)].map((m) => m[0]);
  const code = text.replace(/\/\/.*$/gm, "");
  const found = [...code.matchAll(WRITE_APIS)].map((m) => m[0]);
  const bad = found.filter((f) => f !== ALLOWED_ADAPTER_API);
  // The one allowed call must carry the exclusive-create flag and must not be wrapped in another form.
  const calls = [...code.matchAll(/writeFile\s*\(([^)]*)\)/g)];
  if (calls.length !== 1 || !/\{\s*flag:\s*"wx"\s*\}/.test(calls[0]?.[1] ?? "")) bad.push("writeFile_without_wx");
  return bad;
}
