// Demo fixture set "order-management-demo" of the Mock_Provider (Demo-D1; obtained under the provisional transition, R21.22).
//
// WHAT THIS IS. Hand-written static text. The three claims below were written by a human and approved by a human as a Mock demo. They are NOT
// a discovery by an AI provider, and a Run that uses them is never evidence of AI discovery capability. When a Run stores them, the stored
// Claim carries `origin: "ai-inferred"`, because the origin is set by the recording path from the provider kind and this file cannot change
// that. The Origin rule is unchanged. Read every such Claim of this set as "human-written Mock content".
//
// WHAT THIS IS NOT. It holds no observed result and no Evidence. The `prediction` of an Experiment is a prediction. Whether it matches is
// decided by the Runner (real HTTP observation) and the Comparator, never by this file. It is not derived from, and does not refer to, any
// evaluation file, Ground_Truth, Baseline, migration decision, earlier Run or score. Its only basis is the public source under `legacy/src/`
// and `legacy/sql/seed.sql` (prices below come from the seed file).
//
// CLAIMS (ids are assigned by the orchestrator in order of appearance: clm-0001, clm-0002, clm-0003).
//   clm-0001  free shipping when the amount after the discount is at least 5000 (orders.php lines 78 to 83). Expected to be supported.
//   clm-0002  free shipping when the subtotal BEFORE the discount is at least 5000. Deliberately wrong. Expected to be contradicted.
//   clm-0003  an order with a subtotal below 1000 is refused with 400 (orders.php lines 54 and 55). Expected to be supported.
//
// STATE AND SIDE EFFECTS (design note for Demo-D2; nothing here runs anything).
//   Experiment 1 and 2 send POST /orders for customer 1. Each accepted order inserts one row in `orders` and rows in `order_lines`, takes
//   stock from the products, and moves AUTO_INCREMENT. No `/reset`, no `/test/` path, no preparation step and no direct database access is used.
//   Experiment 3 is refused before any write (status 400): no side effect.
//   The Experiment_Runner itself sends POST /reset before every Experiment (an internal operation of the Runner, R9.8; it is not part of any
//   Experiment of this file). So each Experiment starts from the seed state, and orders and stock do not pile up from one Experiment, one
//   Iteration or one Run to the next. The same reset removes every order that existed before the first Experiment. Experiments 1 and 2
//   leave their orders in the database until the reset before the next Experiment. If a pass stops before Experiment 3 (an error, a time
//   limit, a forced stop), the data of the last executed Experiment can stay. Expectation from the source analysis, NOT measured: Experiment 3
//   is the last one and writes nothing, so a complete pass should end in the state that a reset gives. A full restore of the database, of
//   AUTO_INCREMENT, or of any state after a Run is not claimed and not verified here.
//   Predictions use only values that depend on the seed prices (subtotal, discount, shipping_fee, total), never on `order_id` or on stock.
//   The Experiment list is the same in every Iteration and a revision does not change the predictions, so a Demo-D2 Run should use one Iteration.
//
// The citation quotes are copied from the source on purpose: a citation check against the real file may report `supported` source evidence.
// That evidence says the cited text exists. It says nothing about the experiment result and nothing about business correctness.
import type { MockFixture } from "./mockProvider.js";

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

/** Name of the fixture set that a run configuration (`mockFixtureSet`) selects for the demo. */
export const ORDER_MANAGEMENT_DEMO_FIXTURE_SET_NAME = "order-management-demo";

// Unit prices of legacy/sql/seed.sql (products 1 to 5).
const TABLES = [
  {
    name: "price_by_product",
    entries: [
      { key: 1, value: 150 },
      { key: 2, value: 80 },
      { key: 3, value: 200 },
      { key: 4, value: 1200 },
      { key: 5, value: 800 },
    ],
  },
];

const input = (path: string) => ({ op: "input", path });
const lit = (value: number | string | boolean | null) => ({ op: "lit", value });
const derived = (name: string) => ({ op: "derived", name });

