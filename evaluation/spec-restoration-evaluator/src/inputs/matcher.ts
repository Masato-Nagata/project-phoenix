// Reference matcher kinds of the Ground_Truth `fields` values (task 5.2 residual; OD-5). Obtained under the provisional
// transition (R21.22).
//
// Contract (Spec: legacy-sample design "Field path syntax"; discovery-loop design "Reference matcher kinds"; confirmed against
// the real file by a bounded structure extraction that printed only matcher key names, JSON kinds and management
// identifiers, no values):
//   * literal                 any JSON value that is not one of the two forms below      -> exact equality
//   * type_only               the object {"$type": "integer"} and nothing else            -> the value is a safe integer
//   * captured_placeholder    a string that is exactly {{name}}                           -> the position is masked: the
//                             value must be present and may be anything (it takes part in no equality)
// Everything else that looks like a matcher is UNKNOWN and is never a success: an object with any key that starts with "$"
// other than the exact type-only form, a "$type" with another identifier, and a string that contains "{{" without being
// exactly one placeholder. Arrays and ordinary objects are inspected recursively so that an unknown matcher nested in a
// literal composite is found as well.
//
// The Conformance_Baseline holds OBSERVED values, which are always literals. They are checked with `allowMatchers: false`, so
// an observed object that happens to have a "$type" key is a literal and is never read as a matcher.
import { isPlainObject, type Json } from "../json.js";

export type ReferenceMatcher =
  | { kind: "literal"; value: Json }
  | { kind: "type_only"; type: "integer" }
  | { kind: "captured_placeholder" };
export type MatcherClassification = { ok: true; matcher: ReferenceMatcher } | { ok: false; reason: "unknown_matcher" };

const PLACEHOLDER_WHOLE = /^\{\{[A-Za-z0-9_]{1,40}\}\}$/;

function hasUnknownMatcher(v: Json): boolean {
  if (typeof v === "string") return v.includes("{{") && !PLACEHOLDER_WHOLE.test(v);
  if (Array.isArray(v)) return v.some(hasUnknownMatcher);
  if (isPlainObject(v)) {
    const keys = Object.keys(v);
    if (keys.some((k) => k.startsWith("$"))) {
      // Only the exact type-only form is known, and only at this level (it is a leaf of a composite as well).
      return !(keys.length === 1 && keys[0] === "$type" && v["$type"] === "integer");
    }
    return keys.some((k) => hasUnknownMatcher(v[k] as Json));
  }
  return false;
}

/** Classifies one reference value. With `allowMatchers: false` every value is a literal (observed values). */
export function classifyReference(v: Json, allowMatchers: boolean): MatcherClassification {
  if (!allowMatchers) return { ok: true, matcher: { kind: "literal", value: v } };
  if (typeof v === "string" && PLACEHOLDER_WHOLE.test(v)) return { ok: true, matcher: { kind: "captured_placeholder" } };
  if (isPlainObject(v)) {
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === "$type" && v["$type"] === "integer") return { ok: true, matcher: { kind: "type_only", type: "integer" } };
  }
  if (hasUnknownMatcher(v)) return { ok: false, reason: "unknown_matcher" };
  return { ok: true, matcher: { kind: "literal", value: v } };
}

export type MatchOutcome = "match" | "mismatch" | "unknown_matcher";

/**
 * Compares a reference with a predicted scalar. A Prediction value is a scalar (Rule_Expression_Language result), so a
 * composite literal can never be equal to it. `undefined` means the Prediction has no value for the position: a
 * placeholder, a type-only matcher and a literal all require a present value.
 */
export function matchReference(ref: Json, predicted: number | string | boolean | null | undefined, allowMatchers: boolean): MatchOutcome {
  const c = classifyReference(ref, allowMatchers);
  if (!c.ok) return "unknown_matcher";
  if (predicted === undefined) return "mismatch";
  switch (c.matcher.kind) {
    case "captured_placeholder":
      return "match";
    case "type_only":
      return typeof predicted === "number" && Number.isSafeInteger(predicted) ? "match" : "mismatch";
    case "literal": {
      const l = c.matcher.value;
      if (l === null || typeof l !== "object") return l === predicted && typeof l === typeof predicted ? "match" : "mismatch";
      return "mismatch";
    }
  }
}
