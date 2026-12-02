# Project Phoenix: Demo Guide

*Resurrect the system. Rediscover its rules.*

This guide covers the Hackathon demo of Project Phoenix: what it shows, how to view it in a browser, what it does not show, and the conditions under which the underlying experiment was run.

> **Read this first**
>
> - **Mock hypothesis (human-written fixture, NOT an AI discovery).** The three hypotheses were written by a human as a fixture and served by a Mock provider. No AI model proposed, revised, or discovered anything.
> - **Observed (real HTTP response, Comparator verdict).** The three experiments sent real HTTP requests to a running legacy sample application. The responses and the Comparator verdicts are real and are copied unchanged into the demo data.
> - **1 iteration: no revision after a contradiction.** The run had one iteration. When experiment 2 contradicted its hypothesis, Phoenix did not revise it.
> - **Not an acceptance of M4/M5/MVP.** The results were obtained under the provisional transition (R21.22) of the discovery-loop spec. They do not mean that milestone M4, M5, or the MVP has been accepted.

## 1. What the demo contains

| File | Role |
|---|---|
| `docs/demo/viewer/index.html` | A single-file HTML viewer. It opens on a built-in **synthetic sample** and can load one local JSON file. |
| `docs/demo/data/demo-d2c-run.json` | The recorded result of one real run: three claims, three experiments, observations, Comparator verdicts, evidence outcomes. |
| `tests/demo-viewer/test_viewer_static.ps1` | A static check of the viewer (forbidden elements, labels, field names). It does not open a browser. |

The viewer **displays a saved result**. It does not run experiments, start containers, or contact any server.

## 2. View the demo (no installation)

You need only a web browser. Docker, Node.js, an external API, and API keys are **not** needed.

1. Get the files from the published `develop` branch, either by cloning
   `https://github.com/Masato-Nagata/project-phoenix.git` (branch `develop`) or by downloading the branch as a ZIP archive from the GitHub page.
2. Open `docs/demo/viewer/index.html` in a browser (double-click, or File > Open).
3. The page opens on the **synthetic sample**, marked `SYNTHETIC SAMPLE (not a real observation)`. Its values are invented to show the layout. Nothing in it was observed.
4. Choose **Choose local JSON file** and select `docs/demo/data/demo-d2c-run.json`.
5. Review the overview and the three claims. Each claim shows its hypothesis, the HTTP request, the observed response, the Comparator verdict, and four separate panels: Origin, Source evidence, Experiment evidence, Approval.
6. Look at **experiment 2**: the hypothesis is contradicted (section 4).

The page loads no external resources and has a restrictive Content-Security-Policy. If a browser's automatic page translation prints Content-Security-Policy errors in the console, turn translation off. Do not relax the policy.

Checked by a person: the viewer opens in a browser, loads `demo-d2c-run.json`, and shows the overview totals. **Not checked:** narrow screens, browsers other than the one used, how the experiment 2 explanation text looks, and how the page looks in a screen recording.

## 3. The recorded result

Run: one iteration, three experiments, provider `mock`, fixture set `order-management-demo`. The sample system is a small order-management application. The rule under test is the shipping fee.

| # | Claim (hypothesis) | Request (summary) | Observed | Comparator | Experiment evidence |
|---|---|---|---|---|---|
| 1 | `clm-0001`: when the amount after the discount is at least 5000, shipping is free. | `POST /orders`, 3 lines | HTTP 201. Subtotal 5300, discount 300, shipping fee 0, total 5000. | match | supports |
| 2 | `clm-0002`: when the subtotal before the discount is at least 5000, shipping is free. | `POST /orders`, 2 lines | HTTP 201. Subtotal 5200, discount 300, **shipping fee 500**, total 5400. | **mismatch** at `data.shipping_fee` | **contradicts** |
| 3 | `clm-0003`: when the subtotal is below 1000, the order is refused. | `POST /orders`, 1 line | HTTP 400, `Minimum order value not met`. Subtotal 960. | match | supports |

