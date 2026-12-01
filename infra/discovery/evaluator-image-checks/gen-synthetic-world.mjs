// Writes the synthetic world of the evaluator tests (fictional data only) to disk, for the C2 container runs.
// Runs inside the compile container after tsc compiled test/cliWorld.ts and test/helpers.ts (no vitest needed).
// Usage: node gen-synthetic-world.mjs <compiledDir> <outDir>
// Output: <outDir>/world/in/** (complete Run) and <outDir>/world-incomplete/in/** (same files without /in/run/COMPLETE).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const [compiledDir, outDir] = process.argv.slice(2);
if (compiledDir === undefined || outDir === undefined) { console.error("usage"); process.exit(64); }
const { world } = await import(pathToFileURL(path.join(compiledDir, "test", "cliWorld.js")).href);
const files = world();
const write = (variant, skip) => {
  for (const [p, bytes] of files) {
    if (!p.startsWith("/in/")) throw new Error(`unexpected path ${p}`);
    if (skip(p)) continue;
    const target = path.join(outDir, variant, p);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes, { flag: "wx" });
    console.log(`FIXTURE ${crypto.createHash("sha256").update(bytes).digest("hex")} ${variant}${p}`);
  }
};
write("world", () => false);
write("world-incomplete", (p) => p === "/in/run/COMPLETE");
