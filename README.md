# project-phoenix
AI-powered legacy system modernization platform that recovers lost specifications, modernizes outdated code, and verifies behavioral compatibility. Built with Kiro.

> **Status of this repository (Hackathon demo).** What exists and runs today is the *discovery* part: Phoenix proposes hypotheses about a legacy system's business rules, tests them with real experiments, and records the evidence. Real-AI hypothesis generation, spec restoration at scale, and PHP 8.x modernization are the direction of the project, not demonstrated features. See [Safety and Limitations](#safety-and-limitations) and [Roadmap](#roadmap).

---

# Project Phoenix: Resurrect the system. Rediscover its rules.

Phoenix brings a legacy system back to life inside an isolated sandbox, asks what its business rules are, and then **tests every answer against the running system** instead of trusting it.

## The Problem

Many small and mid-size companies run PHP/MySQL systems that nobody fully understands. The original developers have left, the documentation is missing, and the real business rules (discounts, shipping fees, minimum orders) exist only in the code and in the behavior of the running system. Modernizing such a system is risky because nobody can say which behaviors must be preserved.

## The Solution

Phoenix works in a loop of **resurrect, hypothesize, experiment, observe, evidence**:

1. **Resurrect.** The legacy system runs in Docker with no internet access, read-only source, and a non-root user.
2. **Hypothesize.** A provider proposes a rule, such as "orders of at least 5000 ship free". Each claim cites its source lines, and the citations are checked by a program.
3. **Experiment.** Phoenix sends real HTTP requests to the running legacy system.
4. **Observe.** A deterministic Comparator checks the real response against what the hypothesis predicted.
5. **Evidence.** The result is stored as evidence. A contradiction stays visible and is never hidden.

Four things are always kept apart: **Origin** (who wrote the claim), **Source evidence** (the cited code exists), **Experiment evidence** (the system behaved as predicted), and **Approval** (a human decision). Passing a check never counts as business-level approval.

## Quick Demo

No Docker, no Node.js, no external API, and no API key. You only need a browser.

1. Get the files from the `develop` branch of this repository (clone it or download the branch as a ZIP).
2. Open **`docs/demo/viewer/index.html`** in a browser. It opens on a clearly marked *synthetic sample*.
3. Click **Choose local JSON file** and select **`docs/demo/data/demo-d2c-run.json`**.
4. Review the three real experiments, and look closely at **experiment 2**, where the hypothesis is contradicted.

The viewer only *displays a saved result*. It does not re-run the experiments. Details, limits, and the re-run conditions are in [`docs/demo/README.md`](docs/demo/README.md).

## Demo Results

One run, one iteration, three experiments against the sample order-management app (PHP 5.6 / MySQL 5.7), over real HTTP.

| # | Hypothesis | Observed (real response) | Comparator | Verdict |
|---|---|---|---|---|
| 1 | Amount after discount of at least 5000 ships free | 201. Subtotal 5300, discount 300, shipping 0, total 5000 | match | **supported** |
| 2 | Subtotal before discount of at least 5000 ships free | 201. Subtotal 5200, discount 300, **shipping 500** | **mismatch** (`data.shipping_fee`) | **contradicted** |
| 3 | Subtotal below 1000 is refused | 400, "Minimum order value not met" (subtotal 960) | match | **supported** |

In experiment 2 the human's pre-run expectation (shipping 500) matched what the system did, but the *hypothesis* predicted free shipping and did not. That difference is the point of the demo: Phoenix reports the contradiction instead of confirming what it was told.

Each claim's two source citations were verified by program. That shows the cited code exists. It does not show the claim is right.

### Required disclosures

- **Mock hypothesis (human-written fixture, NOT an AI discovery).** The hypotheses were written by a person and served by a Mock provider. The data records their origin as `ai-inferred` because the Mock provider emitted them, even though no AI wrote them.
- **Observed (real HTTP response, Comparator verdict).** The responses and verdicts come from a real run.
- **1 iteration: no revision after a contradiction.** The contradicted hypothesis was not revised or re-tested.
- **Not an acceptance of M4/M5/MVP.** The results were obtained under the provisional transition (R21.22) of the discovery-loop spec.
- Approval is `not_verified`. No real AI call was made, and no real-AI discovery is claimed. No formal evaluation score (Axis A or Axis B) is given, and none should be inferred from this demo.

## Why Phoenix

