// Demo-D1 (obtained under the provisional transition, R21.22): checks of the fixture set "order-management-demo".
// The three claims are human-written and human-approved Mock content, not an AI discovery. No real run, no HTTP, no Docker is involved.
// The Observations below are SYNTHETIC: a small model of legacy/src/orders.php written for this test. They show that the verdict comes from
// the Comparator and the observed values, not from the fixture. A real observation is made only by the Runner in a later, separately approved step.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evaluate, validateDeclarations, validateExpr } from "../../analyzer/src/expr/index.js";
import type { DerivedDecl, Expr, ExprContext, Json, LookupTable } from "../../analyzer/src/expr/types.js";
import { MOCK_FIXTURE_SETS } from "../../ai-client/src/index.js";
import { ORDER_MANAGEMENT_DEMO_FIXTURES } from "../../ai-client/src/mock/orderManagementDemoFixtures.js";
import { compare, maskConfigHash, validateMaskConfig } from "../../verifier/src/compare/index.js";
import type { Observation, Prediction } from "../../verifier/src/compare/index.js";
import { decide, loadPolicyConfig } from "../../verifier/src/policy/index.js";
import type { Experiment, PolicyConfig } from "../../verifier/src/policy/index.js";
import { loadedTable } from "../../verifier/test/helpers/prepFixtures.js";
import { MOCK_FIXTURE_SET_NAMES } from "../src/config/index.js";
import { createIdCounters } from "../src/orchestrator/ids.js";
import { createSchemaValidator } from "../src/schema/index.js";

const validator = createSchemaValidator();
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);
const SET = MOCK_FIXTURE_SETS["order-management-demo"] ?? [];
const text = (kind: string): string => dec((SET.find((f) => f.requestKind === kind) as { response: Uint8Array }).response);
const bytes = (kind: string): Uint8Array => (SET.find((f) => f.requestKind === kind) as { response: Uint8Array }).response;

interface Claim {
  localKey: string;
  revises?: string;
  condition: { expression: Expr };
  effect: { response: { status: Expr; fields: { path: string; value: Expr }[] } };
}
interface Hypothesis {
  derived: DerivedDecl[];
  tables: LookupTable[];
  claims: Claim[];
}
interface ExperimentDoc {
  localKey: string;
  target: { kind: string; id: string };
  requests: { method: string; path: string; body?: unknown }[];
  prediction: Prediction;
}
const generation = JSON.parse(text("hypothesis_generation")) as Hypothesis;
const revision = JSON.parse(text("hypothesis_revision")) as Hypothesis;
const experiments = (JSON.parse(text("experiment_generation")) as { experiments: ExperimentDoc[] }).experiments;

describe("order-management-demo: the three response schemas (R3.5)", () => {
  it.each(["hypothesis_generation", "hypothesis_revision"] as const)("%s is a valid hypothesis-proposal", (kind) => {
    const r = validator.parseAndValidate("hypothesis-proposal", bytes(kind));
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });

  it("experiment_generation is an envelope of 1 to 10 experiments that each pass the experiment schema", () => {
    const parsed = JSON.parse(text("experiment_generation")) as { experiments: unknown[] };
    expect(Object.keys(parsed)).toEqual(["experiments"]);
    expect(parsed.experiments.length).toBeGreaterThanOrEqual(1);
    expect(parsed.experiments.length).toBeLessThanOrEqual(10);
    for (const e of parsed.experiments) {
      const r = validator.validate("experiment", e);
      expect(r.ok, JSON.stringify(r)).toBe(true);
    }
  });

  it("the set name is part of the run-config enum list", () => {
    expect([...MOCK_FIXTURE_SET_NAMES].sort()).toEqual(["default-widget-v1", "order-management-demo"]);
  });
});

