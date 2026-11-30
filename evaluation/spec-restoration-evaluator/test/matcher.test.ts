// Task 5.2 residual: reference matcher kinds. Synthetic, fictional data only (obtained under the provisional transition (R21.22)).
import { describe, expect, it } from "vitest";
import { classifyReference, matchReference } from "../src/inputs/matcher.js";
import { parseGroundTruth } from "../src/inputs/contracts.js";
import type { Json } from "../src/json.js";

const gt = (fields: Json): unknown => ({
  schema_version: 1,
  meta: { kind: "expected_specification", non_deterministic_fields: ["data.id"] },
  scenarios: [{ id: "S1", expected_specification: { step_expectations: { a: { status: 200, fields } }, state_checks: [{ id: "c", fields }] } }],
  boundary_cases: [],
});

describe("reference matcher classification", () => {
  it("knows exactly three forms", () => {
    expect(classifyReference({ $type: "integer" }, true)).toEqual({ ok: true, matcher: { kind: "type_only", type: "integer" } });
    expect(classifyReference("{{name_1}}", true)).toEqual({ ok: true, matcher: { kind: "captured_placeholder" } });
    for (const v of [5, "plain", true, null, [1, "x"], { a: 1 }]) expect(classifyReference(v as Json, true)).toEqual({ ok: true, matcher: { kind: "literal", value: v as Json } });
  });
  it("refuses every unknown matcher form (never a success)", () => {
    const unknown: Json[] = [
      { $type: "string" }, { $type: "integer", extra: 1 }, { $type: 1 }, { $regex: "x" }, { $any: true }, { $: 1 },
      "a {{x}} b", "{{x}}{{y}}", "{{bad name}}", "{{", [{ $type: "string" }], { a: { $match: "x" } },
    ];
    for (const v of unknown) expect(classifyReference(v, true)).toEqual({ ok: false, reason: "unknown_matcher" });
  });
  it("accepts the type-only form nested in a composite and refuses an unknown one nested", () => {
    expect(classifyReference([{ $type: "integer" }], true).ok).toBe(true);
    expect(classifyReference({ a: [{ $type: "integer" }, { $type: "string" }] }, true).ok).toBe(false);
  });
  it("reads observed values as literals only (allowMatchers false)", () => {
    expect(classifyReference({ $type: "integer" }, false)).toEqual({ ok: true, matcher: { kind: "literal", value: { $type: "integer" } } });
    expect(matchReference({ $type: "integer" }, 5, false)).toBe("mismatch");
    expect(matchReference("{{x}}", "{{x}}", false)).toBe("match");
  });
});

describe("matchReference", () => {
  it("literal: exact equality, no coercion", () => {
    expect(matchReference(3, 3, true)).toBe("match");
    expect(matchReference(3, "3", true)).toBe("mismatch");
    expect(matchReference("3", 3, true)).toBe("mismatch");
    expect(matchReference(true, 1, true)).toBe("mismatch");
    expect(matchReference(null, null, true)).toBe("match");
    expect(matchReference(null, 0, true)).toBe("mismatch");
    expect(matchReference(0, false, true)).toBe("mismatch");
  });
  it("a composite literal is never equal to a scalar Prediction", () => {
    expect(matchReference([1], 1, true)).toBe("mismatch");
    expect(matchReference({ a: 1 }, 1, true)).toBe("mismatch");
  });
  it("type-only: a safe integer matches, everything else does not", () => {
    for (const p of [0, 7, -3]) expect(matchReference({ $type: "integer" }, p, true)).toBe("match");
    for (const p of ["7", true, null, 1.5, 2 ** 53]) expect(matchReference({ $type: "integer" }, p, true)).toBe("mismatch");
  });
  it("placeholder: any present value, but a missing value is a mismatch", () => {
    expect(matchReference("{{cap}}", "anything", true)).toBe("match");
    expect(matchReference("{{cap}}", null, true)).toBe("match");
    expect(matchReference("{{cap}}", undefined, true)).toBe("mismatch");
  });
  it("an unknown matcher gives unknown_matcher, even when a value is missing", () => {
    expect(matchReference({ $regex: "x" }, "x", true)).toBe("unknown_matcher");
    expect(matchReference({ $regex: "x" }, undefined, true)).toBe("unknown_matcher");
  });
});

describe("parseGroundTruth refuses unknown matchers in fields (step_expectations and state_checks, scenarios and variants)", () => {
  it("accepts the known forms", () => {
    expect(parseGroundTruth(gt({ "data.id": { $type: "integer" }, "data.x": "{{c}}", "data.y": 5 })).state).toBe("ok");
  });
  it("refuses an unknown form in either location and in a variant", () => {
    expect(parseGroundTruth(gt({ "data.x": { $type: "string" } }))).toEqual({ state: "invalid", reason: "unknown_matcher" });
    const raw = gt({}) as { scenarios: { [k: string]: unknown }[] };
    raw.scenarios = [{ id: "S2", variants: [{ id: "S2-a", expected_specification: { state_checks: [{ id: "c", fields: { f: { $regex: "q" } } }] } }] }];
    expect(parseGroundTruth(raw)).toEqual({ state: "invalid", reason: "unknown_matcher" });
  });
  it("refuses a malformed expected_specification shape", () => {
    const raw = gt({}) as { scenarios: { [k: string]: unknown }[] };
    raw.scenarios = [{ id: "S3", expected_specification: { step_expectations: [] } }];
    expect(parseGroundTruth(raw)).toEqual({ state: "invalid", reason: "unknown_matcher" });
  });
});
