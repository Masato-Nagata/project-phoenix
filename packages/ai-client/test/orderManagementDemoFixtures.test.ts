// Demo-D1 (obtained under the provisional transition, R21.22): the fixture set "order-management-demo".
// The set is human-written Mock content, not an AI discovery. These tests look at selection and at the unchanged default set.
// Schema, policy and consistency checks of the same set are in packages/discovery-loop/test/orderManagementDemoFixtures.test.ts.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_MOCK_FIXTURES,
  DEFAULT_MOCK_FIXTURE_SET_NAME,
  MOCK_FIXTURE_SETS,
  ProviderSelectionError,
  REQUEST_KINDS,
  createProvider,
  sha256Hex,
} from "../src/index.js";
import { MockProvider } from "../src/mock/mockProvider.js";
import { ORDER_MANAGEMENT_DEMO_FIXTURES, ORDER_MANAGEMENT_DEMO_FIXTURE_SET_NAME } from "../src/mock/orderManagementDemoFixtures.js";
import type { AuditedRequest, RequestKind } from "../src/index.js";

const dec = (b: Uint8Array): string => new TextDecoder().decode(b);
/** Test-only construction, as in mockProvider.test.ts: a cast, not an audit. */
function req(kind: RequestKind, text: string): AuditedRequest {
  const bytes = new TextEncoder().encode(text);
  return { kind, bytes, sha256: sha256Hex(bytes) } as unknown as AuditedRequest;
}
const opts = () => ({ timeoutMs: 1000, signal: new AbortController().signal });

describe("fixture set order-management-demo: selection", () => {
  it("is registered under its name next to the default set, and nothing else is registered", () => {
    expect(ORDER_MANAGEMENT_DEMO_FIXTURE_SET_NAME).toBe("order-management-demo");
    expect(Object.keys(MOCK_FIXTURE_SETS).sort()).toEqual(["default-widget-v1", "order-management-demo"]);
    expect(MOCK_FIXTURE_SETS["order-management-demo"]).toBe(ORDER_MANAGEMENT_DEMO_FIXTURES);
  });

  it("is accepted by createProvider and gives the Mock_Provider identity", () => {
    expect(createProvider({ provider: "mock", mockFixtureSet: "order-management-demo" }).identity.id).toBe("mock");
  });

  it("serves the demo answers when selected, and the default answers when no name or the default name is given", async () => {
    const demo = new MockProvider(MOCK_FIXTURE_SETS["order-management-demo"] ?? []);
    const dflt = new MockProvider(DEFAULT_MOCK_FIXTURES);
    for (const kind of REQUEST_KINDS) {
      const d = await demo.complete(req(kind, "x"), opts());
      const f = await dflt.complete(req(kind, "x"), opts());
      expect(d.ok && f.ok, kind).toBe(true);
      if (d.ok && f.ok) {
        expect(() => JSON.parse(dec(d.value))).not.toThrow();
        expect(dec(d.value), kind).not.toBe(dec(f.value));
      }
    }
    const h = await demo.complete(req("hypothesis_generation", "x"), opts());
    if (h.ok) expect(dec(h.value)).toContain("free_shipping_net_5000");
  });

  it("has exactly one fixture per request kind and no hash-specific fixture", () => {
    expect(ORDER_MANAGEMENT_DEMO_FIXTURES.map((f) => f.requestKind).sort()).toEqual([...REQUEST_KINDS].sort());
    expect(ORDER_MANAGEMENT_DEMO_FIXTURES.every((f) => f.matchRequestSha256 === undefined)).toBe(true);
  });

  it("answers byte-identically on every call", async () => {
    const p = new MockProvider(ORDER_MANAGEMENT_DEMO_FIXTURES);
    for (const kind of REQUEST_KINDS) {
      const a = await p.complete(req(kind, "same"), opts());
      const b = await p.complete(req(kind, "other"), opts());
      expect(a.ok && b.ok).toBe(true);
      if (a.ok && b.ok) expect(Buffer.from(a.value).equals(Buffer.from(b.value))).toBe(true);
    }
  });
});

describe("the default fixture set is unchanged", () => {
  it("keeps its name, its identity in the registry, its three fixtures and its content markers", () => {
    expect(DEFAULT_MOCK_FIXTURE_SET_NAME).toBe("default-widget-v1");
    expect(MOCK_FIXTURE_SETS["default-widget-v1"]).toBe(DEFAULT_MOCK_FIXTURES);
    expect(DEFAULT_MOCK_FIXTURES).toHaveLength(3);
    const text = (kind: RequestKind): string => dec((DEFAULT_MOCK_FIXTURES.find((f) => f.requestKind === kind) as { response: Uint8Array }).response);
    expect(text("hypothesis_generation")).toContain("positive_count_gives_cost");
    expect(text("hypothesis_generation")).toContain("unit_cost_by_label");
    expect(text("experiment_generation")).toContain("list_returns_ok");
    expect(text("hypothesis_revision")).toContain('"revises": "clm-0001"');
    expect(DEFAULT_MOCK_FIXTURES.map((f) => dec(f.response)).join("")).not.toContain("order-management");
  });

  it("is still the set used when no set name is given", () => {
    expect(createProvider({ provider: "mock" }).identity.id).toBe("mock");
    expect(createProvider({ provider: "mock", mockFixtureSet: "default-widget-v1" }).identity.id).toBe("mock");
  });
});

describe("an unknown fixture set name is still refused", () => {
  it.each(["nope", "", "order-management-demo-v2", "Order-Management-Demo", " order-management-demo", "constructor", "__proto__", "toString"])(
    "refuses %j",
    (name) => {
      expect(() => createProvider({ provider: "mock", mockFixtureSet: name })).toThrowError(ProviderSelectionError);
    },
  );
});
