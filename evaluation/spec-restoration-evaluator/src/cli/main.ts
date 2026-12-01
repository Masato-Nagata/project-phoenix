// Process entry of the Independent_Evaluator container. No logic: wires the read-only reader, the output adapter and stderr.
import { nodeExclusiveWriter } from "../output/nodeExclusiveWriter.js";
import { nodeReadOnlyFs } from "../verify/nodeReadOnlyFs.js";
import { runCli } from "./evaluate.js";
void runCli({ fs: nodeReadOnlyFs, writer: nodeExclusiveWriter, stderr: (l) => { console.error(l); } }, process.argv.slice(2)).then((r) => { process.exitCode = r.exitCode; });
