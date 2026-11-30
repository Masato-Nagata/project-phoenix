// Read-only adapter over the Node file system. Only `readdir` and `readFile` are imported, so this module cannot
// write. Any read error is reported as "not readable" (undefined), which the callers treat as missing.
import { readdir, readFile } from "node:fs/promises";
import type { ReadOnlyFs } from "./fsPort.js";

export const nodeReadOnlyFs: ReadOnlyFs = {
  async list(path: string): Promise<string[] | undefined> {
    try {
      return (await readdir(path)).sort();
    } catch {
      return undefined;
    }
  },
  async read(path: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await readFile(path));
    } catch {
      return undefined;
    }
  },
};
