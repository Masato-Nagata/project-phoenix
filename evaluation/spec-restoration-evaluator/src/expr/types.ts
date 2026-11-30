// Evaluator-own types for the Rule_Expression_Language (design: "Rule_Expression_Language"; D4, OD-5).
// The AST is plain JSON, so the expression is accepted as `unknown` and checked structurally before evaluation.
import type { Json } from "../json.js";

export type Scalar = number | string | boolean | null;

export type EvalErrorCode =
  | "input_missing" | "type_error" | "division_by_zero" | "overflow"
  | "lookup_miss" | "unknown_reference" | "array_expected" | "limit_exceeded"
  | "invalid_expression" | "internal_error";

export interface EvalError { code: EvalErrorCode; at: string; cause?: "structural" | "internal_fault" }
export type EvalResult = { ok: true; value: Scalar } | { ok: false; error: EvalError };

export interface DerivedDecl { name: string; expr: unknown }
export interface LookupEntry { key: number | string; value: Scalar }
export interface LookupTable { name: string; entries: readonly LookupEntry[] }

export interface ExprContext {
  input: Json;
  derived: readonly DerivedDecl[];
  tables: readonly LookupTable[];
}

export const LIMITS = {
  maxNodes: 200,
  maxDepth: 12,
  minNaryArgs: 2,
  maxNaryArgs: 16,
  maxStringLength: 256,
  maxPathLength: 128,
  maxAggregateElements: 1000,
  maxSteps: 50000,
} as const;

export const OPERATORS: ReadonlySet<string> = new Set([
  "lit", "input", "elem", "derived", "lookup", "add", "mul", "sub", "idiv",
  "eq", "ne", "lt", "le", "gt", "ge", "and", "or", "not", "if", "is_type", "sum", "count",
]);

export const TYPE_NAMES: ReadonlySet<string> = new Set(["int", "real", "string", "bool", "null", "array", "object", "missing"]);
export const ROUND_MODES: ReadonlySet<string> = new Set(["floor", "trunc", "ceil"]);