// subtotal = sum of quantity * unit price over the lines of the first request (orders.php lines 43 to 46).
// discount: 0 below 3000, 300 up to 9999, else 1000 (orders.php lines 69 to 76). net_amount = subtotal - discount (line 78).
const DERIVED = [
  {
    name: "subtotal",
    expr: {
      op: "sum",
      over: "requests[0].body.lines",
      each: {
        op: "mul",
        args: [{ op: "elem", path: "quantity" }, { op: "lookup", table: "price_by_product", key: { op: "elem", path: "product_id" } }],
      },
    },
  },
  {
    name: "discount",
    expr: {
      op: "if",
      cond: { op: "lt", left: derived("subtotal"), right: lit(3000) },
      then: lit(0),
      else: { op: "if", cond: { op: "le", left: derived("subtotal"), right: lit(9999) }, then: lit(300), else: lit(1000) },
    },
  },
  { name: "net_amount", expr: { op: "sub", left: derived("subtotal"), right: derived("discount") } },
];

const CITE_NET = { file: "legacy/src/orders.php", startLine: 78, endLine: 78, quote: "$net_amount = $subtotal - $discount;" };
const CITE_SHIPPING = { file: "legacy/src/orders.php", startLine: 80, endLine: 80, quote: "if ($net_amount < 5000) {" };
const CITE_MIN_IF = { file: "legacy/src/orders.php", startLine: 54, endLine: 54, quote: "if ($subtotal < 1000) {" };
const CITE_MIN_ERROR = { file: "legacy/src/orders.php", startLine: 55, endLine: 55, quote: "json_error('Minimum order value not met', 400);" };

const CLAIM_FREE_SHIPPING_NET = {
  localKey: "free_shipping_net_5000",
  condition: {
    description: "The amount after the discount (subtotal minus discount) of the first request is at least 5000.",
    expression: { op: "ge", left: derived("net_amount"), right: lit(5000) },
  },
  effect: {
    description: "The order is created (201) with no shipping fee, and the total equals the amount after the discount.",
    response: {
      status: lit(201),
      fields: [
        { path: "data.shipping_fee", value: lit(0) },
        { path: "data.total", value: derived("net_amount") },
      ],
    },
  },
  confidence: "medium",
  openQuestions: ["Is the boundary of exactly 5000 inclusive?"],
  citations: [CITE_NET, CITE_SHIPPING],
};

const CLAIM_FREE_SHIPPING_SUBTOTAL = {
  localKey: "free_shipping_subtotal_5000",
  condition: {
    description: "The subtotal before the discount of the first request is at least 5000.",
    expression: { op: "ge", left: derived("subtotal"), right: lit(5000) },
  },
  effect: {
    description: "The order is created (201) with no shipping fee.",
    response: { status: lit(201), fields: [{ path: "data.shipping_fee", value: lit(0) }] },
  },
  confidence: "low",
  openQuestions: ["Does the discount change the amount that the shipping rule looks at?"],
  citations: [CITE_NET, CITE_SHIPPING],
};

const CLAIM_MINIMUM_ORDER = {
  localKey: "minimum_order_1000",
  condition: {
    description: "The subtotal of the first request is below 1000.",
    expression: { op: "lt", left: derived("subtotal"), right: lit(1000) },
  },
  effect: {
    description: "The order is refused with status 400 and the error text 'Minimum order value not met'.",
    response: {
      status: lit(400),
      fields: [
        { path: "success", value: lit(false) },
        { path: "error", value: lit("Minimum order value not met") },
      ],
    },
  },
  confidence: "high",
  openQuestions: [],
  citations: [CITE_MIN_IF, CITE_MIN_ERROR],
};

const HYPOTHESIS_GENERATION = {
  derived: DERIVED,
  tables: TABLES,
  claims: [CLAIM_FREE_SHIPPING_NET, CLAIM_FREE_SHIPPING_SUBTOTAL, CLAIM_MINIMUM_ORDER],
};

