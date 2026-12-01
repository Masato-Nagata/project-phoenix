// Tests for the template-aware request comparison (M5-3c-fix; human design decisions A-D). R21.22. Synthetic data only.
import { describe, expect, it } from "vitest";
import { matchUnitRequests, BASELINE_MASK_TEXT, type MatchStep } from "../src/inputs/requestMatch.js";
const MASK = BASELINE_MASK_TEXT;
const noCapture = (request: { method: string; path: string; body?: unknown }): MatchStep["gt"] => ({ request: { method: request.method, path: request.path, body: (request.body ?? null) as null }, captures: [] });
const obs = (request: { method: string; path: string; body?: unknown }, responseBody: unknown = {}): MatchStep["obs"] => ({ request: { method: request.method, path: request.path, body: (request.body ?? null) as null }, responseBody: responseBody as null });
const capStep = (name: string, path: string, request: MatchStep["gt"]["request"], respBody: unknown): [MatchStep["gt"], MatchStep["obs"]] => [
  { request, captures: [{ name, path }] },
  obs(request, respBody),
];
const result = (steps: MatchStep[]) => matchUnitRequests(steps);
describe("no-template: exact comparison is preserved", () => {
  it("positive: identical requests pass with sourceUnverifiable=false", () => {
    const r = result([{ gt: noCapture({ method: "POST", path: "/x", body: { qty: 2 } }), obs: obs({ method: "POST", path: "/x", body: { qty: 2 } }) }]);
    expect(r).toEqual({ ok: true, sourceUnverifiable: false });
  });
  it("negative: method mismatch", () => { expect(result([{ gt: noCapture({ method: "POST", path: "/x" }), obs: obs({ method: "GET", path: "/x" }) }])).toMatchObject({ ok: false, codes: expect.arrayContaining(["method_mismatch"]) }); });
  it("negative: path mismatch", () => { expect(result([{ gt: noCapture({ method: "GET", path: "/a" }), obs: obs({ method: "GET", path: "/b" }) }])).toMatchObject({ ok: false, codes: expect.arrayContaining(["path_mismatch"]) }); });
  it("negative: body fixed value mismatch", () => { expect(result([{ gt: noCapture({ method: "POST", path: "/x", body: { qty: 2 } }), obs: obs({ method: "POST", path: "/x", body: { qty: 3 } }) }])).toMatchObject({ ok: false }); });
  it("negative: body structure mismatch (extra key in baseline)", () => { expect(result([{ gt: noCapture({ method: "POST", path: "/x", body: { a: 1 } }), obs: obs({ method: "POST", path: "/x", body: { a: 1, b: 2 } }) }])).toMatchObject({ ok: false }); });
  it("negative: unresolved placeholder left in baseline", () => { expect(result([{ gt: noCapture({ method: "POST", path: "{{x}}" }), obs: obs({ method: "POST", path: "{{x}}" }) }])).toMatchObject({ ok: false, codes: expect.arrayContaining(["unresolved_in_baseline"]) }); });
});
describe("whole-string placeholder", () => {
  it("positive: source readable, integer value consistent across two uses", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: 7 } });
    const r = result([
      { gt: g0, obs: o0 },
      { gt: noCapture({ method: "POST", path: "/o/{{oid}}/cancel", body: { id: "{{oid}}", note: "x" } }), obs: obs({ method: "POST", path: "/o/7/cancel", body: { id: 7, note: "x" } }) },
    ]);
    expect(r).toEqual({ ok: true, sourceUnverifiable: false });
  });
  it("positive: source is masked; structural consistency holds; sourceUnverifiable=true", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: MASK } });
    const r = result([
      { gt: g0, obs: o0 },
      { gt: noCapture({ method: "POST", path: "/o/{{oid}}/cancel" }), obs: obs({ method: "POST", path: "/o/5/cancel" }) },
    ]);
    expect(r).toEqual({ ok: true, sourceUnverifiable: true });
  });
  it("negative: source readable, value disagrees with the capture", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: 7 } });
    const r = result([
      { gt: g0, obs: o0 },
      { gt: noCapture({ method: "POST", path: "/o/{{oid}}/cancel" }), obs: obs({ method: "POST", path: "/o/99/cancel" }) },
    ]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["source_mismatch"]) });
  });
  it("negative: same placeholder name but two different resolved values (inconsistent)", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: MASK } });
    const r = result([
      { gt: g0, obs: o0 },
      { gt: noCapture({ method: "POST", path: "/o/{{oid}}", body: { id: "{{oid}}" } }), obs: obs({ method: "POST", path: "/o/5", body: { id: 9 } }) },
    ]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["inconsistent_placeholder"]) });
  });
  it("negative: forward reference (placeholder used before its capture step)", () => {
    const r = result([
      { gt: noCapture({ method: "POST", path: "/o/{{oid}}" }), obs: obs({ method: "POST", path: "/o/5" }) },
      { gt: { request: { method: "GET", path: "/x", body: null }, captures: [{ name: "oid", path: "data.id" }] }, obs: obs({ method: "GET", path: "/x" }, { data: { id: 5 } }) },
    ]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["forward_reference"]) });
  });
  it("negative: undefined placeholder (no capture at all)", () => {
    const r = result([{ gt: noCapture({ method: "GET", path: "/o/{{oid}}" }), obs: obs({ method: "GET", path: "/o/5" }) }]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["undefined_placeholder"]) });
  });
  it("negative: capture source path absent from the response body", () => {
    const [g0] = capStep("oid", "data.missing_key", { method: "POST", path: "/o", body: null }, {});
    const r = result([{ gt: g0, obs: obs({ method: "POST", path: "/o" }, {}) }, { gt: noCapture({ method: "GET", path: "/o/{{oid}}" }), obs: obs({ method: "GET", path: "/o/5" }) }]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["capture_source_absent"]) });
  });
  it("negative: a capture name defined twice in one unit is refused", () => {
    const mk = (n: string): MatchStep["gt"] => ({ request: { method: "GET", path: "/x", body: null }, captures: [{ name: n, path: "data.id" }] });
    const r = result([{ gt: mk("oid"), obs: obs({ method: "GET", path: "/x" }, { data: { id: 1 } }) }, { gt: mk("oid"), obs: obs({ method: "GET", path: "/x" }, { data: { id: 2 } }) }]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["capture_redefined"]) });
  });
});
describe("embedded placeholder", () => {
  it("positive: literal parts match, the extracted value is consistent with the integer source", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: 5 } });
    const r = result([{ gt: g0, obs: o0 }, { gt: noCapture({ method: "POST", path: "/prefix/{{oid}}/suffix" }), obs: obs({ method: "POST", path: "/prefix/5/suffix" }) }]);
    expect(r).toEqual({ ok: true, sourceUnverifiable: false });
  });
  it("negative: literal part does not match (path_mismatch)", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: 5 } });
    const r = result([{ gt: g0, obs: o0 }, { gt: noCapture({ method: "POST", path: "/prefix/{{oid}}/suffix" }), obs: obs({ method: "POST", path: "/prefix/5/other" }) }]);
    expect(r).toMatchObject({ ok: false });
  });
  it("negative: adjacent placeholders without a separator are ambiguous", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: 5 } });
    const r = result([{ gt: g0, obs: o0 }, { gt: noCapture({ method: "POST", path: "/{{oid}}{{oid}}/x" }), obs: obs({ method: "POST", path: "/55/x" }) }]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["ambiguous_pattern"]) });
  });
});
describe("design decision D: unverifiable does not affect scores", () => {
  it("sourceUnverifiable=true is not an issue code; the result is ok and the caller chooses whether to record a notice", () => {
    const [g0, o0] = capStep("oid", "data.id", { method: "POST", path: "/o", body: null }, { data: { id: MASK } });
    const r = result([{ gt: g0, obs: o0 }, { gt: noCapture({ method: "POST", path: "/o/{{oid}}/cancel" }), obs: obs({ method: "POST", path: "/o/5/cancel" }) }]);
    expect(r).toMatchObject({ ok: true, sourceUnverifiable: true });
    expect((r as { ok: true; sourceUnverifiable: boolean }).sourceUnverifiable).toBe(true);
  });
});
describe("capture value consistency across occurrences: types are kept (masked source)", () => {
  // The source is masked, so only the consistency between the occurrences can be checked. Occurrences are listed per step after the capture step.
  type Occ = { whole: true; value: unknown } | { whole: false; text: string };
  const unit = (occs: Occ[]) => {
    const [g0, o0] = capStep("v", "data.x", { method: "POST", path: "/c", body: null }, { data: { x: MASK } });
    const steps: MatchStep[] = [{ gt: g0, obs: o0 }];
    occs.forEach((o, i) => {
      steps.push(o.whole
        ? { gt: noCapture({ method: "POST", path: `/w${i}`, body: { v: "{{v}}" } }), obs: obs({ method: "POST", path: `/w${i}`, body: { v: o.value } }) }
        : { gt: noCapture({ method: "POST", path: `/e${i}/{{v}}/z` }), obs: obs({ method: "POST", path: `/e${i}/${o.text}/z` }) });
    });
    return result(steps);
  };
  const W = (value: unknown): Occ => ({ whole: true, value });
  const E = (text: string): Occ => ({ whole: false, text });
  const permutations = <T,>(a: T[]): T[][] => (a.length <= 1 ? [a] : a.flatMap((x, i) => permutations([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])));
  const inconsistent = (r: ReturnType<typeof matchUnitRequests>) => !r.ok && r.codes.includes("inconsistent_placeholder");
  it("negative: whole-string number 123 vs whole-string string \"123\"", () => { expect(inconsistent(unit([W(123), W("123")]))).toBe(true); });
  it("negative: whole-string boolean true vs whole-string string \"True\"", () => { expect(inconsistent(unit([W(true), W("True")]))).toBe(true); });
  it("negative: whole-string null vs whole-string string \"\"", () => { expect(inconsistent(unit([W(null), W("")]))).toBe(true); });
  it("negative: number 123, embedded \"123\", string \"123\" (three occurrences) in every order", () => {
    for (const p of permutations<Occ>([W(123), E("123"), W("123")])) expect(inconsistent(unit(p))).toBe(true);
  });
  it("negative: boolean, embedded \"True\" and string \"True\" in every order", () => {
    for (const p of permutations<Occ>([W(true), E("True"), W("True")])) expect(inconsistent(unit(p))).toBe(true);
  });
  it("negative: whole-string value without a confirmed string form (float) never agrees with an embedded string", () => {
    expect(inconsistent(unit([W(1.5), E("1.5")]))).toBe(true);
  });
  it("negative: embedded strings that differ", () => { expect(inconsistent(unit([E("5"), E("6")]))).toBe(true); });
  it("negative: embedded string different from the string form of the whole-string value, either order", () => {
    for (const p of permutations<Occ>([W(5), E("6")])) expect(inconsistent(unit(p))).toBe(true);
  });
  it("positive: the same typed whole-string value twice (number, string, boolean)", () => {
    for (const v of [123, "123", true]) expect(unit([W(v), W(v)])).toEqual({ ok: true, sourceUnverifiable: true });
  });
  it("positive: a legitimate mix of whole-string and embedded occurrences gives the same result in every order", () => {
    for (const p of permutations<Occ>([W(123), E("123"), E("123")])) expect(unit(p)).toEqual({ ok: true, sourceUnverifiable: true });
    for (const p of permutations<Occ>([W("abc"), E("abc"), W("abc")])) expect(unit(p)).toEqual({ ok: true, sourceUnverifiable: true });
    for (const p of permutations<Occ>([W(true), E("True")])) expect(unit(p)).toEqual({ ok: true, sourceUnverifiable: true });
  });
  it("positive: a readable source still compares the type (number source, string occurrence is a source mismatch)", () => {
    const [g0, o0] = capStep("v", "data.x", { method: "POST", path: "/c", body: null }, { data: { x: 123 } });
    const r = result([{ gt: g0, obs: o0 }, { gt: noCapture({ method: "POST", path: "/w", body: { v: "{{v}}" } }), obs: obs({ method: "POST", path: "/w", body: { v: "123" } }) }]);
    expect(r).toMatchObject({ ok: false, codes: expect.arrayContaining(["source_mismatch"]) });
  });
});
