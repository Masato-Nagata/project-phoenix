// Static size limits of the Rule_Expression_Language (design, "Limits": nodes per expression 200, depth 12). Exceeding a
// static limit is a VALIDATION issue that rejects a whole Hypothesis; `evaluate` does not enforce it (so evaluation of an
// already validated expression is not refused twice). Provided for the validation-stage comparison of Property 26.
import { isPlainObject } from "../json.js";
import { LIMITS } from "./types.js";

const CHILD_FIELDS = ["key", "args", "left", "right", "arg", "cond", "then", "else", "ref", "each", "where"] as const;

export type StaticLimitProblem = "node_limit" | "depth_limit";

/** First static limit exceeded by the expression, or undefined. The root has depth 1. */
export function staticLimitProblem(expr: unknown): StaticLimitProblem | undefined {
  let nodes = 0;
  let depthExceeded = false;
  const visit = (n: unknown, depth: number): void => {
    if (!isPlainObject(n)) return;
    nodes += 1;
    if (depth > LIMITS.maxDepth) depthExceeded = true;
    if (nodes > LIMITS.maxNodes || depthExceeded) return;
    for (const f of CHILD_FIELDS) {
      const c = n[f];
      if (Array.isArray(c)) for (const x of c) visit(x, depth + 1);
      else visit(c, depth + 1);
    }
  };
  visit(expr, 1);
  if (nodes > LIMITS.maxNodes) return "node_limit";
  return depthExceeded ? "depth_limit" : undefined;
}