- **Evidence over confidence.** An AI's answer is a proposal. Phoenix promotes it only through observation or human approval, and shows contradictions as prominently as confirmations.
- **Deterministic judgment.** Parsing, citation checks, and the Comparator are programs, not language models.
- **Safe to explore.** The legacy system is the reference and is never modified. It runs only in isolation.
- **Knowledge before migration.** Knowing which rules hold, which do not, and which are unverified is the basis for a modernization decision.

## Architecture

| Component | Role |
|---|---|
| `legacy/` | Sample order-management app (PHP 5.6 / MySQL 5.7). The reference system. Never modified by the pipeline. |
| `infra/` | Docker Compose for the legacy system, the reverse proxy, and the internal experiment network. Runtime image definitions. |
| `packages/analyzer` | Static analysis; builds the source index used to verify citations. |
| `packages/ai-client` | Provider-abstracted AI interface. Only the **Mock** provider is implemented. |
| `packages/discovery-loop` | The loop: hypothesis, experiment, observation, evidence, with a validated record store. |
| `packages/verifier` | Experiment runner and the deterministic Comparator. |
| `discovery/tools/` | Host-side Launcher and approval tooling (PowerShell 7). The Launcher starts a run only after checking a recorded human approval. |
| `evaluation/` | Independent evaluator and Ground Truth material. Not an input to the runtime. |
| `docs/demo/` | The demo viewer, the saved demo data, and the demo guide. |

The UI, API, spec-restorer, and modernizer packages and the `modern/` PHP 8.4 target from the original plan do not exist yet.

## Built with Kiro

Phoenix was developed with Kiro in spec-driven fashion.

- **Spec first.** The discovery loop has a requirements document, a design document, and a task list. The project workflow requires human approval of each stage before the next one starts. The steering files (product, tech, structure, safety) are in `.kiro/steering/`, and the spec is in `.kiro/specs/discovery-loop/`.
- **Step-by-step implementation with tests.** Kiro implemented the runtime, the Launcher, the record store, the verification code, and their test suites task by task.
- **Division of roles.** Kiro proposes and implements. A human approves risky operations: Docker builds and runs, database erasure, commits and pushes, and any change to the isolation settings. Approvals are recorded and the Launcher checks them.
- **Evidence management.** Each step of the demo sprint saved its commands, hashes, and results to an evidence folder outside the repository.
- **The demo itself.** The HTML viewer and its static test (80 checks) were written with Kiro. A human checked the viewer in a browser.

Kiro helped *develop* Phoenix. No AI model runs inside the Phoenix runtime in this demo; the runtime used the Mock provider.

## Safety and Limitations

- **Isolation by design.** The legacy system and the runtime run in Docker on an internal network. Ports bind to `127.0.0.1` only. The runtime runs as a non-root user with a read-only filesystem and resource limits. Legacy source is mounted read-only.
- **Formal isolation verification is not complete.** The demo used a configuration check, not the formal verification. Docker Desktop network egress during image build and run cannot be proven from the host.
- **Legacy platform is end-of-life.** PHP 5.6 and MySQL 5.7 receive no security fixes. Do not use them in production.
- **`POST /reset` erases data.** The experiment runner calls it before the run and before each experiment. It deletes orders, order lines, and non-seed products from the sample development database. Never point it at data that matters.
- **Public Ground Truth.** Six Ground Truth evaluation files are public by the owner's decision. Public is not the same as reachable from the runtime; the access restrictions are unchanged. A public Ground Truth does limit how independent a future evaluation can be.
- **Not accepted.** The M4, M5, and MVP milestones are not accepted. Unmet items and residual risks (RR1 to RR7) recorded in the project's approval record remain open.
- **Not shown.** Real-AI hypothesis generation or revision, business-rule discovery by an AI, and PHP 8.x modernization are not demonstrated.
- **Re-running** the experiment from a fresh clone has not been verified. See [`docs/demo/README.md`](docs/demo/README.md).

## Roadmap

Planned, in no firm order, and none of it demonstrated yet:

- **Real AI provider.** The provider interface exists and only the Mock provider is implemented. The first candidate is Kiro CLI in headless mode inside an isolated sandbox. Building it, connecting to it, and sending any payload each need separate human approval.
- **Hypothesis revision.** More than one iteration, where a contradiction leads to a revised hypothesis that is tested again.
- **Spec restoration** from the evidence, with citations.
- **Modernization.** Generate PHP 8.4 code from the restored spec and check it against the legacy system with the compatibility suite.
- **UI and API** for browsing results beyond the static viewer.

## License

MIT. See [`LICENSE`](LICENSE). Third-party dependency licenses are summarized in [`docs/demo/README.md`](docs/demo/README.md#7-third-party-licenses).