Each claim also records **Source evidence**: 2 of 2 citations were verified programmatically against the source index.

### Experiment 2: why it matters

Three different things are involved, and the demo keeps them apart:

1. **The hypothesis prediction.** `clm-0002` predicts free shipping when the subtotal before the discount is at least 5000. The subtotal was 5200, so the hypothesis predicts a shipping fee of 0.
2. **The pre-run expectation.** Before the run, a human wrote down what the legacy system should do: the amount after the discount is 4900, so the fee is 500. This is stored separately as `expected`.
3. **The observation.** The legacy system charged 500.

The observation **equals the pre-run expectation** and **differs from the hypothesis prediction**. The Comparator checks the observation against the hypothesis prediction, so it reports a mismatch at `data.shipping_fee`, and the hypothesis is contradicted. An experiment can show that a plausible rule is wrong. Here, one observation is consistent with a shipping rule based on the amount after the discount, but a single data point does not establish that rule.

## 4. What the evidence does and does not mean

Phoenix keeps four things apart. They are separate fields in the data and separate panels in the viewer.

| Concept | In this demo |
|---|---|
| **Origin** (who produced the content) | Recorded as `ai-inferred`, because the Mock provider produced the claims. In fact the text is a **human-written fixture**. No AI produced it. |
| **Source evidence** (a deterministic check that the cited source text exists) | 2 of 2 citations verified for each claim. This does not show that the claim is true. |
| **Experiment evidence** (observed behavior of the running system) | supports, contradicts, supports. This is one observation per claim, not proof of a business rule. |
| **Approval** (a human record) | `not_verified`. The approval store was not consulted for the demo, and no approval of these claims is claimed. The viewer never creates or changes an approval. |

Further limits:

- **The fixture knew the boundary.** The hypotheses were written by a person who knew where the rule's boundary lies. The demo shows that the pipeline of hypothesis, experiment, observation, comparison, and evidence works end to end. It does **not** show that an AI can discover business rules.
- **No hypothesis revision.** With one iteration, the contradicted hypothesis was not revised or re-tested.
- **No evaluation scores.** The formal evaluation axes (Axis A and Axis B) are not part of this data. Do not infer any evaluation result from this demo.
- **`imageId`** in the data is the ID of a locally built image. It is not a published artifact.

## 5. Safety design and its limits

The sample legacy system (PHP 5.6 / MySQL 5.7) and the discovery runtime run in Docker with these designed restrictions:

- The experiment network is an internal Docker network. The runtime container reaches the legacy application only through a reverse proxy.
- The runtime container runs as a non-root user, with a read-only root filesystem, dropped capabilities, and CPU and memory limits. Only listed mounts are allowed, and legacy source is mounted read-only.
- Published ports are bound to `127.0.0.1` only.
- A run starts only through a host-side Launcher. The Launcher checks a recorded human approval, a lease, the image ID, and the container mounts before and after it starts the container.
- No real AI call was made. No API key was used.

What is **not** claimed:

- The formal isolation verification of the discovery-loop spec is **not complete**. The demo run used a configuration check before the run, not a formal isolation test. The network egress of Docker Desktop builds and runs cannot be proven from the host.
- Image build: the runtime image build downloaded npm packages from the public registry (`npm ci --ignore-scripts`, bound by the lockfile integrity). That network access could not be restricted from the host.
- The existing list of unmet items, the recorded residual risks RR1 to RR7, and recorded procedure deviations of the Demo-Sprint are all still open. They are kept in the project's approval record and are not resolved by this demo.

### Legacy platform warning

PHP 5.6 and MySQL 5.7 are **end-of-life** and receive no security fixes. The sample system exists only as an analysis target. **Do not use these versions in production** and do not expose the sample containers beyond `127.0.0.1`.

### Database reset during the experiment

