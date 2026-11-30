// Task 5.2 (remaining): input contracts for Ground_Truth, Baseline and Decisions, on SYNTHETIC documents only.
// Obtained under the provisional transition (R21.22). The documents have the key structure that the read-only structure
// extraction showed; every value is fictional. No real file is read or copied.
import { describe, expect, it } from "vitest";
import { checkDocumentConsistency, parseBaseline, parseDecisions, parseGroundTruth } from "../src/inputs/contracts.js";

const reader = (meta: { [k: string]: unknown }): string | undefined => {
  const a = meta["synthetic_authoring"];
  return typeof a === "string" ? a : undefined; // stand-in: the real field name is NOT known
};

const gtDoc = () => ({
  schema_version: 1,
  meta: { kind: "expected_specification", non_deterministic_fields: ["data.created_at", "data.items[*].id"], synthetic_authoring: "approved" },
  boundary_cases: [{ id: "b-1" }, { id: "b-2" }],
  scenarios: [{ id: "s-1" }, { id: "s-2" }, { id: "s-3" }],
});
const baselineDoc = () => ({
  schema_version: 1,
  kind: "ground_truth_conformance_of_legacy_app",
  inputs: { non_deterministic_fields: ["data.created_at", "data.items[*].id"] },
  approved_divergences: { count: 1, items: [{ scenario: "s-2", decision_id: "d-1", decision: "follow_expected_specification" }] },
  scenarios: [{ id: "s-1", classification: "match" }, { id: "s-2", classification: "approved_divergence" }, { id: "s-3", classification: "match" }],
  boundary_cases: [{ id: "b-1" }, { id: "b-2" }],
});
const decisionsDoc = () => ({
  schema_version: 1,
  allowed_decisions: ["follow_expected_specification", "pending", "replicate_legacy_behavior"],
  decisions: [{ id: "d-1", scenario: "s-2", decision: "follow_expected_specification" }, { id: "d-2", scenario: "s-3", decision: "pending" }],
});

const run = (g: unknown, b: unknown, d: unknown, status = "approved") =>
  checkDocumentConsistency(parseGroundTruth(g, reader), parseBaseline(b), parseDecisions(d), status);

describe("input contracts: consistent synthetic documents", () => {
  it("accepts a consistent set", () => expect(run(gtDoc(), baselineDoc(), decisionsDoc())).toEqual([]));
});

describe("Ground_Truth", () => {
  it("refuses a Ground_Truth that is not in the approved state", () => {
    const g = gtDoc(); g.meta.synthetic_authoring = "draft";
    expect(run(g, baselineDoc(), decisionsDoc())).toContainEqual({ artifact: "ground_truth", kind: "input_invalid" });
  });
  it("is refused when no authoring reader exists (the real field is not known)", () => {
    const r = checkDocumentConsistency(parseGroundTruth(gtDoc()), parseBaseline(baselineDoc()), parseDecisions(decisionsDoc()), "approved");
    expect(r).toContainEqual({ artifact: "ground_truth", kind: "input_invalid" });
  });
  it("refuses malformed shapes", () => {
    for (const bad of [null, [], 5, {}, { ...gtDoc(), meta: { kind: "other" } }, { ...gtDoc(), scenarios: [{ id: "s-1" }, { id: "s-1" }] }, { ...gtDoc(), scenarios: [{}] },
      { ...gtDoc(), meta: { ...gtDoc().meta, non_deterministic_fields: ["a..b"] } }, { ...gtDoc(), meta: { ...gtDoc().meta, non_deterministic_fields: [1] } }]) {
      expect(parseGroundTruth(bad, reader).state).toBe("invalid");
    }
  });
});

describe("Baseline and Decisions", () => {
  it("refuses malformed Baseline documents", () => {
    for (const bad of [null, {}, { ...baselineDoc(), kind: "x" }, { ...baselineDoc(), approved_divergences: { count: 2, items: baselineDoc().approved_divergences.items } },
      { ...baselineDoc(), approved_divergences: { count: 1, items: [{ scenario: "s-2" }] } }, { ...baselineDoc(), scenarios: [{ id: "s-1" }] }]) {
      expect(parseBaseline(bad).state).toBe("invalid");
    }
  });
  it("refuses malformed Decisions documents", () => {
    for (const bad of [null, {}, { ...decisionsDoc(), allowed_decisions: [] }, { ...decisionsDoc(), decisions: [{ id: "d-1", scenario: "s-1", decision: "unknown" }] },
      { ...decisionsDoc(), decisions: [{ id: "d-1", scenario: "s-1", decision: "pending" }, { id: "d-1", scenario: "s-2", decision: "pending" }] }]) {
      expect(parseDecisions(bad).state).toBe("invalid");
    }
  });
  it("refuses a missing scenario id in one document and present in the other (R14.11)", () => {
    const b = baselineDoc(); b.scenarios = b.scenarios.slice(0, 2); b.approved_divergences = { count: 1, items: b.approved_divergences.items };
    expect(run(gtDoc(), b, decisionsDoc())).toContainEqual({ artifact: "baseline", kind: "input_invalid" });
    const b2 = baselineDoc(); b2.boundary_cases = [{ id: "b-1" }];
    expect(run(gtDoc(), b2, decisionsDoc())).toContainEqual({ artifact: "baseline", kind: "input_invalid" });
  });
  it("refuses differing non-deterministic field lists", () => {
    const b = baselineDoc(); b.inputs.non_deterministic_fields = ["data.created_at"];
    expect(run(gtDoc(), b, decisionsDoc()).length).toBeGreaterThan(0);
  });
  it("refuses a decision for an unknown scenario", () => {
    const d = decisionsDoc(); d.decisions[1] = { id: "d-2", scenario: "s-9", decision: "pending" };
    expect(run(gtDoc(), baselineDoc(), d)).toContainEqual({ artifact: "decisions", kind: "input_invalid" });
  });
});

describe("Approved_Divergence count against decided decisions (R13.7, R14.11)", () => {
  it("refuses more decided follow decisions than Approved_Divergence entries", () => {
    const d = decisionsDoc(); d.decisions[1] = { id: "d-2", scenario: "s-3", decision: "follow_expected_specification" };
    expect(run(gtDoc(), baselineDoc(), d)).toContainEqual({ artifact: "decisions", kind: "input_invalid" });
  });
  it("refuses fewer decided follow decisions than entries", () => {
    const d = decisionsDoc(); d.decisions[0] = { id: "d-1", scenario: "s-2", decision: "pending" };
    expect(run(gtDoc(), baselineDoc(), d).length).toBeGreaterThan(0);
  });
  it("refuses an entry whose decision id or decision value does not match the Decisions file", () => {
    const b = baselineDoc(); b.approved_divergences.items[0] = { scenario: "s-2", decision_id: "d-404", decision: "follow_expected_specification" };
    expect(run(gtDoc(), b, decisionsDoc()).length).toBeGreaterThan(0);
  });
  it("refuses an entry that is not classified as an approved divergence", () => {
    const b = baselineDoc(); b.scenarios[1] = { id: "s-2", classification: "match" };
    expect(run(gtDoc(), b, decisionsDoc()).length).toBeGreaterThan(0);
  });
});