describe("order-management-demo: hypothesis and experiments agree", () => {
  it("the three claims get clm-0001, clm-0002, clm-0003 in order of appearance, and no other claim exists", () => {
    const ids = createIdCounters();
    const byKey = new Map(generation.claims.map((c) => [c.localKey, ids.nextClaimId()]));
    expect(generation.claims.map((c) => c.localKey)).toEqual(["free_shipping_net_5000", "free_shipping_subtotal_5000", "minimum_order_1000"]);
    expect([...byKey.values()]).toEqual(["clm-0001", "clm-0002", "clm-0003"]);
  });

  it("each experiment targets exactly one claim of the generation, and every claim is tested once", () => {
    expect(experiments.map((e) => e.target)).toEqual([
      { kind: "claim", id: "clm-0001" },
      { kind: "claim", id: "clm-0002" },
      { kind: "claim", id: "clm-0003" },
    ]);
    expect(new Set(experiments.map((e) => e.localKey)).size).toBe(experiments.length);
  });

  it("the revision revises only claims of the generation, each once, and keeps the same ids", () => {
    expect(revision.claims.map((c) => c.revises)).toEqual(["clm-0001", "clm-0002", "clm-0003"]);
    expect(revision.claims.map((c) => c.localKey)).toEqual(generation.claims.map((c) => c.localKey));
  });

  it("all declarations and expressions pass the static check of the expression language", () => {
    for (const h of [generation, revision]) {
      const d = validateDeclarations(h.derived, h.tables);
      expect(d.ok, JSON.stringify(d)).toBe(true);
      const shape = { derivedNames: h.derived.map((x) => x.name), tableNames: h.tables.map((t) => t.name) };
      for (const c of h.claims) {
        for (const e of [c.condition.expression, c.effect.response.status, ...c.effect.response.fields.map((f) => f.value)]) {
          const r = validateExpr(e, shape);
          expect(r.ok, JSON.stringify(r)).toBe(true);
        }
      }
    }
  });

  it("for its own experiment, each claim condition holds and each predicted field the claim states equals the claim's value", () => {
    generation.claims.forEach((claim, i) => {
      const exp = experiments[i] as ExperimentDoc;
      const ctx: ExprContext = { input: { requests: exp.requests as unknown as Json }, derived: generation.derived, tables: generation.tables };
      expect(evaluate(claim.condition.expression, ctx), claim.localKey).toEqual({ ok: true, value: true });
      expect(evaluate(claim.effect.response.status, ctx), claim.localKey).toEqual({ ok: true, value: exp.prediction.status });
      for (const f of claim.effect.response.fields) {
        const predicted = exp.prediction.fields.find((p) => p.path === f.path);
        expect(predicted, `${claim.localKey} ${f.path}`).toBeDefined();
        expect(evaluate(f.value, ctx), `${claim.localKey} ${f.path}`).toEqual({ ok: true, value: predicted?.value });
      }
    });
  });

  it("the derived values of the first experiment give the predicted subtotal and discount (source values: 5300 and 300)", () => {
    const exp = experiments[0] as ExperimentDoc;
    const ctx: ExprContext = { input: { requests: exp.requests as unknown as Json }, derived: generation.derived, tables: generation.tables };
    expect(evaluate({ op: "derived", name: "subtotal" }, ctx)).toEqual({ ok: true, value: 5300 });
    expect(evaluate({ op: "derived", name: "discount" }, ctx)).toEqual({ ok: true, value: 300 });
    expect(evaluate({ op: "derived", name: "net_amount" }, ctx)).toEqual({ ok: true, value: 5000 });
  });

  it("the revised wrong claim holds for the second experiment and states the shipping fee that the source gives (500)", () => {
    const exp = experiments[1] as ExperimentDoc;
    const claim = revision.claims[1] as Claim;
    const ctx: ExprContext = { input: { requests: exp.requests as unknown as Json }, derived: revision.derived, tables: revision.tables };
    expect(evaluate(claim.condition.expression, ctx)).toEqual({ ok: true, value: true });
    expect(evaluate((claim.effect.response.fields[0] as { value: Expr }).value, ctx)).toEqual({ ok: true, value: 500 });
  });
});

describe("order-management-demo: allowed APIs only (existing Experiment_Policy)", () => {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL("../../verifier/data/policy-config.json", import.meta.url)), "utf8")) as unknown;
  const loaded = loadPolicyConfig(raw, loadedTable());
  const cfg = (loaded.ok ? loaded.value : undefined) as PolicyConfig;

  it("the real policy configuration loads", () => {
    expect(loaded.ok).toBe(true);
  });

  it("the policy accepts every experiment, with no rule id", () => {
    experiments.forEach((e, i) => {
      const { localKey: _localKey, ...rest } = e;
      const d = decide({ experimentId: `exp-1-${i + 1}`, ...rest } as unknown as Experiment, cfg);
      expect(d, e.localKey).toEqual({ experimentId: `exp-1-${i + 1}`, decision: "accept", ruleIds: [] });
    });
  });

  it("only POST /orders is used, with no preparation step, no state check, no reset path and no test path", () => {
    for (const e of experiments) {
      expect(e.requests.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /orders"]);
      expect(Object.keys(e)).not.toContain("preparation");
      expect(Object.keys(e)).not.toContain("stateChecks");
    }
    for (const kind of ["hypothesis_generation", "experiment_generation", "hypothesis_revision"]) {
      expect(text(kind), kind).not.toMatch(/\/reset|\/test\//i);
    }
  });
});

