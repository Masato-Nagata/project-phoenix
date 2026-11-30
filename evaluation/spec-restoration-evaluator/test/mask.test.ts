// OD-14, option (a): evaluator-own mask token, both sides normalized by the same rule.
// Obtained under the provisional transition (R21.22). Synthetic values only.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EVALUATOR_MASK_TOKEN, MASKED, maskedEqual, normalizeMasked, parseMaskPath, parseMaskPaths, renderNorm } from "../src/mask.js";
import type { Json } from "../src/json.js";

const RUNTIME_TOKEN = "<masked>"; // literal text only; the runtime module is not imported
const paths = (...p: string[]) => {
  const r = parseMaskPaths(p);
  if (!r.ok) throw new Error("bad test path");
  return r.value;
};

describe("mask path syntax", () => {
  it("accepts keys, indexes and wildcards", () => {
    for (const p of ["a", "a.b", "a[0]", "a[*].b", "[0].x", "a_b.c1"]) expect(parseMaskPath(p).ok).toBe(true);
  });
  it("refuses empty and malformed paths", () => {
    for (const p of ["", ".a", "a.", "a..b", "a[", "a[x]", "a[-1]", "a b", "a[01]", "ab[0]c"]) expect(parseMaskPath(p).ok).toBe(false);
  });
});

describe("OD-14: already masked input still compares correctly", () => {
  const m = paths("meta.created_at", "items[*].id");
  const real: Json = { meta: { created_at: "2025-01-02T03:04:05Z" }, items: [{ id: 7, tag: "a" }, { id: 8, tag: "b" }], n: 1 };
  it("a real value and an already masked value at a masked position are equal", () => {
    for (const token of [RUNTIME_TOKEN, EVALUATOR_MASK_TOKEN]) {
      const premasked: Json = { meta: { created_at: token }, items: [{ id: token, tag: "a" }, { id: token, tag: "b" }], n: 1 };
      expect(maskedEqual(real, premasked, m)).toBe(true);
      expect(maskedEqual(premasked, real, m)).toBe(true);
      expect(maskedEqual(premasked, premasked, m)).toBe(true);
    }
  });
  it("a difference outside the masked positions is still detected", () => {
    const other: Json = { meta: { created_at: RUNTIME_TOKEN }, items: [{ id: RUNTIME_TOKEN, tag: "a" }, { id: RUNTIME_TOKEN, tag: "X" }], n: 1 };
    expect(maskedEqual(real, other, m)).toBe(false);
  });
});

describe("OD-14: a token collision cannot make different values equal", () => {
  const m = paths("at");
  it("a real value equal to a token text is not a masked position", () => {
    for (const token of [RUNTIME_TOKEN, EVALUATOR_MASK_TOKEN]) {
      // position `other` is not masked: the text of the token is an ordinary string there
      expect(maskedEqual({ at: 1, other: token }, { at: 2, other: "something else" }, m)).toBe(false);
      expect(maskedEqual({ at: 1, other: token }, { at: 2, other: 5 }, m)).toBe(false);
      expect(maskedEqual({ at: 1, other: token }, { at: 2, other: token }, m)).toBe(true);
    }
  });
  it("without a mask path a token text equals only itself", () => {
    const none = paths();
    expect(maskedEqual({ v: RUNTIME_TOKEN }, { v: "real" }, none)).toBe(false);
    expect(maskedEqual({ v: EVALUATOR_MASK_TOKEN }, { v: RUNTIME_TOKEN }, none)).toBe(false);
  });
  it("the marker is not equal to a string, an object, or a lookalike", () => {
    const a = normalizeMasked({ at: 1 }, m);
    expect(maskedEqual({ at: 1 }, { at: EVALUATOR_MASK_TOKEN }, paths())).toBe(false);
    expect(maskedEqual({ at: 1 }, { at: { $masked: true } }, paths())).toBe(false);
    expect(JSON.stringify(renderNorm(a))).toContain(EVALUATOR_MASK_TOKEN);
  });
  it("a missing value is not equal to a masked position that exists on the other side", () => {
    expect(maskedEqual({ at: 1 }, {}, m)).toBe(false);
  });
  it("the marker is a single object that is not a JSON value", () => {
    expect(typeof MASKED).toBe("object");
    expect(normalizeMasked({ at: 1 }, m)).toEqual({ at: MASKED });
  });
});

describe("OD-14 properties", () => {
  const jsonArb: fc.Arbitrary<Json> = fc.letrec((tie) => ({
    v: fc.oneof(
      { depthSize: "small" },
      fc.constant(null), fc.boolean(), fc.integer({ min: -50, max: 50 }),
      fc.constantFrom("a", "b", RUNTIME_TOKEN, EVALUATOR_MASK_TOKEN),
      fc.array(tie("v"), { maxLength: 3 }),
      fc.dictionary(fc.constantFrom("a", "b", "c"), tie("v"), { maxKeys: 3 }),
    ),
  })).v as fc.Arbitrary<Json>;

  it("is reflexive and symmetric for any mask list", () => {
    fc.assert(fc.property(jsonArb, jsonArb, fc.subarray(["a", "b", "c", "a.b", "a[*]", "[0]"]), (x, y, ps) => {
      const m = paths(...ps);
      expect(maskedEqual(x, x, m)).toBe(true);
      expect(maskedEqual(x, y, m)).toBe(maskedEqual(y, x, m));
    }), { numRuns: 200 });
  });
  it("with no mask list equality is exactly JSON equality", () => {
    fc.assert(fc.property(jsonArb, jsonArb, (x, y) => {
      expect(maskedEqual(x, y, [])).toBe(JSON.stringify(sortKeys(x)) === JSON.stringify(sortKeys(y)));
    }), { numRuns: 200 });
  });
  it("replacing a masked field by a token text never changes the outcome", () => {
    fc.assert(fc.property(fc.integer(), fc.constantFrom(RUNTIME_TOKEN, EVALUATOR_MASK_TOKEN, "zzz"), (n, t) => {
      const m = paths("f");
      expect(maskedEqual({ f: n, k: 1 }, { f: t, k: 1 }, m)).toBe(true);
      expect(maskedEqual({ f: n, k: 1 }, { f: t, k: 2 }, m)).toBe(false);
    }), { numRuns: 100 });
  });
});

function sortKeys(v: Json): Json {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v !== null && typeof v === "object") {
    const o: { [k: string]: Json } = {};
    for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k] as Json);
    return o;
  }
  return v;
}