Before the run and before each experiment, the experiment runner sends `POST /reset` to the sample application. `POST /reset` **erases the development database's orders and order lines and any products not in the seed data**. It is intended only for the disposable sample database. Never point the runner at a system whose data matters. After the recorded run, the sample database was back to its seed state; restoring an arbitrary earlier database state is not guaranteed.

### Ground Truth files are public

Six Ground-Truth-related evaluation files (under `evaluation/`) are published in this repository by decision of the project owner. They are Phoenix-specific evaluation material and contain no customer or third-party confidential information.

Being public and being reachable from the runtime are separate questions. Publishing the files does not give the runtime, the AI, or the discovery loop any access to them, and the access restrictions remain in force. However, because the Ground Truth is public, any future evaluation by Phoenix is **less independent** than one with a hidden Ground Truth: a party that has read the files could tune toward them. That limit is a recorded residual risk. The demo in this guide does not use the Ground Truth.

## 6. Re-running the experiment (not a requirement for viewing)

Viewing the saved result needs none of this. Re-running the experiment is a different activity from using the viewer, and it has not been verified from a clean clone.

The recorded run was produced once, on the author's Windows machine, with Docker Desktop and PowerShell 7. The conditions it required, as recorded in the project's approval record:

1. The legacy containers (`legacy-db`, `legacy-app`, `reverse-proxy`) are running, and the discovery override that adds the internal experiment network is applied. Applying it is a human-approved operation.
2. A human approval record for the override and a lease-timing record exist locally. The Launcher refuses to start without them. They are not part of the repository.
3. The demo runtime image was built locally, without pulling:
   `docker build --pull=false -f infra/discovery/runtime.Dockerfile -t phoenix/discovery-runtime:demo-d2 .`
4. The local, git-ignored file `discovery/config/run-config.json` was temporarily set to the demo configuration, and restored afterwards:
   `{"schemaVersion":1,"provider":"mock","mockFixtureSet":"order-management-demo","limits":{"iterations":1,"experiments":3,"runSeconds":600},"testApi":{"baseAddress":"http://reverse-proxy:8080"},"mask":{"paths":["data.created_at","data[*].created_at"]},"envNames":[]}`
5. One Launcher start from the repository root:
   `pwsh -NoProfile -File discovery/tools/Start-DiscoveryRun.ps1 -AuditConfig fixture -RuntimeImageTag demo-d2`

That run took 16 seconds and completed with a verified run manifest. The step-by-step setup of items 1 and 2 is not restated here. Whether the same result can be reproduced on another machine, or from a fresh clone, has **not been confirmed**, and no reproducibility is promised. The run erases the sample database (section 5).

## 7. Third-party licenses

- Project Phoenix is released under the MIT License (`LICENSE`).
- The viewer is a single file with no third-party code, fonts, or CDN references. The sample application under `legacy/` contains no bundled third-party library.
- `node_modules` is not committed. Dependencies are fetched from the lockfile (`package-lock.json`, 137 entries).
  - Runtime dependencies of `packages/discovery-loop`, with their lockfile licenses: `ajv` 8.20.0 (MIT), `ajv-formats` 3.0.1 (MIT), `fast-deep-equal` 3.1.3 (MIT), `json-schema-traverse` 1.0.0 (MIT), `require-from-string` 2.0.2 (MIT), `fast-uri` 3.1.9 (BSD-3-Clause).
  - Development-only dependencies are mostly MIT, ISC, or Apache-2.0. `lightningcss` and its platform packages are MPL-2.0 and are used only as development tooling.
- MIT and BSD-3-Clause require that the copyright and license notice stay with copies of the software. If you redistribute the built runtime image or a bundle that contains these packages, include their license texts. This repository does not ship a separate third-party notice file.
- The container base images (Node.js, PHP, MySQL, nginx) are pulled by Docker and are governed by their own licenses. They are not part of this repository.