const post = (lines: { product_id: number; quantity: number }[]) => ({
  method: "POST",
  path: "/orders",
  body: { customer_id: 1, lines },
});

// Prices: product 4 = 1200, 1 = 150, 3 = 200, 2 = 80.
const EXPERIMENT_GENERATION = {
  experiments: [
    {
      // 4*1200 + 2*150 + 1*200 = 5300; discount 300; amount after the discount 5000 (the boundary); shipping 0; total 5000.
      localKey: "net_boundary_5000",
      target: { kind: "claim", id: "clm-0001" },
      requests: [post([{ product_id: 4, quantity: 4 }, { product_id: 1, quantity: 2 }, { product_id: 3, quantity: 1 }])],
      prediction: {
        target: { list: "requests", index: 0 },
        status: 201,
        fields: [
          { path: "data.subtotal", value: 5300 },
          { path: "data.discount", value: 300 },
          { path: "data.shipping_fee", value: 0 },
          { path: "data.total", value: 5000 },
        ],
      },
    },
    {
      // 4*1200 + 5*80 = 5200; the subtotal is above 5000 but the amount after the discount (300) is 4900. The claim predicts 0; the
      // source says 500 (an observation that differs makes the Comparator report a mismatch).
      localKey: "subtotal_above_net_below",
      target: { kind: "claim", id: "clm-0002" },
      requests: [post([{ product_id: 4, quantity: 4 }, { product_id: 2, quantity: 5 }])],
      prediction: {
        target: { list: "requests", index: 0 },
        status: 201,
        fields: [{ path: "data.shipping_fee", value: 0 }],
      },
    },
    {
      // 12*80 = 960, below 1000. Refused before any write.
      localKey: "below_minimum_960",
      target: { kind: "claim", id: "clm-0003" },
      requests: [post([{ product_id: 2, quantity: 12 }])],
      prediction: {
        target: { list: "requests", index: 0 },
        status: 400,
        fields: [
          { path: "success", value: false },
          { path: "error", value: "Minimum order value not met" },
        ],
      },
    },
  ],
};

// Revision (used only when a Run has a second Iteration). It corrects clm-0002 and keeps the other two claims as they are.
const CLAIM_SHIPPING_SUBTOTAL_REVISED = {
  localKey: "free_shipping_subtotal_5000",
  revises: "clm-0002",
  condition: {
    description: "The subtotal is at least 5000 and the amount after the discount is below 5000.",
    expression: {
      op: "and",
      args: [
        { op: "ge", left: derived("subtotal"), right: lit(5000) },
        { op: "lt", left: derived("net_amount"), right: lit(5000) },
      ],
    },
  },
  effect: {
    description: "The order is created (201) and the shipping fee is 500.",
    response: { status: lit(201), fields: [{ path: "data.shipping_fee", value: lit(500) }] },
  },
  confidence: "medium",
  openQuestions: [],
  citations: [CITE_NET, CITE_SHIPPING],
};

const HYPOTHESIS_REVISION = {
  derived: DERIVED,
  tables: TABLES,
  claims: [
    { ...CLAIM_FREE_SHIPPING_NET, revises: "clm-0001" },
    CLAIM_SHIPPING_SUBTOTAL_REVISED,
    { ...CLAIM_MINIMUM_ORDER, revises: "clm-0003" },
  ],
};

export const ORDER_MANAGEMENT_DEMO_FIXTURES: readonly MockFixture[] = Object.freeze([
  { requestKind: "hypothesis_generation", response: enc(JSON.stringify(HYPOTHESIS_GENERATION)) },
  { requestKind: "experiment_generation", response: enc(JSON.stringify(EXPERIMENT_GENERATION)) },
  { requestKind: "hypothesis_revision", response: enc(JSON.stringify(HYPOTHESIS_REVISION)) },
]);