// A synthetic model of legacy/src/orders.php lines 43 to 83 (prices of legacy/sql/seed.sql). It is test data, not an observation.
const PRICE: Record<number, number> = { 1: 150, 2: 80, 3: 200, 4: 1200, 5: 800 };
function modelResponse(lines: { product_id: number; quantity: number }[], overrides: { shippingFee?: number } = {}): { status: number; body: Json } {
  const subtotal = lines.reduce((s, l) => s + (PRICE[l.product_id] as number) * l.quantity, 0);
  if (subtotal < 1000) return { status: 400, body: { success: false, error: "Minimum order value not met" } };
  const discount = subtotal < 3000 ? 0 : subtotal <= 9999 ? 300 : 1000;
  const shipping = overrides.shippingFee ?? (subtotal - discount < 5000 ? 500 : 0);
  return { status: 201, body: { success: true, data: { order_id: 1, subtotal, discount, shipping_fee: shipping, total: subtotal - discount + shipping } } };
}
const MASK = { paths: ["data.created_at", "data[*].created_at"] };
const maskOk = validateMaskConfig(MASK);
const maskHash = maskOk.ok ? maskConfigHash(maskOk.value) : "";
function observe(exp: ExperimentDoc, overrides: { shippingFee?: number } = {}): Observation {
  const lines = (exp.requests[0]?.body as { lines: { product_id: number; quantity: number }[] }).lines;
  const r = modelResponse(lines, overrides);
  return { experimentId: "exp-1-1", outcome: "executed", responses: [{ status: r.status, bodyKind: "json", body: r.body }], stateChecks: [], maskSha256: maskHash };
}

describe("order-management-demo: the verdict comes from the observation and the Comparator", () => {
  it("the mask configuration of the test is valid", () => {
    expect(maskOk.ok).toBe(true);
  });

  it("supported experiments match and the deliberately wrong one mismatches on the shipping fee only", () => {
    const [e1, e2, e3] = experiments as [ExperimentDoc, ExperimentDoc, ExperimentDoc];
    expect(compare(e1.prediction, observe(e1), MASK).result).toBe("match");
    expect(compare(e3.prediction, observe(e3), MASK).result).toBe("match");
    const r2 = compare(e2.prediction, observe(e2), MASK);
    expect(r2.result).toBe("mismatch");
    expect(r2.differences).toEqual([{ path: "data.shipping_fee", predicted: 0, observed: 500 }]);
  });

  it("the same prediction flips to match when the observed value changes (the fixture fixes no result)", () => {
    const e2 = experiments[1] as ExperimentDoc;
    expect(compare(e2.prediction, observe(e2, { shippingFee: 0 }), MASK).result).toBe("match");
    const e1 = experiments[0] as ExperimentDoc;
    expect(compare(e1.prediction, observe(e1, { shippingFee: 500 }), MASK).result).toBe("mismatch");
  });

  it("an experiment that did not run is not comparable, never a match", () => {
    const e1 = experiments[0] as ExperimentDoc;
    const obs: Observation = { ...observe(e1), outcome: "not_executed", responses: [] };
    expect(compare(e1.prediction, obs, MASK).result).toBe("not_comparable");
  });
});

describe("order-management-demo: no result and no evidence is stored in the fixture", () => {
  it("has no origin, evidence, approval or observed-result field at any level", () => {
    const names: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          names.push(k.toLowerCase());
          walk(x);
        }
      }
    };
    for (const f of ORDER_MANAGEMENT_DEMO_FIXTURES) walk(JSON.parse(dec(f.response)));
    for (const n of names) {
      expect(n === "origin" || n.startsWith("evidence") || n.startsWith("approv") || n === "observation" || n === "outcome" || n === "result", n).toBe(false);
    }
  });
});
