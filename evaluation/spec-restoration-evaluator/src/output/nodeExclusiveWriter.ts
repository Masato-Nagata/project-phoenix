// Output adapter: the ONLY source file of the evaluator that may create a file (approved exception, R21.22 work, M5-3a).
// Allowed API here: `writeFile` with the flag "wx" (create only when absent) and `realpath` (read). Nothing else.
import { realpath, writeFile } from "node:fs/promises";
import type { ExclusiveWriter } from "./writeReport.js";
export const nodeExclusiveWriter: ExclusiveWriter = {
  async createExclusive(path, data) {
    try {
      await writeFile(path, data, { flag: "wx" });
      return "created";
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return "exists";
      throw e;
    }
  },
  async realDir(path) {
    try { return await realpath(path); } catch { return undefined; }
  },
};
