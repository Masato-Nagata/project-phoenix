# Design Document — discovery-loop

## Overview

The `discovery-loop` feature lets Project Phoenix discover the business rules of the synthetic legacy-sample app by hypothesis and experiment. The AI proposes structured Hypotheses from the Source_Bundle. A deterministic Experiment_Runner tests them against the running Legacy_App through the Test API. The AI revises the Hypotheses from the Observations. An Independent_Evaluator, in a separate container that runs after the Run, scores the saved result against the approved Ground_Truth.

This document is **rule-agnostic**. It contains no business-rule value (threshold, tier, price, expected output) of the legacy app. Every example uses a fictitious "widget" API (`POST /widgets`, fields `count`, `label`, `unit_cost`) so that the design cannot hand the answer to the AI. Prompts, schemas, fixtures and examples derived from this design must stay equally generic.

### Design principles

1. **Environment rights over code checks.** Isolation from `evaluation/` is enforced by container mounts, not by path-string filters (R15.2, R15.13).
2. **Deterministic core, untrusted AI.** Everything except hypothesis and experiment proposals is deterministic code. All AI output is untrusted input that passes size, parse, schema, expression and policy gates (R17).
3. **Evidence is append-only and chained.** Every decision is a record in a SHA-256 hash chain. Nothing is overwritten (R6.12, R12, R23).
4. **Three separate concepts, four separate facts.** Origin (who produced the content), Evidence (what was checked: `source` and `experiment`, each with its own status) and Approval (what a human decided) are stored, derived and reported separately. An observation of legacy behavior never becomes "correct specification". Only an Approval_Record written by a human through the host-side command does, and the loop can neither write nor read it (R6, R23).
5. **Fail closed.** A missing, empty or unreadable configuration blocks the call or refuses the Run (R2.9, R8.6, R11.8, R15.11).
6. **Reproducible by construction.** No wall-clock value, random value or host path enters a record. Identifiers are counters derived from Run inputs (R22).

### Scope of this document

In scope: design of M1 to M7 including the M6 sandbox design. The design itself implements nothing. M0 (approved) created the files listed in the M0 artifacts section and edited `.gitignore`, `.env.example` and the steering files; `legacy/`, the base `infra/docker-compose.yml`, the Ground Truth and the decision registry are unchanged. Everything marked **UNVERIFIED** must be verified in the named milestone before use.

### Design decisions at a glance

| ID | Decision | Alternatives considered | Status |
|----|----------|------------------------|--------|
| D1 | Run the Loop_Orchestrator and the analyzer, ai-client, verifier libraries in a dedicated `discovery-runtime` container (pinned Node LTS image, non-root, read-only root, no repository mount) | Host process under a separate OS account (needs Node on host, violates R20.10; Windows ACL setup is fragile); in-process path checks (rejected by R15.13) | Recommended |
| D2 | Reach the Test API over a new `internal: true` network with the fixed name `phoenix-discovery-lab` (short name `discovery-lab`). The network and the `reverse-proxy` membership are defined **only** in the separate override file `infra/docker-compose.discovery.yml`, which defines no service. `discovery-runtime` is not a Compose service: the Launcher starts it with `docker run --network phoenix-discovery-lab` (A10, R18.13). Only `discovery-runtime` and `reverse-proxy` are members; the Test API is at `http://reverse-proxy:8080`. `infra/docker-compose.yml` stays byte-identical (R18.12) | Edit the base file (rejected by R18.12); `host.docker.internal` to `127.0.0.1:8056` (UNVERIFIED on Docker Desktop, and a loopback bind is not reachable from a container); join `legacy-api` (rejected: not internal) | **Decided** (override file). Applying it is a **Gate** that needs a separate explicit human approval recorded as an Approval_Record (R18.20) |
| D3 | Independent_Evaluator is a separate container image built from `evaluation/spec-restoration-evaluator/`, run after the Run with `--network none`, read-only mounts, one writable output directory | Host process (needs Node on host); same image as runtime (shares code and rights) | Recommended |
| D4 | Evaluator re-implements canonical JSON, chain verification and the expression evaluator; correctness is tied to the runtime by shared golden vectors (data only) | Shared pure package used by both (less code, but a shared bug hides from the evaluator) | Recommended; OD-5 |
| D5 | Run-level mutual exclusion by a host-side **Launcher** (PowerShell 7). It owns, in its own process, the existing mutex `Local\ProjectPhoenixGroundTruthEvaluation` (zero wait, so the conformance runner is unchanged and exits with status 2) and a Run-vs-Run exclusive file handle (scope: one host and one Windows logon session, A11). It issues a **Run_Lease** (lease directory with a Launcher-renewed heartbeat, mounted read-only) that the runtime must see valid before every request (R24) | Lock file per Experiment mounted into the container (replaced: it needed a change to the conformance runner and could not protect a whole Run); TCP lock service (new attack surface); Node.js on the host (violates R20.10) | **Decided** |
| D6 | AI_Sandbox: one fresh container per call, started by a small host-side controller; the runtime never gets the Docker socket | Long-lived sandbox with an in-container agent (weaker per-call isolation); Docker socket in the runtime (root-equivalent, rejected) | Recommended for M6; OD-2 |
| D7 | Rule_Expression_Language is a JSON AST with total, bounded evaluation and generic operator names | A string DSL (needs a parser and invites ambiguity); embedding JavaScript or JSONLogic (not total, not generic) | Decided |
| D8 | Test framework: Vitest (unit, integration) and fast-check (property tests). Versions pinned before implementation (R20.6, R20.12) | Jest (heavier TypeScript setup); node:test (no built-in property testing) | Recommended |
| D9 | Boundary cases that need a fixture the Source_Bundle does not contain are expected to be `uncovered`. They are reported with a reason, never hidden | Excluding them from the denominator (would hide a real gap) | Decided |
| D10 | Mock_Provider fixtures are hand-written, neutral, and about a fictitious API | Fixtures derived from observed behavior (forbidden by R3.10) | Decided |
| D11 | Observations are stored **masked at capture** (same masking function as the Comparator, which is idempotent) so records stay byte-reproducible | Store raw bodies (contain wall-clock values, would break R22.1) | Decided |
| D12 | Fingerprints for restricted files are n-gram hashes built host-side, minus n-grams of everything the runtime may legitimately send | Path or canary matching alone (rejected by R2.8) | Decided; OD-4 |
| D13 | Approval_Store is one hash-chained JSONL file under `discovery/approvals/`, written only by a host-side **PowerShell 7 command** run by the human. It is not mounted into the runtime container at all. The Independent_Evaluator mounts it read-only | Node.js command in a container run by the human (shares the TypeScript canonical-JSON code, but needs a read-write mount of the store into a container, uses a container clock that can drift on Docker Desktop, and weakens R23.5 "host clock"); read-only mount into the runtime (rejected: R6.11 forbids reading it while payloads are built) | **Decided** |
| D14 | Payload_Audit (content of what is sent) and Ground_Truth access-denial verification (rights of the runtime) are separate modules, separate tests, separate Run_Manifest fields (`payload_audit`, `ground_truth_access_denial`). A Run starts only if both passed; neither is evidence for the other | One combined "isolation" check (rejected by R2.14 and R15.16) | **Decided** |
| D19 (amended 2026-11-17, task 4.2) | Module `packages/discovery-loop/src/isolation/` with the final types, six checks that must all be `verified`, sensitivity controls, fail-closed cleanup, a scoped `mount_inspection`, a run-time scan limited to specifiers, and names-only environment checking. Details, residual risks and the open contradictions (A) to (G) are in "Task 4.2 design decisions (2026-11-17)" | Keeping the old two-check reading and the one-parameter signature (superseded) | **Decided**, with open contradictions listed there |
| D15 | Limit-reached stop never makes a closing AI call. The final state is the last revision that passed schema validation and Citation verification, named in the Run_Manifest (R11.18, A8) | Closing revision after the last Iteration (the earlier design; removed) | **Decided** |
| D16 | Run records are written during the Run to a per-Run Docker **named volume** (`phoenix-run-<run-id>`) that is the only read-write mount of `discovery-runtime`. After the container has stopped, the Launcher exports the volume to `discovery/runs/.incoming/<run-id>/`, verifies it on the host, and writes the Completion_Marker last. A directory rename is a convenience only (A9, R12.17 to R12.24) | Bind-mounted `discovery/runs/<run-id>/` (the earlier design). Reason: a reported WSL issue says that non-root writes on NTFS bind mounts can appear root-owned and cannot be reopened for append (https://github.com/microsoft/WSL/issues/41991). This report is **locally unverified**; the design does not depend on whether it reproduces, it only avoids that path | **Decided** (A9) |
| D17 | The runtime container is started only by the Launcher with `docker run`, never as a Compose service (A10). The override file defines the network and the proxy membership only | `discovery-runtime` as a profiled Compose service in the override (the earlier design; removed) | **Decided** (A10) |
| D18 | Export verification runs **on the host in PowerShell 7** (file list, SHA-256 of each file, chain walk, manifest comparison, marker content). The evaluator image in verify-only mode is not used for the export check | Evaluator image in verify-only mode: reuses the TypeScript chain code, but needs a container with the export mounted, and the export gate would then depend on the component that is itself a reader of verified Runs, so a bug there could hide itself. Cost of the choice: a second implementation of chain verification, which is checked against the same golden vectors as the TypeScript one (D4). The evaluator still re-verifies every Run it reads (R13.4) | **Decided** (R12.19) |
| D19 | Mutual exclusion covers one host and one Windows logon session. An abandoned conformance mutex stops the start attempt (A11, A12) | Claiming cross-session exclusion (the `Local\` namespace does not provide it) | **Decided** |
| D20 | A separate Discovery_Override isolation test, `tests/discovery-loop/test_discovery_network_isolation.ps1`, covers the applied state. It does not replace `tests/legacy-sample/test_network_isolation.ps1` (A13) | Extending the legacy-sample test (rejected: it expects exactly two networks for `reverse-proxy`) | **Decided** (A13) |

### Requirement interpretation notes

Some requirements interact. These notes record how the design resolves them. Each one is open to the human reviewer.

| ID | Interaction | Resolution in this design |
|----|-------------|--------------------------|
| C1 | R4.11, R6.16 and R23.6 say AI-supplied Origin, Evidence_Status or approval-like values are ignored (and recorded without the value), while R17.6 rejects unknown fields and R23.4 says the AI schemas have no approval field | The AI-facing schemas define **no** `origin`, `evidence` or `approval` field. A response that carries such a field is not rejected as a whole for that reason alone: the strict gate (R17.6) first removes exactly the reserved names `origin`, `evidence`, `evidence_status`, `approval`, `approved` at the Claim level (the only place they can legally be ignored), writes an `ai_content_discarded` record that names the field and omits the value, and then validates the remainder against the closed schema. Any other undefined field still rejects the whole response, and so does a reserved name at any nested level or at the Hypothesis or response top level (M1 review resolution 9). The stored Claim revision always carries an orchestrator-assigned Origin |
| C2 | R10.2 masks in the Comparator. R10.10 forbids modifying an Observation. R22.1 forbids wall-clock values in records | The Experiment_Runner captures the Observation already masked (same pure function). The Comparator masks again, which is a no-op by R10.12 |
| C3 | R12.1 and R24.7 make the Launcher create the Run_Volume. The runtime may write Run records only to that volume (R12.17), and the export directory is created only after the Run has ended (R12.18) | The Launcher creates the volume after it holds both locks and fails if a volume, a `discovery/runs/<run-id>/` or a `discovery/runs/.incoming/<run-id>/` of the same name exists (R12.2). The Evidence_Store inside the runtime refuses to start unless the mounted volume is empty |
| C4 | R11.1 revises after every Iteration. R11.11 and R11.18 say that after a limit no new AI_Provider call is made (A8) | The revision call of Iteration *n* is made only if no limit has been reached when the comparison results of Iteration *n* are complete and a further Iteration is permitted. After the **last permitted** Iteration, after the Experiment limit, the time limit, the rejected-Experiment limit or the retry limit, there is no closing revision. The final state is the last revision that passed schema and Citation verification; later comparison results stay as Evidence records |
| C5 | R1.5 compares the allowlist JSON with `docs/ai-input-allowlist.md` | The runtime mounts the two allowlist documents read-only in addition to the 7 source files |
| C6 | R7.2 allows an Experiment to target a Hypothesis | A Hypothesis-targeted Experiment is exploratory. It produces Observation and ComparisonResult records but no per-Claim Evidence records |
| C7 | R19.1, R19.8 put API keys in provider environment variables | The runtime-side `KiroCliProvider` holds **no** credential. The host-side sandbox controller reads `KIRO_API_KEY` and reports only set or unset |
| C8 | R9.4 and R24 require the mutex of the conformance runner, which is a Windows named mutex that a container cannot observe | The Launcher owns the mutex on the host and issues a Run_Lease that the runtime can observe (D5, Mutual Exclusion). The runtime never sees the mutex itself |
| C9 | R24.12 says a subsequent Launcher start stops leftover containers after it has acquired both locks and before it creates a new Run_Volume or Run directory, identified by container label | The Launcher tries both locks with zero wait first (no side effect when it fails), and only after it holds both locks and **before** it creates a Run_Volume, issues a lease or starts a container does it stop leftover containers by label (R24.12). Stopping before holding the locks could stop the container of a **live** Run owned by another Launcher, which is why the order matters |
| C10 | R14.10 needs the Approval status in evaluator reports, but a broken Approval_Store would make that status unreliable | R13.2 includes the Approval_Store (read-only) in the evaluator inputs and R13.13 makes the evaluator refuse to score when its chain fails verification. The Independent_Evaluator verifies the chain before scoring and treats a failure like an invalid input: non-zero exit, error report, no score |
| C11 | R23.2 appends a record of a rejected modify or delete request, R23.7 leaves the store byte-identical for an invalid new record | The store layer receives requests that carry an explicit operation (OD-7 C11; see "Store-layer request interface" under Approval_Store). A `modify` or `delete` request is refused and a `store_rejection` line is appended. An `append` request that violates R23.7 is refused with no line, and the store stays byte-identical. The human-facing command has no modify or delete parameter; the two outcomes are told apart by the operation of the request, not by command-line flags. The two cases are tested separately, and the modify and delete refusals are also tested through the regular entry point |

### M1 review resolutions

Decisions 1 to 9 come from the first human review of M1 (tasks 1.1 to 1.25). They are applied by task 1.26 and tested by tasks 1.26 and 1.27. Decisions 10 to 15 were confirmed in the later M1 approval and are applied and tested by task 1.29. Where a decision differs from the M1 implementation, the decision is authoritative.

1. **LocalKey format.** The format `^[a-z][a-z0-9_]{0,31}$` (`common.schema.json`, `LocalKey`) is authoritative. It applies to the Claim and Experiment `localKey`, the `$bind` value, preparation `bind` names, derived-value names and lookup-table names, in both the discovery-loop schemas and the `validateExpr` name checks of the analyzer Rule_Expression_Language (the names referenced by `derived` and `lookup`). Request-input reference paths (`InputPath`, `ElemPath`, `ResponsePath`) keep their own pattern, unchanged. The M1 widening to `^[A-Za-z_][A-Za-z0-9_]{0,63}$` (`LOCAL_KEY_PATTERN` in `schemas.ts`, `NAME_RE` in `validate.ts`) is reverted.
2. **Integer overflow.** Every intermediate arithmetic result, not only the final result, must lie within [−9007199254740991, 9007199254740991]. The first out-of-range intermediate (in evaluation order) yields `{ok: false, error: {code: 'overflow', at: <JSON pointer of that node>}}`. A result that is in range only because a later operation brought it back is still an overflow. `evaluate` never returns `ok: true` with an imprecise number.
3. **Unvalidated AST.** `evaluate` is total and never throws. For any input that `validateExpr` would reject structurally (unknown `op`, wrong arity, a non-safe-integer or non-finite number literal, a missing or extra key, a bad name, a non-object node), `evaluate` returns `{ok: false, error: {code: 'invalid_expression', at}}` and never `ok: true`. `invalid_expression` is a member of `EvalErrorCode` (see the type listing). Callers must still call `validateExpr` first; this is a defensive guarantee. Where the M1 code reports such an input with another code (for example `type_error`), the design standardizes on `invalid_expression`.
4. **Type duplication between packages.** In M1 `packages/discovery-loop` does not depend on `packages/analyzer`; the shared types and constants are duplicated locally. This is accepted provisionally. The duplication must be removed before the M5 evaluator reuse, or earlier when a shared types package is introduced. Until then a test asserts that the duplicated definitions are equal: the LocalKey pattern, the Scalar range, and the Expr operator set.
5. **Payload shapes recorded in M1.**
   - `ai_content_discarded` (`AiContentDiscardedPayload`, closed object): `aiOutputRecordId` (string, `rec-` followed by at least 6 digits, the stored `ai_output` record the Claim came from) and `fields` (array of 1 to 100 objects `{path, name}`; `path` is the JSON pointer of the object that held the field, at most 256 characters, `""` for the Claim object itself; `name` is 1 to 128 characters). There is no value field: the discarded value is never stored, hashed or echoed.
   - `store_rejection` (`StoreRejectionPayload`, closed object): `attempt` (one of `modify_record`, `delete_record`, `set_origin`, `append_evidence_disallowed_kind`, `append_evidence_disallowed_actor`, `secret_pattern`), `component` (1 to 64 characters, the identity of the requesting component; an empty name is stored as `unknown`), `reason` (1 to 500 characters), optional `targetRecordId` (`rec-` pattern), and `patternId` (1 to 64 characters), which is required exactly when `attempt` is `secret_pattern`. The rejected value is never stored. For a secret hit the pattern is named by `patternId` and the matched text is never stored. The in-memory `StoreRejectionEvent` of M1 uses only the attempts `set_origin`, `append_evidence_disallowed_kind` and `append_evidence_disallowed_actor`.
   - The Approval_Store line `store_rejection` has a different shape (see Approval_Store, Record formats) and is not an Evidence_Store payload.
6. **Source Evidence_Status derivation.** All `source` Evidence outcomes of the Claim revision are pooled across all Citations of all its `source` records (a `verified` Citation result is a `supports` outcome, a `failed` result is a `contradicts` outcome). With S the number of supporting and C the number of contradicting outcomes, and `inconclusive` ignored: `absent` if S = 0 and C = 0, `supported` if S > 0 and C = 0, `contradicted` if C > 0 and S = 0, `mixed` if both are above 0. The result depends only on the multiset of outcomes, never on record order. This replaces the "latest `source` record" wording of the status derivation table; with one verification per revision the two give the same result.
7. **Approval_Store tail truncation.** The hash chain detects modification, reordering, insertion and internal deletion. Removal of trailing records leaves a valid, shorter chain and is detectable only by comparison with an external anchor, for example a last sequence number and last-record hash held outside the store. M1 provides no anchor and no place to keep one; a later milestone decides where the anchor lives. The M1 reader accepts an optional caller-supplied anchor. The reader API and its report must not claim that the store is complete, or that tail truncation was excluded, when no anchor was supplied.
8. **Ajv `strictRequired: false`.** The validator in `schema/validator.ts` sets `strictRequired: false` because the kind-specific `if`/`then` forms (and `allOf`, `oneOf` and `$ref` branches) name required properties that the parent schema defines. Ajv's `strictRequired` flags this at compile time even though the schema is correct. The option is a compile-time lint only. Runtime `required` validation is still enforced by Ajv. Because the lint is off, a test suite must prove that each schema rejects an input that lacks each required field, for each field of each schema, including nested objects (task 1.27).
9. **AI authority-field discard (clarifies C1).** The reserved names `origin`, `evidence`, `evidence_status`, `approval`, `approved` are removed only at the top level of a Claim object (matching ignores case and the separators `_` and `-`; M1's `isAuthorityLikeName` also matches by prefix such as `evidence*` and `approv*`, which is broader than this list and stays allowed as a conservative superset). If any reserved name appears at any nested level of a Claim (inside `condition`, `effect`, `citations`, `threshold`, or any other nested object), or at the top level of the Hypothesis or of the response, it is an undefined field and the whole response is rejected, with no partial acceptance. A discarded or rejected authority field never influences Origin, either Evidence_Status, or the Approval status.
10. **Reserved-name matching rule, as implemented (Confirmed by human review).** The broad (conservative superset) range of `isAuthorityLikeName` in `packages/discovery-loop/src/model/sanitize.ts` is kept. A property name is authority-like if, after normalization, it matches any of four tests. Normalization: convert to lower case, then delete every `_` and `-` (so `evidence_status`, `evidence-status`, `evidenceStatus`, `EVIDENCE_STATUS` and `Evidence-Status` all become `evidencestatus`). Tests on the normalized name `n`: (a) `n` equals `origin`; (b) `n` starts with `evidence`; (c) `n` ends with `evidencestatus`; (d) `n` starts with `approv`. Examples that match: `origin`, `Origin`, `evidence`, `evidences`, `evidenceNote`, `source_evidence_status`, `approval`, `approved`, `approvedBy`, `approver`. Examples that do not match: `originator`, `my_origin`, `original`, `disapproved`, `proof`, `evidenc`. Only the exact separators `_` and `-` are removed (no spaces or dots). Where the rule acts: `discardAiAuthorityFields` inspects only the direct property names of the Claim object (top level of a Claim, `path` `""`); each matching property is removed, recorded as `ai_content_discarded` without its value, and the rest of the Claim is kept. It does not descend into nested objects. At every other position (nested inside a Claim, the Hypothesis top level, the response top level) the name matching is not applied; such a property is an undefined field under the defined-fields-only schema rule, and the whole response is rejected with no partial acceptance. The reserved list of R4.16 (`origin`, `evidence`, `evidence_status`, `approval`, `approved`) is therefore the guaranteed minimum for rejection, and the discard at Claim top level uses the broader matcher. Tests pin the rule (task 1.29).
11. **External anchor for the Approval_Store: OPEN decision, deadline M4 (Confirmed by human review).** Where the anchor lives, who writes it, and how it is compared with the store (R23.14) must be decided no later than M4, and implemented before the M4 checkpoint (4.19). The decision must say at least: the storage location outside the store, the writer (not the AI and not the loop), the update trigger, and the comparison rule (last sequence number and last-record hash). Until then resolution 7 applies: no completeness claim without a supplied anchor. Recorded in task 4.10. Update 2026-11-27 (task 4.10, step B2): location, writer, update trigger, format, and comparison rule are decided in "External anchor for the Approval_Store (R23.14, task 4.10, step B2)"; the reading side is implemented, and the items listed there as still open remain open.
12. **`bad_name` validation code (Confirmed by human review).** `ExprIssueCode` contains `bad_name` (a derived-value, table, or referenced name that does not match LocalKey). It is part of the validation code listing (see the type listing in the packages section).
13. **`-0` normalization (Confirmed by human review).** Negative zero is normalized to `0` wherever a number enters evaluation: `lit` values and `lookup` entry values (and, as implemented, `input` and `elem` values). `evaluate` never returns `-0`, and `eq` treats `-0` and `0` as equal. See Defined semantics, item 10.
14. **`invalid_expression` versus internal fault (Confirmed by human review).** The two are distinguishable by a public code and by a diagnostic discriminator. `EvalError` is `{ code; at; cause? }` with `cause?: 'structural' | 'internal_fault'`. A structurally invalid AST gives code `invalid_expression` with `cause: 'structural'`. An unexpected exception caught inside `evaluate` (not an `EvalAbort`, not a `RangeError`) gives the new public code `internal_error` with `cause: 'internal_fault'` and `at: ""`. No stack trace, message or exception text is placed in the result. Choice: a separate public code `internal_error` keeps callers simpler, because a caller can branch on `code` alone (reject the input versus report a defect) without reading a diagnostic field. `cause` is set only for these two codes; other codes carry no `cause`. `evaluate` never throws and never returns `ok: true` for an internal fault. Task 1.29 implements and tests this.
15. **Verification logs outside the repository (Confirmed by human review).** Verification logs are stored outside the repository and retained until the review is complete; they are never committed.

---

## Architecture

### Component diagram

```mermaid
flowchart LR
  subgraph HOST["Host (Windows, no Node.js)"]
    L["Launcher (PowerShell 7)<br/>owns mutex + Run lock, creates Run dir,<br/>issues and renews Run_Lease"]
    AC["Approval command (PowerShell 7)<br/>only writer of the Approval_Store"]
    ACB["Audit_Config_Builder<br/>(container; restricted files mounted read-only by the host step)"]
    SC["Sandbox controller<br/>(PowerShell, M6)"]
    LEASE[("discovery/leases/run-id/")]
    APPR[("discovery/approvals/")]
    CHAN[("discovery/channel/run-id/")]
    VOL[("Run_Volume<br/>phoenix-run-run-id")]
    INC[("discovery/runs/.incoming/run-id/")]
    RUNS[("discovery/runs/run-id/<br/>(marker + verified manifest)")]
    EVALIN[("evaluation/ inputs")]
  end

  subgraph RT["discovery-runtime container (lab network only)"]
    ORCH["Loop_Orchestrator<br/>packages/discovery-loop"]
    ES["Evidence_Store"]
    SB["Source_Bundler<br/>Citation_Verifier<br/>Rule_Expression_Language<br/>(packages/analyzer)"]
    AIC["AI_Provider, Mock_Provider<br/>KiroCliProvider, Payload_Auditor<br/>(packages/ai-client)"]
    VER["Experiment_Policy, Experiment_Runner<br/>Comparator<br/>(packages/verifier)"]
  end

  subgraph LAB["network discovery-lab (internal)"]
    RP["reverse-proxy :8080"]
  end

  subgraph LEG["legacy-internal (internal)"]
    APP["legacy-app"]
    DB["legacy-db"]
  end

  subgraph SBX["M6 only"]
    AIS["AI_Sandbox container<br/>(one per call)"]
    EGP["egress proxy"]
  end

  subgraph EV["After the Run"]
    IE["Independent_Evaluator container<br/>--network none"]
  end

  ORCH --> SB
  ORCH --> AIC
  ORCH --> VER
  ORCH --> ES
  VER -->|"HTTP"| RP
  RP --> APP --> DB
  L -->|"heartbeat, read-only mount"| LEASE
  LEASE -.->|"read-only"| ORCH
  AC -->|"append"| APPR
  APPR -->|"read-only"| IE
  ES --> VOL
  VOL -->|"helper container, read-only"| INC
  INC -->|"host-side verify, marker last"| RUNS
  L -->|"export steps"| INC
  AIC -.->|"files"| CHAN
  CHAN -.-> SC
  SC -->|"docker run"| AIS
  AIS --> EGP
  RUNS -->|"read-only"| IE
  EVALIN -->|"read-only"| IE
  EVALIN --> ACB
  ACB -->|"audit-config.json"| L
  L -->|"docker run --network phoenix-discovery-lab"| RT
```

### Process and container boundaries

| Process | Where | Reads | Writes | Network | Notes |
|---------|-------|-------|--------|---------|-------|
| Launcher (`discovery/tools/Start-DiscoveryRun.ps1`, PowerShell 7) | Host, human account | Anything the human can read; the Approval_Store (gate check) | Run_Volume (create, remove), lease directory, channel directory, Incoming_Export, Completion_Marker, Reason_File, Launcher record | Host (Docker CLI) | Trusted. Owns the mutex and the Run lock, issues and renews the Run_Lease, starts the runtime with `docker run`, inspects the created container (R15.12), stops it, revokes the lease, exports and verifies the Run (Evidence_Store, Run_Volume export), releases the locks (R24) |
| Approval command (`discovery/tools/Add-ApprovalRecord.ps1`, PowerShell 7) | Host, human account | Approval_Store, `records.jsonl` of Runs (target resolution only) | Approval_Store (the only writer) | None | Run by the human, or by the Kiro development agent only under R23.8. Never runs in a container |
| Audit_Config_Builder | Container, `--network none` | `evaluation/` restricted files (read-only), 7 source files, instruction templates | `discovery/config/audit-config.json` | None | Only place besides the evaluator that reads `evaluation/` before a Run. Code in `packages/ai-client/src/auditConfigBuilder.ts` (2026-11-14, file name per structure.md `camelCase.ts`, 2026-11-15); it reads the restricted files only when the human runs it with them mounted. |
| `discovery-runtime` | Container started by `docker run` | See mount table | Run_Volume only, channel directory (M6) | `phoenix-discovery-lab` only | Contains Loop_Orchestrator and the libraries. No repository, no `evaluation/`, no Approval_Store, no Docker socket, no HOME. Started only by the Launcher |
| `reverse-proxy`, `legacy-app`, `legacy-db` | Existing containers | Unchanged | Unchanged | Unchanged. While the Discovery_Override is applied, `reverse-proxy` is also a member of `discovery-lab` | The only legacy-sample change is the network membership of `reverse-proxy`, and only while the override is applied (R18.15) |
| Sandbox controller | Host PowerShell (M6) | `discovery/channel/<run-id>/requests/` | `discovery/channel/<run-id>/responses/` | Host | Starts one AI_Sandbox per request with a fixed argument list |
| AI_Sandbox | Container (M6) | Per-call input directory (read-only) | Per-call output directory | Egress-only network via allowlist proxy | No repository, no Docker socket, no HOME mount, not on `legacy-internal`, `legacy-api` or `discovery-lab` |
| Independent_Evaluator | Container, after the Run | Completed Run directory (marker + verified manifest only; never a Run_Volume or an Incoming_Export, R13.6), 4 evaluation inputs, Approval_Store (all read-only) | `evaluation/results/spec-restoration/` | `--network none` | Cannot reach the Legacy_App or Docker (R13.3, R18.16) |

### `discovery-runtime` container contract (R15.2, R15.3, R20.10)

| Property | Value |
|----------|-------|
| Image | Multi-stage build (`infra/discovery/runtime.Dockerfile`) from the pinned Node.js LTS image (digest in `docs/version-pinning.json`, see M0 Artifacts). The build stage runs `npm ci --ignore-scripts`; the runtime stage copies only what a Run executes or reads, with explicit root-owned COPY lines (task 4.9-E2): the root `package.json`, the production `node_modules`, and per first-party package its `package.json` and `dist/`, plus `packages/verifier/data` and `packages/discovery-loop/data`. First-party `src/`, `test/`, `test-vectors/` and test fixtures are not copied into the final runtime stage (the build stage keeps the sources it compiles; the build-stage COPY and the `.dockerignore` contract below are unchanged). The resulting image digest is recorded in the Run_Manifest (`toolVersions.runtimeImageDigest`) |
| Build context | `.dockerignore` is **deny-all**: it ignores everything and then re-allows only `package.json`, `package-lock.json`, `tsconfig*.json`, `packages/**`. `evaluation/`, `tests/`, `.kiro/`, `infra/`, `docs/`, `legacy/` and `.env` are never in the build context, so they cannot be baked into a layer |
| Start | Only by the Launcher: `docker run` with the explicit flags of this table, `--network phoenix-discovery-lab`, `--label` entries, the Run_Volume mount and the read-only mounts below. Never a Compose service (A10, R18.13) |
| User | Non-root fixed uid/gid (for example 10001) |
| Filesystem | `read_only: true`, `tmpfs: /tmp` (size-limited), `HOME=/nonexistent` |
| Capabilities | `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]` |
| Limits | CPU and memory limits (values chosen at implementation) |
| Ports | None published |
| Docker socket | Never mounted |
| Environment | Only the variable **names** listed in the run configuration, plus `PHOENIX_RUN_ID`, `PHOENIX_LEASE_NONCE` and `PHOENIX_LEASE_D_MS` (none of them secret; the last is a number). No credential for the Mock_Provider (R19.10) |
| Labels | `phoenix.discovery.role=runtime`, `phoenix.discovery.run-id=<run-id>`. The Launcher finds leftover containers by these labels (R24.12) |
| Networks | `phoenix-discovery-lab` only (R18.14) |

Mounts (the complete list; anything else is a violation):

| Container path | Host source | Mode | Purpose |
|----------------|-------------|------|---------|
| `/repo/legacy/src/index.php`, `db.php`, `products.php`, `orders.php`, `utils.php` | same files under `legacy/src/` | ro, per file | Allowlisted source (R1) |
| `/repo/legacy/sql/schema.sql`, `seed.sql` | same files under `legacy/sql/` | ro, per file | Allowlisted source (R1) |
| `/repo/docs/ai-input-allowlist.json`, `.md` | same files under `docs/` | ro, per file | Allowlist and its table (R1.1, R1.5, C5) |
| `/run/config/run-config.json` | `discovery/config/run-config.json` | ro | Limits, provider selection, masking paths, base address |
| `/run/config/audit-config.json` | `discovery/config/audit-config.mock.json` (Mock Run; selected by the Launcher switch `-AuditConfig fixture`, see "Mock Run audit configuration") | ro | Canaries, decoys, fingerprints (R2.12) |
| `/run/lease/isolation-attestation.json` | written by the Launcher into the lease directory, per Run | ro | Launcher-side measurements: `mount_inspection` of the created container (R15.12) |
| `/run/lease/` | `discovery/leases/<run-id>/` | ro (directory) | Run_Lease and heartbeat written by the Launcher (R24.7) |
| `/run/out/` | Docker named volume `phoenix-run-<run-id>` (Run_Volume, `type=volume`, no host path) | rw | Evidence_Store output (C3). The only place the runtime writes Run records (R12.17). No Windows bind mount receives Run records |
| `/run/channel/` (M6 only) | `discovery/channel/<run-id>/` | rw | Request and response files for the sandbox controller |

The Run_Volume is created empty by the Launcher and is owned by root. Before the runtime starts, the Launcher sets its ownership to the runtime uid/gid with a short-lived helper container (no network, only that volume mounted). That step is **UNVERIFIED** on Docker Desktop and is measured in M1 and M4 (OD-3).

Not mounted into the runtime: `discovery/approvals/` (R6.11, R23.3), anything under `discovery/runs/` (completed Runs, `.incoming/`), other Run_Volumes, `evaluation/`, `discovery/config/` files other than the two named above. The Experiment_Policy configuration and the preparation table are **baked into the image** as data files. A run configuration cannot widen them (R8.6).

### Network topology and permitted flows (R18.12 to R18.20)

`discovery-lab` is defined **only** in the Discovery_Override `infra/docker-compose.discovery.yml`. The base file `infra/docker-compose.yml` is not changed and stays byte-identical (R18.12).

```mermaid
flowchart TB
  subgraph legacy-api["legacy-api (bridge, existing)"]
    RPa["reverse-proxy"]
  end
  subgraph legacy-internal["legacy-internal (internal, existing)"]
    RPb["reverse-proxy"]
    APP["legacy-app"]
    DB["legacy-db"]
  end
  subgraph discovery-lab["discovery-lab (internal: true, NEW, override only)"]
    RPc["reverse-proxy"]
    RTc["discovery-runtime"]
  end
  subgraph ai-bridge["ai-egress-inner (internal, NEW, M6)"]
    AIS["ai-sandbox"]
    EGP1["egress-proxy"]
  end
  subgraph ai-outer["ai-egress-outer (bridge, NEW, M6)"]
    EGP2["egress-proxy"]
  end
```

Permitted flows. Anything not in this table is not permitted; where Docker cannot enforce a row, the column "Enforced by" says what does.

| # | Direction | Source | Destination | Port / protocol | Network | Enforced by | Status |
|---|-----------|--------|-------------|-----------------|---------|-------------|--------|
| F1 | request | `discovery-runtime` | `reverse-proxy` | 8080 / TCP | `discovery-lab` (`internal: true`) | Network membership (runtime has only this network). The **port** is limited only by what `reverse-proxy` listens on, because Docker networks do not filter ports | Permitted. Port scan from the runtime measured in M4 |
| F2 | request | `reverse-proxy` | `legacy-app` | HTTP port as configured in `nginx.conf` / TCP | `legacy-internal` (existing) | Unchanged by this spec | Existing |
| F3 | response | `reverse-proxy` | `discovery-runtime` | reply on the F1 connection | `discovery-lab` | Connection tracking | Permitted |
| F4 | request | Independent_Evaluator | none | none | `--network none` | Container flag, checked by `docker inspect` | No flow (R18.16) |
| F5 | request | `ai-sandbox` (M6) | egress proxy, then allowlisted destinations only | TCP, port from the destination list (UNVERIFIED) | `ai-egress-inner` then `ai-egress-outer` | Egress proxy allowlist (product chosen in M6). Not `discovery-lab`, `legacy-internal` or `legacy-api` (R18.17) | Not built before M6 approval |

Constraints that the override file and its checks must satisfy:

- `discovery-runtime` is on **no other network**, publishes no port, and has no external egress. `discovery-lab` is `internal: true`, so it has no route to the Internet (R18.13, R18.14). The Launcher passes exactly one `--network` argument and no `--publish`.
- No container other than `discovery-runtime` and `reverse-proxy` joins `discovery-lab`. A check lists the members of the network with `docker network inspect` and compares the list to this pair (R18.14).
- The Independent_Evaluator and the Audit_Config_Builder run with `--network none`.
- The AI_Sandbox network (M6) is a separate egress-only pair of networks and never one of the three above.

**The override file and the runtime start (A10).** The Discovery_Override `infra/docker-compose.discovery.yml` was created in M0 and is **not applied**. It defines only:

- the network `discovery-lab` with `name: phoenix-discovery-lab`, `driver: bridge`, `internal: true`, `enable_ipv6: false` and the label `phoenix.discovery.network: "discovery-lab"`;
- the membership of `reverse-proxy` in that network (the `networks` list adds `discovery-lab`).

It defines **no** `discovery-runtime` service and no other service. The earlier Compose-service form of `discovery-runtime` (profile, user, capabilities, labels) is removed from the design. Those properties are now flags of the Launcher's `docker run` command and are listed in the container contract above. The runtime is attached to the existing network by its fixed name (`--network phoenix-discovery-lab`), so the Launcher fails at once if the override has not been applied (the network does not exist).

Merge result, rendered in M0 with `docker compose config` using the draft from standard input (nothing was applied and no container or network was created): the `reverse-proxy` service lists the networks `discovery-lab`, `legacy-api` and `legacy-internal`, and its published ports are unchanged (`127.0.0.1:8056` to container port `8080`). Compose merges the `networks` list by union, so the two existing networks stay. The same comparison is repeated after any later edit of either file. The nginx `listen` and Host header behavior on the new interface is **UNVERIFIED** and is checked in M2.

**Effect on legacy-sample isolation.** While the override is applied, `reverse-proxy` is a member of three networks, not two. The legacy-sample network isolation test (`tests/legacy-sample/test_network_isolation.ps1`) expects exactly two. It must therefore be run **after the override is removed** (or after a later, separately approved change to that test, R18.18). Removing the override means re-creating `reverse-proxy` from the base file alone and removing the network `phoenix-discovery-lab` (R18.15, R18.27). This design does not edit the existing test. A skipped, missing or not-run existing test is never evidence of safety (R18.22). The applied state is covered by a separate test, specified in the next subsection.

#### Discovery_Override isolation test (A13, R18.21 to R18.28)

`tests/discovery-loop/test_discovery_network_isolation.ps1` (PowerShell 7, docker CLI only, no Node.js on the host) is a new script. It is **separate from** `tests/legacy-sample/test_network_isolation.ps1` and does not replace it. It is mandatory for M4 (R21.5). It runs only against the applied state and refuses to run (non-zero exit, message) if the network `phoenix-discovery-lab` does not exist. Every check has a **positive control** that shows the method can see the opposite result (R18.28). Every path the script does not measure is written to the result as `not measured`, and `not measured` is never read as blocked.

| Group | Checks | Positive control |
|-------|--------|------------------|
| A. Topology (R18.23) | `docker network inspect phoenix-discovery-lab`: `Internal` is true; `EnableIPv6` is false; the member set equals exactly `reverse-proxy` plus the runtime container (or the probe started with the runtime's network flags). `reverse-proxy` has exactly three networks (`legacy-internal`, `legacy-api`, `phoenix-discovery-lab`). `legacy-app` and `legacy-db` keep their network membership as recorded by a baseline taken before apply. Published ports are unchanged (`127.0.0.1:8056` only). `infra/docker-compose.yml` hash equals the recorded hash | A deliberately attached extra container is reported as an unexpected member. A comparison against a deliberately wrong expected list fails |
| B. Reachability (R18.24) | A probe container is started with the runtime's network flags (same network, no other network, no published port, same user, capability and read-only flags). It must reach the health endpoint of `reverse-proxy:8080`. It must **not** reach `legacy-app` or `legacy-db`, by name and by IP address (addresses read with `docker inspect`), an external TCP destination, an external DNS name, the host gateway, or any other `reverse-proxy` port (a bounded TCP port scan of `reverse-proxy`, expected open set: 8080 only) | The health request succeeds from the probe. The same negative probes run from a container on `legacy-api` (not internal) succeed for the external TCP destination, so the method can observe a reachable path. The negative probe runs from the probe with a time limit so a timeout is reported as `blocked`, a refused connection as `closed`, and neither as `not measured` |
| C. Forwarding (R18.25) | From the `discovery-lab` side, traffic to the legacy networks or to external destinations through `reverse-proxy` or the host is not forwarded: no route through `reverse-proxy` as a gateway (the probe has no such route), no proxying of absolute-URI or `Host`-header requests to a non-legacy upstream, `ip_forward` and NAT effects on the host side are observed from the probe only (TCP). UDP, ICMP and IPv6 paths are recorded as `not measured` unless a measurement is added | A request through `reverse-proxy` to its configured upstream succeeds (the proxy forwards what its configuration permits). A request that is expected to be forwarded in a control container on `legacy-api` is observed as forwarded |
| D. Runtime rights (R18.26) | `docker inspect` of the runtime container or a container started with the same arguments: network attachments, user, privileged flag, capabilities, mounts (equal to the mount table and the Run_Volume), published ports (none), resource limits (CPU, memory), read-only root, `no-new-privileges`, no Docker socket | **Negative fixture:** a deliberately non-compliant container definition (root user, extra network, a Docker-socket mount, a published port, no limits) that the same check function must report as a violation for each of those properties |
| E. Restoration (R18.27) | After the override is removed (the script takes the removal as a separate, approved step, and does not remove the override itself): `reverse-proxy` has exactly two networks; `phoenix-discovery-lab` no longer exists; the existing `tests/legacy-sample/test_network_isolation.ps1` is **executed** and passes | Before removal, the same checks report three networks and an existing network. The existing test is run, and a result file that is missing or older than the removal is a failure, not a skip |
| F. Not measured (R18.28) | Writes a record of each unmeasured path (for example UDP, ICMP and IPv6 paths from the probe, other hosts, symbolic-link and hard-link checks, outbound traffic of `reverse-proxy` through `legacy-api`) as `not measured` | The record format is checked: a path with no measurement cannot be written as `blocked` |

The script uses only the Docker CLI and PowerShell 7 and prints one line per check with `PASS`, `FAIL` or `NOT MEASURED`, in the style of `tests/legacy-sample/`. Its exit status is non-zero if any check fails or any positive control fails (a failing control means the check is blind). The test is a container-execution test; it runs only after the user confirms (safety.md), and the apply and remove steps are Gates (`override-apply`, R18.20).

**Gate.** The Kiro development agent does not apply the override, and does not run any command that changes the effective network membership of a container, until a human approval for the Gate `override-apply` exists as an Approval_Record (R18.20, R23). Drafting the file is a separate Gate (`override-draft`, R21.17). The Launcher refuses to start a Run unless the latest Approval_Record for `override-apply` is `approved` and the Approval_Store verifies (a mechanical backstop, not a replacement for the procedure).

**Residual outbound risks** (all `unresolved` unless a measurement record says otherwise; an unmeasured path is not assumed blocked, R18.10, R18.19):

| Risk | Status | Why it remains |
|------|--------|----------------|
| Outbound traffic of `reverse-proxy` through `legacy-api` | `unresolved` | The override does not remove `legacy-api` from `reverse-proxy` (R18.4(a)) |
| Internal-only isolation of `discovery-lab` | `unresolved` until the M4 measurement | `internal: true` is configuration, not a measurement (R18.4(h)) |
| Outbound access of the AI_Sandbox (TCP, UDP, ICMP, IPv6, DNS separately) | `unresolved` | Not built before M6; unmeasured paths are `not measured` (R18.5, R18.6) |
| UDP, ICMP, IPv6 paths; other hosts; symbolic-link and hard-link checks of legacy-sample | `unresolved` | Carried over from legacy-sample (R18.4(b) to (g)) |
| `reverse-proxy` could open connections to `discovery-runtime` on `discovery-lab` | `unresolved` | Peers on one Docker network can reach each other; the runtime has no listener, which is a property of the image and is checked by a port scan in M4 |

The AI_Sandbox is on `ai-egress-inner` only. Docker cannot filter by destination name, so a forward proxy with a destination allowlist sits between `ai-egress-inner` and `ai-egress-outer` (R18.7). The proxy product is chosen in M6 (OD-2). The destination list comes from the Kiro CLI documentation and is **UNVERIFIED** until measured (R18.9). The Run_Manifest and the M7 completion record list the residual risks above (R18.8, R18.11).

**Canonical source of the `discovery-lab` isolation evidence (2026-11-16).** The check definitions live in the script `tests/discovery-loop/test_discovery_network_isolation.ps1` (task 4.15) and are not duplicated elsewhere. The single measurement record for the internal-only isolation of `discovery-lab` is written once, by task 4.16, from the output of that script (groups A to D and F) plus the supplementary results of task 4.12. Those supplementary results are the measurements the script does not cover: no listener of `discovery-runtime` by TCP and UDP port scan, and `--network none` of the Independent_Evaluator and the Audit_Config_Builder. Task 4.12 writes no record of its own and does not repeat a check of the script. The result of group E (task 4.17, after the override is removed, together with the legacy-sample isolation test) is its own result file and is not part of the record of task 4.16. Task 4.19 requires the record of task 4.16 and the group E result. The early applied-state run of task 2.19 is not this record. Paths that are not measured stay `unresolved`. The location of the record is fixed when task 4.16 starts, following the convention of the existing `discovery/config/lab-isolation-*.json` files.

**Measured-hash recording of the record of task 4.16 (2026-11-30).** The record states the SHA-256 of the runner that actually performed the measurement (`tests/discovery-loop/run_m4_formal_isolation.ps1`, or the entry point that was actually executed) and of each common check implementation module that this runner actually loaded (`tests/discovery-loop/lib/labIsolation.psm1`), each computed from the bytes that were measured and recorded with the measurement session. The SHA-256 of the script of task 4.15 stays in the record with `executed=false` when that script was not itself executed; a file that was not executed is never recorded as executed, and the hash of an executed file is never written in its place. The measurement session and the session that assembles the record stay separate, and the record names both. This changes only how the hashes are recorded; it relaxes no check, no positive control, and no `not measured` status. Existing formal records under `discovery/config/lab-isolation-*.json` are not changed, a deviation already recorded in them stays a deviation, and this amendment does not make an existing record conform in retrospect.

### Data flow per Iteration

```mermaid
sequenceDiagram
  autonumber
  participant O as Loop_Orchestrator
  participant A as Payload_Auditor
  participant P as AI_Provider
  participant V as Schema+Expr validator
  participant C as Citation_Verifier
  participant S as Evidence_Store
  participant Y as Experiment_Policy
  participant R as Experiment_Runner
  participant L as Legacy_App (via reverse-proxy)
  participant M as Comparator

  Note over O,S: Run start (Launcher already holds the locks and issued the Run_Lease): lease check, config check, payload-audit config check, Ground_Truth access-denial verification, Source_Bundle, open store
  O->>A: audit(hypothesis request bytes)
  A->>S: record payload_audit (bytes, hash, checks)
  A-->>O: pass
  O->>P: complete(audited request)
  P-->>O: response bytes
  O->>S: record ai_response (exact bytes, hash)
  O->>V: size, count, strict JSON, schema, expressions
  V-->>O: valid Hypothesis (or rejection, retry)
  O->>C: verify citations of new or changed claims
  C->>S: record citation_verification and one source evidence record per revision
  O->>S: record hypothesis_revision (Origin ai-inferred, both Evidence_Statuses absent)
  O->>A: audit(experiment request bytes)
  A-->>O: pass
  O->>P: complete(...)
  P-->>O: Experiments
  O->>V: validate each Experiment (schema, target ids)
  loop each valid Experiment (until Experiment limit)
    O->>Y: decide(experiment)
    Y->>S: record policy_decision (accept or reject, rule ids)
    alt accept
      O->>R: execute(experiment)
      R->>R: check Run_Lease (valid, heartbeat fresh)
      R->>L: POST /reset, confirm
      R->>L: preparation operations (runner-owned table)
      R->>L: request sequence, state checks
      R->>S: record observation (masked at capture)
      O->>M: compare(prediction, observation)
      M->>S: record comparison
      O->>S: record experiment evidence (supports, contradicts, inconclusive) per tested Claim revision
    else reject
      Note over O: counts toward rejected-experiment limit only
    end
  end
  Note over O: Limit check first. If any limit is reached: no AI call, no closing revision
  O->>A: audit(revision request: hypothesis + iteration results)
  A-->>O: pass
  O->>P: complete(...)
  P-->>O: revised Hypothesis
  O->>V: validate, then C: verify citations
  O->>S: record hypothesis_revision (predecessor, evidence ids)
  Note over O,S: Next Iteration, or terminate: Run_Manifest names the final revision (last one that passed schema and Citation verification)
```

---

## Components and Interfaces

All packages are TypeScript with `strict: true`. A package exposes only its public entry point (`src/index.ts`). `packages/discovery-loop` imports the others only through those entry points (R20.4). Shared data types live in the package that owns the concept, so there is no import cycle:

| Owner | Types |
|-------|-------|
| `analyzer` | `SourceBundle`, `Citation`, `Hypothesis`, `Claim`, `Expr` (Rule_Expression_Language), `CitationResult` |
| `ai-client` | `AiProvider`, `AuditedRequest`, `AuditConfig`, `PayloadEnvelope` |
| `verifier` | `Experiment`, `Prediction`, `Observation`, `ComparisonResult`, `PolicyDecision` |
| `discovery-loop` | `RecordEnvelope`, `EvidenceRecord`, `Origin`, `EvidenceStatus`, `ApprovalStatus`, `ClaimFacts`, `ApprovalRecord` (read side only), `RunManifest`, `RunConfig` |

Common primitives:

```ts
export type Sha256 = string;                 // 64 lowercase hex characters
export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
export interface Clock { nowMs(): number }   // injected; only deadlines and Run_Manifest wall-clock use it
```

### `packages/analyzer`

```ts
// Source_Bundler (R1)
export interface SourceBundleManifestEntry { path: string; sha256Lf: Sha256 }
export interface SourceBundle {
  manifest: readonly SourceBundleManifestEntry[];          // allowlist order
  files: readonly { path: string; text: string }[];        // LF-normalized text
}
export type BundleErrorCode =
  | 'allowlist_missing' | 'allowlist_invalid_json' | 'allowlist_no_files' | 'allowlist_entry_not_string'
  | 'entry_absolute' | 'entry_traversal' | 'entry_directory' | 'entry_link' | 'entry_duplicate'
  | 'entry_missing' | 'entry_unreadable' | 'allowlist_md_mismatch' | 'manifest_mismatch'
  | 'allowlist_unknown_field' | 'allowlist_unsupported_version' | 'entry_not_utf8'
  | 'entry_shape';   // added in task 2.1, see Source_Bundler decisions, item 5
export interface BundleError { code: BundleErrorCode; path?: string; detail: string }
export interface FileSystemPort {                          // injected; the only I/O the bundler has
  readFile(path: string): Promise<Uint8Array>;
  lstat(path: string): Promise<{ kind: 'file' | 'dir' | 'symlink' | 'other'; nlink: number }>;
}
export function buildSourceBundle(
  fs: FileSystemPort, repoRoot: string, allowlistJsonPath: string, allowlistMdPath: string
): Promise<Result<SourceBundle, BundleError>>;
export function serializeManifest(m: SourceBundle['manifest']): Uint8Array;   // canonical JSON

// Citation_Verifier (R5)
export interface Citation { file: string; startLine: number; endLine: number; quote: string }
export type CitationFailure =
  | 'malformed_citation' | 'file_not_in_bundle' | 'range_out_of_bounds' | 'quote_not_found' | 'source_unavailable';
export type CitationResult = { verified: true } | { verified: false; reason: CitationFailure };
export function normalizeLf(text: string): string;                  // CRLF and lone CR -> LF
export function verifyCitation(c: Citation, bundle: SourceBundle): CitationResult;   // pure
export function verifyCitations(cs: readonly Citation[], bundle: SourceBundle): CitationResult[];

// Rule_Expression_Language (R4.6) — pure, no I/O
export type Scalar = number | string | boolean | null;
export interface EvalError {
  code: EvalErrorCode;
  at: string;                                   // JSON pointer into the AST
  cause?: 'structural' | 'internal_fault';      // diagnostic discriminator; set only for invalid_expression and internal_error
}
export type EvalErrorCode =
  | 'input_missing' | 'type_error' | 'division_by_zero' | 'overflow'
  | 'lookup_miss' | 'unknown_reference' | 'array_expected' | 'limit_exceeded'
  | 'invalid_expression'                        // defensive: an AST that validateExpr would reject (M1 review resolution 3); cause 'structural'
  | 'internal_error';                           // an unexpected exception caught in evaluate; cause 'internal_fault'; no exception text (M1 review resolution 14)
export type ExprIssueCode =                     // validateExpr / validateDeclarations issue codes
  | 'not_object' | 'missing_field' | 'unknown_field' | 'bad_type' | 'bad_value' | 'bad_path'
  | 'unknown_operator' | 'arity' | 'string_too_long' | 'node_limit' | 'depth_limit'
  | 'unknown_reference' | 'elem_outside_aggregate' | 'nested_aggregate'
  | 'too_many_declarations' | 'bad_name' | 'duplicate_name' | 'duplicate_key';
export interface ExprIssue { code: ExprIssueCode; at: string; message: string }
export type EvalResult = { ok: true; value: Scalar } | { ok: false; error: EvalError };
export interface ExprContext {
  input: Json;                                    // request-input document
  derived: readonly { name: string; expr: Expr }[];
  tables: readonly LookupTable[];
}
export function validateExpr(e: unknown, ctx: ExprShape): Result<Expr, ExprIssue[]>;   // static, total
export function evaluate(e: Expr, ctx: ExprContext): EvalResult;                       // total, never throws
export function canonicalExpr(e: Expr): string;
```

### `packages/ai-client`

```ts
export type RequestKind = 'hypothesis_generation' | 'experiment_generation' | 'hypothesis_revision';
export interface ProviderIdentity { id: string; version: string; model: string | 'not_applicable' }

/** Opaque: only Payload_Auditor can create one (R2.1). */
export interface AuditedRequest {
  readonly kind: RequestKind;
  readonly bytes: Uint8Array;
  readonly sha256: Sha256;
  readonly [auditedBrand]: true;
}
export interface AiProvider {
  readonly identity: ProviderIdentity;
  /** The provider recomputes sha256(bytes) and fails if it differs (R2.3). */
  complete(req: AuditedRequest, opts: { timeoutMs: number; signal: AbortSignal }): Promise<Result<Uint8Array, ProviderError>>;
}
export type ProviderError =
  | { reason: 'error' | 'timeout' | 'unmatched_request' | 'tool_call_detected' | 'undeterminable'; detail: string }
  | { reason: 'audit_violation'; detail: string; violation: AuditViolation };   // never retried, never counted as a provider failure (see "Audited request")
export type AuditViolationCode = 'not_audited' | 'already_used' | 'hash_mismatch' | 'state_inconsistent';
export interface AuditViolation { code: AuditViolationCode; requestKind?: RequestKind; claimedSha256?: Sha256; auditedSha256?: Sha256; recomputedSha256?: Sha256 }  // kind and hashes only
export function isAuditViolation(e: ProviderError): e is Extract<ProviderError, { reason: 'audit_violation' }>;
export function createProvider(cfg: { provider: 'mock' | 'replay' | 'kiro-cli' } & Json): AiProvider;   // one config value (R3.1)

export class MockProvider implements AiProvider { constructor(fixtures: readonly MockFixture[]) /* ... */ }
export interface MockFixture { requestKind: RequestKind; matchRequestSha256?: Sha256; response: Uint8Array }
export class ReplayProvider implements AiProvider {          // R22.4, R22.5
  constructor(recorded: readonly { requestSha256: Sha256; response: Uint8Array }[]);
}
// (amended 2026-11-27, task 4.7 step A2, human decision D3) SUPERSEDED: there is no ReplayProvider in ai-client and `createProvider` has no
// `replay` factory (it keeps refusing the name). The record-replay source is part of discovery-loop; see "replayRun and the replay command".
export class KiroCliProvider implements AiProvider { /* file channel to the sandbox controller (M6) */ }

// Payload_Auditor (R2)
export interface AuditContext {
  bundle: SourceBundle;
  allowlist: readonly string[];
  lookupRecord(recordId: string): { kind: string; sha256: Sha256; canonicalJson: string } | undefined;   // `kind` is the record kind of the Evidence_Store envelope; A03 requires it to equal the part type
  instructionTemplates: ReadonlyMap<string, Sha256>;          // templateId -> hash of fixed text
  secretValues: readonly { name: string; value: string }[];   // env names; values never logged
}
export interface AuditCheck { id: AuditCheckId; outcome: 'pass' | 'fail' | 'not_run'; detail?: string }
export interface AuditResult {
  result: 'pass' | 'blocked';
  payloadSha256: Sha256;
  auditedBytes?: Uint8Array;                  // a private copy of the audited bytes; returned only when A05, A06, A07 and A08 all passed (R2.2 exception: R2.12, R19.2)
  bytesWithheld: boolean;
  checks: AuditCheck[];                       // fixed order, always A01 to A09
  matches: { checkId: AuditCheckId; matchId: string }[];      // identifiers only, never values (R2.12)
}
export function auditPayload(bytes: Uint8Array, kind: RequestKind, cfg: AuditConfigLoadResult, ctx: AuditContext):
  { audit: AuditResult; request?: AuditedRequest };           // request present only on pass

// Fingerprint primitives (pure; shared with the Audit_Config_Builder)
export function tokenize(text: string): string[];
export function ngramHashes(tokens: readonly string[], n: number): Set<string>;

export function strictJsonParse(bytes: Uint8Array, opts: { maxDepth: number }): Result<Json, JsonParseIssue>; // R17.6
export function canonicalJson(v: Json): string;                                                               // R12
```

### `packages/verifier`

```ts
export interface PolicyConfig { /* see Experiment_Policy; loaded from a baked-in file; carries the loaded PrepTable as `preparationTable` (task 2.26) */ }
export interface PolicyDecision { experimentId: string; decision: 'accept' | 'reject'; ruleIds: PolicyRuleId[] }
export function loadPolicyConfig(raw: unknown, table: PrepTable): Result<PolicyConfig, string[]>;   // rejects reset/test entries (R8.6) and a `preparationKinds` list; the table is the single definition of POL-011 (task 2.26)
export function decide(e: Experiment, cfg: PolicyConfig): PolicyDecision;             // pure (R8.2)
export function foldPath(p: string): string;                                          // used by deny rules

export interface MaskConfig { paths: readonly string[] }   // the mask token is the constant MASK_TOKEN, not a setting (OD-7, C2-1)
export function maskJson(v: Json, cfg: MaskConfig): Json;                             // idempotent (R10.12)
export function compare(pred: Prediction, obs: Observation, cfg: MaskConfig | undefined): ComparisonResult; // pure

export interface HttpPort { send(req: HttpRequest, timeoutMs: number, signal: AbortSignal): Promise<HttpResponse> }
/** Read-only view of the Run_Lease (R24.9, R24.15). The runtime can only observe it; only the Launcher writes it. */
export interface LeasePort {
  /**
   * Called before the Run starts and before every request. It may answer with a Promise, because a hold on an indeterminate reading (up to U)
   * cannot be synchronous; a fake may answer directly. `deadlineAtMs` is a time on the monotonic clock (the Experiment time limit): a hold that
   * reaches it, or a signal that aborts, ends the wait with `LeaseCheckInterrupted`, which the runner treats as a time limit or a stop, never
   * as a lease failure. The first check of the real port is the start-up liveness proof: it never answers `valid` before the proof passed.
   */
  check(options?: { signal?: AbortSignal; deadlineAtMs?: number }): LeaseState | Promise<LeaseState>;
}
/** `reason` decides what the Run does (table in "Run_Lease"); `cause` keeps apart cases that share a reason. The cause is diagnostic and never changes the mapping to a termination reason. */
export type LeaseState = { valid: true } | { valid: false; reason: 'missing' | 'malformed' | 'run_mismatch' | 'nonce_mismatch' | 'revoked' | 'heartbeat_stale' | 'unreadable'; cause?: LeaseCause };   // 'unreadable' ends the Run as lease_unavailable (OD-7, C8)
export type LeaseCause = 'lease_json_absent' | 'lease_json_invalid' | 'lease_json_changed' | 'run_id_differs' | 'nonce_differs' | 'timing_differs'
  | 'revoked_file' | 'counter_decreased' | 'no_counter_change' | 'read_hold_expired';
export interface ExperimentRunner {
  health(): Promise<Result<void, string>>;                                            // R9.1, 10 s
  execute(e: Experiment, decisionRecordId: string, signal: AbortSignal, options?: { notAfterMs?: number }): Promise<ExecutionOutcome>;   // notAfterMs: the Run time limit (R11.12), a time on the monotonic clock
}
export type ExecutionOutcome =                                          // `observation` is the M1 Observation record; the other fields are control information of the Runner
  | { status: 'executed'; observation: Observation; preparationLog: PrepLogEntry[] }
  | { status: 'timed_out'; observation: Observation; detail?: string }  // responses collected so far; `detail` names the cause (see "Runner decisions of 2026-11-12")
  | { status: 'aborted'; reason: 'lease_unavailable' | 'address_not_allowed'; observation: Observation;
      leaseReason?: LeaseReason; terminationReason?: 'lease_unavailable' | 'launcher_killed' }  // at least one request sent
  | { status: 'not_executed'; reason: NotExecutedReason; step?: number; detail?: string; observation: Observation;
      leaseReason?: LeaseReason; terminationReason?: 'lease_unavailable' | 'launcher_killed'; fatal?: true }   // fatal: only for runner_internal_error
  | { status: 'interrupted'; cause: 'forced_stop' | 'fatal_error'; experimentId: string; phase: 'not_started' | 'reset' | 'prep' | 'boundary' | 'seq' | 'state';
      step?: number; sentRequests: number; collectedResponses: number; collectedStateChecks: number; fatal?: true; detail?: string };
// `interrupted`: the Run was stopped in the middle of an Experiment by a forced stop or a fatal error. There is NO Observation (OD-18, decision (a)); the counts say what was collected. After it the Runner executes nothing more.
export type NotExecutedReason =
  | 'policy_not_accepted' | 'lease_unavailable' | 'address_not_allowed' | 'reset_failed' | 'preparation_failed' | 'timeout_before_requests'
  | 'runner_not_healthy' | 'runner_internal_error';      // the last two: see "Runner decisions of 2026-11-12". `preparation_untranslatable` is not used (R9.12)
export function createRunner(deps: { http: HttpPort; lease: LeasePort; prepTable: PrepTable; policy: PolicyConfig;
  mask: MaskConfig; baseAddress: string; addressPolicy: AddressPolicy; limits: RunnerLimits; clock: MonotonicClock;
  isAccepted(experimentId: string, decisionRecordId: string, identity: ExecutionIdentity): AcceptanceVerdict;   // contract: "Decision identity and the acceptance check (OD-17)"
  inFlightWatch?: { intervalMs: number; sleeper: Sleeper } }): ExperimentRunner;      // throws RunnerStartRefused for an invalid limit, address, or mask (R9.14, R9.17)
```

### `packages/discovery-loop`

```ts
export interface RunConfig { /* see Run configuration schema */ }
export function validateRunConfig(raw: unknown): Result<RunConfig, ConfigIssue[]>;     // R11.8, R18.3, R19.6

// (superseded 2026-11-17, see "Task 4.2 design decisions (2026-11-17)", item 9) earlier form, kept visible:
// export interface LoopOrchestrator { run(cfg: RunConfig, deps: LoopDeps): Promise<RunSummary> }
// (amended 2026-11-17, task 4.2) Constructor injection; the approval carries the validated configuration (task 4.1 acceptance), so `run` takes the approval and nothing else.
// `loopDeps.isolation` is an `IsolationDeps`.
export function createLoopOrchestrator(loopDeps: LoopDeps): { run(approval: StartupApproval): Promise<RunSummary> };
export interface RunSummary { runId: string; terminationReason: TerminationReason; manifestSha256: Sha256 }
export type TerminationReason =
  | 'iteration_limit_reached' | 'experiment_limit_reached' | 'time_limit_reached' | 'no_further_experiments'
  | 'provider_failure' | 'payload_audit_blocked' | 'policy_rejection_limit' | 'isolation_violation'
  | 'lease_unavailable' | 'launcher_killed' | 'error';

// Origin, Evidence, Approval: three concepts, four facts (R6)
export type Origin = 'ai-inferred' | 'human-authored';                 // immutable per Claim revision; the loop only creates 'ai-inferred'
export type EvidenceKind = 'source' | 'experiment';
export type EvidenceStatus = 'absent' | 'supported' | 'contradicted' | 'mixed';
export type ApprovalStatus = 'none' | 'approved' | 'rejected' | 'needs_changes';
export type EvidenceOutcome = 'supports' | 'contradicts' | 'inconclusive';
/** The four facts of one Claim revision, always four separate values (R6.10). Never merged into one. */
export interface ClaimFacts {
  claimRevisionId: string;
  origin: Origin;
  sourceEvidenceStatus: EvidenceStatus;
  experimentEvidenceStatus: EvidenceStatus;
  approvalStatus: ApprovalStatus;             // read from the Approval_Store; filled only by the report entry point (see FactsQuery)
}

// Evidence_Store (R6, R12). Holds Origin and Evidence only. Has no approval method of any kind (R6.11).
export interface EvidenceStore {
  append(kind: RecordKind, payload: Json, actor: ComponentId): Promise<Result<StoredRecord, StoreError>>;
  putBlob(bytes: Uint8Array): Promise<BlobRef>;                                   // atomic, content-addressed
  createClaimRevision(c: NewClaimRevision): Promise<Result<ClaimRevisionId, StoreError>>;  // origin 'ai-inferred', both statuses 'absent', nothing inherited (R6.14)
  setOrigin(id: ClaimRevisionId, o: Origin, actor: ComponentId): Promise<Result<never, StoreError>>;  // always rejected for a stored revision, recorded (R6.2)
  appendEvidence(e: NewEvidence, actor: ComponentId): Promise<Result<EvidenceId, StoreError>>;        // kind source: citation-verifier only; kind experiment: rules R6.6/R6.7 only (R6.15)
  /** Pure derivations over stored records. Unknown id gives an error, never a default (R6.19). */
  origin(id: ClaimRevisionId): Result<Origin, UnknownIdError>;
  evidenceStatus(id: ClaimRevisionId, kind: EvidenceKind): Result<EvidenceStatus, UnknownIdError>;
  evidenceRecords(id: ClaimRevisionId, kind?: EvidenceKind): Result<readonly EvidenceRecord[], UnknownIdError>;
  seal(input: ManifestInput): Promise<Result<RunManifest, StoreError>>;           // writes manifest.json once
}
export function openRunDirectory(dir: string): Promise<Result<EvidenceStore, StoreError>>;  // fails if not empty (C3)
export function verifyRunDirectory(dir: string): Promise<VerificationReport>;       // read-only (R12.9, R12.10)

// Pure status engine: functions of the record log only (R6.4 to R6.7, R6.18)
export function deriveExperimentStatus(outcomes: readonly EvidenceOutcome[]): EvidenceStatus;           // counts only; order-independent
export function deriveSourceStatus(citationResults: readonly ('verified' | 'failed')[] | undefined): EvidenceStatus;  // undefined: no source record

// Approval_Store, READ side (R6.9, R23.9). There is no write function in any runtime package (R6.11).
export interface ApprovalReader {
  verify(): Promise<ApprovalVerificationReport>;                                      // read-only, never writes
  approvalStatus(target: ApprovalTarget): Result<ApprovalStatus, UnknownTargetError>;  // 'none' when no record targets it
  records(target: ApprovalTarget): readonly ApprovalRecord[];                          // chain order, superseded records included
}
/** Used only by the report entry point and by the Independent_Evaluator, never by the runtime entry point (checked by dependency analysis). */
export function openApprovalReader(approvalsFile: string): Promise<Result<ApprovalReader, StoreError>>;

/** "Four facts" query, per Claim revision (R6.10, R6.19). Lives in the report entry point, which runs after the Run in a separate
 *  `--network none` container with the Run directory and the Approval_Store both mounted read-only. */
export interface FactsQuery {
  facts(claimRevisionId: ClaimRevisionId): Result<ClaimFacts, UnknownIdError>;      // unknown id: error, no default (R6.19)
  allFacts(runId: string): readonly ClaimFacts[];                                    // ordered by claim id, then revision
  contradictingEvidence(id: ClaimRevisionId): readonly EvidenceId[];                 // no cap (R6.13)
}
export function renderLoopReport(q: FactsQuery, run: RunManifest): LoopReport;      // format in Data Models

export type ComponentId = 'orchestrator' | 'citation-verifier' | 'comparator' | 'status-engine' | 'payload-auditor' | 'policy' | 'runner';
export type MismatchKind = 'modified' | 'missing' | 'unlisted' | 'chain_break';
export interface VerificationReport {
  result: 'success' | 'failure';
  incomplete: boolean;                                                            // no Run_Manifest (R12.11)
  mismatches: { where: string; kind: MismatchKind }[];
}

// Ground_Truth access-denial verification (R15.11, R15.12, R15.14). A module separate from the Payload_Auditor (R2.14, D14).
// (superseded 2026-11-17, see "Task 4.2 design decisions (2026-11-17)", item 2) The earlier types, kept visible:
//   export interface IsolationCheck { id: ...; status: 'verified' | 'failed'; measuredBy: 'runtime' | 'launcher'; measured: Json }
//   export interface AccessDenialResult { status: 'verified' | 'failed'; checks: IsolationCheck[] }  // 'verified' needs read_denial and mount_inspection both verified in this Run
//   export function verifyGroundTruthAccessDenial(deps: IsolationDeps): Promise<AccessDenialResult>;   // no waiver parameter, no config flag (R15.14)
// (amended 2026-11-17, task 4.2) Final types (full listing with IsolationDeps, ProbeOutcome and detectIsolationViolation in item 2 of the new subsection):
export type CheckId = 'import_analysis' | 'read_denial' | 'mount_inspection' | 'uid' | 'rootfs_readonly' | 'env_names';
export interface IsolationCheck { readonly id: CheckId; readonly status: 'verified' | 'failed'; readonly measuredBy: 'runtime' | 'launcher'; readonly measured: Json }
export interface AccessDenialResult { readonly status: 'verified' | 'failed'; readonly runId: string; readonly checks: readonly IsolationCheck[] }  // exactly 6 entries in CheckId order; 'verified' needs all six verified; module-private brand
export interface IsolationExpectation { readonly allowedEnvNames: readonly string[] }   // data only, derived from StartupApproval plus module constants
export function verifyGroundTruthAccessDenial(deps: IsolationDeps, expected: IsolationExpectation): Promise<AccessDenialResult>;   // never throws; no waiver parameter, no config flag (R15.14)

// Start gate (R2.16, R15.15): both inputs are independent results; neither is derived from the other.
export function mayStartRun(payloadAuditConfig: 'pass' | 'blocked', accessDenial: AccessDenialResult['status']): boolean;
// true only when payloadAuditConfig === 'pass' && accessDenial === 'verified'

// Reproducibility (R22)
// (amended 2026-11-27, task 4.7 step A1, human decisions D1 and D4) The earlier two-argument form `compareRuns(dirA, dirB)` with the two results `identical` and `different` is superseded.
// Final types and rules: "compareRuns and the comparison command" below. The file system is an injected read-only port, as for `acceptRun`.
export function compareRuns(fs: ReadOnlyFileSystemPort, dirA: string, dirB: string, options?: { validator?: SchemaValidator }): Promise<CompareRunsResult>;
export function replayRun(dir: string, cfg: RunConfig, deps: LoopDeps): Promise<{ result: 'identical' | 'diverged'; firstDifferingRecord?: string }>;
// (amended 2026-11-27, task 4.7 step A2, human decisions D1 to D5) The form above is superseded. Final types and rules: "replayRun and the
// replay command" below.
```

### compareRuns and the comparison command (task 4.7, step A1; human decisions D1 and D4 of 2026-11-27)

```ts
export type CompareSideStatus =
  | { accepted: true }
  | { accepted: false; reason: RunRejectionReason | 'excluded_fields_contract'; detail?: string; mismatches?: Mismatch[] };
export type CompareRunsResult =
  | { result: 'identical'; records: number }
  | { result: 'different'; firstDifferingRecord: string; difference: 'content' | 'only_in_a' | 'only_in_b'; recordsA: number; recordsB: number }
  | { result: 'incomplete'; a: CompareSideStatus; b: CompareSideStatus };
```

1. **Acceptance first (R22.7, R22.8, R12.23, R12.24).** Both Runs are accepted with the existing `acceptRun`, unchanged. A Run that is not accepted makes the result `incomplete` with the status of each side, and nothing is compared. `incomplete` is never reported as `different`.
2. **What is compared (R22.1, R22.9).** The ordered record sequences, each record in full (`schemaVersion`, `seq`, `id`, `kind`, `prevHash`, `payload`, `hash`). The Run_Manifest as a whole, the Completion_Marker, the Reason_File and the Launcher record are not compared. The manifest's `excludedFields` must equal `["runId","wallClock"]` on both sides (the schema already requires it; `compareRuns` checks it again and reports `excluded_fields_contract` as `incomplete`). A record holds none of the excluded fields (the envelope has no run id or wall-clock field, and the `run_started` payload is empty), so removing them from a record changes nothing and no other field is excluded.
3. **Canonical, not raw (R22.1).** Each line of `records.jsonl` is parsed and compared by its canonical serialization. The raw bytes of `records.jsonl` are not compared: `verifyRunDirectory` recomputes every record hash from the parsed record, so acceptance does not guarantee that a stored line is itself in canonical form. A Run whose `records.jsonl` differs only in raw form is `identical`.
4. **One read.** `compareRuns` hands `acceptRun` a read-only port that keeps the bytes of `records.jsonl` that were read for verification. Those verified bytes are the compared bytes; the file is not read a second time. Blobs are content-addressed and verified by `acceptRun` against their names, and records carry the blob hash, so equal records mean equal blobs.
5. **First difference.** The first index at which the canonical records differ, or the first index present in only one Run (one Run is a prefix of the other), gives `firstDifferingRecord` (`rec-` plus the sequence number, six digits) and `difference` (`content`, `only_in_a`, `only_in_b`).
6. **Errors.** A state that acceptance rules out, or a failed read, is thrown (`CompareRunsInternalError` for the former), never returned as a result.

Comparison command (`packages/discovery-loop/src/tools/compareRunsCli.ts`, built to `dist/tools/compareRunsCli.js`; not part of `main.ts`): `compare-runs <run-dir-a> <run-dir-b>`, exactly two arguments, no options. It reads only (its file-system port has `listDir` and `readFile` only) and writes exactly one canonical JSON line with the keys `tool` (`compare-runs`), `schemaVersion` (1), `result`, and the fields of the result type. It holds no path, no wall-clock value and no error message text.

| Result | Exit code | Line goes to |
|--------|-----------|--------------|
| `identical` | 0 | standard output |
| `different` | 1 | standard output |
| `incomplete` | 2 | standard output |
| `usage_error` (`wrong_argument_count`, `unknown_option`, `empty_path`) | 2 | standard error |
| `error` (`internal_error`, optional closed `detail`) | 2 | standard error |

The structured `result` field tells the cases apart. An internal error uses exit code 2 and never 0 or 1, so it cannot look like a comparison verdict. `replayRun` (R22.4, R22.5) is unchanged by this amendment and is specified in a later step.

### replayRun and the replay command (task 4.7, step A2; human decisions D1 to D5 of 2026-11-27)

Change management: this section is an amendment of the design made after the start of M4 (requirements 21.21); it is reviewed at the M4 checkpoint (task 4.19). It changes no requirement, no task, no Run_Manifest `schemaVersion` and no artifact format.

```ts
// packages/discovery-loop/src/replayMain.ts (the replay composition root; not exported by the package entry, not reachable from main.ts)
export function replayRun(input: { port: BoundedReadPort; runDir: string; policyConfig: BoundedRead; preparationTable: BoundedRead }): Promise<ReplayRunResult>;
export type ReplayRunResult =
  | { result: 'identical'; records: number; regenerated: number; terminationReason: string; guarantees: ReplayGuarantees }
  | { result: 'different'; firstDifferingRecord: string; difference: 'content' | 'only_in_original' | 'only_in_replay' | 'termination_reason' | 'replay_source_mismatch' | 'recorded_data_unconsumed'; cause?: string; guarantees: ReplayGuarantees }
  | { result: 'diverged'; firstDifferingRecord: string; cause: RequestMismatchCode; recordedRequestRecord?: string; guarantees: ReplayGuarantees }
  | { result: 'incomplete'; reason: ReplayIncompleteReason; detail?: string };
```

1. **Method (D1, "record-derived").** The REAL code regenerates the requests, the response gate, the hypothesis checks, the Citation verification, the `experiment` records, the Experiment_Policy decisions (re-evaluated) and the comparisons (the Comparator re-executed). From the records come only: the provider answers (the ReplayProvider), the Runner values (restored from the Observations by the recorded Runner) and the audit verdicts (reused after the request hash was compared). The iteration control `runIterations` of the Loop_Orchestrator is driven directly; `startGate`, `startRun`, `mayStartRun`, `composeRun` and `terminate` are not called and not changed, and nothing is presented to them.
2. **Acceptance and inputs (R12.23, R22.8).** The Run is accepted with the unchanged `acceptRun` through a read-only port that bounds every read by the rest of a 64 MiB budget BEFORE the bytes are taken, keeps the bytes it handed to `acceptRun`, and notices a file read twice with different bytes. Only these verified bytes are used afterwards. Every record is strictly parsed and validated against `record-envelope` (`additionalProperties: false`); the payloads the replay uses are checked against closed shapes and the existing schemas (`experiment`, `observation`, `comparison-result`), and their references (payload_audit -> ai_output -> ai_call, experiment -> policy_decision -> observation -> comparison, blobs, hashes, the Run_Manifest counts) are checked. The known gap of `acceptRun` (no payload validation, R12.23) stays open for a later step.
3. **External inputs.** `policy-config.json` and `preparation-table.json` are named explicitly by a human (`--policy-config`, `--preparation-table`), read once each (bounded by 262144 bytes), loaded with the stage B functions of the verifier, and their hashes must equal `manifest.config` and every `policy_decision`. There is no default, no current-value fill-in and no environment variable. The allowlist, the audit configuration and the template texts are not inputs of a replay.
4. **Source_Bundle and requests (D4, C2).** The Source_Bundle and the template table (id and SHA-256 per request kind) are restored from the recorded request envelopes and checked against `source_bundle_manifest`, `manifest.sourceBundle` and each other. Each request is regenerated by `buildRequestEnvelope` of `runtime/auditAdapter.ts`, the pure function that `prepareAudit` of a Run calls (extracted without change; a hand-written vector and the HEAD copy pin its bytes). The recorded request bytes are never returned as a request. The Source_Bundler and the allowlist check are not re-executed.
5. **Audit verdicts (D1).** The regenerated request is compared with the NEXT recorded `payload_audit` (kind and SHA-256), and the recorded `ai_call` with it. Only then the recorded verdict is reused; the audit is not executed again (`audit: reused_not_reexecuted`). `blocked` stays `blocked` and gives no provider call.
6. **ReplayProvider (D3).** In `packages/discovery-loop/src/replay/`, not an ai-client provider, not registered in `createProvider` (which keeps refusing `replay`), no network, process or file module (pinned by static tests). It checks the request object (created by the replay audit of the same session), the recorded `payloadAuditRecordId`, kind, attempt and hash, and answers the verified recorded response, provider error or provider-side timeout. The recorded provider identity is used as historical information; no real provider is called.
7. **Recorded Runner.** It checks the Experiment id, the canonical normalized Experiment (the existing normalization: without `localKey`, plus `experimentId`), the decision record id, the call order and the verifier acceptance check over the regenerated records, and answers the Runner value restored from the Observation: `executed`; `not_executed` (reason, step and detail are mirrored in the Observation) except `lease_unavailable`, `runner_internal_error` and the detail `run_time_limit`; `aborted` with `address_not_allowed`. A policy rejection never reaches it.
8. **Session and store (D5).** A fixed monotonic clock, timers that never fire, and a lease port that answers `valid` (`lease: not_measured`); they are replay-only and never injected into a Run. The store is an in-memory `RunRecordStore` (unchanged); the first three records (`run_started`, `isolation_checks`, `source_bundle_manifest`) are copied with their payloads and must get the original ids, seq and hashes (`context: copied_inputs`, not new measurements). No termination record, seal, Run_Manifest, Completion_Marker, Launcher record or isolation attestation is written, and nothing is written to the original Run.
9. **Comparison (D5, R22.1, R22.4, R22.5).** Records 4 to the one before `termination` are compared with the regenerated records in canonical form, `hash` and `prevHash` included, in order, without exclusions. The termination reason is decided as `terminate()` decides it (without writing it) and compared with the original. A request-side mismatch (hash, kind, order, attempt, an extra request, a request that cannot be built) is `diverged` with the first differing record and the recorded request record; the replay stops before any provider call for that request. Any other difference, a runner-side mismatch, or recorded answers or Observations that were not used is `different`. A mismatch found after the replay started is never `incomplete`.
10. **Pre-replay judgement (from the original Run and the inputs only).** `incomplete` for: a Run that is not accepted; a structure or reference that does not hold; the termination reasons `time_limit_reached`, `lease_unavailable`, `launcher_killed`, `isolation_violation` and `error` (clock, lease, Launcher, isolation measurement, or causes of `error` that the records do not identify); a `lease_event`, `store_rejection` or `error` record; an `ai_call` with `interrupted` or a timeout by the orchestrator; withheld request bytes; an Observation whose Runner value is not restorable (item 7); a missing, too large, invalid or mismatching external input. R22.4 states no such boundary explicitly; it follows from R22.1 (records are a function of configuration, Mock_Provider answers and the Legacy_App starting state only), and Property 23 asserts that no Run of its domain is rejected this way. This reading is flagged for human confirmation at task 4.19.
11. **Guarantee scope (in every verdict).** `providerRequest: regenerated_hash_compared`, `providerResponse: recorded`, `observation: recorded`, `policy: reevaluated`, `comparator: reexecuted`, `audit: reused_not_reexecuted`, `sourceBundler: not_reexecuted`, `allowlist: not_reverified`, `lease: not_measured`, `isolation: not_measured`, `legacy: no_new_experiment`, `realAi: not_called`, `context: copied_inputs`.

Replay command (`node dist/replayMain.js --run <run-dir> --policy-config <path>/policy-config.json --preparation-table <path>/preparation-table.json`): exactly these three options, each once; a path with a parent segment, `.incoming`, `evaluation` or `approvals`, or an input with another file name, is a usage error. One canonical JSON line (`tool` `replay-run`, `schemaVersion` 1, the fields of the result), no path, credential, request or response text or exception message.

| Result | Exit code | Line goes to |
|--------|-----------|--------------|
| `identical` | 0 | standard output |
| `different`, `diverged` | 1 | standard output |
| `incomplete` | 2 | standard output |
| `usage_error` | 2 | standard error |
| `error` (`internal_error`) | 2 | standard error |
### Independent_Evaluator (`evaluation/spec-restoration-evaluator/`, own `package.json`)

```ts
export interface EvaluatorConfig { maskToken: string; runDir: string; groundTruthPath: string;
  decisionsPath: string; baselinePath: string; approvalsPath: string /* read-only mount, verified first (R13.2, R13.13) */; outputDir: string }
export function evaluateRun(cfg: EvaluatorConfig): Promise<EvaluatorOutcome>;       // exit code 0 only when a report was written
export type EvaluatorOutcome =
  | { status: 'scored'; reportBytes: Uint8Array }
  | { status: 'refused'; errors: { artifact: string; kind: MismatchKind | 'no_manifest' | 'input_invalid' | 'approval_store_invalid' }[] };
// Pure scoring core (unit and property tested without I/O)
export function derivePrediction(claims: readonly FinalClaim[], unitInputs: Json): UnitPrediction;
export function scoreUnit(pred: UnitPrediction, refA: Reference | undefined, refB: Reference | undefined, mask: MaskConfig): UnitScore;
export type UncoveredReason = 'no_applying_claim' | 'fixture_not_reproducible' | 'unsupported_request_form';   // R14.6, R14.13, R14.14
export function classifyUncovered(unit: ScoringUnit, claimsApplying: number): UncoveredReason | undefined;     // pure, from unit metadata
```

### Audit_Config_Builder (`packages/ai-client/src/auditConfigBuilder.ts`, run in a container, `--network none`)

Reads the restricted evaluation files, the 7 allowlisted files and the instruction templates. Writes `discovery/config/audit-config.json`. In code (task 3.7) `buildAuditConfig` is a pure function of in-memory inputs and an injected random source for the decoys, and `runAuditConfigBuilder` does the reading and the writing through a `BuilderIo` port that the host run step supplies; the package itself has no file access. A JSON restricted file is fingerprinted by its decoded strings (keys and values joined by a newline, after the observed-response subtrees given as JSON pointers with `*` are removed), not by its raw text: the punctuation windows of raw JSON also occur in the envelope of every payload and would block clean payloads. A text file is fingerprinted by its text. The result is refused (nothing is written) when it would not pass the auditor: fewer than 4 files, an empty fingerprint set, n below 6, a canary or decoy shorter than 8 characters, no canary. The summary has identifiers, counts and the hash of the output only. The output path may not be in the evaluation directory or equal an input. Imports only the pure `tokenize` and `ngramHashes` functions from `packages/ai-client` so that the builder and the auditor cannot disagree on tokenization.

Location changed on 2026-11-14 (human decision): the builder is code in `packages/ai-client` (`src/auditConfigBuilder.ts`; renamed from `audit-config-builder.ts` on 2026-11-15 to follow the `camelCase.ts` rule of structure.md), outside `evaluation/`. It is not exported from the package entry `src/index.ts`, and no runtime module imports it (static check). It contains no path into `evaluation/`: the restricted files, the allowlisted source files, and the instruction templates are given to it as inputs by the host-side run step, which mounts them read-only. Its function is unchanged. Tests use synthetic fixtures only; running it against the real restricted files needs a separate human approval.

---

## Data Models

All schemas are JSON Schema draft 2020-12. They set `additionalProperties: false` wherever an object is closed (R4.3, R17.6). Identifiers are deterministic counters (R22.2).

### Common definitions

```json
{
  "$id": "common.schema.json",
  "$defs": {
    "Sha256": { "type": "string", "pattern": "^[0-9a-f]{64}$" },
    "Id": { "type": "string", "pattern": "^[a-z][a-z0-9-]{0,63}$" },
    "LocalKey": { "type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$" },
    "Scalar": { "oneOf": [
      { "type": "integer", "minimum": -9007199254740991, "maximum": 9007199254740991 },
      { "type": "string", "maxLength": 256 },
      { "type": "boolean" },
      { "type": "null" } ] },
    "Origin": { "enum": ["ai-inferred", "human-authored"] },
    "EvidenceKind": { "enum": ["source", "experiment"] },
    "EvidenceStatus": { "enum": ["absent", "supported", "contradicted", "mixed"] },
    "ApprovalStatus": { "enum": ["none", "approved", "rejected", "needs_changes"] },
    "ApprovalDecision": { "enum": ["approved", "rejected", "needs_changes"] },
    "Facts": {
      "description": "The four facts of one Claim revision. Four separate values, never merged (R6.10)",
      "type": "object", "additionalProperties": false,
      "required": ["claimRevisionId", "origin", "sourceEvidenceStatus", "experimentEvidenceStatus", "approvalStatus"],
      "properties": {
        "claimRevisionId": { "$ref": "#/$defs/Id" },
        "origin": { "$ref": "#/$defs/Origin" },
        "sourceEvidenceStatus": { "$ref": "#/$defs/EvidenceStatus" },
        "experimentEvidenceStatus": { "$ref": "#/$defs/EvidenceStatus" },
        "approvalStatus": { "$ref": "#/$defs/ApprovalStatus" } } }
  }
}
```

### Source_Bundle manifest (R1.6)

```json
{
  "$id": "source-bundle-manifest.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["schemaVersion", "hashRule", "files"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "hashRule": { "const": "sha256 over UTF-8 bytes after CRLF and lone CR are replaced by LF" },
    "files": { "type": "array", "minItems": 1, "items": {
      "type": "object", "additionalProperties": false, "required": ["path", "sha256Lf"],
      "properties": { "path": { "type": "string" }, "sha256Lf": { "$ref": "common.schema.json#/$defs/Sha256" } } } }
  }
}
```

The manifest holds no byte count, no timestamp and no host path, so identical inputs give identical bytes (R1.8). The bundle payload text format is the reference builder's `=== FILE: <path> ===` header followed by the LF-normalized text and one LF; it is a port of `tests/legacy-sample/lib/ai-input-builder.ps1`. The port tightens one rule: the reference checks that each entry matches `^legacy/(src/[^/]+\.php|sql/[^/]+\.sql)$`; the TypeScript port keeps that check as an **additional** shape check and also compares with the allowlist exactly as R1 requires.

#### Source_Bundler decisions (OD-7, C5-1 to C5-7)

These decisions complete R1 and note C5. They add no requirement and change no M1 schema.

1. **Allowlist JSON (C5-1).** The file is parsed strictly (valid JSON, no duplicate key). The accepted top-level keys are `schema_version`, `description`, `location_note`, and `files`; any other key is the error `allowlist_unknown_field`. `schema_version` must be the integer 1, otherwise `allowlist_unsupported_version`. `description` and `location_note` are ignored. The rest of R1.4 applies as written.
2. **Markdown table (C5-2).** The grammar is applied to the LF-normalized text of `docs/ai-input-allowlist.md`:
   1. Exactly one line starts with `### Allowed`. Zero or several is `allowlist_md_mismatch`.
   2. After that heading, blank lines are skipped. The next line is the header row `| File | Reason |` (cell text compared after trimming, case-sensitive).
   3. The next line is a separator row of two columns (cells made only of `-`, `:`, and spaces).
   4. The data rows are the following lines that start with `|`. The first line that does not start with `|`, a blank line included, ends the table. At least one data row is required.
   5. Each data row has exactly two cells. The first cell, trimmed, is one code span (a path between two backticks) with no other text. The second cell is not empty; its text is not used.
   6. The sequence of paths must equal `files` of the JSON in set and order (R1.5). The first difference is reported with its index and both values (or `missing`).
   7. Text outside that table, the "Not allowed" section included, is not read.

   Difference from the existing test GS29 of `tests/legacy-sample/test_ground_truth_schema.ps1`: GS29 collects every line of the document that matches a row pattern for a `legacy/...` path; this grammar reads only the first table under the heading and is stricter. On the current document both give the same list. If a matching row were added elsewhere in the document, GS29 would fail and the TypeScript reader would ignore it. This is intended and is documented here.
3. **Entry form, duplicates, shape (C5-3, C5-7).** Every entry must already be in normal form; the bundler normalizes nothing in an accepted entry. The reference builder's syntax rules are kept: no surrounding whitespace, not empty, no backslash, no wildcard character, not absolute, no drive letter, no `~`, no empty, `.`, or `..` segment. The shape check is `^legacy/(src/[A-Za-z0-9_]+\.php|sql/[A-Za-z0-9_]+\.sql)$`, the same as test GS30, which is the strictest of the three character sets in use and lies inside the M1 manifest pattern. Duplicates are detected case-insensitively (ASCII case folding): two entries that differ only in case are `entry_duplicate`.
4. **Link checks (C5-4).** The host-side check of the Launcher is the authority. Before the runtime starts, it checks for each allowlisted file, and for every directory on its path, that the item is not a reparse point (symbolic link or junction) and that the file has exactly one hard link. The runtime adds `lstat` (the kind must be `file`) and `nlink` (must be 1) as a supplementary check. `nlink` through Docker Desktop file mounts is **UNVERIFIED** (OD-3) and is not relied on until it is measured. Observed on the development host on 2026-11-12 (an observation, not a guarantee): the repository volume is NTFS; each of the seven files has one hard link; the files and their parent directories are not reparse points. A check that passed once does not protect against a later replacement. Replacement between the host check and the container start is **UNVERIFIED** and is a residual risk.
5. **Decoding (C5-5).** Each file is decoded as UTF-8 strictly (an invalid sequence is an error) and a leading byte-order mark is kept as the character U+FEFF. An invalid sequence is the error `entry_not_utf8`. The codes `allowlist_unknown_field`, `allowlist_unsupported_version`, and `entry_not_utf8` are added to `BundleErrorCode`. A fourth code, `entry_shape`, was found necessary during task 2.1: the entry-form rules of the reference builder (empty or space-padded entry, backslash, wildcard character) and the additional shape check had no error code in the design. `entry_absolute` and `entry_traversal` keep their meaning; `entry_shape` covers the rest. The addition was approved by the human on 2026-11-12; the responsibilities, the conditions, and the priority are in item 9.
6. **Differences between the reference builder and the specification (C5-6).** The specification (R1, R5.7) is authoritative. Where the reference builder differs, the TypeScript port follows the specification.

| # | Item | Reference builder | Specification | Effect on the seven current files |
|---|------|-------------------|---------------|------------------------------------|
| 1 | Lone CR | Only CRLF is normalized | R1.6: CRLF and lone CR | None (four files contain one CRLF pair each, no lone CR) |
| 2 | Byte-order mark | `ReadAllText` removes it | R5.7: kept | None (no file has one) |
| 3 | Invalid UTF-8 | Replaced silently | An error | None (all files are valid UTF-8) |
| 4 | Duplicates | Case-insensitive (default of `Sort-Object -Unique`) | R1.3 says "after path normalization"; case-insensitive folding chosen | None |
| 5 | Shape character set | `[^/]+` | M1 manifest `[A-Za-z0-9._-]+`; GS30 `[A-Za-z0-9_]+`; GS30 chosen | None |
| 6 | Hard links | Not checked | R1.3: rejected | Each file has one link |
| 7 | Manifest field names | `sha256_lf`, `chars` | `sha256Lf`, no `chars` | Format only |
| 8 | Path containment | Full-path prefix test, case-insensitive | The runtime holds no host path; the rules act on the entry string | None |
| 9 | Table reading | Every matching line of the document (GS29) | First table under `### Allowed` | Same list |

7. **Golden vectors (C5-6).** The reference builder's output is not taken as the correct answer. Three layers are used. (1) Metamorphic checks that need no expected hash: a CRLF form, a lone-CR form, and the LF form of the same text give the same hash; a text with a byte-order mark and the same text without it give different hashes; an invalid UTF-8 sequence fails; two entries that differ only in case are duplicates. (2) For the seven real files, an expected hash computed by a different tool chain (an LF-normalized copy made with a stream tool and hashed with `sha256sum`, both in the approved container with no network); it is compared three ways with the reference builder's output and the TypeScript output, and a disagreement is resolved against the text of R1.6, not against the reference builder. (3) Negative vectors written by hand from R1.3 to R1.5 and from the table above, each with the expected error code.
8. **Not adopted now.** The Launcher could compute an independent hash of the seven files before the start and pass it in the attestation so that the runtime compares it with its own manifest. That would detect a replacement between check and start. It is not part of this decision; it is reviewed with task 2.18.
9. **Entry error codes: responsibilities, conditions, and priority (C5-3, C5-7; `entry_shape` approved on 2026-11-12).** R1.3 names absolute, traversal, directory, link, duplicate, missing, and unreadable entries. `entry_shape` covers the entry-form defects that R1.3 does not name and the additional shape check; it never replaces a code that R1.3 names.

| Code | Stage | Condition |
|------|-------|-----------|
| `allowlist_entry_not_string` | document | an element of `files` is not a string |
| `entry_absolute` | entry form | the entry starts with `/` or `\`, with a drive letter and `:`, or with `~` |
| `entry_traversal` | entry form | a `..` segment when the entry is split at `/` or `\`; or an empty or `.` segment when it is split at `/` |
| `entry_shape` | entry form | the entry is empty or has leading or trailing whitespace; contains a backslash; contains one of `*`, `?`, `[`, `]`, `{`, `}`; or is longer than 256 characters or does not match the shape check of C5-7 |
| `entry_duplicate` | set | two entries are equal when ASCII letters are compared without case; the later entry is named |
| `entry_link`, `entry_directory`, `entry_missing`, `entry_unreadable`, `entry_not_utf8` | files | as described in items 4 and 5 |

Priority when an allowlist has more than one defect: the stages run in this order and the first defect found is the one reported.
   1. The JSON document: missing or unreadable (`allowlist_missing`); not valid JSON (`allowlist_invalid_json`); an unknown key; `schema_version`; `files` missing or empty; then the first element, in list order, that is not a string.
   2. The form of the entries, in list order: the first entry with any form defect gives the error. Within one entry the first of these applies: (1) empty or padded, `entry_shape`; (2) absolute, `entry_absolute`; (3) a `..` segment split at either separator, `entry_traversal`; (4) a backslash, `entry_shape`; (5) a wildcard character, `entry_shape`; (6) an empty or `.` segment, `entry_traversal`; (7) too long or not of the shape, `entry_shape`. Examples: ` /x` is `entry_shape` (the padding is found first); `/legacy/../x` is `entry_absolute`; `legacy\src\..\a.php` is `entry_traversal` (the `..` rule comes before the backslash rule); `legacy\src\a.php` is `entry_shape`.
   3. Duplicates.
   4. The Markdown document: missing or unreadable, invalid UTF-8, the grammar, then the first difference from the JSON.
   5. The files, in list order; for each entry the parent directories (outermost first), the entry's kind, the hard-link count, the read, and the UTF-8 check.

Consistency check made with this note (2026-11-12): the codes and their order match the tests of task 2.1 (the entry-form table in `bundler.test.ts` and the defect classes of the fail-closed property test), R1.3 to R1.5 name no other defect class, and no existing test or specification text expects `entry_shape` to mean anything else.

### Hypothesis, Claim, Citation

The AI-facing schema is `HypothesisProposal`. The stored form adds identifiers and the Origin (C1).

```json
{
  "$id": "hypothesis-proposal.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["claims"],
  "properties": {
    "derived": { "type": "array", "maxItems": 32, "items": { "$ref": "#/$defs/DerivedValue" } },
    "tables": { "type": "array", "maxItems": 16, "items": { "$ref": "#/$defs/LookupTable" } },
    "claims": { "type": "array", "minItems": 1, "maxItems": 50, "items": { "$ref": "#/$defs/Claim" } }
  },
  "$defs": {
    "DerivedValue": { "type": "object", "additionalProperties": false, "required": ["name", "expr"],
      "properties": { "name": { "$ref": "common.schema.json#/$defs/LocalKey" }, "expr": { "$ref": "rule-expression.schema.json#/$defs/Expr" } } },
    "LookupTable": { "type": "object", "additionalProperties": false, "required": ["name", "entries"],
      "properties": { "name": { "$ref": "common.schema.json#/$defs/LocalKey" },
        "entries": { "type": "array", "minItems": 1, "maxItems": 64, "items": {
          "type": "object", "additionalProperties": false, "required": ["key", "value"],
          "properties": { "key": { "oneOf": [ { "type": "integer" }, { "type": "string", "maxLength": 256 } ] },
                          "value": { "$ref": "common.schema.json#/$defs/Scalar" } } } } } },
    "Citation": { "type": "object", "additionalProperties": false,
      "required": ["file", "startLine", "endLine", "quote"],
      "properties": { "file": { "type": "string", "minLength": 1, "maxLength": 256 },
        "startLine": { "type": "integer", "minimum": 1 }, "endLine": { "type": "integer", "minimum": 1 },
        "quote": { "type": "string", "minLength": 1, "maxLength": 4000 } } },
    "ExpectedField": { "type": "object", "additionalProperties": false, "required": ["path", "value"],
      "properties": { "path": { "$ref": "#/$defs/ResponsePath" },
                      "value": { "$ref": "rule-expression.schema.json#/$defs/Expr" } } },
    "ResponsePath": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*|\\[[0-9]{1,4}\\])*$" },
    "Claim": { "type": "object", "additionalProperties": false,
      "required": ["localKey", "condition", "effect", "confidence", "openQuestions", "citations"],
      "properties": {
        "localKey": { "$ref": "common.schema.json#/$defs/LocalKey" },
        "revises": { "$ref": "common.schema.json#/$defs/Id" },
        "condition": { "type": "object", "additionalProperties": false, "required": ["description", "expression"],
          "properties": { "description": { "type": "string", "minLength": 1, "maxLength": 1000 },
                          "expression": { "$ref": "rule-expression.schema.json#/$defs/Expr" } } },
        "effect": { "type": "object", "additionalProperties": false, "required": ["description", "response"],
          "properties": { "description": { "type": "string", "minLength": 1, "maxLength": 1000 },
            "response": { "type": "object", "additionalProperties": false, "required": ["status", "fields"],
              "properties": {
                "step": { "oneOf": [ { "type": "integer", "minimum": 0, "maximum": 9 }, { "const": "last" } ], "default": "last" },
                "status": { "$ref": "rule-expression.schema.json#/$defs/Expr" },
                "fields": { "type": "array", "maxItems": 32, "items": { "$ref": "#/$defs/ExpectedField" } } } } } },
        "threshold": { "type": "string", "minLength": 1, "maxLength": 200 },
        "confidence": { "enum": ["low", "medium", "high"] },
        "openQuestions": { "type": "array", "maxItems": 20, "items": { "type": "string", "minLength": 1, "maxLength": 500 } },
        "citations": { "type": "array", "minItems": 1, "maxItems": 5, "items": { "$ref": "#/$defs/Citation" } }
      } }
  }
}
```

The schema defines **no** `origin`, `evidence`, `evidence_status` or `approval` field (R23.4). Reserved names at Claim level are handled before validation as described in C1: removed, recorded as `ai_content_discarded` (field name only, never the value), and never copied into any stored record. `threshold` is omitted, never `null` or empty (R4.5). The limits shown are defaults; configured limits (R17.2) are applied by the orchestrator before schema validation, so the schema file is generated from the effective limits at start.

Stored forms (written to the Evidence_Store, never sent by the AI). Origin is a field of the stored revision and is written once. Evidence and Approval are **not** fields of the Claim revision; they live in separate records:

```ts
interface StoredHypothesis { hypothesisId: string; revision: number; predecessor?: string;
  derived: DerivedValue[]; tables: LookupTable[]; claims: StoredClaimRevision[]; promptedByEvidence: string[] }
interface StoredClaimRevision { claimId: string;
  claimRevisionId: string;               // 'clm-<nnnn>-r<revision>' (for example 'clm-0001-r1'), matches the Id pattern, unique per Run; the key for every query
  revision: number; predecessorRevision?: number;
  semanticSha256: Sha256;                // hash of condition, effect, threshold, citations
  claim: Omit<Claim, 'localKey' | 'revises'>;
  aiStated: { confidence: 'low'|'medium'|'high'; openQuestions: string[] };   // R4.12: label only, never used for decisions
  origin: Origin }                       // 'ai-inferred' for every revision the loop creates; immutable (R6.1, R6.2)
```

A revised Claim keeps its `claimId` through `revises` (R4.10). **Every change creates a new Claim revision with a new `claimRevisionId`.** There is no carry-over rule: a Claim that the AI re-submits unchanged (same `semanticSha256`) is still stored as a new revision of the new Hypothesis revision, with Origin `ai-inferred`, both Evidence_Statuses `absent` and Approval status `none`, and none of the Evidence records or Approval_Records of the earlier revision are copied or re-linked to it (R6.14). The earlier revision keeps its records. This replaces the earlier "same hash keeps its statuses" rule, which R6.14 forbids. The new confidence and open questions are stored with the new revision, and the earlier values stay in the earlier record (R4.13).

### Rule_Expression_Language AST

Defined in full in the next major section; the schema is `rule-expression.schema.json`.

```json
{
  "$id": "rule-expression.schema.json",
  "$defs": {
    "InputPath": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*|\\[[0-9]{1,4}\\])*$", "maxLength": 128 },
    "ElemPath": { "type": "string", "pattern": "^$|^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*|\\[[0-9]{1,4}\\])*$", "maxLength": 128 },
    "Expr": { "oneOf": [
      { "$ref": "#/$defs/Lit" }, { "$ref": "#/$defs/Input" }, { "$ref": "#/$defs/Elem" }, { "$ref": "#/$defs/Derived" },
      { "$ref": "#/$defs/Lookup" }, { "$ref": "#/$defs/Nary" }, { "$ref": "#/$defs/Binary" }, { "$ref": "#/$defs/Idiv" },
      { "$ref": "#/$defs/Not" }, { "$ref": "#/$defs/If" }, { "$ref": "#/$defs/IsType" },
      { "$ref": "#/$defs/Sum" }, { "$ref": "#/$defs/Count" } ] },
    "Lit": { "type": "object", "additionalProperties": false, "required": ["op", "value"],
      "properties": { "op": { "const": "lit" }, "value": { "$ref": "common.schema.json#/$defs/Scalar" } } },
    "Input": { "type": "object", "additionalProperties": false, "required": ["op", "path"],
      "properties": { "op": { "const": "input" }, "path": { "$ref": "#/$defs/InputPath" } } },
    "Elem": { "type": "object", "additionalProperties": false, "required": ["op", "path"],
      "properties": { "op": { "const": "elem" }, "path": { "$ref": "#/$defs/ElemPath" } } },
    "Derived": { "type": "object", "additionalProperties": false, "required": ["op", "name"],
      "properties": { "op": { "const": "derived" }, "name": { "$ref": "common.schema.json#/$defs/LocalKey" } } },
    "Lookup": { "type": "object", "additionalProperties": false, "required": ["op", "table", "key"],
      "properties": { "op": { "const": "lookup" }, "table": { "$ref": "common.schema.json#/$defs/LocalKey" }, "key": { "$ref": "#/$defs/Expr" } } },
    "Nary": { "type": "object", "additionalProperties": false, "required": ["op", "args"],
      "properties": { "op": { "enum": ["add", "mul", "and", "or"] },
                      "args": { "type": "array", "minItems": 2, "maxItems": 16, "items": { "$ref": "#/$defs/Expr" } } } },
    "Binary": { "type": "object", "additionalProperties": false, "required": ["op", "left", "right"],
      "properties": { "op": { "enum": ["sub", "eq", "ne", "lt", "le", "gt", "ge"] },
                      "left": { "$ref": "#/$defs/Expr" }, "right": { "$ref": "#/$defs/Expr" } } },
    "Idiv": { "type": "object", "additionalProperties": false, "required": ["op", "left", "right", "round"],
      "properties": { "op": { "const": "idiv" }, "left": { "$ref": "#/$defs/Expr" }, "right": { "$ref": "#/$defs/Expr" },
                      "round": { "enum": ["floor", "trunc", "ceil"] } } },
    "Not": { "type": "object", "additionalProperties": false, "required": ["op", "arg"],
      "properties": { "op": { "const": "not" }, "arg": { "$ref": "#/$defs/Expr" } } },
    "If": { "type": "object", "additionalProperties": false, "required": ["op", "cond", "then", "else"],
      "properties": { "op": { "const": "if" }, "cond": { "$ref": "#/$defs/Expr" },
                      "then": { "$ref": "#/$defs/Expr" }, "else": { "$ref": "#/$defs/Expr" } } },
    "IsType": { "type": "object", "additionalProperties": false, "required": ["op", "ref", "type"],
      "properties": { "op": { "const": "is_type" }, "ref": { "oneOf": [ { "$ref": "#/$defs/Input" }, { "$ref": "#/$defs/Elem" } ] },
                      "type": { "enum": ["int", "real", "string", "bool", "null", "array", "object", "missing"] } } },
    "Sum": { "type": "object", "additionalProperties": false, "required": ["op", "over", "each"],
      "properties": { "op": { "const": "sum" }, "over": { "$ref": "#/$defs/InputPath" }, "each": { "$ref": "#/$defs/Expr" } } },
    "Count": { "type": "object", "additionalProperties": false, "required": ["op", "over"],
      "properties": { "op": { "const": "count" }, "over": { "$ref": "#/$defs/InputPath" }, "where": { "$ref": "#/$defs/Expr" } } }
  }
}
```

The schema checks shape only. Depth, node count, `elem` placement, derived-value order and nesting of aggregates are checked by `validateExpr`, because JSON Schema cannot express them.

### Experiment, Prediction, preparation steps

```json
{
  "$id": "experiment.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["localKey", "target", "requests", "prediction"],
  "properties": {
    "localKey": { "$ref": "common.schema.json#/$defs/LocalKey" },
    "target": { "oneOf": [
      { "type": "object", "additionalProperties": false, "required": ["kind", "id"],
        "properties": { "kind": { "const": "claim" }, "id": { "$ref": "common.schema.json#/$defs/Id" } } },
      { "type": "object", "additionalProperties": false, "required": ["kind", "id"],
        "properties": { "kind": { "const": "hypothesis" }, "id": { "$ref": "common.schema.json#/$defs/Id" } } } ] },
    "preparation": { "type": "array", "maxItems": 10, "items": { "$ref": "#/$defs/PrepStep" } },
    "requests": { "type": "array", "minItems": 1, "maxItems": 10, "items": { "$ref": "#/$defs/RequestSpec" } },
    "stateChecks": { "type": "array", "maxItems": 5, "items": { "$ref": "#/$defs/RequestSpec" } },
    "prediction": { "$ref": "#/$defs/Prediction" }
  },
  "$defs": {
    "RequestSpec": { "type": "object", "additionalProperties": false, "required": ["method", "path"],
      "properties": {
        "method": { "enum": ["GET", "POST"] },
        "path": { "type": "string", "maxLength": 128 },
        "pathParams": { "type": "object", "maxProperties": 4, "additionalProperties": { "$ref": "#/$defs/ParamValue" } },
        "headers": { "type": "object", "maxProperties": 4, "additionalProperties": { "type": "string", "maxLength": 128 } },
        "body": { "description": "any JSON value; serialized canonically by the runner" } } },
    "ParamValue": { "oneOf": [
      { "type": "integer", "minimum": 1, "maximum": 2147483647 },
      { "type": "object", "additionalProperties": false, "required": ["$bind"],
        "properties": { "$bind": { "$ref": "common.schema.json#/$defs/LocalKey" } } } ] },
    "PrepStep": { "type": "object", "additionalProperties": false, "required": ["kind", "params"],
      "properties": { "kind": { "$ref": "common.schema.json#/$defs/LocalKey" },
                      "bind": { "$ref": "common.schema.json#/$defs/LocalKey" },
                      "params": { "type": "object" } },
      "description": "No method, path, URL or header field exists here (R7.3). The kind is resolved by the runner-owned table" },
    "Prediction": { "type": "object", "additionalProperties": false, "required": ["target", "status", "fields"],
      "properties": {
        "target": { "type": "object", "additionalProperties": false, "required": ["list", "index"],
          "properties": { "list": { "enum": ["requests", "stateChecks"] }, "index": { "type": "integer", "minimum": 0, "maximum": 9 } } },
        "status": { "type": "integer", "minimum": 100, "maximum": 599 },
        "fields": { "type": "array", "minItems": 1, "maxItems": 32, "items": {
          "type": "object", "additionalProperties": false, "required": ["path", "value"],
          "properties": { "path": { "type": "string", "maxLength": 128 }, "value": {} } } } } }
  }
}
```

Illustrative Experiment, in the fictitious widget API (not the legacy API):

```json
{
  "localKey": "try_small_batch",
  "target": { "kind": "claim", "id": "clm-0001" },
  "preparation": [ { "kind": "widget_exists", "bind": "w1", "params": { "label": "x", "count": 1 } } ],
  "requests": [ { "method": "POST", "path": "/widgets/{id}/archive", "pathParams": { "id": { "$bind": "w1" } } } ],
  "prediction": { "target": { "list": "requests", "index": 0 }, "status": 200, "fields": [ { "path": "data.state", "value": "archived" } ] }
}
```

The AI cannot name `POST /reset`, any `/test/...` path, an absolute URL, or a host: the schema has no such field, and the policy rejects them again by rule (R7.5, R8). A request body is always a JSON value. The MVP therefore supports neither non-JSON request bodies nor control of the lexical form of a number (for example `5.0`, a leading sign or an exponent form; canonical JSON writes `5`). This is approved decision A7 and becomes the evaluator reason code `unsupported_request_form` (see Independent_Evaluator).

The AI names a `claimId` in `target`. The orchestrator resolves it to the Claim revision that is current in the accepted Hypothesis revision and stores that `claimRevisionId` in the `experiment` record as `testedClaimRevisionId`. Evidence records link to the revision, never to the bare `claimId` (R6.3).

### Observation and ComparisonResult

```json
{
  "$id": "observation.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["experimentId", "outcome", "preparation", "responses", "stateChecks", "maskSha256"],
  "properties": {
    "experimentId": { "$ref": "common.schema.json#/$defs/Id" },
    "outcome": { "enum": ["executed", "timed_out", "aborted", "not_executed"] },
    "abortReason": { "enum": ["lease_unavailable", "address_not_allowed"] },
    "notExecuted": { "type": "object", "additionalProperties": false, "required": ["reason"],
      "properties": { "reason": { "type": "string" }, "step": { "type": "integer" }, "detail": { "type": "string", "maxLength": 500 } } },
    "preparation": { "type": "array", "items": { "type": "object", "additionalProperties": false,
      "required": ["stepIndex", "operation", "status"],
      "properties": { "stepIndex": { "type": "integer" }, "operation": { "type": "string" }, "status": { "type": "integer" } } } },
    "responses": { "type": "array", "items": { "$ref": "#/$defs/Resp" } },
    "stateChecks": { "type": "array", "items": { "$ref": "#/$defs/Resp" } },
    "maskSha256": { "$ref": "common.schema.json#/$defs/Sha256" }
  },
  "$defs": { "Resp": { "type": "object", "additionalProperties": false, "required": ["status", "bodyKind"],
    "properties": { "status": { "type": "integer" }, "bodyKind": { "enum": ["json", "text", "empty"] },
                    "body": { "description": "masked parsed JSON when bodyKind is json; masked text otherwise" } } } }
}
```

```json
{
  "$id": "comparison-result.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["experimentId", "result", "differences", "maskSha256"],
  "properties": {
    "experimentId": { "$ref": "common.schema.json#/$defs/Id" },
    "result": { "enum": ["match", "mismatch", "not_comparable"] },
    "reason": { "enum": ["not_executed", "timed_out", "aborted", "prediction_missing", "observation_unparseable", "mask_config_invalid"] },
    "differences": { "type": "array", "items": { "type": "object", "additionalProperties": false,
      "required": ["path", "predicted", "observed"],
      "properties": { "path": { "type": "string" }, "predicted": {}, "observed": {} } } },
    "maskSha256": { "$ref": "common.schema.json#/$defs/Sha256" }
  }
}
```

A missing observed value is encoded as `{"$absent": true}`. The first difference, when present, is the status difference with path `$status`. The rest are ordered by path in ascending code-point order (R10.7).

### Origin, Evidence and Approval: three concepts, four facts (R6)

| Concept | Question it answers | Where stored | Written by | Values |
|---------|--------------------|--------------|-----------|--------|
| Origin | Who produced the content of this Claim revision? | Field `origin` of the stored Claim revision, in the Run's Evidence_Store | Orchestrator at creation, once. Immutable | `ai-inferred` \| `human-authored` (the loop only writes `ai-inferred`) |
| Evidence | What was checked, and how did it turn out? | Append-only `evidence` records in the Run's Evidence_Store, one Evidence_Kind per record | `source`: Citation_Verifier only. `experiment`: the rules of R6.6 and R6.7 only | Per kind, derived status `absent` \| `supported` \| `contradicted` \| `mixed` |
| Approval | What did a human decide? | Approval_Records in the Approval_Store, **outside** every Run directory | Host-side human command only (R23) | Derived status `none` \| `approved` \| `rejected` \| `needs_changes` |

The facts are queried per `claimRevisionId` (R6.10). Origin and both Evidence_Statuses are never stored as a status field: they are **derived** from the records by pure functions (a stored status could drift from the records, and nothing in R6 needs one). `Origin` is read from the revision, the Evidence_Statuses from the `evidence` records of the revision, and the Approval status from the Approval_Store.

#### Evidence record

```json
{
  "$id": "evidence.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["evidenceId", "kind", "claimRevisionId"],
  "properties": {
    "evidenceId": { "$ref": "common.schema.json#/$defs/Id" },
    "kind": { "$ref": "common.schema.json#/$defs/EvidenceKind" },
    "claimRevisionId": { "$ref": "common.schema.json#/$defs/Id" },
    "outcome": { "enum": ["supports", "contradicts", "inconclusive"] },
    "citationRecordId": { "type": "string" },
    "citations": { "type": "array", "minItems": 1, "maxItems": 5, "items": { "type": "object", "additionalProperties": false,
      "required": ["index", "result"],
      "properties": { "index": { "type": "integer", "minimum": 0 }, "result": { "enum": ["verified", "failed"] },
                      "reason": { "enum": ["malformed_citation", "file_not_in_bundle", "range_out_of_bounds", "quote_not_found", "source_unavailable"] } } } },
    "experimentId": { "$ref": "common.schema.json#/$defs/Id" },
    "comparisonRecordId": { "type": "string" }, "observationRecordId": { "type": "string" }, "predictionRecordId": { "type": "string" }
  },
  "allOf": [
    { "if": { "properties": { "kind": { "const": "source" } } },
      "then": { "required": ["citationRecordId", "citations"], "not": { "anyOf": [ { "required": ["experimentId"] }, { "required": ["comparisonRecordId"] } ] } } },
    { "if": { "properties": { "kind": { "const": "experiment" } } },
      "then": { "required": ["outcome", "experimentId", "comparisonRecordId", "observationRecordId", "predictionRecordId"], "not": { "required": ["citations"] } } }
  ]
}
```

A `source` record carries the per-Citation results of one verification of one Claim revision and has no `outcome` (the mixed case is expressed by the per-Citation list, so no extra outcome value is needed). An `experiment` record carries the outcome and the Experiment, Comparison, Observation and Prediction ids. An Evidence record of any other `kind` is rejected by the store and the rejection is recorded (R6.3).

#### Status derivation (pure; R6.4 to R6.7, R6.18)

Both functions take only the records of one kind linked to one Claim revision. They use no clock, no other kind, and no record order.

| Evidence_Kind | Input | Rule |
|---------------|-------|------|
| `source` | The per-Citation results of **all** `source` records of the revision, pooled (a `verified` result counts as `supports`, a `failed` result as `contradicts`; see M1 review resolution 6) | Count `supports` = s, `contradicts` = c. s = 0 and c = 0 (including no `source` record): `absent`. s > 0 and c = 0: `supported`. s = 0 and c > 0: `contradicted`. s > 0 and c > 0: `mixed` |
| `experiment` | The multiset of `outcome` values of the revision's `experiment` records | Count `supports` = s, `contradicts` = c; `inconclusive` counts as neither. s = 0 and c = 0: `absent`. s > 0 and c = 0: `supported`. s = 0 and c > 0: `contradicted`. s > 0 and c > 0: `mixed` |

`inconclusive` is a legal `outcome` only for `experiment` records, and is written for each tested Claim revision when the Comparator returns `not_comparable` (R6.7). Because the `experiment` rule uses only counts, the result is independent of the order of appending (R6.18). Approval status is derived from the Approval_Store, not from this module (see Approval_Store).

```ts
export function deriveExperimentStatus(outcomes: readonly ('supports'|'contradicts'|'inconclusive')[]): EvidenceStatus {
  const s = outcomes.filter(o => o === 'supports').length;
  const c = outcomes.filter(o => o === 'contradicts').length;
  return s === 0 && c === 0 ? 'absent' : c === 0 ? 'supported' : s === 0 ? 'contradicted' : 'mixed';
}
```

The loop that appends Evidence is:

| Event | Records appended | Facts that change |
|-------|------------------|-------------------|
| Claim revision created | `hypothesis_revision` (holds the revision with `origin`) | none; both Evidence_Statuses start `absent`, Approval `none` (R6.4, R6.14) |
| Citation_Verifier result | one `citation_verification` and one `evidence` (kind `source`) | `sourceEvidenceStatus` only (R6.5) |
| Comparator `match` / `mismatch` | one `evidence` (kind `experiment`, `supports` / `contradicts`) per tested Claim revision | `experimentEvidenceStatus` only (R6.6) |
| Comparator `not_comparable` | one `evidence` (kind `experiment`, `inconclusive`) per tested Claim revision | none (R6.7) |
| Approval_Record appended by a human | one line in the Approval_Store; nothing in any Run directory | `approvalStatus` only (R6.9, R6.17) |

A requested change of an existing Origin is rejected and recorded with the component identity (`store_rejection`, R6.2). An `evidence` append by a component that is not allowed for that kind is rejected and recorded (R6.15). A query for a `claimRevisionId` that does not exist returns `UnknownIdError` and never `absent` or `none` (R6.19).

### Evidence_Store record envelope

```json
{
  "$id": "record-envelope.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["schemaVersion", "seq", "id", "kind", "prevHash", "payload", "hash"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "seq": { "type": "integer", "minimum": 1 },
    "id": { "type": "string", "pattern": "^rec-[0-9]{6,}$" },
    "kind": { "enum": [
      "run_started", "isolation_checks", "source_bundle_manifest", "payload_audit", "ai_call", "ai_output", "ai_rejected",
      "ai_content_discarded", "hypothesis_revision", "citation_verification", "experiment", "experiment_invalid",
      "policy_decision", "experiment_dropped", "observation", "comparison", "evidence", "store_rejection", "lease_event", "termination", "error" ] },
    "prevHash": { "$ref": "common.schema.json#/$defs/Sha256" },
    "payload": { "type": "object" },
    "hash": { "$ref": "common.schema.json#/$defs/Sha256" }
  }
}
```

`id` is `rec-` plus the zero-padded `seq` (deterministic, unique). `hash = SHA-256(canonicalJson(envelope without "hash"))`. The first record has `prevHash` of 64 zero characters (R12.6). Blob references inside a payload are `{ "blob": "<sha256>", "bytes": <n> }`; the blob lives at `blobs/<sha256>`.

### Run configuration (summary)

```json
{
  "$id": "run-config.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["schemaVersion", "provider", "limits", "testApi", "mask", "envNames"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "provider": { "enum": ["mock", "kiro-cli"] },
    "mockFixtureSet": { "type": "string" },
    "limits": { "type": "object", "additionalProperties": false,
      "properties": {
        "iterations": { "type": "integer", "minimum": 1, "maximum": 10, "default": 3 },
        "experiments": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 },
        "rejectedExperiments": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 },
        "runSeconds": { "type": "integer", "minimum": 1, "maximum": 3600, "default": 1800 },
        "providerCallSeconds": { "type": "integer", "minimum": 1, "maximum": 600, "default": 120 },
        "providerRetries": { "type": "integer", "minimum": 0, "maximum": 10, "default": 2 },
        "responseBytes": { "type": "integer", "minimum": 1, "maximum": 1048576, "default": 262144 },
        "claimsPerHypothesis": { "type": "integer", "minimum": 1, "maximum": 50, "default": 50 },
        "citationsPerClaim": { "type": "integer", "minimum": 1, "maximum": 5, "default": 5 },
        "experimentsPerResponse": { "type": "integer", "minimum": 1, "maximum": 100, "default": 10 },
        "requestsPerExperiment": { "type": "integer", "minimum": 1, "maximum": 10, "default": 10 },
        "requestBodyBytes": { "type": "integer", "minimum": 1, "maximum": 8192, "default": 8192 },
        "perRequestSeconds": { "type": "integer", "minimum": 1, "maximum": 60, "default": 10 },
        "perExperimentSeconds": { "type": "integer", "minimum": 1, "maximum": 600, "default": 60 } } },
    "testApi": { "type": "object", "additionalProperties": false, "required": ["baseAddress"],
      "properties": { "baseAddress": { "enum": ["http://127.0.0.1:8056", "http://reverse-proxy:8080"] } } },
    "mask": { "type": "object", "additionalProperties": false, "required": ["paths"],
      "properties": { "paths": { "type": "array", "maxItems": 64, "items": { "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^(?:[A-Za-z_][A-Za-z0-9_]*|\\[(?:0|[1-9][0-9]{0,3}|\\*)\\])(?:\\.[A-Za-z_][A-Za-z0-9_]*|\\[(?:0|[1-9][0-9]{0,3}|\\*)\\])*$" } } } },
    "envNames": { "type": "array", "items": { "type": "string", "pattern": "^[A-Za-z_][A-Za-z0-9_]{0,127}$" } }
  }
}
```

The run configuration holds no lock setting and no attestation: locking belongs to the Launcher (Mutual Exclusion). The interim attestation of R24.2 is recorded by the Launcher, not taken from the run configuration.

Cross-field rule of R9.14: `perExperimentSeconds` is not smaller than `perRequestSeconds`. The maxima 60 and 600 are the existing range of R9.14 and are already enforced by `validateRunnerLimits` in `packages/verifier`. The ranges of the other limits are listed in the table "Limits of the run configuration" below, which separates existing ranges from new decisions.

Defaults are applied by explicit code of `validateRunConfig` only when a key is **absent**. The `default` entries of the schema are documentation. The Ajv option `useDefaults` is not used, so that an absent key and a `null` value stay distinguishable. `null` is invalid for every key and is never read as absent. A present value that is invalid (wrong type, non-integer, out of range) refuses the Run and is never replaced by a default (R11.8). The required keys without defaults are `schemaVersion`, `provider`, `limits`, `testApi`, `mask`, `envNames`, and inside them `testApi.baseAddress`, `mask.paths`; an absent required key refuses the Run. Unknown keys are refused at every level (`additionalProperties: false` at every object, checked before defaults are applied). A refusal reports the setting by name (JSON pointer; an unknown key is reported by the placeholder `<unknown>`, never by its own name) and never by its value, and creates no Run content (R11.8, R15.11). The `baseAddress` enumeration is the closed set of R18.2/R18.3. The `mask.paths` values are chosen by a human from the public Test API design, not read from evaluation files at run time.

**Mask and environment names (DECIDED, design decision of 2026-11-16, second batch).** `mask.token` is not a run configuration setting (C2-1): the mask token is the constant `MASK_TOKEN`. A `token` key is an unknown key and is refused, which agrees with `validateMaskConfig` of `packages/verifier`; the existing masking code is not changed. The `mask.paths` keep their meaning (JSON paths into Test API response bodies, authored by a human, C2-2) and are limited only by the existing grammar of `parseMaskPattern` and `validateMaskConfig` in `packages/verifier`: at most 64 entries, each entry valid for `parseMaskPattern` (at most 128 characters; a name segment, an index `[n]`, or `[*]`). Duplicates stay allowed (the hash removes them). Stage A keeps a local copy of that grammar, because `packages/discovery-loop` has no runtime dependency on `packages/verifier`, and a parity test that imports the verifier source keeps the two equal, as `aiClientJsonParity.test.ts` does for `packages/ai-client`. The JSON schema above states only the bounds 64 and 128; the full grammar is checked by that stage A copy. The `envNames` keep their meaning (names of environment variables the runtime reads; the Run_Manifest records only the name and the set or unset flag) and are limited only to the character class and length `^[A-Za-z_][A-Za-z0-9_]{0,127}$`. No limit on the number of names is added. The `pattern` of `mask.paths.items` is the grammar of `parseMaskPattern` of `packages/verifier` written as one regular expression: the first segment is a name or an index `[n]` / `[*]`, with n being 0 or a number of 1 to 4 digits without a leading zero; each later segment is `.name` or an index; at most 128 characters. A parity test proves that the regular expression, the whole of stage A, `parseMaskPattern` and `validateMaskConfig` accept the same strings (an exhaustive enumeration of all strings of up to 5 characters over a 9-character alphabet and of up to 6 characters over a 7-character alphabet, generated strings, and the boundaries of 128 characters and of the index digits). If the two ever differ, C2-1 and the existing masking code are authoritative and the expression is corrected.

The names `limits.responseBytes`, `claimsPerHypothesis`, `citationsPerClaim`, `experimentsPerResponse`, `requestsPerExperiment` and `requestBodyBytes` map to `maxResponseBytes`, `maxClaims`, `maxCitationsPerClaim`, `maxExperiments`, `maxRequestsPerExperiment` and `maxRequestBodyBytes` of `resolveResponseLimits` (`packages/ai-client`). `perRequestSeconds` and `perExperimentSeconds` map to `requestTimeoutMs` and `experimentTimeoutMs` of `RunnerLimits` (seconds times 1000).

**Limits of the run configuration.** "Existing" means a range already defined by the spec or the code before 2026-11-16. "New decision" means a range decided by the human on 2026-11-16 (R8.11, R11.10, R17.2 of requirements.md).

| Key | Range | Default | Origin |
|-----|-------|---------|--------|
| `iterations` | 1 to 10 | 3 | Existing (R11.7) |
| `experiments` | 1 to 100 | 20 | Existing (R11.7) |
| `rejectedExperiments` | 1 to 100 | 20 | New decision |
| `runSeconds` | 1 to 3600 | 1800 | New decision |
| `providerCallSeconds` | 1 to 600, and not above the effective `runSeconds` | 120 | New decision |
| `providerRetries` | 0 to 10 | 2 | New decision |
| `responseBytes` | 1 to 1048576 | 262144 | New decision |
| `claimsPerHypothesis` | 1 to 50 | 50 | Existing: fixed schema bound (Hypothesis schema `claims` `maxItems`) |
| `citationsPerClaim` | 1 to 5 | 5 | Existing: fixed schema bound |
| `requestsPerExperiment` | 1 to 10, and not above the loaded policy `limits.requests` (dynamic) | 10 | Existing: fixed schema bound (Experiment schema `requests` `maxItems`) |
| `requestBodyBytes` | 1 to 8192, and not above the loaded policy `limits.bodyBytes` (dynamic) | 8192 | Existing: 8192 is the maximum that the policy loader accepts (`LIMIT_MAXIMA.bodyBytes`) |
| `experimentsPerResponse` | 1 to 100 | 10 | New decision (second batch of 2026-11-16). A Run can consume at most 100 Experiments (R11.7); the gate checks the count before any per-Experiment validation; no cross-check against `experiments`, because R11.9 defines the behavior when a response supplies more Experiments than the Run can accept |
| `perRequestSeconds` | 1 to 60 | 10 | Existing (R9.14) |
| `perExperimentSeconds` | 1 to 600, and not below `perRequestSeconds` | 60 | Existing (R9.14) |

A fixed schema bound is a static value, checked in stage A. A policy limit is a dynamic value baked into the image and checked in stage B against the loaded policy. A configured value above either one is refused. Nothing is truncated, ignored or relaxed, and the policy is never widened (R17.2, R8.6, R11.8).

The cross-field rules `providerCallSeconds` <= `runSeconds` and `perExperimentSeconds` >= `perRequestSeconds` are evaluated on the effective values after the defaults are applied. A configuration that sets only `runSeconds` below 120 (the default per-call limit) is therefore refused.

The `stateChecks` and `preparationSteps` of the Experiment_Policy are not run configuration keys.

`mockFixtureSet`: when the key is absent and `provider` is `mock`, the effective value is `DEFAULT_MOCK_FIXTURE_SET_NAME` (`default-widget-v1`), which is the behavior of `createProvider` in `packages/ai-client` today. `null` is invalid (as in `createProvider`). An unknown name is refused: `MOCK_FIXTURE_SETS` is a closed set with no fallback. The effective name is recorded in the Run_Manifest `config`. The key is refused when `provider` is not `mock`.

### Run configuration validation: stage A, stage B, and who checks what (2026-11-16)

**Stage A.** `validateRunConfig(raw: unknown): Result<RunConfig, ConfigIssue[]>` in `packages/discovery-loop` is pure: no I/O and no clock. The order is:

1. Plain object check.
2. Schema validation by `createSchemaValidator()` with a schema `run-config` registered in `SCHEMAS` (unknown keys at every level, `null`, type, integer, range, enum, required).
3. Cross-field rules.
4. Explicit defaults for absent optional keys.
5. The static fixed-bound checks (the maxima of the table above).

`ConfigIssue = { code, path }`, where `path` is a JSON Pointer and never a value. The codes are `required_missing`, `unknown_key`, `null_value`, `wrong_type`, `not_integer`, `out_of_range`, `enum_mismatch`, `pattern_mismatch`, `cross_field` and `above_fixed_bound`. Issues are sorted by path, then by code. A key name of the input is NEVER echoed, because a key name is free text and can be a secret: a key that the schema does not define is written in the pointer as the fixed placeholder `<unknown>` (a valid JSON Pointer token). Only the names that the schema defines (the property names of the schema, and `token`, the removed `mask.token`) are written as they are, for example `/mask/token` or `/limits/paths` for a key at the wrong level; these names are constants of the package, not text of the input. Several unknown keys under one parent give ONE issue (`/<unknown>`, `/limits/<unknown>`, `/mask/<unknown>`), so the number of unknown keys is not reported, and the issue list does not depend on the key order of the input; the order of the issues is by pointer (code point order) and then by code.

**Stage B.** `checkStartupRefusals(cfg: RunConfig, ports: StartupPorts): Promise<Result<StartupApproval, StartupRefusal[]>>`. All I/O goes through injected ports, so the stage is testable offline:

| Port | Content and check |
|------|-------------------|
| `policy` | The baked policy data and preparation table, validated with `loadPolicyConfig`; then `requestsPerExperiment` and `requestBodyBytes` against its limits (code `above_policy_limit`) |
| `auditConfig` | The bytes of `/run/config/audit-config.json`, validated with `parseAuditConfig` |
| `env` | Credential names and set flags only, `checkProviderCredentials(provider, env)`. The message names the variable, never its value |
| `sandbox` | The permitted AI_Sandbox destinations, only for provider `kiro-cli`. In M4 `kiro-cli` has no registered provider and `createProvider` already refuses it |
| `lease` | The start-up proof of the existing RunLease (`createLeasePort`); see "Stage B contract" |
| `io` | The fixed locations: `/run/out` exists, is writable and is EMPTY, and only the two config files exist under `/run/config`. No configured location is read |

`StartupApproval` is a branded value that `LoopOrchestrator.run` requires, so no Run starts without it. `mayStartRun(payloadAuditConfig, accessDenial)` (task 4.3) stays separate: stage B calls the audit-configuration check of `ai-client` and passes its result to `mayStartRun`. Stage B never evaluates access denial, and the two modules do not import each other. Refusals of stage B carry `{ code, check, name? }`; a name is a setting or variable name, never a value. The contract of stage B (ports, signatures, codes, order and fail-closed rules) is now specified in the subsection "Stage B contract" below.

**Who checks what.** (amended 2026-11-25, R15.11) The left column (Launcher, before the Run_Volume is created) holds pre-volume checks: a failure creates no Run_Volume, no Run directory, no lease directory and no runtime container. The right column (runtime, and the Launcher steps that need the volume or the created container) holds in-Run checks: a failure starts no Discovery Loop and no Legacy_App access and is handled by the failure handling of Requirements 12 and 24.

| Launcher (host, PowerShell 7, before the Run_Volume is created) | Runtime (container, before the first record) |
|------|------|
| The gates of `Test-LaunchGate` (override-apply approval, a valid lease-timing record whose settings hash equals the current settings, the image exists); the locks; the lease-timing rules; the collision check | Stage A, then stage B, then `mayStartRun` |
| Proposed (task 4.9; TO VERIFY at task 4.9, not decided): pre-start checks of the two mounted config files `discovery/config/run-config.json` and `discovery/config/audit-config.json`. Each file is a regular file, is not a reparse point (symbolic link or junction), has a link count of 1, has a resolved full path equal to the expected path of the mount table (an equality test against the closed table, not a prefix or name blacklist), and has a size within a fixed bound. `run-config.json` is a JSON object whose `limits.runSeconds` (the only value the Launcher consumes) is absent or an integer of 1 to 3600. The hashes of both files go into the Launcher record | |

Items the Launcher does not verify, with the reason and the alternative control (the division of work between the Launcher and the runtime is TO VERIFY at task 4.9 together with the Launcher pre-start checks above):

| Item | Reason | Alternative control |
|------|--------|---------------------|
| Semantic checks of stage A | They would need a second implementation in PowerShell (drift risk) | The runtime runs them; an invalid configuration leaves the Run_Volume empty |
| Baked Experiment_Policy and preparation table | They are inside the image, so only the runtime can load them | Validated at build and by stage B |
| Run_Lease start-up proof | It needs the runtime's own monotonic clock | The Launcher's heartbeat and revocation |
| Ground_Truth access-denial result | It can only be measured inside the runtime | The Launcher's `mount_inspection` attestation and task 4.2 |
| Credentials | The Mock_Provider needs none; the credential of a real provider is outside the runtime (R19.6, C7) | Stage B `env` port for the names and set flags |

**Run_Volume rule.** The Run_Volume is NOT created when a gate, a lock, the lease-timing rules, a collision, the image check or a Launcher pre-start check fails. When only the runtime refuses (stage A or stage B), the volume exists but stays empty (C3: the Evidence_Store refuses to start unless the mounted volume is empty). The runtime exits non-zero with no record. DECIDED (human decision of 2026-11-25, amendment of R15.11): the access-rights verification has two classes. Pre-volume checks (the gates of `Test-LaunchGate`, the locks, the lease-timing rules, the collision check, the image check, and the Launcher pre-start checks of the mounted files) refuse the start before any Run_Volume, Run directory, lease directory or runtime container exists. In-Run checks (the Run_Volume checks, the Run_Lease proof, the `mount_inspection` of the created container, and the runtime-side stage A, stage B and Ground_Truth access-denial verification) need the Run_Volume or the container. When one of them fails or cannot be completed, the Discovery Loop is not started, the Legacy_App is not accessed (no health check, no Start-State measurement, no Experiment), no AI_Provider is called, the failed check is reported, the Run is not a normal Run, and the Run_Volume, the container and the lease are handled by the existing failure handling of Requirements 12 and 24 (for example the volume kept for diagnosis, as in `volume_owner_failed`). The removal of an empty never-written Run_Volume as a remedy stays NOT adopted, and no such removal is added. A dedicated pre-validation or preflight container is NOT adopted: checks that can run only in a container run in the container of the Run, and no preflight entry point, no additional container and no additional role label is implemented. Still TO VERIFY at task 4.9 (not decided by this amendment): the Launcher pre-start file checks, the check of the Launcher cap against the lease and stop conditions, and the concrete Launcher behavior and its tests.

**Evaluation data isolation.** The run configuration has NO key that takes a file-system location: the output location is the fixed mount `/run/out`, and the inputs are the fixed mount table. A configuration that names an evaluation output location is therefore refused structurally as an unknown key (R11.8 (d), R15.10), not by a name or path blacklist. String values (`mask.paths`, `envNames`, `mockFixtureSet`, `provider`) are never used as file-system locations; `mockFixtureSet` and `provider` are closed enumerations. DECIDED (design decision of 2026-11-16, second batch): `mask.paths` and `envNames` are limited by the grammars stated in "Mask and environment names (DECIDED)" above, and by nothing else. The real boundary stays the container: the mount list equals the table (Launcher inspection, task 2.18), `evaluation/` is not mounted (R15.2), and the runtime measures read, list and stat denial (task 4.2, R15.13). A path-string check is not evidence. Mount sources are bind mounts of host files, so the Launcher resolves each source and refuses a symbolic link, junction or hard link (see the Launcher pre-start checks above). How Docker Desktop treats links in bind-mount sources is UNVERIFIED and is measured in M4 (requirements OPEN item 10); the symbolic-link and hard-link residual risks stay `unresolved` until measured.

**Mock Run audit configuration (human decision of 2026-11-16).** The Mock Run uses a DEDICATED synthetic audit-configuration fixture: fictitious canaries, decoys and fingerprints written by hand, built without reading `evaluation/`. The Audit_Config_Builder is NOT run against real restricted data in M4 without a separate explicit human approval. A Mock Run with the fixture is not evidence that the real audit configuration works: the Run_Manifest records the audit configuration kind (`fixture`) next to `auditConfigSha256`. DECIDED (human decision of 2026-11-25; NOT implemented yet): the Launcher takes a mandatory switch `-AuditConfig` with `ValidateSet('fixture')` and no default. `fixture` selects the fixed host file `discovery/config/audit-config.mock.json`, which is mounted at the existing container path `/run/config/audit-config.json`. A missing switch, another value or a missing file refuses the start before any Run_Volume exists; there is no implicit fallback; no kind for a real audit configuration is added (`audit_config_kind` of `launcher-facts.json` is `fixture` only). The switch, the relative path and the SHA-256 of the file that the Launcher read go into the Launcher record. The Launcher change and the fixture file need a separate human approval and are not created.

**Decisions and open points of the run configuration (2026-11-16).** None of the code named here is changed by this edit.

DECIDED (design decision of 2026-11-16, second batch):

1. The Launcher run-time cap (`MaxRunSeconds`, today 1800 + 120 in `DiscoveryLauncher.psm1`) will follow the validated `runSeconds` plus 120 seconds in task 4.9. BEFORE that change, its consistency with the existing lease and stop conditions must be checked and recorded: R11.12 (stop within 30 s of the deadline), R11.17, the lease stop limit of 10 s and the abort budget, R24.12, and `Wait-RuntimeContainer`. The constant 1800 + 120 is not changed now.
2. Task 4.4 passes the effective `responseBytes` explicitly to every parse of an AI response. `DEFAULT_PARSE_LIMITS.maxBytes` (262144) is not changed.
3. The Payload_Auditor ceiling of 4 MiB (`AUDIT_LIMITS_CEILING`) is kept, and an over-limit payload is blocked (fail closed). Hand-over item 1 stays a measurement of the Mock Run.
4. (amended 2026-11-25) R15.11 is amended into pre-volume checks and in-Run checks (see the Run_Volume rule above); the refusal to remove an empty never-written Run_Volume is kept.
5. The Mock Run uses a dedicated synthetic audit-configuration fixture, distinguished from real data in the Run_Manifest.
6. `experimentsPerResponse` is 1 to 100, default 10.
7. The grammars of `mask.paths` and `envNames` are those of "Mask and environment names (DECIDED)" above; `mask.token` is not a setting.
8. `discovery/config/run-config.json` is the explicit configuration file that the Launcher receives. A human authors it; no tool or AI generates it; the Launcher never creates a default one; a missing file refuses the start before any Run_Volume exists; the Launcher records its hash.

TO VERIFY at task 4.9 or later (not decided now):

- CLOSED 2026-11-25: the design review of the pre-validation container is closed by the amendment of R15.11; the container is not adopted (Run_Volume rule above).
- The check of the Launcher cap against the lease and stop conditions (decision 1).
- DECIDED 2026-11-25 (not implemented): the path and identification mechanism of the audit-configuration fixture in the Launcher (switch `-AuditConfig fixture`, fixed host file `audit-config.mock.json`); the Launcher implementation is TO VERIFY at task 4.9.
- The Launcher pre-start file checks (regular file, no reparse point, link count 1, resolved path equal to the mount table, size bound) and how Docker Desktop treats links in bind-mount sources.
- The stage B ports (`checkStartupRefusals`, `StartupPorts`, `StartupApproval`), which are not implemented in this batch.

Verification note (2026-11-16): the repository has no lint configuration (no eslint or dependency-cruiser configuration file); lint was therefore NOT RUN (environment not provisioned) for stage A; type checking and the tests were run in the pinned toolchain container.

### Stage B contract (task 4.1; design decision of 2026-11-16, third batch)

This subsection specifies stage B of "Run configuration validation: stage A, stage B, and who checks what". It is design text only; no code is changed by this edit.

**(a) Placement and dependencies.** Stage B is one module of `packages/discovery-loop` (`src/config/startup.ts`) that orchestrates ports. It imports NOTHING from `packages/verifier`, `packages/ai-client` or `packages/analyzer`: discovery-loop has no runtime dependency on them, and the port types are structural. Adapters that wrap the real functions (`loadPreparationTable`, `loadPolicyConfig`, `policyConfigSha256`, `preparationTableSha256`, `parseAuditConfig`, `checkProviderCredentials`, `createProvider`, `checkLeaseTiming`, `createLeasePort`) belong to the composition root of the runtime (`discovery-loop/dist/main.js`, the entry point named in `infra/discovery/runtime.Dockerfile`, created with task 4.4 and wired with task 4.9). The dependency on those packages is decided there: a workspace dependency and a `tsc` project reference need a lockfile change, which needs its own approval. For task 4.1 the adapters exist only as TEST SUPPORT (`test/support/startupAdapters.ts`, which imports the sibling sources as `aiClientJsonParity.test.ts` does), so stage B is built and tested with the real functions without a new dependency.

**(b) Signatures.** TypeScript, as design text:

```ts
checkStartupRefusals<TPolicy, TTable, TAudit, TLease>(
  cfg: RunConfig,
  ports: StartupPorts<TPolicy, TTable, TAudit, TLease>
): Promise<Result<StartupApproval<TPolicy, TTable, TAudit, TLease>, StartupRefusal[]>>

type StartupCheckId =
  "config" | "policy" | "auditConfig" | "env" | "sandbox" | "lease" | "io"; // the fixed order of the list

type StartupRefusal = {
  readonly code: StartupRefusalCode;
  readonly check: StartupCheckId;
  readonly name?: string;
};
```

`checkStartupRefusals` never throws and never rejects.

`StartupPorts` has exactly these members. Each has read-only methods and no method that writes.

| Port | Shape |
|------|-------|
| `policy` | `{ load(): PolicyLoad<TPolicy, TTable> }`, with `PolicyLoad = { ok: true; policy: TPolicy; table: TTable; limits: { requests: number; bodyBytes: number }; policySha256: string; preparationTableSha256: string } \| { ok: false; code: "unavailable" \| "invalid" \| "table_invalid" }` |
| `auditConfig` | `{ load(): AuditLoad<TAudit> }`, with `AuditLoad = { ok: true; load: TAudit; sha256: string } \| { ok: false; reason: "missing" \| "unreadable" \| "empty" \| "invalid"; detail?: string }`. This is the shape of `AuditConfigLoadResult`; `load` is the whole `AuditConfigLoadResult` of ai-client with `ok: true`, which `auditPayload` takes as its `cfg` |
| `env` | `{ isSet(name: string): boolean; credentials(provider: "mock" \| "kiro-cli"): { ok: true; referenced: readonly { name: string; set: boolean }[] } \| { ok: false; code: "credential_unset" \| "unknown_provider"; variable?: string } }`. No method returns the value of a variable |
| `sandbox` | `{ providerAvailable(provider: "mock" \| "kiro-cli"): boolean; destinations(): readonly string[] \| undefined }` |
| `lease` | `{ variables(): { runId: boolean; nonce: boolean }; timing(): { ok: true; heartbeatIntervalMs: number; staleAfterMs: number; propagationDelayMs: number } \| { ok: false; errors: readonly string[] }; port(): TLease; check(): Promise<{ valid: true } \| { valid: false; reason: string }> }` |
| `io` | `{ runVolume(): { exists: boolean; writable: boolean; empty: boolean } \| undefined; configFiles(): readonly string[] \| undefined }` |

`StartupApproval<...>` is an unforgeable value (a module-private brand or WeakSet, with `isStartupApproval(x)`; a copy or a structural look-alike is not an approval), and `LoopOrchestrator.run` accepts nothing else. Implementation note (2026-11-16): the existing isolation guards of R6.11 (`m1Acceptance.test.ts` and `model.test.ts`) allow no runtime export whose name contains "approv" except `deriveApprovalStatus`, and they are not weakened; therefore `isStartupApproval` is exported by the module `src/config/startup.ts` only and is NOT re-exported from the package entry `src/index.ts` (the orchestrator of this package imports it from the module path); the types `StartupApproval` and the function `checkStartupRefusals` are re-exported (a type has no runtime name). `isValidatedRunConfig` is exported from the package entry. It carries only VALIDATED data, never raw bytes:

- `config: RunConfig`.
- `policy: { value: TPolicy; table: TTable; limits; policySha256; preparationTableSha256 }`.
- `auditConfig: { load: TAudit; sha256: string }`.
- `payloadAuditConfig: "pass"`. This is the first argument of `mayStartRun(payloadAuditConfig, accessDenial)`, whose existing signature is NOT changed. It is `"pass"` only because stage B refuses otherwise. A Run that is refused at start-up therefore has no manifest, and the value `blocked` of the manifest field exists only for the truth table and for an audit configuration that fails after the start.
- `envVarsRead: readonly { name: string; set: boolean }[]`: the names of `envNames` and of the credentials, set or unset only (R19.3).
- `credentials: readonly { name: string; set: boolean }[]`.
- `sandbox: { applicable: false } | { applicable: true; destinations: readonly string[] }`.
- `lease: { port: TLease; heartbeatIntervalMs: number; staleAfterMs: number; propagationDelayMs: number; proven: true }`.

Single use of validated data. The orchestrator builds the Runner from `approval.policy.value` and `approval.policy.table`; it does not call `loadPolicyConfig` again, and `createRunner` keeps its own defensive `checkRunnerStart`. It audits every payload with `approval.auditConfig.load`; it never reads or parses `/run/config/audit-config.json` itself, so there is no second reading and no unverified data. It passes `approval.lease.port` (the SAME RunLease instance whose start-up proof passed) to the Runner. `mayStartRun` and the access-denial module do not import stage B or each other; `mayStartRun` receives `approval.payloadAuditConfig` as a plain value.

Precondition of stage A. Stage A adds `isValidatedRunConfig(x)`: a module-private WeakSet filled only by `validateRunConfig` on success, with no change of any behavior of `validateRunConfig`. Stage B refuses a `cfg` that is not one (`config_not_validated`). This addition is a proposal that needs the human's approval before it is implemented (see "Open points of stage B" below).

**(c) The codes (`StartupRefusalCode`), by check.** `name`, when present, comes from a CLOSED vocabulary of constants and is never text of the input, of an exception or of a value.

| check | code | name |
|-------|------|------|
| config | `config_not_validated` | none |
| policy | `policy_unavailable`, `policy_invalid`, `preparation_table_invalid` | none |
| policy | `above_policy_limit` | `/limits/requestsPerExperiment` or `/limits/requestBodyBytes` |
| auditConfig | `audit_config_missing`, `audit_config_empty`, `audit_config_unreadable` | none |
| auditConfig | `audit_config_invalid` | one of the fixed details of `parseAuditConfig`: `fields`, `schemaVersion`, `tokenizer`, `allowlist`, `canaries`, `decoys`, `fingerprints`, `restrictedPathPrefixes`, `size_exceeded`, `invalid_utf8`, `invalid_json`, `depth_exceeded`, `duplicate_key`, `unsafe_number` (any other detail: no name) |
| env | `credential_unset` | the variable name of `PROVIDER_CREDENTIALS` (today `KIRO_API_KEY`); never the value |
| env | `provider_unknown` | none |
| sandbox | `provider_not_available` (in M4 `kiro-cli` has no registered factory; the `ProviderSelectionError` code of ai-client is `provider_not_available`), `sandbox_destinations_undetermined` (R18.9) | none |
| lease | `lease_env_missing` | `PHOENIX_RUN_ID` or `PHOENIX_LEASE_NONCE` |
| lease | `lease_timing_invalid` | one code of `checkLeaseTiming`: `heartbeat_interval_out_of_range`, `stale_after_out_of_range`, `propagation_delay_unmeasured`, `rule_1_stale_below_three_heartbeats`, `rule_2_healthy_launcher_could_be_judged_stale`, `rule_3_stop_exceeds_ten_seconds` |
| lease | `lease_invalid` | the `LeaseReason`: `missing`, `malformed`, `run_mismatch`, `nonce_mismatch`, `revoked`, `heartbeat_stale`, `unreadable` |
| lease | `lease_check_failed` (the check threw, for example `LeaseCheckInterrupted`) | none |
| io | `run_volume_missing`, `run_volume_not_writable`, `run_volume_not_empty`, `config_files_unexpected`, `io_unreadable` | none |
| any | `port_failed` (the port is missing, threw, or returned a value of an unexpected shape) | none |

A refusal is a START refusal, not a termination reason. A lease that is invalid before the first record gives `lease_invalid` and the Run does not start (R24.9: no request, no Experiment record). The termination reasons `lease_unavailable` and `launcher_killed` apply only to a lease that becomes invalid while a Run is in progress (R24.15), and they are written by the Runner and the orchestrator.

**(d) Order and multiple refusals.** The checks run in the fixed order config, policy, auditConfig, env, sandbox, lease (static part), io. A check whose precondition failed is skipped without a second refusal; for example, `above_policy_limit` is not evaluated when the policy did not load. Every independent refusal is collected. The result is sorted by the order of `StartupCheckId`, then by code, then by name, without duplicates, so it never depends on timing or on the order in which a port answers. The start-up PROOF of the Run_Lease (`ports.lease.check()`, which waits up to S for the counter to change) runs LAST, exactly once, and only when no other refusal exists; a Run that is already refused does not wait for it.

Fail closed. No `StartupApproval` exists unless every check ran and passed. A port that throws, rejects, is missing, or returns an unexpected shape gives `port_failed` for its check, and the exception message and any value are discarded (never copied, never logged). The function itself never throws. A port is called at most once per call (the lease check once), and the ports have no method that writes.

**(e) Policy.** The policy and the preparation table are the EXISTING baked data `packages/verifier/data/policy-config.json` and `preparation-table.json`, which the runtime image contains because `infra/discovery/runtime.Dockerfile` copies `packages/verifier/data` explicitly in its runtime stage (task 4.9-E2). No new format, location or storage is added. The adapter reads them (as `probe/main.ts` does with `new URL("../../data/...", import.meta.url)`), calls `loadPreparationTable` and then `loadPolicyConfig(raw, table)` (as `probe.ts` does), and computes `policyConfigSha256` and `preparationTableSha256` of `packages/verifier` for the Run_Manifest (OD-17).

Stage B compares the EFFECTIVE values of the run configuration with the loaded policy: `limits.requestsPerExperiment <= policy.limits.requests` and `limits.requestBodyBytes <= policy.limits.bodyBytes` (equal passes). A larger value is `above_policy_limit` with the pointer as name. The baked values today are 10 and 8192, equal to the fixed maxima (`LIMIT_MAXIMA`), so the check refuses nothing until the policy is narrowed; it is tested with a narrowed fake policy. The check never changes the policy, never lets the run configuration widen it (R8.6), and never lowers a configured value (R17.2). `stateChecks` and `preparationSteps` are policy settings, not run configuration keys.

**(f) Audit configuration.** `parseAuditConfig(bytes)` returns `{ ok: true; config; sha256 } | { ok: false; reason: "missing" | "unreadable" | "empty" | "invalid"; detail? }`. The reason `unreadable` comes from the host reader of the adapter, which reads `/run/config/audit-config.json`. Stage B calls the port ONCE. On success `approval.auditConfig.load` is that same result, which `auditPayload(bytes, kind, cfg, ctx)` takes per payload; `approval.payloadAuditConfig` is `"pass"`, and `approval.auditConfig.sha256` becomes `payload_audit.auditConfigSha256`.

The check is structural: the strict parse, the exact keys and the fixed minimum counts. It does not say whether the configuration is a fixture or was built from real data, and it does not replace the per-payload check A01. How the runtime learns the audit configuration KIND (`fixture`) for the Run_Manifest is not defined yet. It cannot be read from the file and needs the Launcher's attestation; it is TO VERIFY at task 4.9.

**(g) Lease.** Stage B reuses the existing safety mechanism unchanged: `timing.ts`, `watcher.ts`, `runLease.ts`, `fsLeaseView.ts`, `LeaseTiming.psm1` and `DiscoveryLauncher.psm1` are not modified.

Sources of the values:

- H and S are `DEFAULT_LEASE_SETTINGS` of `packages/verifier` (1000 ms and 4000 ms). This is a second definition that must equal the Launcher's `Get-LeaseSettings`.
- D is the environment variable `PHOENIX_LEASE_D_MS`, the measured propagation delay, which the Launcher passes (`New-ContainerCreateArgs`). It is parsed only as `^[0-9]{1,6}$`; anything else is undefined, which `checkLeaseTiming` refuses as `propagation_delay_unmeasured`.
- The run identifier and the nonce are `PHOENIX_RUN_ID` and `PHOENIX_LEASE_NONCE` (not secrets).
- The directory is `/run/lease`.

The adapter builds the timing with `checkLeaseTiming(DEFAULT_LEASE_SETTINGS, D)` and the port with `createLeasePort({ directory: "/run/lease", runId, nonce, timing, clock, sleeper })`, as `probe/main.ts` does.

Validation times. The Launcher validates the rules and the lease-timing record before the Run_Volume exists. The runtime validates the rules again at start-up (stage B `lease` check, `lease_timing_invalid`) and proves liveness once with `RunLease.check()`: the counter must change within S, and the nonce, the run identifier, `revoked`, and the equality of H and S with `lease.json` are checked. Any difference is `malformed` with the cause `timing_differs`, which fails closed. The same RunLease instance then applies the running rule before every request (R24.15). The mapping from `LeaseState` to refusal is: `valid: false` gives `lease_invalid` with the reason as name. The port boundary is exactly the existing `LeasePort` (`check()`), the timing is a plain record, and the environment is read only by the adapter.

**(h) What stage B does not do.** It does not compute access denial (task 4.2), does not decide `mayStartRun` (task 4.3), does not create any file or record, does not read or write `discovery/approvals/`, does not read `evaluation/`, and does not start a Run. The Run_Volume rule and R15.11 remain as written above: the volume exists and stays empty when only the runtime refuses, and the pre-validation container option is reserved for the design review before task 4.9.

**Open points of stage B (2026-11-16, third batch).** None of these is changed by this edit.

1. The proposal `isValidatedRunConfig` for stage A needs the human's approval. Approved by the human on 2026-11-16 and implemented (a module-private WeakSet filled only by validateRunConfig on success).
2. Whether the start-up lease proof (up to S = 4 s) belongs to stage B as designed or to the first request. This design puts it in stage B because R24.9 says the runtime refuses to start the Run without a valid lease. Confirmed by the human on 2026-11-16: the proof runs in stage B, last, once.
3. The workspace dependency of discovery-loop on verifier and ai-client for the composition root (task 4.4 or 4.9). It needs its own approval because it changes the lockfile.
4. The channel for the audit configuration kind (`fixture`) (TO VERIFY at task 4.9).
5. The second definition of H and S in `packages/verifier` and in `LeaseTiming.psm1`. A drift is caught at run time by `timing_differs`; a parity test is proposed for task 4.9.
6. The baked policy limits (10, 8192) equal the fixed maxima, so `above_policy_limit` cannot trigger on the baked data; it is tested with a fake policy only.

### Run_Manifest (R12.8, R22.3)

```json
{
  "$id": "run-manifest.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["schemaVersion", "runId", "wallClock", "excludedFields", "terminationReason", "finalHypothesisRevision", "config", "limitsUsed",
               "provider", "toolVersions", "sourceBundle", "legacyStartState", "envVarsRead", "payload_audit", "ground_truth_access_denial",
               "isolationChecks", "mutualExclusion", "aiSandbox", "residualRisks", "chain", "artifacts"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "runId": { "type": "string" },
    "wallClock": { "type": "object", "additionalProperties": false, "required": ["startedAt", "finishedAt"],
      "properties": { "startedAt": { "type": "string" }, "finishedAt": { "type": "string" } } },
    "excludedFields": { "const": ["runId", "wallClock"] },
    "terminationReason": { "enum": ["iteration_limit_reached", "experiment_limit_reached", "time_limit_reached", "no_further_experiments",
      "provider_failure", "payload_audit_blocked", "policy_rejection_limit", "isolation_violation", "lease_unavailable", "launcher_killed", "error"] },
    "finalHypothesisRevision": { "type": "string", "description": "id of the last revision that passed schema validation and Citation verification, or the value none (R11.18)" },
    "config": { "type": "object" },
    "limitsUsed": { "type": "object", "additionalProperties": false,
      "required": ["iterations", "acceptedExperiments", "rejectedExperiments"],
      "properties": { "iterations": { "type": "integer" }, "acceptedExperiments": { "type": "integer" }, "rejectedExperiments": { "type": "integer" } } },
    "provider": { "type": "object", "additionalProperties": false, "required": ["id", "version", "model", "isMock"],
      "properties": { "id": { "type": "string" }, "version": { "type": "string" }, "model": { "type": "string" }, "isMock": { "type": "boolean" } } },
    "toolVersions": { "type": "object", "required": ["node", "npm", "dependencies", "runtimeImageDigest"],
      "description": "runtimeImageDigest is the digest of the built discovery-runtime image that executed the Run (sha256:...), read by the Launcher from docker inspect" },
    "sourceBundle": { "$ref": "source-bundle-manifest.schema.json" },
    "legacyStartState": { "type": "object", "additionalProperties": false, "required": ["identity"],
      "properties": { "identity": { "type": "string", "description": "hash of the GET /products response after the first reset, masked" } } },
    "envVarsRead": { "type": "array", "items": { "type": "object", "additionalProperties": false, "required": ["name", "set"],
      "properties": { "name": { "type": "string" }, "set": { "type": "boolean" } } } },
    "payload_audit": { "type": "object", "additionalProperties": false,
      "required": ["configCheck", "audits", "passed", "blocked", "auditConfigSha256"],
      "properties": { "configCheck": { "enum": ["pass", "blocked"] }, "audits": { "type": "integer" }, "passed": { "type": "integer" },
                      "blocked": { "type": "integer" }, "auditConfigSha256": { "$ref": "common.schema.json#/$defs/Sha256" } },
      "description": "Result of the Payload_Audit (content of what is sent). Says nothing about runtime access rights (R2.14, R2.15)" },
    "ground_truth_access_denial": { "type": "object", "additionalProperties": false,
      "required": ["status", "executedInThisRun", "checks"],
      "properties": { "status": { "enum": ["verified", "failed"] }, "executedInThisRun": { "const": true },
                      "checks": { "type": "array", "items": { "enum": ["read_denial", "mount_inspection"] } } },
      "description": "Result of the Ground_Truth access-denial verification (rights of the runtime). Mandatory in every Run, no waiver (R15.14, R15.15). Says nothing about the Payload_Audit" },
    "isolationChecks": { "type": "array", "items": { "type": "object", "required": ["id", "status", "measuredBy", "measured"] } },
    "mutualExclusion": { "type": "object", "additionalProperties": false, "required": ["mode"],
      "properties": { "mode": { "enum": ["mechanical", "attestation"] },
                      "lease": { "type": "object", "additionalProperties": false, "required": ["nonceSha256", "launcherPid", "heartbeatIntervalMs", "staleAfterMs"],
                        "properties": { "nonceSha256": { "$ref": "common.schema.json#/$defs/Sha256" }, "launcherPid": { "type": "integer" },
                                        "heartbeatIntervalMs": { "type": "integer" }, "staleAfterMs": { "type": "integer" } } },
                      "attestation": { "type": "object", "additionalProperties": false, "required": ["approver", "timestamp"],
                        "properties": { "approver": { "type": "string" }, "timestamp": { "type": "string" } } } },
      "description": "mechanical: the Launcher held the mutex and the Run lock for the whole Run (R24.4 to R24.6). attestation: interim human statement only, allowed until the Launcher locking exists (R24.2)" },
    "aiSandbox": { "type": "object", "additionalProperties": false, "required": ["safetyStatus", "permittedDestinations"],
      "properties": { "safetyStatus": { "enum": ["UNVERIFIED", "verified", "not_applicable"] },
                      "permittedDestinations": { "type": "array", "items": { "type": "string" } } } },
    "residualRisks": { "type": "array", "items": { "type": "object", "additionalProperties": false, "required": ["id", "status"],
      "properties": { "id": { "type": "string" }, "status": { "enum": ["unresolved", "measured"] } } } },
    "chain": { "type": "object", "additionalProperties": false, "required": ["records", "lastHash"],
      "properties": { "records": { "type": "integer" }, "lastHash": { "$ref": "common.schema.json#/$defs/Sha256" } } },
    "artifacts": { "type": "array", "items": { "type": "object", "additionalProperties": false, "required": ["path", "sha256"],
      "properties": { "path": { "type": "string" }, "sha256": { "$ref": "common.schema.json#/$defs/Sha256" } } } }
  }
}
```

`artifacts` lists `records.jsonl` and every file under `blobs/`, sorted by path. It does not list `manifest.json` itself. `isolationChecks` entries use `verified` only when the check ran in this Run (R15.12). Credentials appear only as `envVarsRead` names with a set flag (R19.3). The manifest contains no canary, decoy or fingerprint value (R2.12); only `auditConfigSha256` and counts. It lists no Approval_Record and no approval status (R12.16): approvals live only in the Approval_Store. A Run needs both `payload_audit.configCheck = "pass"` and `ground_truth_access_denial.status = "verified"` to start (`mayStartRun`); the two fields are produced by different modules and neither is read to fill the other. A Run that was cut off before it could write a manifest has no `manifest.json` in its Run_Volume; the next Launcher start writes a Reason_File with the reason `interrupted` into `discovery/runs/.incoming/<run-id>/` (creating it if needed) and keeps the Run_Volume (see Mutual Exclusion, R24.12). Verification reports such a Run as `incomplete` (R12.11). The Completion_Marker, the Reason_File and the Launcher record are the only files the Run_Manifest need not list (R12.9), so none of them is counted as `unlisted`. The Run_Manifest does not list itself.

### Evaluator report (R13, R14)

```json
{
  "$id": "evaluator-report.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["schemaVersion", "kind", "inputs", "providerIdentity", "notEvidenceOfDiscovery", "axisA", "axisB", "units", "approvedDivergences",
               "claimsWithoutSupportingEvidence", "contradictions", "evaluationLimitations", "uncoveredBreakdown", "warnings"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "kind": { "const": "Spec_Restoration_Evaluation" },
    "inputs": { "type": "object", "additionalProperties": false,
      "required": ["runId", "manifestSha256", "groundTruthSha256", "decisionsSha256", "baselineSha256", "approvalStoreSha256", "approvalStoreLastSeq"] },
    "providerIdentity": { "type": "object" },
    "notEvidenceOfDiscovery": { "type": "boolean", "description": "true when the provider is the Mock_Provider (R3.14)" },
    "axisA": { "$ref": "#/$defs/Axis" },
    "axisB": { "$ref": "#/$defs/Axis" },
    "units": { "type": "array", "items": { "$ref": "#/$defs/UnitReport" } },
    "approvedDivergences": { "type": "array", "items": { "type": "object", "additionalProperties": false,
      "required": ["scenarioId", "decisionId", "axisA", "axisB", "referenceA", "referenceB"] } },
    "claimsWithoutSupportingEvidence": { "type": "array", "items": { "$ref": "common.schema.json#/$defs/Facts" },
      "description": "Applying Claim revisions where neither Evidence_Status is supported. Listed separately from the others. An Approval status never moves a revision out of this list (R14.10)" },
    "contradictions": { "type": "array", "items": { "type": "object", "additionalProperties": false,
      "required": ["facts", "contradictingEvidenceIds"],
      "properties": { "facts": { "$ref": "common.schema.json#/$defs/Facts" }, "contradictingEvidenceIds": { "type": "array", "items": { "type": "string" } } } } },
    "uncoveredBreakdown": { "type": "object", "additionalProperties": false,
      "required": ["no_applying_claim", "fixture_not_reproducible", "unsupported_request_form"],
      "properties": { "no_applying_claim": { "type": "array", "items": { "type": "string" } },
                      "fixture_not_reproducible": { "type": "array", "items": { "type": "string" } },
                      "unsupported_request_form": { "type": "array", "items": { "type": "string" } } },
      "description": "Unit ids per reason code. All three lists exist even when empty (R14.9, R14.13, R14.14)" },
    "evaluationLimitations": { "type": "array", "items": { "type": "object", "additionalProperties": false,
      "required": ["unitId", "reasonCode", "note"],
      "properties": { "unitId": { "type": "string" }, "reasonCode": { "enum": ["fixture_not_reproducible", "unsupported_request_form"] },
                      "note": { "type": "string", "description": "fixed text: this unit is an evaluation limitation, not an AI failure" } } },
      "description": "Every unit affected by R14.13 or R14.14. Names the unit and the reason code (R14.15)" },
    "mergedScore": { "type": "object", "description": "present only next to both axis values (R14.9)" },
    "warnings": { "type": "array", "items": { "type": "string" } }
  },
  "$defs": {
    "Axis": { "type": "object", "additionalProperties": false,
      "required": ["correct", "denominator", "incorrect", "uncovered", "baselineNotCovered", "baselineNotCoveredIds"],
      "properties": { "correct": { "type": "integer" }, "denominator": { "type": "integer" }, "incorrect": { "type": "integer" },
        "uncovered": { "type": "integer" }, "baselineNotCovered": { "type": "integer" },
        "baselineNotCoveredIds": { "type": "array", "items": { "type": "string" } } } },
    "UnitReport": { "type": "object", "additionalProperties": false,
      "required": ["unitId", "unitKind", "applyingClaims", "conflicts", "notEvaluable", "scoreA", "scoreB", "uncoveredReason"],
      "properties": {
        "unitId": { "type": "string" }, "unitKind": { "enum": ["scenario", "boundary_case"] },
        "applyingClaims": { "type": "array", "items": { "type": "object", "additionalProperties": false,
          "required": ["facts", "evidenceIds", "contradictingEvidenceIds", "approvalRecordSeqs"],
          "properties": {
            "facts": { "$ref": "common.schema.json#/$defs/Facts", "description": "Four separate values. No combined or ranked field exists (R6.10)" },
            "evidenceIds": { "type": "array", "items": { "type": "string" } },
            "contradictingEvidenceIds": { "type": "array", "items": { "type": "string" }, "description": "no cap (R6.13)" },
            "approvalRecordSeqs": { "type": "array", "items": { "type": "integer" } } } } },
        "conflicts": { "type": "array", "items": { "type": "string" } },
        "notEvaluable": { "type": "array", "items": { "type": "object", "required": ["claimRevisionId", "errorCode"] } },
        "scoreA": { "enum": ["correct", "incorrect", "uncovered", "baseline_not_covered", "no_reference"] },
        "scoreB": { "enum": ["correct", "incorrect", "uncovered", "no_reference"] },
        "uncoveredReason": { "enum": ["none", "no_applying_claim", "fixture_not_reproducible", "unsupported_request_form"] } } }
  }
}
```

The report holds no wall-clock value, process id, random value or absolute path (R13.11). The report file name is `spec-restoration-<runId>.json`. Units with reason `fixture_not_reproducible` or `unsupported_request_form` stay in the denominator of each axis that has a reference, are listed in `uncoveredBreakdown`, and are repeated in `evaluationLimitations`. A unit whose only cause is one of these two reasons is never listed as an AI failure without that note (R14.15). In a Markdown rendering of the report, the section "Evaluation limitations" comes before the score tables, so a reader sees the limitation before the number.

### Loop_Orchestrator report (R6.10, R6.13)

The runtime cannot read the Approval_Store and has no Approval status to show. The Loop_Orchestrator report is therefore produced **after** the Run by the `report` entry point of `packages/discovery-loop`, started by the human (or the Launcher) as a separate `--network none` container with the Run directory and the Approval_Store both mounted read-only (see the `FactsQuery` interface). The runtime entry point does not import the module, which a dependency-analysis rule checks.

```json
{
  "$id": "loop-report.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["schemaVersion", "kind", "runId", "terminationReason", "finalHypothesisRevision", "claimRevisions", "approvalStoreLastSeq"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "kind": { "const": "Loop_Report" },
    "runId": { "type": "string" },
    "terminationReason": { "type": "string" },
    "finalHypothesisRevision": { "type": "string" },
    "approvalStoreLastSeq": { "type": "integer" },
    "claimRevisions": { "type": "array", "items": { "type": "object", "additionalProperties": false,
      "required": ["facts", "contradictingEvidenceIds", "evidenceIds"],
      "properties": { "facts": { "$ref": "common.schema.json#/$defs/Facts" },
                      "evidenceIds": { "type": "array", "items": { "type": "string" } },
                      "contradictingEvidenceIds": { "type": "array", "items": { "type": "string" }, "description": "every one, no cap, shown in the same entry as any supported status or approved Approval status (R6.13)" } } } }
  }
}
```

Both reports show the four facts as four fields of `Facts`. No field of either report is a sum, rank, score or label that combines them. A Claim revision with a `contradicted` or `mixed` Evidence_Status, or any `contradicts` Evidence record, shows that status and the id of every contradicting record in the same array element as its `supported` status or `approved` Approval status, so the contradiction cannot be separated from the positive fact when the report is rendered (R6.13).

---

## Rule_Expression_Language

A small, total, side-effect-free expression language. The AST is plain JSON. The operator names are generic arithmetic, comparison and boolean names. None names or hints at a business concept (R4.7, open item 8).

### Evaluation environment

- **Input document.** A JSON document `{ "requests": [ {method, path, pathParams, body} ... ], "preparation": [ {kind, params} ... ] }`. For the Independent_Evaluator the document is projected from the unit's recorded requests in the Conformance_Baseline. For an Experiment it is the Experiment itself. An `input` node reads a path into this document, for example `requests[0].body.count`.
- **Derived values.** The Hypothesis declares an ordered list of `{name, expr}`. A derived expression may refer only to derived values **declared before it**, so there is no recursion and no cycle.
- **Lookup tables.** The Hypothesis declares tables of literal `{key, value}` entries with unique keys.
- **No function, loop, recursion, I/O, clock or random source exists** in the language.

### Node kinds

| Node | Meaning | Result type |
|------|---------|-------------|
| `{op:"lit", value}` | Literal integer, string, boolean or null | scalar |
| `{op:"input", path}` | Read from the input document by path. Arrays and objects are allowed only as `over` of an aggregate | scalar |
| `{op:"elem", path}` | Read inside the current element of an aggregate (`""` is the element itself) | scalar |
| `{op:"derived", name}` | Value of an earlier declared derived value | scalar |
| `{op:"lookup", table, key}` | Entry value for `key` in a declared table | scalar |
| `add`, `mul` | N-ary integer arithmetic (2 to 16 args) | int |
| `sub` | `left - right` | int |
| `idiv` | Integer division with a mandatory `round` of `floor`, `trunc` or `ceil` | int |
| `eq`, `ne` | Equality on scalars | bool |
| `lt`, `le`, `gt`, `ge` | Ordering on integers | bool |
| `and`, `or` | N-ary boolean, left to right, short-circuit | bool |
| `not` | Boolean negation | bool |
| `if` | `cond ? then : else`, evaluates only the chosen branch | scalar |
| `is_type` | Type test of an `input` or `elem` reference without raising on a missing path | bool |
| `sum` | Sum of `each` over the array at input path `over` | int |
| `count` | Number of elements of `over` for which `where` is true (all elements when `where` is absent) | int |

### Defined semantics

1. **Integers.** All integer values are within ±(2^53 − 1). Arithmetic is computed exactly (BigInt) and range-checked at every node, so every intermediate result must be in range; the first out-of-range intermediate is `overflow` at that node, even if a later operation would bring the value back into range (M1 review resolution 2).
2. **Division.** `idiv` rounds the exact quotient: `floor` toward negative infinity, `trunc` toward zero, `ceil` toward positive infinity. A zero divisor is `division_by_zero`.
3. **Equality.** `eq` and `ne` accept scalars of any kind. Different kinds are unequal (`eq` false, `ne` true), with no coercion. An operand that is a non-integer number (kind `real`), an array or an object gives `type_error`.
4. **Ordering.** `lt`, `le`, `gt`, `ge` accept integers only; anything else is `type_error`.
5. **Boolean.** `and`, `or`, `not` and the `cond` of `if` require booleans, else `type_error`. `and` and `or` evaluate left to right and stop at the first `false` or `true`, so a later error is not raised when it is not evaluated. The order is part of the definition and is the same for every implementation.
6. **Missing input.** An `input` or `elem` path that does not exist is `input_missing`. `is_type` with `type: "missing"` is the way to test absence.
7. **Aggregates.** `over` must resolve to an array (else `array_expected`; missing is `input_missing`). `each` must give an integer and `where` a boolean. Aggregates cannot be nested. `elem` is valid only inside `each` or `where`.
8. **Lookup.** A key with no entry, or a key of a different kind than the table keys, is `lookup_miss`.
9. **Unknown reference.** A reference to an undeclared derived value or table is rejected statically; at run time it is `unknown_reference` as a second line of defense.
10. **Negative zero.** `-0` is normalized to `0` for `lit` values, `lookup` entry values, and values read from `input` and `elem`. No result of `evaluate` is `-0` (M1 review resolution 13, confirmed by human review).
11. **Error causes.** An unexpected internal exception inside `evaluate` yields `{ok: false, error: {code: 'internal_error', at: '', cause: 'internal_fault'}}`; a structurally invalid AST yields code `invalid_expression` with `cause: 'structural'` (M1 review resolution 14, confirmed by human review).

### Limits

| Limit | Value |
|-------|-------|
| Nodes per expression | 200 |
| Depth | 12 |
| `add` and `mul` and `and` and `or` arguments | 16 |
| String literal length | 256 characters |
| Derived values per Hypothesis | 32 |
| Lookup tables per Hypothesis, entries per table | 16, 64 |
| Array elements visited by one aggregate | 1,000 |
| Evaluation steps per expression (node visits, aggregates multiply) | 50,000 |

Exceeding a static limit is a validation issue and rejects the whole Hypothesis (R4.8). Exceeding the step or element limit at run time gives `limit_exceeded`.

### Totality

For every expression accepted by `validateExpr` and every JSON input document, `evaluate` terminates within the step limit and returns either `{ok: true, value}` or `{ok: false, error}`. It never throws and never returns `undefined`. The same expression and input always give the same result (R4.6). This is Property 24.

For an AST that `validateExpr` would reject structurally, `evaluate` also never throws and never returns `ok: true`: it returns `{ok: false, error: {code: 'invalid_expression', at, cause: 'structural'}}` (M1 review resolution 3). Callers still call `validateExpr` first. An unexpected internal exception returns `internal_error` with `cause: 'internal_fault'` (M1 review resolution 14), also without throwing.

### Neutral example (fictitious widget API)

Condition "the first request body has a positive `count`" and effect "response status is a constant":

```json
{ "op": "gt",
  "left": { "op": "input", "path": "requests[0].body.count" },
  "right": { "op": "lit", "value": 0 } }
```

A derived value that multiplies a unit cost by a count and a lookup of a label:

```json
{ "derived": [ { "name": "cost", "expr": { "op": "mul", "args": [
    { "op": "input", "path": "requests[0].body.count" },
    { "op": "lookup", "table": "unit_cost_by_label", "key": { "op": "input", "path": "requests[0].body.label" } } ] } } ],
  "tables": [ { "name": "unit_cost_by_label", "entries": [ { "key": "x", "value": 7 }, { "key": "y", "value": 9 } ] } ] }
```

The numbers in this example are placeholders for the fictitious widget API and have no relation to the legacy app.

---

## Experiment_Policy

The Experiment_Policy is a pure function of the Experiment content and the policy configuration (R8.2). The configuration is data, baked into the runtime image.

### Policy configuration

```json
{
  "schemaVersion": 1,
  "operations": [
    { "method": "GET",  "path": "/products",            "readOnly": true },
    { "method": "GET",  "path": "/products/{id}",       "readOnly": true },
    { "method": "GET",  "path": "/orders",              "readOnly": true },
    { "method": "GET",  "path": "/orders/{id}",         "readOnly": true },
    { "method": "POST", "path": "/orders",              "readOnly": false },
    { "method": "POST", "path": "/orders/{id}/cancel",  "readOnly": false }
  ],
  "denyFolded": { "equals": ["/reset"], "prefixes": ["/test/"] },
  "headers": [ { "name": "content-type", "value": "application/json" }, { "name": "accept", "value": "application/json" } ],
  "limits": { "requests": 10, "stateChecks": 5, "preparationSteps": 10, "bodyBytes": 8192 },
  "pathParam": { "min": 1, "max": 2147483647 }
}
```

`/reset` and `/test/orders/{id}/ship` are not allowlisted and are rejected for the AI. If the configuration lists either of them, lists any operation whose folded path matches `denyFolded`, is missing or is malformed, `loadPolicyConfig` fails, every Experiment is rejected, and the Loop_Orchestrator refuses to start (R8.6).

Preparation kinds are not part of this file. POL-011 validates preparation steps against the runner-owned preparation table, which is the only definition of kinds and their parameters (OD-7, POL-011; see "Numbered line parameters and the single definition" under the preparation table). A policy configuration that also carries an inline list of kinds is refused.

### Matching rules

- **Exact operation match.** A request is allowed only if `method` equals an allowlist method and `path` equals an allowlist path **string** exactly. A placeholder path such as `/orders/{id}` is written literally and the concrete value comes from `pathParams`. A concrete path such as `/orders/1` therefore does not match, and neither does any encoded, cased or suffixed variant. No normalization, decoding or case folding is done for the allow decision (R8.1).
- **Deny after folding.** For the deny rules only, `foldPath(p)` is computed: replace `\` with `/`, percent-decode repeatedly (at most 3 rounds, invalid sequences stay as they are), lowercase, cut at the first `?` or `#`, collapse repeated `/`, remove trailing `/`. If the folded path equals an entry of `denyFolded.equals` or starts with an entry of `denyFolded.prefixes`, the Experiment is rejected even if the allowlist would match (R8.4, R8.5).
- **Path parameters.** Every `{name}` placeholder must have exactly one entry in `pathParams`, no extra entries. A value is an integer in the configured range or a `$bind` of a name declared by an earlier preparation step.

### Rules and fixed order

The decision lists every violated rule once per location, ordered by rule order, then request index, then step index.

| Order | Rule id | Violation |
|-------|---------|-----------|
| 1 | `POL-001` | More requests than the limit |
| 2 | `POL-002` | More preparation steps than the limit, or more state checks than the limit |
| 3 | `POL-003` | Method and path do not equal an allowlist entry exactly |
| 4 | `POL-004` | Folded path equals a denied path (reset) |
| 5 | `POL-005` | Folded path is in the denied namespace (`/test/...`) |
| 6 | `POL-006` | Absolute URL, scheme, `//` authority, or a host other than the configured base address |
| 7 | `POL-007` | Path traversal: `..` or a percent-encoded form of it (checked on the raw and the folded path) |
| 8 | `POL-008` | Header name not in the allowlist, header value not the allowed value, duplicate header |
| 9 | `POL-009` | Canonical request body larger than the limit |
| 10 | `POL-010` | Path parameter missing, extra, out of range, or an unknown `$bind` |
| 11 | `POL-011` | Preparation step with an unknown kind or invalid parameters (checked against the baked-in table schema) |
| 12 | `POL-012` | A body on a GET request |
| 13 | `POL-013` | A state check that is not a read-only operation |
| 99 | `POL-099` | The decision could not be computed (an internal error) |

An Experiment is accepted if and only if the list is empty. A reject never throws; any internal failure becomes `POL-099` (R8.9). The decision record contains the Experiment id, the decision and the ordered rule ids. Identical content and configuration give a byte-identical decision (R8.3).

Header names are compared case-insensitively as HTTP requires; the folding exception applies only to paths. The runner adds the `Host` and length headers itself.

### Runner-owned preparation table

The preparation table is a second data file, owned by the Experiment_Runner and baked into the image. An Experiment can only name a `kind` and `params`; the runner translates them. The AI never sees a method, path or response-field name from this table (R7.3, R9.9).

```json
{
  "schemaVersion": 1,
  "internalOperations": [
    { "method": "GET",  "path": "/health" },
    { "method": "POST", "path": "/reset" },
    { "method": "POST", "path": "/test/orders/{id}/ship" }
  ],
  "steps": [
    { "kind": "order_exists",
      "params": { "customer_id": "positive integer" }, "numbered": { "name": "lines", "fields": { "product": "positive integer", "quantity": "positive integer" }, "min": 1, "max": 5 },
      "translate": [
        { "op": "POST /orders", "body": "customer_id and the numbered lines assembled by the table", "expect": 201, "capture": { "bindTo": "step.bind", "fromResponse": "<created id field>" } } ] },
    { "kind": "order_shipped",
      "params": { "customer_id": "positive integer" }, "numbered": { "name": "lines", "fields": { "product": "positive integer", "quantity": "positive integer" }, "min": 1, "max": 5 },
      "translate": [
        { "op": "POST /orders", "body": "customer_id and the numbered lines assembled by the table", "expect": 201, "capture": { "bindTo": "step.bind", "fromResponse": "<created id field>" } },
        { "op": "POST /test/orders/{bound}/ship", "expect": 200 } ] },
    { "kind": "order_cancelled",
      "params": { "customer_id": "positive integer" }, "numbered": { "name": "lines", "fields": { "product": "positive integer", "quantity": "positive integer" }, "min": 1, "max": 5 },
      "translate": [
        { "op": "POST /orders", "body": "customer_id and the numbered lines assembled by the table", "expect": 201, "capture": { "bindTo": "step.bind", "fromResponse": "<created id field>" } },
        { "op": "POST /orders/{bound}/cancel", "expect": 200 } ] }
  ]
}
```

The `<created id field>` placeholder is a path in the Test API response; the concrete path is written into the data file at implementation and reviewed with it. The table holds only HTTP shapes and expected statuses, never a business value. The `/test/orders/{id}/ship` operation is reachable **only** through `order_shipped`; the runner checks that every operation it sends is in `internalOperations` or in the policy allowlist. The table translates into at most 3 operations per step, and the time limit of R9.13 covers reset, preparation and requests together.

#### Numbered line parameters and the single definition (OD-7, POL-011)

**Problem.** The M1 Experiment schema allows only scalar values in the parameters of a preparation step (at most 16). `POST /orders` creates one order from one `lines` list, and there is no operation to add a line to an order afterwards (checked in the allowlisted source). Preparation steps are independent, so repeating a scalar-only step creates several separate orders; an order with several lines cannot be prepared that way.

**Decision (C, approved).** Keep the M1 schema and express the lines as numbered scalar parameters.
- The table declares a `numbered` group for a kind: a `name` (here `lines`), `fields` (each with a rule: type and range as in the policy rules), `min`, and `max` (at most 5 in this design). The parameters are `<field>_<n>` for n = 1 to `max` (for example `product_1`, `quantity_1`, `product_2`). The fixed parameters of the kind (for example `customer_id`) stay in `params`.
- One function, `validatePreparationStep(table, step)`, decides validity. POL-011 calls it, so the policy and the runner cannot disagree. A step is rejected when:
  1. only one of the fields of an index is present (for example `product_2` without `quantity_2`);
  2. the indexes present are not exactly 1 to k (a gap in the numbering);
  3. k is above `max`, or an index is above `max`;
  4. an index is 0, has a leading zero, or the name is not exactly `<field>_<n>`;
  5. k is below `min`;
  6. a value has the wrong type or is outside the range of its rule;
  7. a parameter is not defined by the table, or a required fixed parameter is missing, or `bind` is not a local key or is used twice.
- `buildStepBody(table, step)` builds the request body for the runner from the same definition: the fixed parameters and a `lines` list in numeric order with exactly the given values (the body field names come from the table).
- `loadPreparationTable(raw)` (in `packages/verifier/src/prep/`) validates the table itself and refuses it if the largest parameter count of a kind (fixed parameters plus fields times `max`) is above the M1 limit of 16 parameters, if a name is reserved (`reset`, `test`), or if a field name would be a forbidden key (`method`, `path`, `url`, `uri`, `header`, `headers`, `host`).
- **Single source.** The preparation table is the only definition of kinds and parameters. The Experiment_Policy receives the loaded table and no longer reads an inline list of kinds (the earlier `preparationKinds` of the policy configuration is removed by task 2.26). The Experiment_Runner receives the same loaded table. A policy configuration that carries its own list of kinds is refused. **Done in task 2.26:** `PolicyConfig` carries the loaded table as `preparationTable`, `loadPolicyConfig(raw, table)` refuses a `preparationKinds` list, and POL-011 is `validatePreparationStep` of that table plus the rule that a `bind` name is used by one step only. The Runner refuses to start if its table is not the one of the policy configuration (compared by hash).
- **Cap.** A prepared state has at most 5 lines (11 parameters). Larger orders are sent in a request body (up to the limit of POL-009); only prepared states are capped.

**Fallback B (defined, not approved).** Allow, in the M1 schema, a value of `params` to be a list of at most 10 flat objects of scalars, with the forbidden-key rule applied to the nested names. It would change the M1 Experiment schema, its fixtures and security tests, the policy rule vocabulary, and the runner translation, and would re-open the M1 baseline. It is not implemented. If M4 shows that units are `uncovered` because of the line cap, they are reported with that reason and nothing is switched; a change to B needs a separate human approval (OD-13).


### Runner behavior summary (R9)

1. Health check within 10 seconds before the first Experiment; otherwise the Run stops with an error and executes nothing.
2. Execute only if the policy accept record exists for this Experiment id (`isAccepted`); otherwise `not_executed: policy_not_accepted`.
3. Check the Run_Lease (`LeasePort.check()`) before the Experiment starts and again **before every request, including reset and preparation operations**. The Run holds the Run_Lock for its whole duration through the Launcher, so the runner acquires and releases no lock per Experiment (R9.4). If the lease is invalid before any request-sequence request was sent: `not_executed: lease_unavailable`. If at least one request-sequence request was sent: `aborted: lease_unavailable` with the responses so far (R9.5).
4. `POST /reset`, require HTTP 200 and success; otherwise `not_executed: reset_failed`.
5. Translate and run the preparation steps in order; a step that is not in the table, whose parameters are not valid, or that returns a non-expected status gives `not_executed` with the reason `preparation_failed`, the failing step, and the recorded status or `none` (R9.12). A step that cannot be translated has the detail `untranslatable:<codes>`; the reason `preparation_untranslatable` is not used.
6. Send the requests in order, then the state checks. Record each status and the masked body.
7. Enforce the per-request and per-Experiment time limits with `AbortSignal`. A timeout before the request sequence is `not_executed`; a timeout during it is `timed_out` with the responses so far.
8. Before each request, check that the target address is the configured one. Otherwise send nothing: `not_executed: address_not_allowed`, or `aborted: address_not_allowed` if a request-sequence request was already sent (R9.16).
9. No SQL, no direct database access, no fixtures (R9.10). Experiments run strictly one at a time, in submitted order (R9.7).

The runner takes the base address only from the validated run configuration. An address that is not the loopback reverse-proxy address or the internal reverse-proxy address refuses the start, records the configured value and sends no request (R18.3).

**Exact match of the address (decision of 2026-11-12).** The configured address is accepted only if its text equals, character for character, the canonical text of `http://127.0.0.1:8056` or of the configured internal address (default `http://reverse-proxy:8080`). The URL parser is not used to decide: it turns other spellings into the same origin (`0x7f.0.0.1`, `2130706433`, `127.1`, a port written `08056`, upper case, a full-width host name), and a trailing `/` is refused too. The texts of the address policy itself must be canonical (ASCII, equal to the parsed origin, no explicit default port, the internal host not a loopback or wildcard name). This agrees with the closed enumeration of `testApi.baseAddress` in the run configuration. Redirects are not followed: the adapter uses `node:http`, returns a 3xx as a response, and never sends to its `Location`. **Residual risk (unresolved):** the check compares names; the container network resolves `reverse-proxy` at connection time and the resolved address is not verified. The `discovery-lab` network has only `reverse-proxy` and the runtime as members (R18.14), which limits this, but the limit is not measured here.

### Runner decisions of 2026-11-12 (tasks 2.15 to 2.17)

These points were found during implementation and approved by the human. Items 1 to 4 and 6 to 7 are implemented (tasks 2.15 to 2.17 and the follow-up batch of 2026-11-12, tasks 2.26 and the identity module). Of item 5, the provisional `timed_out` for a communication failure is implemented; the `error` record is written by the Loop_Orchestrator (tasks 4.4 and 4.6), which does not exist yet.

1. **Preparation reasons.** R9.12 prevails over the earlier design type: a step that is not in the table, or whose parameters are not valid, gives `not_executed` with `preparation_failed`, the step, and the detail `untranslatable:<codes>`. `preparation_untranslatable` is never emitted.
2. **Lease port.** `LeasePort.check` takes `{signal, deadlineAtMs}` and may answer with a Promise; `LeaseState` has an optional `cause` that separates states sharing a reason (a counter that went down and a `lease.json` that was changed are both `malformed`, with the causes `counter_decreased` and `lease_json_changed`; a read failure that lasted U is `unreadable` with `read_hold_expired`). The cause is diagnostic. The mapping to the termination reason uses the reason only (`heartbeat_stale` gives `launcher_killed`, every other reason gives `lease_unavailable`).
3. **Defensive and fatal outcomes.** `runner_not_healthy` is a defensive refusal: the Loop_Orchestrator never reaches it, because a failed health check stops the Run (R9.1, R11.15). `runner_internal_error` is **fatal**: the outcome carries `fatal: true`, the Loop_Orchestrator stops the Run with the termination reason `error` and writes an `error` record, and the Runner executes nothing more (a latch: every later call returns an `interrupted` outcome with the phase `not_started`). Both reasons are strings of the free field `notExecuted.reason`, so the M1 schema is unchanged. `fatal` is control information of the Runner and is **not** in the Observation. An internal error after a request of the sequence was sent gives `interrupted` with the cause `fatal_error` and **no Observation**; it is never presented as `timed_out`. A `notAfterMs` that is not a finite number is an internal error too.
4. **Preparation table review.** The table was reviewed against the allowlisted `legacy/src/index.php`, `orders.php`, `utils.php`, and `legacy/sql/schema.sql`. The reset and health judgments (`200` with `success == true` for the reset, a 2xx status for the health check) stay in the Runner and are not in the table. The numeric range 1 to 2147483647 of the parameters is **a safety constraint of the Runner**, the same as the range of a path parameter and of the M1 `ParamValue`. It is not taken from the Legacy_App, whose ID columns accept up to 4294967295 (`INT UNSIGNED`).

   | Item of `preparation-table.json` | Source | Origin |
   |---|---|---|
   | `GET /health`, `POST /reset`, `POST /test/orders/{id}/ship` as internal operations | routes of `index.php`; this design (internal operations); R8.5, R9.1, R9.8 | specification and source agree |
   | kinds `order_exists`, `order_shipped`, `order_cancelled` | this design (preparation table) | specification |
   | body field `customer_id`; list field `lines`; line fields `product_id` and `quantity` | `place_order` of `orders.php` | source |
   | at most 5 lines (the source accepts up to 100) | OD-13 | specification |
   | range 1 to 2147483647 of every numeric parameter | M1 `ParamValue` and the policy `pathParam` range | Runner safety constraint |
   | expected status 201 for `POST /orders`; 200 for the ship and cancel operations | `json_success` calls in `place_order`, `ship_order`, `cancel_order` | source |
   | captured field `data.order_id` | `place_order` returns `{order_id}`, wrapped by `json_success` as `{success, data}` | source (this design leaves the concrete path to be written at implementation and reviewed) |
   | `POST /test/orders/{bound}/ship`, `POST /orders/{bound}/cancel` | routes of `index.php`; the cancel operation is also in the policy allowlist | source; specification |

   The table holds no business value: the thresholds of the source (minimum order value, stock, existing customers) are not encoded, so a prepared state with unsuitable values fails with 400, 404, or 409 and is reported as `preparation_failed`. The table is not part of the AI input (it is not on the allowlist), so the AI never sees these names (R7.3).
5. **Communication failure (provisional).** A failure that is not a timeout while a request of the sequence or a state check is in flight (a connection reset, for example) is recorded as `timed_out` **only as a provisional, compatible expression**, because the M1 schema has no better outcome (`aborted` carries only the reasons `lease_unavailable` and `address_not_allowed`). The Runner returns the detail `transport_error`; the Loop_Orchestrator writes the real cause into an `error` record (experiment identifier, phase, cause). A failure in the reset or the preparation is already expressed by `reset_failed` and `preparation_failed`. If writing the `error` record fails, the Loop_Orchestrator starts no further Experiment and stops the Run with the termination reason `error` (R12.14, R11.15). A dedicated reason code (for example `transport_error` as an `abortReason`) needs an M1 schema change and a requirement change and is decided separately (OD-18). *(Not yet implemented: the `error` record is written by the Loop_Orchestrator, M3 and M4.)*
6. **`isAccepted(experimentId, decisionRecordId, identity)`.** Decided and implemented as the pure function `verifyAcceptance` (see "Decision identity and the acceptance check (OD-17)" below). The Runner passes the identity of what it is about to execute, and also decides again itself.
7. **Interruption of a Run.** Three causes are kept apart and the true reason is always written to the `termination` record.
   - *Run time limit (R11.12).* The Loop_Orchestrator passes the option `notAfterMs` (a time on the monotonic clock); the deadline of the Experiment is the smaller of its own time limit and `notAfterMs`, and it also caps the time of each request and the deadline of the lease check. The outcome follows R9.15 literally (`reset_failed` during the reset, `preparation_failed` during the preparation, `timed_out` during the request sequence), with the detail `run_time_limit` instead of `experiment_time_limit`; if the limit has passed before the Experiment starts, nothing is started (`timeout_before_requests`, detail `run_time_limit`). The Run ends with `time_limit_reached`. **Implemented.**
   - *Forced stop (`isolation_violation` and similar).* The signal stops the Run: a request in flight is aborted, no further request is sent, and the Experiment is `interrupted` with the cause `forced_stop` and **no Observation**. It is not turned into `timed_out`, `reset_failed`, or `preparation_failed`. The Observations of Experiments that finished earlier are untouched, and no later Experiment is executed. **Implemented** (OD-18, decision (a)).
   - *Internal error.* Fatal (item 3): the Run ends with `error`. **Implemented.**
### Decision identity and the acceptance check (OD-17, decided 2026-11-12)

A recorded `accept` decision allows the execution of exactly what it was made about. Three things are identified by a hash, each the SHA-256 of canonical JSON text:

| Hash | Of | Where it is recorded |
|------|----|----------------------|
| `experimentSha256` | the whole Experiment object that the Runner is asked to execute | `policy_decision` payload |
| `policyConfigSha256` | the loaded policy configuration, without the preparation table | `policy_decision` payload; Run_Manifest `config` |
| `preparationTableSha256` | the loaded preparation table | `policy_decision` payload; Run_Manifest `config` |

- **Canonical form.** The existing rule is used: keys sorted by UTF-16 code unit, no white space, the standard escapes. The module `packages/verifier/src/identity/` adds the refusals of the Evidence_Store's canonical JSON (a non-finite number, an integer outside the safe range, a lone surrogate, a value that is not JSON), and a property test checks that the two writers give the same text for every value that both accept and refuse the same values. The Run_Manifest `config` is a free object, so the two configuration hashes need no schema change.
- **The payload.** `evaluateForRecord(e, cfg)` returns `{experimentId, decision, ruleIds, experimentSha256, policyConfigSha256, preparationTableSha256}`; the Loop_Orchestrator appends it as a record of the kind `policy_decision`. The payload of that kind is a free object (M1 envelope), so the M1 schema is unchanged; R8.2 is kept (the identifier, the decision, the ordered rule ids) and extended by the hashes. An Experiment that cannot be hashed is recorded as a reject (`POL-099`).
- **`verifyAcceptance(records, experimentId, decisionRecordId, identity)`** is a pure function over a view of the records; `createAcceptanceCheck(records)` makes the `isAccepted` callback. The first condition that fails is the reason, in this order: `record_missing` (the record does not exist); `record_not_policy_decision`; `payload_malformed`; `experiment_id_mismatch`; `reject_exists` (a `reject` exists for the identifier, also next to an accept, R9.3); `decision_not_unique` (not exactly one `policy_decision` for the identifier, R9.2); `decision_not_accept`; `payload_malformed` (a rule list that is not empty, or a hash that is not 64 lowercase hexadecimal digits); `experiment_content_changed`; `policy_config_changed`; `preparation_table_changed`. It never throws.
- **The Runner.** It computes the identity of what it is about to execute (the content hash of the Experiment, and the hashes of its own configuration and table, taken once at the start) and passes it to `isAccepted`. After the callback accepts, the Runner **decides again** with the same pure `decide(e, cfg)` and executes only on `accept` (the detail `redecision_rejected:<rule ids>` otherwise). A Runner whose preparation table is not the one of the policy configuration, or whose hashes cannot be computed, does not start (`preparation_table_mismatch`, `identity_hash_failed`). Every refusal is `not_executed` with the reason `policy_not_accepted` and the detail `not_accepted:<code>`; no request is sent, not even the reset.
- **What it does not give.** The hashes are computed by the process that is checked. They catch a different Experiment, a different configuration, a reload, or a mix-up; they do not defend against a compromised runtime. The Run_Manifest hashes and the image digest let a reader check afterwards that the configuration of the Run was the one the decisions name.
---

## Comparator Masking

```ts
interface MaskConfig { paths: string[] }   // the mask token is the constant MASK_TOKEN, not a setting (OD-7, C2-1)   // path syntax: a.b, [n], [*]
```

- `maskJson(v, cfg)` replaces the value at each configured path with `token`. A path that does not exist is left absent (the value is not inserted). `[*]` applies to every array element.
- It is applied to the Prediction fields and to the Observation by `path`. A predicted field whose path is configured is masked on both sides, so a non-deterministic field can be named in a prediction without causing a false mismatch. A predicted object or list value is masked inside as well (Comparator decisions, item 6).
- **Idempotence.** `maskJson(maskJson(v)) = maskJson(v)`, because masking sets values at fixed paths to a constant and does not move or add any path (R10.12).
- **Capture-time masking (C2/D11).** The runner masks while it builds the Observation. The record stores the mask configuration hash. The Comparator masks again.
- **Comparison.** For every predicted field, the observed value at the same path is compared by deep equality with exact types (integer, string, boolean, null, array, object) and no coercion, trimming, case folding or tolerance (R10.3). The status code is compared first. Observed fields that the Prediction does not name are ignored (R10.4). The differences list is ordered with `$status` first and then by ascending code-point order of the path (R10.7).
- **Not comparable.** `not_executed`, `timed_out` or `aborted` Experiment, missing Prediction, a body that is not parseable JSON when a field is predicted, or a missing or invalid mask configuration: result `not_comparable` with the reason, never `match` or `mismatch` (R10.8, R10.9).
- The Comparator is pure and has no AI call, clock or random source (R10.1, R10.11).

### Masking decisions (OD-7, C2-1 to C2-6)

1. **Token (C2-1).** `MASK_TOKEN` is a constant in the code of `packages/verifier` (the string `<masked>`). It is not part of the configuration. A value that differs per configuration would weaken the idempotence and reproducibility arguments, so `MaskConfig` holds the paths only.
2. **Source of the paths (C2-2).** A human authors the list from the allowlisted source files and the shapes of the Test API responses. The list is never copied or derived from the Ground_Truth or its list of non-deterministic fields (R15). It is stored in `run-config.json`, and its hash is recorded in the Run_Manifest and in every Observation and comparison result (`maskSha256`). The list may be empty until the integration run of task 2.20. Whether it is sufficient is judged by the repeat-Run identity check (tasks 4.8 and 4.14). A field found to be non-deterministic is added by a reviewed change to the configuration, never by the AI.
3. **Matching of predicted paths (C2-3).** A Prediction field has a concrete path (for example with `[0]`); a mask entry may use `[*]`. A predicted path is masked if it equals a mask entry or lies below one at a segment boundary, with `[*]` standing for any index. The status code (`$status`) is never masked. The same matching decides which parts of an Observation body are masked, so both sides are masked by one function.
4. **Mask configuration hash (C2-4).** `maskSha256` is the SHA-256 of the canonical JSON of `{"paths": [...]}` with the paths sorted by code point and without duplicates. The Comparator recomputes it from the configuration it was given and compares it with the value stored in the Observation. A difference, or an invalid or missing configuration, gives `not_comparable` with the existing reason `mask_config_invalid`. The M1 schema is unchanged.
5. **A match that rests on masked fields (C2-5).** Checked against the evidence rules: R6.6 turns every `match` into the outcome `supports`; R6.8 limits `experiment` Evidence to "observed Legacy_App behavior"; no gate or limit of the loop reads an Evidence_Status; the status code is always compared, and a Prediction names at least one field. The decision keeps R6.6 literally: such a match stays `match` with the outcome `supports`. The report adds a derived note, computed from the stored Prediction and the mask configuration in the Run_Manifest: the number of predicted fields that were not masked, and the text "status-only agreement" when all predicted fields were masked. The note is shown next to the four facts and does not change any Evidence_Status. No M1 schema change is needed. A stricter rule (outcome `inconclusive` when no predicted field is unmasked) would change R6.6 and R10.5 and is **not adopted**; it needs a requirement change that only the human can approve.
6. **Responsibilities (C2-6).** Masking and leakage prevention are separate.

| | Masking | Leakage prevention |
|---|---------|--------------------|
| Purpose | Make non-deterministic values comparable and records reproducible (R10.2, R22.1) | Keep the Ground_Truth and non-allowlisted content out of what is sent (R2) |
| Done by | `maskJson` and the Comparator | The Payload_Auditor (checks A03 to A06) and the isolation checks of R15 |
| Acts on | Predictions and Observations | The exact bytes of every payload |
| Relied on for confidentiality | No | Yes |

A masked Observation that is part of a revision payload is still audited before it is sent. Masking removes only the configured fields and is not evidence that the rest of the Observation is free of restricted content.

### Comparator decisions (task 2.12; open to review)

These points complete R10 and the "Masking decisions" above. They were found necessary during implementation; they add no requirement and change no M1 schema. They are listed here so that the human can confirm or amend them.

1. **Order of the `not_comparable` reasons.** The first that applies wins: (1) the Experiment is `not_executed`, `timed_out`, or `aborted` (R10.8); (2) the Prediction is missing or malformed, `prediction_missing`; (3) the mask configuration is missing or invalid, or its hash differs from the Observation's, `mask_config_invalid`; (4) a predicted field needs a body that is not structured data, `observation_unparseable`. A body nested too deeply to mask, or an Observation with the wrong shape, is also `observation_unparseable`.
2. **No valid mask configuration.** The result's `maskSha256` is 64 zeros (the M1 schema requires a hash). Otherwise it is the hash of the configuration given.
3. **A masked path.** A predicted path is masked when it equals a mask entry or lies below one. Both sides are then masked, so only the existence of the outermost masked node is still checked (the Observation holds the token below it): if that node is absent the difference has the token as the predicted value and the absent marker as the observed value. Nothing below a masked node can differ.
4. **Missing response.** If the Prediction names a response that is not in the Observation (an index beyond the list), the result is `mismatch` with an absent status and absent fields. The Experiment was executed, so a missing response is an observed fact, not an unreadable body.
5. **A body that is not JSON.** R10.9 is applied literally: if any field is predicted and the response body is text, empty, or lacks a JSON value, the result is `observation_unparseable`, even when the status code differs. A status difference on such a response is therefore not reported as a mismatch.
6. **Values inside a predicted value (decided 2026-11-12; replaces the earlier open item).** A predicted value that is an object or a list is masked like the Observation (R10.2). The value is taken to sit at the predicted path, and every mask entry that continues below that path is applied inside it with the rules of `maskJson`: the outermost masked node wins, `[*]` stands for an array index only and never for an object key, a path that is absent is never created, and masking twice is a no-op. If the predicted path itself is masked, the whole value is the token (item 3). The masked values are then compared exactly (R10.3): they must have the same keys and the same list lengths, so a masked key that the Prediction omits, or that the Observation lacks, is still a difference. The Comparator adds no key, and R10.4 is not applied inside a predicted value. The difference shows the masked predicted value, the one that was compared, as a new value; the Prediction is not modified. `maskPredictedValue` implements this. Its result equals masking a body that holds the value at the predicted path and reading the path back (the oracle of Property 13), and the true value at any existing path matches whatever the mask configuration is (the truth property, limited to an equal status, a comparable body and a valid path). The priority of the `not_comparable` reasons (item 1) is unchanged.
7. **Path rules of the M1 schemas (corrected 2026-11-12; an observation, not a change).** `PATH_PATTERN` (a name first, then `.name` or `[n]`) is applied to the Claim `ResponsePath` (`ExpectedField.path`) only. The Prediction field `path` in `prediction.schema.json` has only `minLength: 1` and `maxLength: 128` and no pattern, and its `value` may be any JSON value. The Comparator reads a predicted path with the same grammar (`parseConcretePath`, which also starts with a name). A Prediction path that passes the schema but does not follow that grammar is therefore `not_comparable` with `prediction_missing` (OD-16), and a path cannot name a field of a body whose root is a list (OD-15). Mask entries may start with an index.
8. **The absent marker** is `{"$absent": true}` and is a new object in every result; the values in a difference are copies, not references into the inputs.
9. **The report note (C2-5).** `deriveMaskNote(prediction, config)` returns the number of predicted fields, the masked and unmasked counts, and `statusOnly` (all predicted fields masked). It reads the stored Prediction and the mask configuration only and changes no result.
10. **Bodies that are not structured data (current behavior, now documented).** (a) An empty body or a text body with a predicted field is `not_comparable(observation_unparseable)`. (b) A JSON scalar body (`bodyKind: json`, for example `5`) is parsed: every predicted path is absent and the result is `mismatch`. (c) When the status code differs and the body is not structured data, the result stays `not_comparable`: R10.9 is read as stronger than R10.6, because an environment failure (for example a gateway error page) is not a contradiction of a Claim. No requirement is changed; reading (c) the other way would need an amendment of R10.9.

---

## Loop Control

### Phases and transitions

```mermaid
stateDiagram-v2
  [*] --> Preflight
  Preflight --> Terminating: config invalid or isolation failed (no Run content)
  Preflight --> Bundling: checks pass
  Bundling --> Terminating: bundle error
  Bundling --> Hypothesis: bundle ok
  Hypothesis --> Experiments: hypothesis accepted
  Hypothesis --> Terminating: retries exhausted
  Experiments --> Executing: at least one accepted Experiment
  Experiments --> Terminating: none accepted
  Executing --> Comparing
  Executing --> Terminating: lease invalid
  Comparing --> LimitCheck: results for every Experiment
  LimitCheck --> Revising: no limit reached and another Iteration is permitted
  LimitCheck --> Terminating: any limit reached (no AI call, no closing revision)
  Revising --> Experiments: revision passed schema and Citation verification
  Revising --> Terminating: retries exhausted
  Terminating --> [*]
```

`Hypothesis` is entered for generation in Iteration 1 and is skipped for later Iterations, where `Revising` produces the Hypothesis used by the next `Experiments` phase. `LimitCheck` is the single place where limits are evaluated after the comparison of an Iteration: Iteration limit, Experiment limit, total Run time, rejected-Experiment limit. If any of them has been reached, the Run goes straight to `Terminating`. There is **no closing revision** (R11.18, A8). The final state is the last Hypothesis revision that passed schema validation and Citation verification. `Terminating` writes its identifier into `finalHypothesisRevision` of the Run_Manifest, or the value `none` if no revision passed. Comparison results of Experiments executed after that revision stay in the store as Evidence records and are never summarized into a new revision.

### Termination reasons

| Reason | Trigger | Where decided |
|--------|---------|---------------|
| `iteration_limit_reached` | The last permitted Iteration has been compared. No further Iteration, no AI call (R11.11) | `LimitCheck` |
| `experiment_limit_reached` | Accepting the next Experiment would exceed the limit. The Experiments already accepted finish without a further AI call (R11.9) | `Experiments`, then `LimitCheck` |
| `time_limit_reached` | Run deadline passed. In-flight provider call and Experiment are aborted, no new work starts, stop within 30 seconds (R11.12) | Any phase, at the deadline |
| `no_further_experiments` | An Iteration produced no accepted Experiment (R7.8, R11.14) | `Experiments` |
| `provider_failure` | All attempts of a provider call fail, or every Hypothesis request fails validation (R4.9, R11.13). The saved final state is the last revision that passed validation | Any provider call |
| `payload_audit_blocked` | Any audit result `blocked`; no retry, not counted toward the retry limit | Before any provider call |
| `policy_rejection_limit` | The rejected-Experiment count reaches its limit (R8.11) | `Experiments` |
| `isolation_violation` | A denied read of an evaluation location, or a startup isolation check fails after the Run_Volume exists (R15.6) | Any phase |
| `lease_unavailable` | The Run_Lease became invalid mid-run for a reason other than a stale heartbeat (R24.15) | Any phase |
| `launcher_killed` | The heartbeat of the Run_Lease went stale mid-run (R24.12). Written by the runtime if it can; otherwise the next Launcher writes a Reason_File `interrupted` into the Incoming_Export and keeps the Run_Volume | Any phase |
| `error` | Any other unrecoverable error, including a record write failure (R12.14) | Any phase |

Every limit of the first rows (Iteration, Experiment, total time, rejected-Experiment, provider retry) has the same effect on the final state: no new AI_Provider call, no closing revision, and `finalHypothesisRevision` names the last revision that passed schema validation and Citation verification (R11.18).

If a startup check fails before the Run directory is used (invalid configuration, either start-gate input of `mayStartRun`, R15.11, R15.15, R8.6, R19.6), the Run does not start, no Run directory content is created, and an error is reported on standard error. The Run directory created by the Launcher remains empty.

Exactly one reason is recorded. The loop is sequential, so the first condition detected wins; the deadline is a clock check at every await point plus an `AbortController` that fires at the deadline, which bounds termination to the Run time limit plus the abort and seal time (R11.17, target 30 seconds).

### Counters (R8.10, R11.7, R11.9)

- `iterations` increases when an Iteration starts. `iterations <= iterationLimit` always.
- `acceptedExperiments` increases when the policy accepts an Experiment. If the count already equals the limit, further valid Experiments from the same response are recorded as `experiment_dropped` (reason `experiment_limit`), not evaluated by the policy, and not executed.
- `rejectedExperiments` increases for every policy reject and does not touch `acceptedExperiments`.
- Provider retries are counted per call. A `blocked` audit is not a retry.

### Identifiers (R22.2)

All identifiers other than the run id are counters: `hyp-<n>`, `clm-<nnnn>` (the counter written with 4 digits and leading zeros, for example `clm-0001`; assigned in order of appearance in the response), `clm-<nnnn>-r<revision>` (the Claim revision identifier, for example `clm-0001-r1`; the key of every Origin, Evidence and Approval query), `exp-<iteration>-<n>`, `evd-<n>`. A revised Claim keeps its `claimId` through `revises` (R4.10). The AI only ever sees ids after the orchestrator assigned them; the AI's own `localKey` is used only to map a response entry to an id.

---

## Evidence_Store

### Layout

The same tree exists in three places over the life of a Run: the Run_Volume (written by the runtime), the Incoming_Export (copy being verified) and the completed Run directory.

```
phoenix-run-<run-id>  (Docker named volume, mounted at /run/out/ in the runtime)
discovery/runs/.incoming/<run-id>/   (Incoming_Export; never a source of complete Runs, R12.24)
discovery/runs/<run-id>/             (completed Run; readers accept it only with marker + verified manifest)
  records.jsonl          one canonical-JSON record per line, hash-chained
  blobs/<sha256>         exact bytes: audited payloads (only when R2.2 allows the bytes), AI outputs
  manifest.json          Run_Manifest, written last by the runtime, not listed in its own artifacts
  COMPLETE               Completion_Marker: the SHA-256 of manifest.json; written last by the Launcher (export only)
  REASON.json            Reason_File: failing step or `interrupted` (incomplete Runs only)
discovery/runs/<run-id>.launcher.json  Launcher record next to the export: `removed_after_verified_export` or `kept_for_diagnosis`, and `volumeCleanup` (outcome and reason)
```

`COMPLETE` and `REASON.json` are written by the Launcher, are not Run artifacts, and are not listed in the Run_Manifest. The Launcher record is written beside the export, outside the Run directory, so `COMPLETE` stays the last file written inside it (R12.9, R12.20, R12.22). `discovery/runs/` is added to `.gitignore` during implementation (R12.12).

### Canonical JSON

`canonicalJson(v)`: UTF-8; object keys sorted by UTF-16 code-unit order (the order of RFC 8785); no whitespace between tokens; strings escaped with the shortest standard JSON escapes; integers in plain decimal; no `-0`; non-finite numbers rejected; lone surrogates rejected. Records use integers only. Floating numbers can appear only inside copied JSON values from requests and are written in the ECMAScript shortest round-trip form. `canonicalJson` is its own inverse on its image: `canonicalJson(parse(canonicalJson(v))) == canonicalJson(v)`.

### Hash chain

```
hash(n)  = SHA-256( canonicalJson( record(n) without "hash" ) )
record(n).prevHash = hash(n-1)        n >= 2
record(1).prevHash = "0" * 64         (genesis, R12.6)
```

Sequence numbers start at 1 and increase by exactly 1.

### Atomic write

1. Build the new line in memory.
2. Write all previous bytes plus the new line to `records.jsonl.tmp` in the same directory and `fsync` it.
3. `rename` over `records.jsonl` (atomic on the same file system), then `fsync` the directory where the platform supports it.
4. Blobs are written to `blobs/<sha256>.tmp`, renamed to `blobs/<sha256>`, and only then referenced by a record.

Whole-file rewrite is acceptable because records are small and few (the limits bound a Run to a few hundred records) and large content lives in blobs. A failed write leaves the old `records.jsonl`, so no partial record is visible; the store reports an unrecoverable error to the orchestrator (R12.14). A stale `*.tmp` file is reported as `unlisted` by verification. The runtime writes to a Linux-side named volume, not to a Windows bind mount (A9), so these steps run on a Linux file system. Whether the volume gives the `fsync` and rename guarantees assumed here is still **UNVERIFIED** and is measured in M1 (fault-injection test, Property 17).

### Append-only rules

- The API has `append` and `putBlob` only. A modify or delete request is rejected, the record is left byte-identical, and a `store_rejection` record names the attempt (R12.5).
- `setOrigin` on a stored Claim revision is always rejected and recorded with the component identity; the Origin stays byte-identical (R6.2). `appendEvidence` of kind `source` by any component other than `citation-verifier`, or of kind `experiment` by anything other than the rules of R6.6 and R6.7, or of any other kind, is rejected and recorded with the actor (R6.3, R6.15).
- The Evidence_Store has no function that reads or writes an Approval_Record, and the Run directory never holds one (R6.11, R12.3).
- Secret scan: before writing, the canonical record and its blobs are searched for the values of configured secret environment variables (length of 8 or more) and for configured secret patterns. A hit rejects the whole record and appends a `store_rejection` with the pattern id only (R12.13, R19.7).
- Exact received AI bytes go to a blob with a hash; any display escapes it as plain text (R17.8).

### Verification operation (read-only)

`verifyRunDirectory(dir)` works on any directory tree: a mounted Run_Volume, an Incoming_Export or a completed Run directory (R12.9):

1. If `manifest.json` is absent: failure with `incomplete: true` (R12.11). For a completed Run directory, a missing `COMPLETE` file is also `incomplete`.
2. Recompute the hash of every file listed in `artifacts`; report `modified` or `missing`.
3. List the directory; any file not listed, including `.tmp` files, is `unlisted`. The only exceptions are `COMPLETE` and `REASON.json` (and a Launcher record, which normally lies outside the directory).
4. Walk `records.jsonl`: check `seq` continuity, `prevHash`, recomputed `hash`, and that `chain.records` and `chain.lastHash` equal the manifest; report `chain_break` with the record id.
5. Check that each blob reference resolves to a listed blob.

It opens files read-only and never creates or modifies a file (R12.10).

**Bounded mode of the PowerShell verification (task 4.10, step B3a, 2026-11-27).** `Test-RunDirectory` of `discovery/tools/DiscoveryCommon.psm1` has an optional bounded mode for the approval-target check of step B3b. It is not yet used by any caller.
- **Default unchanged.** Without `-Bounded` the behavior, the six result fields, and the reasons are the existing ones: no limit, no link check. The Launcher calls are not changed and stay unbounded. `Test-CompletedRun` is unchanged and is not used by the bounded path. A limit, `-RejectReparsePoints`, or `-IncludeVerifiedData` without `-Bounded` is an argument error, and `-IncludeVerifiedData` also needs `-RequireMarker`.
- **Call for B3b.** `Test-RunDirectory -Path <dir> -Bounded -RequireMarker -RejectReparsePoints -IncludeVerifiedData`. `-Bounded` alone does NOT turn on the link check.
- **Read budget.** Every file that the verification reads (manifest.json, COMPLETE, records.jsonl, each listed artifact including the streaming hash) goes through one reader: one handle per file, closed in `finally`, 64 KiB chunks, the bytes counted as they are read (the length of the file is never trusted). Limits (int or long, 1 to Int64.MaxValue - 1, so no overflow): total 64 MiB of raw bytes per verification, manifest 4 MiB (the TypeScript `MAX_MANIFEST_BYTES`), COMPLETE 128 bytes (64 hex characters plus an optional CR LF is 66 bytes). The reader asks for at most one byte past the limit; that byte is counted as read and the verification fails (`file_too_large`, or `budget_exceeded` when the rest of the total is the smaller limit). A file that grows after a size check is therefore not read without limit. No partial hash or partial result counts as a success. 64 MiB is a budget of raw bytes read, not a limit on the memory of the process.
- **Enumeration.** A lazy walk over a stack of directories (no recursive listing first). Every entry, file or directory, valid or not, is counted when it is seen, before it is judged. A count equal to the limit passes, one more fails at once (`entry_limit`). Default 10,000 entries (the same number as the G2-C bundle walk; the Run contract itself has no entry limit). Depth: the direct children of the root are level 0, and a directory at a level of 16 or more fails (`depth_limit`), as the TypeScript `MAX_WALK_DEPTH` of 16. The unlisted-file check is unchanged; an unlisted file counts against the limit and is reported as `unlisted` within it.
- **Paths.** With `-RejectReparsePoints`: the root and every ancestor, every entry under the root, manifest.json, COMPLETE, records.jsonl, each artifact and its parent directories are refused when they are a reparse point (symbolic link, junction, mount point), and a directory where a file is expected is refused (`path_unsafe`). A link is never entered or opened. In the bounded mode an artifact path with a device name, a `:`, or a trailing dot or space is refused; the existing relative-path rule is unchanged.
- **Verified data.** `-IncludeVerifiedData` adds `VerifiedData`, which is `$null` unless the result is success AND COMPLETE equals the hash of the manifest bytes that were parsed. It then holds `ManifestSha256`, `Manifest` (parsed from those bytes), `MarkerMatchesManifest`, `RecordsBytes` (the bytes whose hash was checked against the manifest and that were chain-walked; read once), `ReadCounts`, `BytesRead`, `EntryCount`. manifest.json, COMPLETE and records.jsonl are each opened once. Nothing of it is printed; no CLI and no Launcher code uses it.
- **Failure result.** A crossed bound or an unsafe path returns `Incomplete = $true` with a fixed reason (`budget_exceeded`, `file_too_large`, `entry_limit`, `depth_limit`, `reparse_point`, `path_unsafe`, `read_failed`, `enumeration_failed`), `ManifestSha256 = $null` and no detail: no path, hash, or content.
- **Provisional limits (open item).** The limits are a restriction of the approval-target check, not of Run acceptance (R12.23). A valid Run can exceed them (for example a Run with many audited payloads near the 4 MiB payload ceiling can exceed 64 MiB in total) and is then refused as an approval target although the Launcher and the readers accept it. The values are provisional until measured against real Runs.
- **Residual risks.** The check and the open are separate steps: a replacement between them, a hard link, a `subst` or mapped drive, and an ancestor changed after the check are not detected; the time-of-check to time-of-use gap is reduced, not closed. The static tests that no other read path and no bounded option of the Launcher exist use the PowerShell AST; a dynamic call (`& $name`, `Invoke-Expression`, reflection) is not detected by them. The PowerShell and TypeScript acceptance are still not equivalent (no record-envelope schema check here; the known gap of `acceptRun` stays open).

**Run and Claim approval targets (task 4.10, step B3b, 2026-11-27).** `discovery/tools/ApprovalTargetResolver.psm1` (new, reads only) resolves `run:<run-id>` and `claim:<run-id>/<claim-revision-id>` for `Add-ApprovalRecord.ps1`. `ApprovalStore.psm1`, `DiscoveryCommon.psm1`, `ApprovalAnchor.psm1` and the record schema are unchanged; the existing `TargetResolver` bool contract of `Test-ApprovalCandidate` is used as it is.
- **Identifiers, before any file access.** The Run id must match the generated form `run-<yyyyMMddTHHmmssZ>-<12 lower-case hex>` over the whole text (`\A...\z`, so no trailing line feed; a real date and time; case-sensitive); `Test-RunIdFormat` of the Launcher is not used. The Claim revision id must match the generated form `clm-<4 or more digits>-r<n>` (`n` from 1, at most 64 characters). The command matches the `run:` and `claim:` text over the whole input, so a trailing line feed is refused as a bad target instead of being dropped. A gate target takes none of this.
- **Run directory.** Always the fixed `discovery/runs/<run id>` of the repository (`$PSScriptRoot/../runs`); the command has no parameter for another root (`-RunsRoot` exists only on the internal functions, for tests).
- **Bounded verification and verified data.** Each check makes exactly one `Test-RunDirectory -Path <dir> -Bounded -RequireMarker -RejectReparsePoints -IncludeVerifiedData` with the default limits of step B3a; there is no fallback to an unbounded verification, and the limits can refuse a valid Run as an approval target. A failed verification, a missing `VerifiedData`, or `manifest.runId` different from the target Run id refuses the target. Only `VerifiedData` is used (manifest hash, parsed manifest, records bytes); manifest.json and records.jsonl are not read again.
- **PowerShell representation of `RecordsBytes`.** The bytes reach the caller through an `if` expression in `Read-RunStream`, so PowerShell delivers them as an `object[]` of `[byte]` (a single `[byte]` for a one-byte file, `$null` for zero records), not as `byte[]`. The resolver accepts `byte[]` as it is, and an array only when every element IS a `[byte]`; it copies it once into a `byte[]` of the same length and order. No integer, string, or other value is converted; anything else is `verified_data_invalid`. `$null` is a Run verified with zero records in one of the two forms that the bounded verification accepts: (a) records.jsonl listed and present with 0 bytes, or (b) records.jsonl neither listed nor present, with `chain.records` 0 and `lastHash` genesis (the form the TypeScript writer produces for a Run without records). Both are zero records: a `run:` target resolves, a `claim:` target is refused (`claim_not_found`). A missing `VerifiedData`, a missing `RecordsBytes` property (strict mode: the check is refused), a listed but missing records file, and a failed bounded verification stay refusals. This is an adaptation to the representation, not a change of the verified data.
- **Records and Claims.** The verified records bytes are parsed line by line with `ConvertFrom-JsonStrict` (a duplicate key fails) for both target kinds. Every line must be a strict record envelope (exactly `schemaVersion` 1, `seq`, `id` `rec-NNNNNN` of its position, `kind` in `RECORD_KINDS`, `prevHash` equal to the previous `hash`, object `payload`, `hash`); a bad line refuses the Run, nothing is skipped. For a Claim target every `hypothesis_revision` record must carry 1 to 50 valid `payload.claims` entries (claimId, claimRevisionId = `<claimId>-r<revision>`, revision, optional predecessorRevision below revision, semanticSha256, object claim, aiStated with confidence and string openQuestions, origin `ai-inferred`), and the revision id must occur exactly once in the Run (a duplicate anywhere refuses). An earlier valid revision is a valid target; there is no "latest only" rule.
- **Manifest identity and the second verification.** `-ExpectManifestSha256` (optional, run and claim targets only, `\A[0-9a-f]{64}\z`; empty, malformed, or given with a gate target is refused before any Run is read) must equal the manifest hash in both verifications. Without it, the hash of the first verification is still kept. The first verification runs before the store is opened. The resolver handed to `Invoke-ApprovalStoreRequest` runs a second, independent bounded verification under the store mutex (after the anchor and chain check, before the final store comparison and the atomic write), re-resolves the Run and Claim, and requires the manifest hash of the first verification (and the expected hash). A bare success of the second verification is not enough. A refused target is `unresolved_target` with exit 1; the command prints one fixed code line `target_check: <code>` and no path, hash, or content.
- **Not done.** The manifest hash is not stored in the Approval_Record (no permanent binding of an approval to a manifest). The Gate path, `-Actor`, `-Supersedes`, the anchor, the chain, the final store comparison, and the atomic write are unchanged.
- **Residual risks.** The store mutex does not lock the Run: a change after the second verification and before the write, a replacement between the check and the open, a hard link, a `subst` or mapped drive are not detected. The limits are provisional. The PowerShell check validates the record envelope and the Claim entries, but not the full manifest schema or every payload schema, so its acceptance is still not equivalent to the TypeScript readers.

### Run_Volume and the Launcher export procedure (A9, R12.1, R12.17 to R12.24)

**Why a named volume.** The earlier design bind-mounted `discovery/runs/<run-id>/` read-write into the runtime. The Evidence_Store reopens and rewrites `records.jsonl` for every record. A reported WSL issue (https://github.com/microsoft/WSL/issues/41991) says that non-root writes on NTFS bind mounts can appear root-owned and cannot be reopened for append. That report is **locally unverified**: it has not been reproduced here, and the design does not rely on its truth. It only avoids the path that would be affected. During the Run, the runtime therefore writes only to a Docker named volume on the Linux side. The only bind-mounted write target after the Run is a one-shot copy destination that is written once and never reopened for append.

**Steps (all by the Launcher, on the host, in this order).** Locks: the conformance mutex was already released when the container stopped (R24.6); the Run lock stays held until step 11 ends. Steps 2 to 7 are `Invoke-RunExport`, which never removes a volume (see "Volume removal, the cleanup record, and abnormal ends" below).

| # | Step | Detail | On failure |
|---|------|--------|-----------|
| 1 | Stop the runtime | `docker stop`, then `docker kill` if needed; confirm with `docker inspect` that it is not running (R24.11). Read the RuntimeReport of a started Run, revoke the lease, release the mutex | Not an export failure; Run ends as `error`; the volume is kept |
| 2 | Create the export directory | Create `discovery/runs/.incoming/<run-id>/` only now (R12.18). Fail if it already exists (R12.2) | Reason_File (`create_export`); keep volume |
| 3 | Copy | Start a short-lived **helper container**: the pinned base image (already pulled for the toolchain), `--network none`, `--read-only`, non-root, `--cap-drop ALL`, no published port, the Run_Volume mounted **read-only**, the export directory mounted read-write, and nothing else. It copies the volume content to the export directory, then exits. The Launcher checks the exit code and removes the helper | Reason_File (`copy`); keep volume; the partial export stays in `.incoming/` and is never read as a Run |
| 4 | Verify on the host | The Launcher runs the verification operation (R12.9) on the export in PowerShell 7: file list against `manifest.json` (`modified`, `missing`, `unlisted`), SHA-256 of every listed file, hash-chain walk, chain count and last hash against the manifest. No file is modified | Reason_File (`verify`) with the mismatch list; keep volume |
| 5 | Write the Completion_Marker last | Write `COMPLETE`, containing the SHA-256 of `manifest.json`, as the last file written into the export. Nothing is written into the export after it | If writing fails: remove any partial `COMPLETE`, Reason_File (`marker`); keep volume |
| 6 | Move (convenience only) | Move `discovery/runs/.incoming/<run-id>/` to `discovery/runs/<run-id>/`. The design **does not assume** that this directory rename is atomic on Windows/NTFS through Docker Desktop (unmeasured, OD-3). Completion rests on step 7, not on the rename | If it fails: remove `COMPLETE` from wherever it is, Reason_File (`move`); keep volume |
| 7 | Re-verify the final location | Repeat step 4 on `discovery/runs/<run-id>/` and check that `COMPLETE` equals the SHA-256 of `manifest.json` | If it fails: remove `COMPLETE`, Reason_File (`final_verify`); keep volume. A half-moved directory is therefore reported `incomplete` by every reader |
| 8 | Write the provisional Launcher record | After step 7, or after the step that failed (a Run whose stop is not confirmed has no export). Write `<run-id>.launcher.json` by the atomic replace (in `discovery/runs/` for a `complete` export, else in `discovery/runs/.incoming/`) with `volumeDisposition: kept_for_diagnosis`, `volumeCleanup` = `pending` (reason `null`) when no keep reason of rules 1 to 5 applies, otherwise `kept` with that reason, and `containerRemoval: pending` | If the write fails: report it on the console and in the exit status; the container is kept (`evidence_not_saved`) and the volume is kept |
| 9 | Remove the Launcher's own runtime container | The existing rules of `Remove-OwnRunContainer` (task 2.23 and the end-of-start order of item 13 below) | If the container is not `removed` or `absent`: keep the volume (`container_not_removed`) |
| 10 | Remove the Run_Volume | `Remove-RunVolume`: only when every removal condition below holds. Plain `docker volume rm phoenix-run-<run-id>`, never `-f` or `--force` | If removal fails: keep the volume (`rm_failed`); the Run stays `complete` |
| 11 | Write the final Launcher record, release the locks | Replace the provisional record (same atomic replace) with the actual `containerRemoval`, `volumeDisposition` and `volumeCleanup`. `removed_after_verified_export` only after a successful `docker volume rm`. It is outside the Run directory, so `COMPLETE` stays the last file written there. Then release the mutex, the Run lock, and the input file handles (not while a container is unconfirmed stopped) | If the write fails: report it on the console; the Launcher does not end as `complete` (exit code 1, code `launcher_record_not_saved`); the provisional record, the verified final artifact and the volume state stay as they are |

A **complete** Run is exactly: a directory `discovery/runs/<run-id>/` with `COMPLETE`, whose content equals the SHA-256 of `manifest.json`, and for which the verification operation succeeds. The Launcher never presents any other state as complete (R12.21). An **incomplete** Run keeps its Reason_File (`REASON.json`: failing step, mismatch list, no secret) in the export directory. A Run whose Launcher was killed during the export is not resumed automatically: the next explicit start performs the leftover-container stop and writes a Reason_File `interrupted` (R24.12), and the volume is kept.

**Readers.** The Independent_Evaluator, the reproducibility check (R22.7), the replay (R22.4) and the report entry point call one acceptance function (R12.23): `COMPLETE` exists, its content equals the hash of `manifest.json`, and `verifyRunDirectory` succeeds; otherwise the Run is `incomplete`. They never read a Run_Volume, and never treat anything under `discovery/runs/.incoming/` as a Run (R12.24, R13.6).

#### Volume removal, the cleanup record, and abnormal ends (human decisions of 2026-11-26, G2-B1)

This subsection supersedes the former step 8 ("Remove the volume" inside the export) where they differ. No safety requirement is relaxed.

**Why the order changed.** `docker volume rm` is expected to refuse a volume that any container still references, a stopped container included. The former step 8 ran inside the export while the Launcher's own stopped container still existed, so a normal Run could not remove its volume. This is UNVERIFIED against real Docker: the fake Docker models the refusal, and a real-Docker confirmation belongs to task 4.18. The volume removal therefore moves behind the container removal. `Invoke-RunExport` does only steps 2 to 7. A switch such as `-DeferVolumeRemoval` that keeps the former behavior as a default is NOT adopted.

**End-of-start order (normative).**
1. Confirm that the runtime container is stopped (`docker stop`, `docker kill` if needed, `docker inspect`).
2. Read the RuntimeReport of a started Run.
3. Revoke the lease.
4. Export, verify, write `COMPLETE`, move, and verify the final location again (steps 2 to 7).
5. Save the provisional Launcher record.
6. Remove the Launcher's own runtime container (existing rules).
7. Remove the Run_Volume of a normal `run` Run when every condition below holds (`Remove-RunVolume`).
8. Save the final Launcher record.
9. Release the mutex, the Run lock, and the input file handles. When a container is not confirmed stopped, the process-wide retention of the locks and the input file handles (task 4.9-C2) is unchanged and takes precedence over every rule of this subsection.

**Removal conditions (all must hold).**
- (a) The profile is `run`.
- (b) The runtime stop is confirmed.
- (c) The export outcome is `complete`.
- (d) `Test-CompletedRun` succeeds again on the final location.
- (e) The provisional Launcher record was saved.
- (f) The container removal result is `removed` or `absent`. `absent` is accepted only when `docker inspect` reports that the container does not exist; any other inspect failure is not `absent`.
- (g) The Run_Volume exists, and its name, its role label (`run-volume`), its `phoenix.discovery.run-id` label, and its `phoenix.discovery.volume-kind` label (`run`) equal the expected values.
- (h) The RuntimeReport classification is `runtime_sealed_normal`, consistent, and `completeEligible`, and the runtime exit code is 0.
- (i) The Run reached the removal without a Launcher error code (the container stopped by itself).

The final Launcher exit code is NOT a condition. It is not known at this point, and (a) to (i) are the facts from which it is derived, so there is no circular reference. A probe volume, a Run whose stop is not confirmed, a failed or incomplete export, and an abnormal end are never removed. `docker volume rm` is never called with a force option. A volume that is already gone is never recorded as `removed`.

**Keep reason: one deterministic decision order.** The first rule that applies gives the `reason`.
1. `profile_probe`: the profile is `probe`.
2. `stop_not_confirmed`: the runtime stop is not confirmed.
3. `export_incomplete`: no complete export exists (the export failed, did not run, or the start ended before it, for example `volume_owner_failed`).
4. `final_not_verified`: the final location does not pass `Test-CompletedRun`.
5. `run_not_normal`: condition (h) or (i) does not hold.
6. `record_not_saved`: the provisional record was not saved.
7. `container_not_removed`: the container removal result is not `removed` or `absent`.
8. `volume_kind_mismatch`: condition (g) does not hold. This covers a name, role, `run-id` or `volume-kind` that differs, and every case where they cannot be confirmed (the inspect fails, or the volume does not exist). No separate code is added for a `run-id` mismatch.
9. `rm_failed`: `docker volume rm` failed after rules 1 to 8 were passed.

Rules 1 to 5 are decided before the provisional record is written; rules 6 to 9 afterwards. The order puts the facts that make the evidence unreliable before the facts about clean-up, and follows the order of the end-of-start steps. No raw Docker or runtime text is stored in the record.

**`volumeCleanup` in the Launcher record** (two fields, `outcome` and `reason`):

| outcome | reason | `volumeDisposition` | Meaning |
|---|---|---|---|
| `pending` | `null` | `kept_for_diagnosis` | Provisional record. The result of the removal is not known yet. `kept_for_diagnosis` is provisional here and does not guarantee that the volume exists |
| `removed` | `null` | `removed_after_verified_export` | `docker volume rm` of this volume has succeeded |
| `kept` | one of the nine codes | `kept_for_diagnosis` | A condition does not hold, or the removal failed |

The vocabulary of `reason` is closed: `profile_probe`, `export_incomplete`, `stop_not_confirmed`, `record_not_saved`, `container_not_removed`, `run_not_normal`, `final_not_verified`, `volume_kind_mismatch`, `rm_failed`. `volumeDisposition` keeps its two values. While `volumeCleanup.outcome` is `pending`, the `volumeCleanup` outcome takes precedence over `volumeDisposition` when the record is read. If the provisional record itself cannot be saved, `record_not_saved` may not be persisted: the failure is then reported on the console and in the exit status, and a record that does not exist is never treated as saved. The record of a probe says `kept_for_diagnosis` with `kept` / `profile_probe`; `Invoke-RunExport` still returns `probe_diagnostic_kept` to its caller, but this value is not written into the record (this supersedes the sentence on the disposition in "Probe diagnostic volumes" of the 2026-11-13 decisions; it never occurs in practice because a probe writes no Run_Manifest, so its export is always incomplete). The record of the probe of task 2.20 (kept unchanged) has `volumeDisposition: kept_for_diagnosis`, `volumeKind: probe-diagnostic` and `volumeRemoval: requires_human_approval`; all three fields, and `probeDiagnosticVolumesKept` of the next start, are still written for a probe. A probe volume is removed only by a human with approval, as before. The Launcher gains one closed result code, `launcher_record_not_saved` (exit code 1), for a final record that cannot be written.

**Abnormal ends (states A to G).** Everything below holds in addition to the existing contracts. No earlier Launcher record is repaired or rewritten, and no existing Run or volume is changed retroactively.

| State | Where the Launcher ended | Container | Run_Volume | Final artifact | Launcher record |
|---|---|---|---|---|---|
| A | after the provisional record, before the container removal | stopped, still there | kept | verified | `kept_for_diagnosis`, `pending` |
| B | after the container removal, before the volume removal | none | kept | verified | `kept_for_diagnosis`, `pending` |
| C | after the volume removal, before the final record | none | none | verified | a provisional `kept_for_diagnosis`, `pending` may remain; `pending` does not mean that the volume exists |
| D | the final record cannot be written | as decided before | as decided before | verified, not touched | the provisional record stays; reported on the console; the Launcher does not end as `complete` (exit code 1, `launcher_record_not_saved`); the volume is not recreated |
| E | export `complete`, runtime ended abnormally | removed under the existing safe rules | kept | kept if verified | `kept_for_diagnosis`, `kept`, `run_not_normal`; the abnormal end is still reported |
| F | the export fails | existing rules (kept when the evidence is not saved, may be removed when it is saved) | always kept | existing diagnostic evidence (Reason_File) | `kept_for_diagnosis`, `kept`, `export_incomplete` |
| G | the next start | leftover running containers are stopped as before | kept volumes are not touched | `Set-InterruptedRuns` skips every Run whose final location passes `Test-CompletedRun`; a final location that fails it follows the existing recovery | earlier records are not changed |

States A and B: the clean-up of the remaining container and volume needs human approval. States C and D: no new recovery or warning function is added, the verified final artifact is never changed, and the existing safe-write rule (atomic replace, previous content kept on failure) applies to the final record. An unconfirmed stop keeps the container and the volume, and the process-wide retention of the locks and input file handles (task 4.9-C2) takes precedence over states A to G. The existing rule for a failed export (container kept when the evidence is not saved) is unchanged. The first Mock Run `run-20261125T211958Z-c20981087346` and the old probe volume are not changed by this specification. The provisional record is written before the volume removal and the final record, so its `launcherResult` (for example `complete`) is a value computed at that time: it must be read together with `volumeCleanup` and with the final exit code of the Launcher. A final record that cannot be written turns a normal end (0) into exit code 1 with `launcher_record_not_saved`, and an end that was already an error keeps its own code.

**Why the host verifies, not the evaluator image (D18).** The check is a gate on the Launcher's own side and must not depend on the evaluator container, the Approval_Store mount or the Docker socket. PowerShell 7 already has `Get-FileHash` (SHA-256) and the Launcher's JSON handling. The cost is a second chain implementation, tested against the shared golden vectors. The evaluator re-verifies independently when it reads the Run.

**Tests (M4).** A positive control (a complete Run is accepted) and one negative case each for: missing marker, marker hash different from the manifest hash, one modified blob, one unlisted file, a missing listed file, a broken chain link, copy failure (helper made to fail), and a Launcher killed before step 5. The failure cases assert no `COMPLETE`, a `REASON.json` with the right step, the volume kept, and no Run accepted by any reader.

### Approval_Store (R23)

Human approvals of Claim revisions, Runs and Gates are stored apart from every Run, in a store that no AI process can write and that the runtime container cannot even see.

#### Location and form

| Property | Design |
|----------|--------|
| Location | `discovery/approvals/approvals.jsonl`, outside every `discovery/runs/<run-id>/` directory (R23.1, R12.16) |
| Format | JSON Lines, one canonical-JSON record per line (same canonical form as the Evidence_Store: keys sorted, no insignificant whitespace, UTF-8 without BOM) |
| Chain | Each record carries `seq` (starts at 1, +1, no gaps) and `prev_hash`. The first record has `prev_hash` = 64 zeros (genesis). `hash` = SHA-256 of the canonical JSON of the record without `hash` (R23.2) |
| Git | **Superseded by the user's decision of 2026-11-12 (see "Implementation decisions, batch 1", item 7): real approval data is NOT tracked by Git.** Earlier text, kept for history: the file is **tracked** by Git (not in `.gitignore`): it is small, text, and a hash chain is most useful when its history is kept. Run directories stay ignored (R12.12), so a target `run_id` may refer to a Run that exists only on the machine that made it. Rationales must not contain secrets; the human is responsible. The Kiro development agent never commits (steering) |
| Runtime access | **Not mounted** into `discovery-runtime` (R6.11 forbids reading it while payloads are built, and R23.3 forbids writing). The Independent_Evaluator and the `report` container mount it read-only. The AI_Sandbox never sees it |
| Writer | Exactly one: `discovery/tools/Add-ApprovalRecord.ps1`, run on the host (D13) |

#### Record formats

```json
{
  "type": "approval",
  "seq": 3,
  "prev_hash": "<64 hex>",
  "approver": "<1 to 100 characters, non-empty>",
  "timestamp": "2025-01-01T12:00:00.000+09:00",
  "target": { "kind": "claim_revision", "run_id": "<run id>", "claim_revision_id": "clm-0001-r2" },
  "decision": "approved",
  "rationale": "<1 to 2000 code points, at least one non-whitespace>",
  "recorded_by": "human",
  "supersedes": 2,
  "hash": "<64 hex>"
}
```

`target.kind` is one of `claim_revision` (needs `run_id` and `claim_revision_id`), `run` (needs `run_id`) or `gate` (needs `gate_id`). `supersedes` is present only on a correction or withdrawal (R23.12). Field names are snake_case here because R23 names them (`recorded_by`, `supersedes`); the example timestamp is a placeholder.

A second line type exists for refused tampering: `{ "type": "store_rejection", "seq", "prev_hash", "reason", "attempted_seq"?, "hash" }`. It is appended only when a caller asks to modify or delete a stored record (R23.2, C11). It carries no approval content and is ignored by status derivation.

The defined Gate identifiers are fixed by this design from Requirement 21 and 18.20. The command rejects any other `gate_id` (R23.7):

| `gate_id` | Source | What the approval allows |
|-----------|--------|--------------------------|
| `start-implementation` | R21.19 | Start of M0 to M5 implementation |
| `container-runtime` | R20.11, R21.17 | Container-based Node.js runtime and build/test runs |
| `override-draft` | R21.17 | Drafting `infra/docker-compose.discovery.yml` |
| `override-apply` | R18.20 | Applying the override (changes `reverse-proxy` membership) |
| `install-kiro-cli` | R21.14 | Installing Kiro CLI on the host (if ever needed) |
| `m6-start` | R21.10 | Start of M6 |
| `m7-start` | R21.10 | Start of M7 |
| `transmit-source` | R21.11 | Transmitting the Source_Bundle to a named AI_Provider. The rationale must name the AI_Provider and the manifest hashes it covers; the command cannot check that, so the Launcher's gate check compares the hashes at Run start |
| `m0-checkpoint-exception` | R21.20 | Start of M3 only, while the M0 checkpoint (0.14) is open and after the M2 acceptance condition is met. Not an approval of `start-implementation`, not a past start instruction (R21.19), and not a meeting of the M0 acceptance condition; never carried over to M4 or later. The rationale must name R21.20 and `requirements.md=<sha256> design.md=<sha256> tasks.md=<sha256>` of the approved files; the read-only check `discovery/tools/Test-M3StartGate.ps1` (module `MilestoneGate.psm1`) compares them |
| `m4-start-exception` | R21.21 | Start of M4 only, forward-looking, while the M0 checkpoint (0.14) and the task 0.13 are open, after the M3 acceptance condition is met and with the commit `0d695ed567ca9c02e59def2e3b28bbe9af7d3772` as an ancestor of the checked-out commit. Not an approval of `start-implementation`, not a past start instruction (R21.19), not a meeting of the M0 acceptance condition, not a closing of 0.13 or 0.14, and no approval of any earlier operation; never carried over to M5 or later. The rationale must name R21.21, `m3-commit=<40 hex>`, and `requirements.md=<sha256> design.md=<sha256> tasks.md=<sha256>` of the approved files; the read-only check `discovery/tools/Test-M4StartGate.ps1` (module `MilestoneGate.psm1`) compares them at the start of M4 and also requires a valid `override-apply` approval whose named SHA-256 equals the current Discovery_Override |

Approval applies to the single action presented (R21.12). A Gate approval is therefore consumed by humans reading the latest record, not by a time window; a withdrawal is a superseding record with decision `rejected` or `needs_changes`.

#### Host-side command

| Choice | PowerShell 7 script `Add-ApprovalRecord.ps1`, run by the human on the host. It never runs in the runtime container |
|--------|-----------------------------------------------------------|
| Why not Node.js in a container run by the human | The store would need a read-write mount into a container, and the timestamp would come from the container clock, which can drift from the host on Docker Desktop (R23.5 asks for the host clock). The A2 rule (no Node.js on the host) also rules out the host-run Node.js option |
| Why PowerShell | The project already runs its host tooling in PowerShell (`tests/legacy-sample/`, the conformance runner) and the Launcher is PowerShell 7 anyway. It reads the host clock directly, can hold a Windows named mutex for the append, and needs no mount |
| Cost | A second implementation of canonical JSON and SHA-256 chaining exists (PowerShell, here) next to the TypeScript reader (evaluator and `report`). The records contain only strings and integers, which keeps canonicalization small. Shared **golden vectors** (a data file of records with their expected canonical bytes and hashes) are used by both test suites, and the TypeScript `ApprovalReader.verify()` re-checks every chain the PowerShell command wrote |

Parameters (all mandatory except `-Supersedes` and `-AnchorPath`; there is no default and no environment fallback for any of them, R23.5):

```
Add-ApprovalRecord.ps1 -Approver <string> -Decision <approved|rejected|needs_changes>
                       -Target <claim:<run-id>/<claim-revision-id> | run:<run-id> | gate:<gate-id>>
                       -Rationale <string> -Actor <human|kiro-development-agent>
                       [-Supersedes <seq>] [-AnchorPath <absolute path of an external anchor file>]
Add-ApprovalRecord.ps1 -Verify [-AnchorPath <absolute path of an external anchor file>]
```

- `-Actor` is a mandatory `ValidateSet`; a missing or other value is rejected under R23.7. The command sets `recorded_by` to the declared actor and cannot authenticate it: it records a declaration (see the residual risk below).
- There is no `-Timestamp` parameter. The command sets the timestamp from the host clock in ISO 8601 with offset (`[DateTimeOffset]::Now`) (R23.5).
- **Target resolution (R23.7).** `run:` must name a directory under `discovery/runs/` that exists. `claim:` must name an existing Run directory and a `claim_revision_id` that occurs in a `hypothesis_revision` record of that Run's `records.jsonl` (read-only parse on the host). `gate:` must be in the table above. A target that does not resolve is rejected. Resolution reads the Run directory but never writes it.
- **Validation (R23.7).** Every rule of R23.1 and R23.7 is checked before anything is written. On any failure the command prints each missing or invalid field by name on stderr, leaves the store byte-identical (it validates before taking the file), and exits with a non-zero status.
- **Supersedes (R23.12).** `-Supersedes <seq>` must name an existing record of `type` `approval`, with the same `target`, that no later record already supersedes. The new record must carry all mandatory fields and pass every other check. The superseded record stays in the chain, unchanged and readable.
- **Concurrency (R23.13).** The command holds a Windows named mutex `Local\ProjectPhoenixApprovalStore` (wait up to 10 seconds; failing to get it is an error and a non-zero exit, nothing written). Under the mutex it reads the last record, builds the new record (`seq` = last + 1, `prev_hash` = last hash), writes the whole new content to `approvals.jsonl.tmp` in the same directory, flushes it, and atomically replaces the file (`File.Replace`). Two concurrent invocations get distinct `seq` values and valid links, because the second one reads the file after the first has replaced it. A failed write removes the temp file, prints an error, exits non-zero, and is never reported as stored. A stale `.tmp` is reported by verification.
- **Verify (R23.9).** `-Verify` opens the file read-only, recomputes every link and hash, and reports each mismatch with `seq` and kind `modified`, `missing` or `chain_break`. It exits 0 only if there is no mismatch. The TypeScript `ApprovalReader.verify()` performs the same check for the evaluator and the `report` container. Verification without an external anchor cannot detect removal of trailing records (M1 review resolution 7); a zero exit status then means "no mismatch in the records present", not "the store is complete".
- **Modify or delete.** The human-facing command has no modify or delete parameter. A request to modify or delete a stored record can only arrive as a request with the operation `modify` or `delete` at the store layer (see "Store-layer request interface"); it is refused and a `store_rejection` line is appended (R23.2). A hand edit of the file is not a request; `-Verify` finds it and reports it (read-only).

**External anchor for the Approval_Store (R23.14, task 4.10, step B2).** Decided and partly implemented on 2026-11-27 (reading side only). Item 11 of the M1 review resolutions is answered as follows; what stays open is listed at the end.
- **Where it lives.** One small file outside the repository, at an absolute path that a human names with the optional `-AnchorPath` of `Add-ApprovalRecord.ps1` (an append and `-Verify`). There is no default path, no environment variable, and no mandatory use. A path inside the repository, a relative path, a UNC or device path, a path that is not in normalised form (`..`, `/`, doubled separators, trailing dot, 8.3 short name, alternate data stream), a path with a junction or symbolic link in any component, and anything but a regular file are refused. Being outside the repository says where the file is. It does not say who can write it or whether its content is true. The storage and its access rights are the human's responsibility.
- **Who writes it.** A human only. No product code creates, changes, or deletes an anchor, and none is planned in this step (no `Set-ApprovalAnchor`). Not the AI, not the loop, and not the Kiro development agent on its own initiative.
- **When it is updated.** When a human decides to, after an append that the human wants to protect. Between a successful append and the anchor update the newest records are not protected (see scope).
- **Format.** UTF-8 JSON, exactly `{"seq":N,"hash":"<64 lower-case hex SHA-256>"}`: both keys, no other key, no duplicate key, `seq` a JSON integer from 1 to 2^53-1, `hash` a string of 64 lower-case hex characters, nothing after the object but JSON white space, no byte order mark, at most 4096 bytes (checked before the read, and the read itself stops at 4097 bytes). Nothing is converted implicitly (a string `"1"`, `1.0`, `1e0`, `true`, upper-case hex are all refused). The same two fields are the object that `-Anchor` of `Test-ApprovalStore` and `Get-ApprovalStoreAnalysis` has accepted since task 2.25; that contract is unchanged.
- **Comparison rule.** Unchanged from R23.14: the record with the anchored `seq` must be present (otherwise `missing`) and its `hash` must equal the anchored hash (otherwise `modified`). The anchor may name an `approval` line or a `store_rejection` line. Records after the anchored one are allowed; an append after the anchor is accepted.
- **No fallback.** If `-AnchorPath` is given and the anchor cannot be used, the verification is not ok (`-Verify` exits 2) and an append is refused as `anchor_rejected`, with one fixed code: `anchor_path_invalid`, `anchor_path_in_repository`, `anchor_path_reparse_point`, `anchor_not_found`, `anchor_not_regular_file`, `anchor_unreadable`, `anchor_too_large`, or `anchor_malformed`. The path, the content, the hash, and the text of an exception are never printed. The store is not changed, and no `store_rejection` line is written for a `modify` or `delete` request (the same as for a damaged chain). The anchor is read under the store mutex for an append; `-Verify` does not take the mutex, as before.
- **Scope of the protection (what the report says).** Without an anchor: only the internal consistency of the records present (`TailTruncation` is `not_checked`, the note says that the store is not claimed complete). With an anchor that matches: the chain up to and including the anchored record, and removal of records at or below it (`TailTruncation` is `checked_to_anchor_only`, replacing the earlier value `excluded_by_anchor`, which could be read as "no tail was removed"; `AnchorSeq`, `RecordsAfterAnchor`, and `AnchorStatus` are added to the result). Records after the anchored one: internal consistency only. Not detected: removal of records after the anchor, a rollback to an older valid state that still contains the anchored record, and an edit of the store together with the anchor. The trustworthiness of the anchor itself depends on the independent storage that the human keeps it in. `recorded_by` stays a declaration.
- **Guarantee range of the path check.** The path is checked first and the file is opened afterwards. A component replaced by a link between the two steps is not prevented. A hard link, a mapped or substituted drive, and an alias of the repository that the string comparison cannot see are not detected. An anchor read that way is still only accepted with the exact format, and it only matches if its hash equals the hash of the stored line.
- **Store identity before the write.** Under the store mutex the file is read once for verification and read again immediately before the atomic replace. A store that was created, deleted, or changed in between (a missing file and an empty file are different states) is refused as `store_changed` (`store_created`, `store_deleted`, `store_modified`) and is not overwritten. The window between this comparison and `File.Replace` is not closed, and a process that does not take the mutex, or runs in another Windows logon session, is not stopped by it.
- **Human procedure.** (1) Run `-Verify` without an anchor and check that it passes. (2) Read the `seq` and `hash` of the record to protect from the store file (a read-only look at the last line; today no command prints them, and adding one is a separate approval). Check them yourself. (3) Create the anchor file outside the repository, in a place whose access rights you control. (4) Never replace an anchor with an older one. (5) After a later append that you want to protect, update the anchor yourself. (6) Run `-Verify -AnchorPath <file>` to compare. Remember: between an append and the next anchor update the tail is unprotected; a simultaneous edit of store and anchor is not detected; `recorded_by` is a declaration, not an authentication.
- **Still open in task 4.10.** The anchor is optional and is not wired into the Launcher gate check (`Get-ApprovalGateStatus` takes no anchor); `run:` and `claim:` target resolution (step B3); a human-facing command that shows the last `seq` and `hash`; making the anchor mandatory for any use. Residual risks stay `unresolved`: the tail after the anchor, the unprotected interval after an append, the human's storage of the anchor, and the `recorded_by` declaration.

**Staged delivery.** The command is delivered in two parts. Part 1 (task 2.25, M2) is needed before the override can be applied (R18.20) and before the Launcher gate check can pass: target kind `gate:` only, all validations, chain, atomic write under the store mutex, `-Supersedes`, the store-layer request interface with the refusal of `modify` and `delete` requests, `-Verify`, and a read function for the Launcher that returns the latest decision per Gate. A `run:` or `claim:` target is rejected as unresolvable, which is what R23.7 requires while no Run exists. Part 2 (task 4.10, M4) adds target resolution for `run:` and `claim:` and the external anchor (resolution 11 of the M1 review). Until the anchor exists, `-Verify` and the Launcher read function report only that no mismatch exists among the records present (R23.14), tail truncation is not detected, and `recorded_by` is a declaration that the command cannot authenticate. Both limits are residual risks with status `unresolved`; the Launcher gate check is a backstop, not a replacement for the procedure. The command never writes a real record on its own initiative (R23.8), and its tests use a temporary store.

#### Store-layer request interface (OD-7, C11)

R23.2 speaks of requests to the Approval_Store that modify or delete a stored record, and R23.7 of new records that are invalid. The two are told apart by the operation of the request, which the store layer receives explicitly, and not by command-line flags.

The Approval_Store has one write path: the PowerShell module `discovery/tools/ApprovalStore.psm1`. Its function `Invoke-ApprovalStoreRequest` takes a request with an operation and is the only code that opens `approvals.jsonl` for writing (a static test checks this).

| Operation | Meaning | Outcome |
|-----------|---------|---------|
| `append` | Add a new Approval_Record. A correction or withdrawal is an `append` with `supersedes` (R23.12) | Valid: the line is appended (`stored`). Invalid under R23.7: refused (`invalid`), every violated field named, the store is byte-identical, no line is added, non-zero exit |
| `modify` | Change a stored record | Refused (`refused`): a `store_rejection` line with the fixed reason `modify_refused` is appended, with `attempted_seq` when the request names a sequence number that exists; stored lines are unchanged; non-zero exit |
| `delete` | Remove a stored record | The same, with the fixed reason `delete_refused` |
| any other value | Not a request the store understands | Refused (`invalid`), byte-identical, no line, non-zero exit |

Entry points. They are thin; none opens the store itself.
- `Add-ApprovalRecord.ps1` is the human-facing command. Its parameters stay as designed (approver, decision, target, rationale, actor, optional `-Supersedes`, and `-Verify`). It builds an `append` request. A static test checks that it declares no parameter for modify or delete.
- A test harness reaches the store layer the way a real caller does. The reachability of the `modify` and `delete` refusals is verified first through a script that exists for the tests only (`tests/discovery-loop/ApprovalStoreRequestHarness.ps1`), which reads one JSON request document and calls `Invoke-ApprovalStoreRequest` in a child `pwsh` process. It is not a general-purpose command, it is not used to write the real store, and nothing mounts it. Whether a general request front end is added later is open: **the human reviews the C11 design again before task 2.25 is implemented** (reservation of 2026-11-12; the `-RequestFile` command proposed earlier is not approved).

Rules of the store layer:
- The chain is verified before any write, a rejection line included. If verification fails, nothing is written (the file stays byte-identical), the failure is reported with the kind and the sequence number (R23.9), and the exit status is non-zero. A damaged chain is reported and not extended.
- The reason of a `store_rejection` line is one of the fixed strings above. Nothing from the request is copied into the line, so a rejected request cannot carry text into the store. The line shape is unchanged from M1 (no schema change); the M1 reader ignores such lines for the Approval status.
- Every write, a rejection line included, takes the store mutex and uses the atomic replace of the host-side command.
- `store_rejection` lines take a sequence number and are part of the chain. The external anchor (R23.14, task 4.10) covers the last sequence number and the last-record hash including such lines.
- Residual risks (status `unresolved`): a rejection line has no timestamp and no actor, so it cannot tell who made the request; the number of rejection lines is not limited.

Verification: unit tests of the function for every row of the table, and process-level tests that start `pwsh -File` on a temporary store for `Add-ApprovalRecord.ps1` and for the test harness and check exit status, messages, and the bytes of the store, including: a `modify` and a `delete` request sent through the test harness leave every stored line byte-identical and append exactly one `store_rejection` line; an invalid `append`, through `Add-ApprovalRecord.ps1` and through the test harness, leaves the whole file byte-identical; an `append` on a damaged chain writes nothing.

#### Approval status (R6.9)

For a target, the Approval status is `none` if no `approval` record has that target, otherwise the `decision` of the record with the highest `seq` among them. A superseding record always has a higher `seq` than the record it supersedes, so the "latest for its target" rule of R23.12 holds by construction. The status depends only on the Approval_Store, never on Origin or Evidence. A Claim revision has its own target; a new revision has no records and so has status `none` (R6.14).

#### Who can and cannot write

| Actor | Can write the Approval_Store? | Why |
|-------|-------------------------------|-----|
| Runtime AI, AI_Provider, Mock_Provider, AI_Sandbox | No | No mount, no Docker socket; AI schemas have no approval field (R23.4) |
| Loop_Orchestrator and every runtime package | No | No write function exists; the directory is not mounted (R6.11, R23.3). The test suite checks both, with a positive control that the host command can write |
| Independent_Evaluator, `report` container | No | Read-only mount |
| Human, running the host command | Yes | Supplies every value |
| Kiro development agent | Only when it runs the command with values the human stated explicitly; `recorded_by` is then `kiro-development-agent` (R23.8) | Never on its own initiative, never from a spec, design or task approval |

AI output that contains approval-like content (a field or text that claims an approval) is not stored as an approval: the strict gate discards it, no Approval_Record is created, and `ai_content_discarded` is recorded with the field name and no value (R23.6, R6.16).

**Residual risk, stated plainly.** The command cannot prove who runs it or whether `-Actor human` is true. If the Kiro development agent were to run it with `-Actor human`, no mechanism here would catch that. The protections are the explicit-values rule of R23.8, the visible `recorded_by` field, the Git history of the tracked file, and the human reading the output. Hash chaining detects later edits, not a false declaration at write time.

---

## Mutual Exclusion between the Run and the Conformance Runner (R24)

### Why a lease exists

The conformance runner (`evaluation/runner/Invoke-GroundTruthEvaluation.ps1`) holds the Windows named mutex `Local\ProjectPhoenixGroundTruthEvaluation`, acquired with `WaitOne(0)`; if it cannot get it, it prints a message and exits with status 2 before it touches the Legacy_App. The runner is not changed. A Windows named mutex lives in the host kernel. **The runtime container cannot observe it.** So the mutex can only be held by a host process, and the container needs a different, observable signal that the host process is still alive and still holds the locks. That signal is the Run_Lease with its heartbeat.

### Launcher (`discovery/tools/Start-DiscoveryRun.ps1`, PowerShell 7)

PowerShell 7 is chosen because it can own a .NET `Mutex` in its own process, and a Windows named mutex is released by the operating system when its owner process ends, however it ends (R24.10). Node.js on the host is excluded (A2). The Launcher is the only supported way to start the runtime container (R24.7).

| Lock | Mechanism | Why |
|------|-----------|-----|
| Conformance mutex | `[System.Threading.Mutex]` named `Local\ProjectPhoenixGroundTruthEvaluation`, `WaitOne(0)` | The same object the runner uses, so the runner needs no change and exits with 2 while a Run holds it (R24.4) |
| Run-vs-Run lock | An **exclusive file handle** on `discovery/locks/discovery-run.lock`, opened with `FileShare.None`, zero wait (fail at once if another process holds it) | Chosen over a second named mutex because the `Local\` namespace is per logon session, so two Launchers started from two sessions would not exclude each other, while a file handle does. The OS closes the handle when the process ends, there is no "abandoned" state to handle, and no extra object has to be kept consistent. Cost: one lock file on the host disk (not mounted into any container) |

**Scope of the guarantee (A11, R24.16, R24.19).** The `Local\` named-mutex namespace belongs to one Windows logon session. The exclusion between the Run and the conformance runner therefore holds for **one host and one logon session only**. A conformance runner or a Launcher started from another logon session, another user or another host is not excluded. The Run-vs-Run file handle does exclude two Launchers across sessions on the same host (it is a file lock), but that does not extend the mutex guarantee. This single-session scope is documented as a residual risk with status `unresolved` in the documentation, the Run_Manifest `residualRisks` and the open decisions. (amended 2026-11-27, task 4.7 step A3) The Run_Manifest entry is the identifier `mutual_exclusion_single_session_scope` (seventh item of `residualRisks`, see item 10 of the access-denial design); it states the scope only and measures nothing.

**Abandoned mutex (A12, R24.17, R24.18).** A previous owner that ended without releasing the mutex leaves it abandoned. The next `WaitOne` then returns the mutex to the caller and raises `System.Threading.AbandonedMutexException` in .NET; the caller owns the mutex. The Launcher catches that exception and handles it as a start-attempt failure, not as a normal acquisition:

1. start no Experiment and no runtime container for this attempt, create no Run_Volume, issue no lease;
2. release the mutex and any Run-level lock it holds;
3. report `conformance_mutex_abandoned` and exit non-zero;
4. leave recovery to the **next explicit start**, which (holding both locks) performs the leftover-container stop and writes the Reason_File `interrupted` for the affected Run (R24.12).

The existing conformance runner (`evaluation/runner/Invoke-GroundTruthEvaluation.ps1`, not changed by this spec) calls `$runLock.WaitOne(0)` with no `try`/`catch` and no handling of the abandoned state. By reading the script, an abandoned mutex raises `AbandonedMutexException` at that call, before the health check and before any scenario, so it would run no scenario. This is a **reading of the script, not a measurement**: the exit status (2 or an error exit) and the absence of any request to the Legacy_App are measured in test (d) (open item 20). If the measurement shows that a scenario ran, the finding is reported and the runner is not changed by this spec (R24.18).

The Launcher keeps the work on the main thread. A .NET mutex must be released by the thread that owns it, so no runspace or thread job is used to hold it or to run the heartbeat.

```mermaid
sequenceDiagram
  autonumber
  participant H as Human
  participant LA as Launcher (host, owns the locks)
  participant D as Docker
  participant RT as discovery-runtime
  H->>LA: Start-DiscoveryRun
  LA->>LA: gate check: Approval_Store verifies, override-apply is approved
  LA->>LA: take Run lock (file handle, zero wait)
  LA->>LA: take conformance mutex (zero wait)
  alt a lock is unavailable
    LA-->>H: exit non-zero: run_lock or conformance_mutex. No Run_Volume, no Run directory, no lease, no container
  end
  alt mutex acquired in the abandoned state
    LA-->>H: release locks, conformance_mutex_abandoned, exit non-zero. No volume, no lease, no container
  end
  LA->>D: recovery: stop and remove leftover containers by label, confirm stopped
  LA->>LA: write Reason_File interrupted for old Runs without manifest, keep their volumes
  LA->>D: create Run_Volume phoenix-run-run-id (fails if volume or export dir exists)
  LA->>LA: write lease directory: lease.json, heartbeat, then nonce
  LA->>D: create container (docker create, not started), inspect mounts
  LA->>LA: write isolation-attestation.json into the lease directory
  LA->>D: docker run start, network phoenix-discovery-lab
  loop every 1 s while the container runs
    LA->>LA: increment heartbeat counter (write temp, rename)
    LA->>D: poll container state
    RT->>RT: lease check before each request, watcher every 500 ms
  end
  Note over LA,RT: Normal end or error end
  LA->>D: stop container, confirm it is not running
  LA->>LA: revoke lease (write revoked, remove heartbeat)
  LA->>LA: release the conformance mutex (container is stopped)
  LA->>LA: export, verify, marker last, remove volume (Run lock still held)
  LA->>LA: release Run lock (after export ends: complete or incomplete)
```

**Lock timing (R24.6, R24.11).** The conformance mutex is held from before the Run_Volume is created until the runtime container has stopped (confirmed by `docker inspect`) and the lease is revoked; it is then released. The Run-level lock is held until the export has ended with the outcome `complete` or `incomplete`. The export does not touch the Legacy_App, so releasing the mutex before it is safe for the conformance runner, while a second Run cannot start until the export is done. Since 2026-11-26 the Run-level lock is held until the last Launcher step has ended: the export, the removal of the Launcher's own container, the removal of the Run_Volume (when its conditions hold), and the final Launcher record.

#### Testable structure of the Launcher (tasks 2.18, 2.23)

- **One Docker entry point.** Every call of the Docker CLI goes through a single function, `Invoke-DockerCli`. Unit tests replace it with a fake that records its calls, so no test needs a Docker daemon, and a test can assert that no real `docker` process was started. Real Docker is used only in the steps that name it (2.20, 4.16, 4.18) and only after the approvals named there.
- **Lock acquisition as a function, not as an option.** `Enter-DiscoveryLocks` takes the mutex name and the lock file path as arguments. The script entry point calls it with the fixed constants `Local\ProjectPhoenixGroundTruthEvaluation` and `discovery/locks/discovery-run.lock`. The script has no command-line parameter, environment variable, or configuration value that changes either, so a mistake in a Run command cannot remove the exclusion from the conformance runner. A static test checks that the entry point has no such parameter and contains the exact constants.
- **Tests use a test-specific mutex name.** Launcher unit tests (2.23) call `Enter-DiscoveryLocks` with a name such as `Local\ProjectPhoenixTest-<random>`. The type is the real `System.Threading.Mutex`, not a mock, so the abandoned-state behavior is real; only the name differs, so these tests cannot disturb a conformance run. They are not the evidence for R24.13(a), (b), and the runner side of (d, abandoned), which need the built-in real name. That evidence comes from the runner measurement of task 2.22 and the lock tests of tasks 5.14 and 5.15, each run only with user confirmation while no conformance run is active.
- **Image selection.** A Run starts only the `discovery-runtime` image. Any other image is a probe, allowed only through the probe profile of task 2.20 after OD-12 is resolved; the Launcher record names the image digest and marks the start `probe`; a probe never counts as a Run and is refused for a real Run. The decisions of 2026-11-13 (run id, exit codes, probe profile, helper images) are recorded under "Implementation decisions, batch 1 (2026-11-13)" at the end of this document.

#### Runtime-side lease watcher and adapters (task 2.15)

The state function of the watcher is pure: its input is a view of the lease directory (`lease.json`, `heartbeat`, `revoked`) and a monotonic clock, and its output is `LeaseState` with one of the reasons in the table below. The `heartbeat_stale` rule uses only the runtime's own monotonic clock ("the counter value has not changed for the staleness window", default 4 seconds). The Node.js `LeasePort` adapter reads `/run/lease/` read-only and never writes it, and checks before the Run and before every request. The Node.js `HttpPort` adapter sends only to the address accepted by the address check and honors the time limits and the `AbortSignal`. Both adapters use Node.js built-ins only and expose no file-write, process, Docker, or Git operation. Property 34 and the unit tests of 2.17 run the state function with a fake clock and the adapters against a temporary directory and a local fake server. The start-up rule, the treatment of read failures, and the settings are defined in "Lease timing" below and take precedence over the 4-second default named here.

#### Run_Lease (R24.7, R24.9)

The lease is a directory `discovery/leases/<run-id>/`, mounted read-only at `/run/lease/` (a directory mount, because replacing a single mounted file by rename would break the mount).

| File | Content | Written |
|------|---------|---------|
| `lease.json` | `{ "run_id", "launcher_pid", "launcher_start_ticks", "nonce_sha256", "issued_by": "launcher" }` | Once, before the container is created |
| `heartbeat` | A counter (decimal integer), incremented by the Launcher every 1 second; write to a temp file, then rename in the same directory | Every second |
| `revoked` | Created by the Launcher at revocation. Its presence makes the lease invalid | At the end of the Run |
| `isolation-attestation.json` | The Launcher's `mount_inspection` result for the created container | Before the container starts |

The random 128-bit nonce is held by the Launcher and passed to the container in the environment variable `PHOENIX_LEASE_NONCE` together with `PHOENIX_RUN_ID`. It is not a secret (it protects against a stale or copied lease directory, not against an attacker in the container). The runtime accepts the lease only if `lease.json` parses, `run_id` equals `PHOENIX_RUN_ID`, `SHA-256(PHOENIX_LEASE_NONCE)` equals `nonce_sha256`, `revoked` does not exist, and the heartbeat counter has **changed** within the staleness window.

The runtime measures staleness with its own monotonic clock: "the counter value has not changed for 4 seconds". It never compares the Launcher's timestamps with its own clock, so host/container clock drift cannot invalidate a live lease or keep a dead one alive. The Launcher renews every 1 second and the runtime watches every 500 ms (defaults; the bounds are fixed in "Lease timing" below).

`LeaseState.reason` and what the runtime does:

| Reason | When | Runtime action |
|--------|------|----------------|
| `missing`, `malformed`, `run_mismatch`, `nonce_mismatch`, `revoked` at **start** | Container started without a valid lease | Refuse to start the Run, exit non-zero, no request to the Legacy_App, no Experiment record (R24.9) |
| any reason, mid-run | Lease becomes invalid while a Run is in progress | Abort any in-flight request, start no next Experiment, record the remaining Experiments `not_executed: lease_unavailable` (and an Experiment with requests already sent as `aborted: lease_unavailable`), stop with termination reason `lease_unavailable` (R24.15, R9.5), write the Run_Manifest if it can, exit non-zero |
| `heartbeat_stale` mid-run | The Launcher stopped renewing | As above, with termination reason `launcher_killed` (R11.16, R24.12), because the Launcher process is the only thing that stops renewing |

`launcher_pid` and `launcher_start_ticks` are recorded for diagnosis. The container cannot verify a host PID, so "bound to the Launcher process" means: only that process renews the heartbeat, and the Run stops when it stops.

#### Lease timing (OD-7, C8-A to C8-E)

This section supersedes the fixed values of the paragraphs above (the 4-second default, the 500 ms watch interval, and the start-up check). The earlier range proposals (heartbeat interval up to 5000 ms, staleness up to 30000 ms) are withdrawn: with the rule S >= 3 H they would allow a stop time far above the 10 seconds of R24.12.

**Settings.**

| Symbol | Meaning | Default | Range |
|--------|---------|---------|-------|
| H | `heartbeatIntervalMs`: the Launcher increments the counter at least this often | 1000 ms | 500 to 2000 ms |
| P | watch interval of the runtime | min(500, H / 2) | fixed by this formula |
| S | `staleAfterMs`: no change of the counter for this long makes the lease stale | 4000 ms | 3 H to 6000 ms |
| D | measured propagation delay, the largest round trip seen in the measurement of task 2.27 | none until measured | measured |
| A | budget to abort an in-flight request, record it, and exit | 2000 ms | fixed |
| J | allowance for the Launcher's timer and scheduling jitter | 250 ms | fixed |
| U | hold limit for an indeterminate reading | S / 2 | derived |

Three rules are checked, with the measured D, by the Launcher before it starts a Discovery Run and by the runtime when it starts. A failure refuses the start (non-zero exit, `lease_timing_invalid`, no Run_Volume, no lease, no container; the runtime sends no request and writes no Experiment record):

1. S >= 3 H (at least two missed beats are tolerated).
2. S >= H + 2 P + D + J (a healthy Launcher is never judged stale).
3. S + P + D + A <= 10000 ms (a killed Launcher is detected and the Run stopped inside the 10 seconds of R24.12).

With the defaults, rule 2 allows D up to 1750 ms and rule 3 up to 3500 ms, so D <= 1750 ms. If the measured D is larger, S must be raised, but never above 6000 ms and never so far that rule 3 fails; if that is impossible the 10-second requirement cannot be met on that machine and the Launcher does not start Runs. The runtime clock is a monotonic clock (`MonotonicClock { nowMs(): number }`, injected); the wall-clock `Clock` is not used.

**Source of H and S (2026-11-16).** H and S are NOT run configuration keys. The single source is the Launcher: `Get-LeaseSettings` in `discovery/tools/LeaseTiming.psm1` (H = 1000 ms, S = 4000 ms), validated by `Test-LeaseTimingRules` and by the lease-timing record `discovery/config/lease-timing.json`. Its `settingsSha256` must equal the hash of the current settings; otherwise the Launcher refuses with `lease_timing_invalid` before any Run_Volume exists. The Launcher writes the values into `lease.json` (`heartbeat_interval_ms`, `stale_after_ms`) and passes the measured propagation delay D as the environment variable `PHOENIX_LEASE_D_MS`. The runtime builds its timing with `checkLeaseTiming(settings, D)` from `DEFAULT_LEASE_SETTINGS` of `packages/verifier` (a second definition that must equal the Launcher's) and takes D from the environment. The lease watcher compares that timing with `lease.json`; any difference is `malformed` with the cause `timing_differs`, which fails closed. Validation duties: the Launcher validates before the volume exists, the runtime validates at start-up and while running, and the lease watcher validates `lease.json` against its own timing.

**Start-up liveness proof.** Before the first request of a Run, the runtime must see the counter change. It reads `lease.json` (it must parse, name `PHOENIX_RUN_ID`, carry the hash of `PHOENIX_LEASE_NONCE`, and carry the same H and S as the runtime's own timing, see "Source of H and S" below), checks that `revoked` does not exist, reads the counter c0 and the time t0, and polls every P until a read shows a value greater than c0. If no change is seen within S of t0, the lease is `heartbeat_stale` and the Run does not start; no request has been sent. A healthy Launcher increments within H, so the proof takes about H + D + P (about 1.5 to 2.5 seconds with the defaults, and it scales with H); a stopped Launcher cannot produce a change, so no value of S lets a stopped Launcher pass, and a copied or old directory is also stopped by the nonce.

**Running rule.** The lease is valid if and only if the content of `lease.json` is the content checked at start (compared by hash), `revoked` does not exist, and less than S has passed on the monotonic clock since the poll that first saw the current counter value.

**Counter.** The counter starts at 1 and the Launcher only increases it. A value lower than the last value seen is `malformed` (integrity violation); an equal value is "no change".

**Read results.** Each read has one of three results: ok, absent (the file does not exist), or error (any other failure, including an unparsable value).

| File | absent | error |
|------|--------|-------|
| `revoked` | not revoked | indeterminate |
| `lease.json` | `missing` | indeterminate (a changed content is `malformed`) |
| `heartbeat` | no observation | no observation |

"No observation" is neither a change nor a failure: the staleness time keeps running and ends the lease only when S is reached.

**Hold.** When the synchronous check before a request finds an indeterminate reading, it repeats the reading up to 3 times, 100 ms apart. If the reading is still indeterminate, the request is held: it is not sent, and it is not failed. The check is repeated every P. The hold ends when the reading becomes determinate (then the normal rules apply) or when U has passed since the first indeterminate reading; then the lease is `unreadable`, the Run ends with the termination reason `lease_unavailable`, and R9.5 decides between `not_executed` and `aborted` for the Experiment. Time spent on hold counts toward the per-request and per-Experiment time limits (R9.14). The mapping of reasons to termination reasons is unchanged: `heartbeat_stale` gives `launcher_killed`; every other reason, `unreadable` included, gives `lease_unavailable`. A request is never sent while the reading is indeterminate, so a transient failure delays a request and never lets one through. The residual race between the last check and the sending of one request is bounded by the watcher (P) and the abort of that request.

**Launcher duties.** The Launcher writes `lease.json` (with `heartbeat_interval_ms` and `stale_after_ms` added to the fields above), then writes the counter 1 at once, and then increments it by 1 at intervals of at most H, scheduling each beat from the previous one so that delays do not accumulate. It never writes a smaller value. It counts the beats that were later than H + J and records the count in the Launcher record. At the end it writes `revoked` first and then removes `heartbeat`. The lease directory is kept after the Run for diagnosis (`discovery/leases/` is not tracked by Git).

**No Discovery Run without a measured D.** The Launcher starts a Discovery Run only if `discovery/config/lease-timing.json` is a valid measurement record. The validation module belongs to task 2.18 and recomputes everything; it trusts nothing in the file except the measured numbers. A record is valid only if: `kind` is `lease-timing-measurement` and `schemaVersion` is 1; the hash of the settings (H, P, S, A, J) in the record equals the hash of the settings of this start; the recorded Docker server version equals the current one; the propagation phase has at least 300 beats and a maximum round trip D; the start-up phase has at least 10 healthy trials that passed and at least 5 trials with a stopped writer that were all refused with no request; the kill phase has at least 10 samples and every sample is at most 10000 ms; and the three rules hold with D. Otherwise the Launcher exits non-zero with `lease_timing_unmeasured`, creates no Run_Volume, no Run directory, no lease, and no container. The gate applies equally to the probe profile of task 2.20. The SHA-256 of the record used is written to the Launcher record of the Run. It is not written to the Run_Manifest, so the M1 schema is unchanged. The record has to be measured again when the settings or the Docker server version change.

**What the record proves, and what it does not.** `lease-timing.json` is an observation record, not a guarantee. It states the date; the conditions (the settings H, P, S, A, J and their hash, the Docker server version, the operating system and Docker details as reported by Docker, the probe image digest, the kind of mount of the lease directory, and the numbers of beats and trials); and the largest values observed (the round trip D, the 99th percentile, the largest gap between two observed changes, and the largest kill-to-stop time), with their sample counts. A valid record means only that a measurement under these conditions was done and that its numbers meet the rules. It does not prove that a Run on another machine, with another Docker version, with other settings, or under a heavier load stops within 10 seconds. Neither the Launcher output, the Launcher record, the Run_Manifest, nor any report may claim a verified stop time beyond the recorded conditions; they say "measured under <conditions>, maximum observed <value>, not verified for other environments". A change of the settings or of the Docker server version invalidates the record (the gate). Other changes of the environment are not detected and are a residual risk.

**Lease timing measurement (not a Discovery Run).** The measurement has its own entry point, `discovery/tools/Measure-LeaseTiming.ps1` (task 2.27), and cannot be started through `Start-DiscoveryRun.ps1`. The Launcher cannot write the record.

| | Discovery Run | Lease timing measurement |
|---|---------------|---------------------------|
| Entry point | `Start-DiscoveryRun.ps1` | `Measure-LeaseTiming.ps1` |
| Legacy_App, Test API, lab network | Used | Never touched; the container has `--network none` |
| AI provider, Experiments, Payloads | Used (Mock or real) | None |
| Conformance mutex | Held | Not taken (no Legacy_App access) |
| Run-versus-Run lock | Held | Held, so that a measurement never overlaps a Run |
| Run_Volume, `discovery/runs/` entry, Run_Manifest, Evidence records | Created | None created |
| Container | `discovery-runtime` image, label `phoenix.discovery.role=runtime` | Toolchain image, label `phoenix.discovery.role=lease-measure` (the Run recovery of R24.12 does not touch it) |
| Lease directory | `discovery/leases/<run-id>/` | `discovery/leases/measure-<id>/` (read-only in the container) and `discovery/leases/measure-<id>-ack/` (read-write) |
| Output | Run records and export | `discovery/config/lease-timing.json` only |
| Approval | Gates of the Run | User confirmation of each execution |

The container mounts only the lease directory (read-only), the acknowledgement directory (read-write), `packages/` (read-only), and the `node_modules` volume (read-only); it has no repository root, no `evaluation/`, no `legacy/`, no `.env`, no Docker socket, and no environment secret. It runs the lease watcher module of task 2.15 unchanged, plus a small harness that acknowledges every change it observes. Phases:

1. **Propagation.** The host writes the counter at the interval H for at least 300 beats. The container writes an acknowledgement file for every new value. The host records the time from writing a value to seeing its acknowledgement. The largest such round trip is D; it is an upper bound of the one-way delay because the clocks of host and virtual machine are never compared. The reader side also records the largest gap between two observed changes (check of rule 2 against real jitter).
2. **Start-up proof.** At least 10 starts of the container with a healthy writer must pass the proof; at least 5 starts with a stopped writer must be refused with zero requests (counted by a fake HTTP port in the harness).
3. **Kill to stop.** At least 10 trials: the host starts the writer as a separate process, starts the container, waits for the proof, kills the writer process (`Stop-Process -Force`), and measures with the host stopwatch the time until the container is no longer running. Every sample must be at most 10000 ms.

**Acceptance of the 10-second requirement.** The requirement of R24.12 is not met by the formulas alone. It is accepted in two steps. Step 1 (M2): a valid record, with every kill sample at most 10000 ms. Step 2 (M4 and M5): the same measurement with the real Launcher and the runtime image (tasks 4.14 and 4.19), and the lock tests of R24.13(e) (task 5.15). Until step 1 is done the status of the 10-second stop is **UNVERIFIED**, and no Discovery Run starts.

**Verification (Property 34).** The property is run over generated settings (H, S, P inside the ranges and the three rules), a fake monotonic clock, and scripted beat sequences: a healthy writer (beats at most H apart, delays up to D, jitter up to J) is never judged invalid at start or while running; a writer that stops is judged invalid no later than S + P (+ D) after its last visible change, and a writer that was already stopped at start never passes the proof and no request is sent; a counter decrease is `malformed`; transient read failures shorter than U never end the Run and never let a request through; an indeterminate reading for U ends the Run as `lease_unavailable`.

**What Property 34 does and does not establish (decision of 2026-11-12).** "A healthy writer is never judged invalid" is a property **of the test model**: beats at most H apart, delays at most D, jitter at most J, a monotonic clock that does not pause, and checks that are not further apart than the model allows. It is not an unconditional guarantee for the real environment: D is the maximum of a finite sample, and host load, sleep, `docker pause`, or a stalled Launcher fall outside the model. In those cases the lease may be judged stale although the Launcher is alive, which is the safe direction. The priority of the design is the other property: **when the lease is invalid, indeterminate, or cannot be read, no new HTTP request is sent.** That holds by construction (a request is sent only after a check answered `valid`, an invalid state is latched, a failing check is treated as `unreadable`, an indeterminate reading is held), not by the timing model. What remains is the race between the last check and the sending of one request, bounded by the watcher interval P and by the abort of the request in flight. The 10-second stop stays UNVERIFIED until task 2.27.

**Residual risks (status `unresolved`).** D is the maximum of a finite sample, not a bound; the delay under heavy host load is not measured. Sleep or hibernation of Windows and `docker pause` stop the beats and end the Run as `launcher_killed`, which is the safe direction. The window of the "Honest window" paragraph remains until step 2 is done.

### Normal end, error end, kill

1. **Normal or error end.** The Launcher stops the container (`docker stop`, then `docker kill` if needed), confirms with `docker inspect` that it is not running, only then revokes the lease, and only then releases the mutex (R24.11). It then runs the export (Evidence_Store, Run_Volume procedure) and releases the Run lock last, after the export ended as `complete` or `incomplete` (R24.6). If anything in the Launcher throws, a `finally` block runs the same sequence, and a failure of the export never skips the lock release.
2. **Launcher killed.** The OS closes the file handle and releases the mutex immediately (a mutex whose owner is killed is abandoned, see above). The heartbeat stops. The runtime sees a stale counter after 4 seconds, aborts and exits, so the container is not running within 10 seconds (R24.12). The runtime writes its manifest with `launcher_killed` if it still can. The Run_Volume stays; nothing is exported or removed.
3. **Next Launcher start.** It takes both locks with zero wait first. If the mutex is returned in the abandoned state, it stops as described under *Abandoned mutex* and the **following** explicit start continues. Once it holds both locks normally, it stops containers carrying the label `phoenix.discovery.role=runtime`, confirms they are stopped, and, for every Run_Volume that has no verified completed export, writes a Reason_File `interrupted` into `discovery/runs/.incoming/<run-id>/` (creating it if needed), keeps the volume, and writes no Completion_Marker (R24.12). Then it creates a new Run_Volume. This is the order required by R24.12 (note C9): stopping containers before holding the locks could stop the container of a live Run owned by another Launcher.

**Honest window.** Between the kill and the runtime's detection (about 4 to 5 seconds, plus Docker file-change propagation, UNVERIFIED, OD-3) the mutex is already free but the container may still send a request. A conformance runner started in that gap would not be stopped by the mutex. The window is bounded by the staleness setting and is accepted as a residual risk until a measurement shows its real size. A new Launcher is not affected, because it stops the leftover container before it creates a Run.
Superseded in part: the window is bounded by S + P + D (see "Lease timing"), D is measured by task 2.27, and no Discovery Run starts without a valid measurement record.

### Interim until the Launcher locking exists (R24.1 to R24.3, R9.6)

Before the mechanical lock exists, concurrent use of the loop and the conformance runner is prohibited by procedure. Integration tests of earlier milestones (the Legacy_App is touched in M2) run only after the human states that no conformance run is active. Any Run started in that mode records `mutualExclusion.mode = "attestation"` with the approver identity and an ISO 8601 timestamp with offset, stated by the human. The Launcher accepts that mode only until its locking is implemented and tested, and then rejects it. This is an attestation by a person, not a measurement.

MVP completion requires the mechanical lock and the test plan below (R21.18, R24.3).

### Test plan for R24.13 and R24.14 (real named mutex, no mock, no external AI)

The tests are PowerShell 7 scripts in `tests/discovery-loop/` in the style of `tests/legacy-sample/`. They use the real Launcher, the real conformance runner script (unmodified), the real named mutex, and a lease-probe container (the runtime image with an entry point that runs only the lease watcher module and waits), so a long-running "Run" is available without an AI provider. A full Mock Run is tested separately in M4. This table is the acceptance plan (tasks 5.14 and 5.15, plus the runner measurement of 2.22) and uses the real mutex name. The Launcher unit tests of task 2.23 use a test-specific mutex name through `Enter-DiscoveryLocks` (see "Testable structure of the Launcher") and are not counted as this evidence.

| Case | Setup | Expected result |
|------|-------|-----------------|
| (a) | Start a Launcher so that a "Run" holds the locks. Start `Invoke-GroundTruthEvaluation.ps1` unmodified | Runner exits with status 2, prints its message, runs no scenario (no request to the Legacy_App is observed) |
| (b) | A helper process holds the mutex. Start the Launcher | Non-zero exit, message names `conformance_mutex`, no new directory under `discovery/runs/`, no new Run_Volume, no new lease directory, no container with the runtime label |
| (c) | One Launcher holds the Run lock. Start a second Launcher | Non-zero exit, message names `run_lock`, no new Run directory, no new Run_Volume, no container |
| (d) | Three variants: normal end, error end (the container is made to exit with an error), `Stop-Process -Force` on the Launcher | In each, a new helper process gets both locks within 10 seconds (an acquisition in the abandoned state counts as acquired), the runtime container is not running, and a runtime started with the old lease directory refuses to start |
| (d, abandoned) | After the kill variant: the mutex is abandoned. (1) Start the Launcher. (2) Separately, start the unmodified conformance runner against the abandoned mutex | (1) No Experiment, no runtime container, no Run_Volume, the mutex is released, message `conformance_mutex_abandoned`, non-zero exit; a following explicit start performs the leftover stop and writes the `interrupted` Reason_File. (2) The runner runs no scenario (no request to the Legacy_App is observed); exit status 2 or an error exit is accepted (R24.18). The observed status and message are recorded, because this behavior is unmeasured |
| (e) | Same variants, with timestamps logged | Normal and error end: the container-stop confirmation is logged before the lock release. Kill: no container with the runtime label is running 10 seconds after the kill |
| R24.14 | Static check of the test scripts | They use `System.Threading.Mutex` with the real name; no mock mutex type appears |

Further unit-level tests (Vitest) cover the lease watcher module: states `missing`, `malformed`, `run_mismatch`, `nonce_mismatch`, `revoked`, `heartbeat_stale`, and a fake monotonic clock for the 4-second rule. A fault-injection test checks that an invalid lease before a request means no `HttpPort.send` call.

### Limits stated honestly

1. The runtime cannot observe the mutex. The lease is a stand-in signal that the Launcher, which does own the mutex, is alive.
2. The window described above is real until measured.
3. Bind-mount change propagation for the lease directory on Docker Desktop for Windows is **UNVERIFIED** (OD-3). If propagation is slow, the staleness setting must be raised or the 10-second target is missed; task 2.27 measures it, and no Discovery Run starts without a valid measurement record ("Lease timing").
4. The conformance runner's behavior on an abandoned mutex is **UNVERIFIED** and observed in test (d, abandoned). It is read from the script (`WaitOne(0)` with no handling) as "throws, runs no scenario", which is not a measurement.
5. The Launcher protects against concurrent use by itself and the unmodified runner. It does not stop a person from calling `docker compose` or `docker run` by hand; that path is outside the supported way (R24.7) and is covered by the procedure.
6. The guarantee covers one host and one Windows logon session only (A11, `Local\` namespace). Exclusion across sessions, users or hosts is not provided and is a residual risk with status `unresolved`.

---

## Payload_Auditor

The Payload_Audit checks the **content of what is sent**. It is not evidence about the runtime's access rights; that is a separate verification (see Isolation).

### What is audited

The Loop_Orchestrator serializes every request as a `PayloadEnvelope` in canonical JSON:

```json
{
  "schemaVersion": 1,
  "kind": "hypothesis_revision",
  "instruction": { "templateId": "revise-v1", "sha256": "<hash of the fixed text>" },
  "parts": [
    { "partId": "p1", "type": "source_file", "path": "legacy/src/utils.php", "sha256Lf": "<hash>", "text": "..." },
    { "partId": "p2", "type": "hypothesis_revision", "recordId": "rec-000007", "recordSha256": "<hash>", "content": { } },
    { "partId": "p3", "type": "experiment", "recordId": "rec-000012", "recordSha256": "<hash>", "content": { } }
  ]
}
```

`auditPayload` parses the exact bytes to be sent and runs the checks in a fixed order. All checks run even after a failure so the record lists every outcome. The audited bytes are stored as a blob with their hash (R2.2) only when checks A05, A06, A07 and A08 all passed; otherwise the bytes are withheld and only the hash, the outcomes and the reason codes are recorded (R2.2 exception: R2.12 and R19.2 take precedence; a check that did not run counts as not passed).

| Id | Check | Requirement |
|----|-------|-------------|
| `A01` | Audit configuration loaded: canaries, decoys, fingerprints and allowlist are present and non-empty | R2.9 |
| `A02` | Envelope is canonical, strictly parsed, and has no undefined field | R2.7 |
| `A03` | Composition: every part is a `source_file`, a stored artifact of this Run (`hypothesis_revision`, `experiment`, `observation`, `comparison`), or the fixed instruction text. A stored part's content must hash to the record in the Evidence_Store (`lookupRecord`), and the part type must equal the `kind` of that record (`hypothesis_revision`, `experiment`, `observation`, `comparison` are record kinds of the envelope). A record whose kind is missing, empty or different is not a pass: `record_kind_unverified` or `record_kind_mismatch` blocks | R2.7 |
| `A04` | Source files: each part's `sha256Lf` equals the Source_Bundle manifest, and the full set, order and count match | R2.6 |
| `A05` | Paths: each `path` field is an exact path of the INTERSECTION of the allowlist of the audit configuration and the allowlist of the context (a path in one list only is refused; an empty intersection refuses everything, detail `allowlist_intersection_empty`). No string outside `source_file` text contains a configured restricted path prefix (the `evaluation/` locations and `discovery/approvals/`), looked for in the string itself, in its NFKC form and in each layer of percent decoding (up to 3), each folded for case and `\`. This search is the only use of normalization and decoding: the allowlist test stays an exact string comparison. A lone `%` in ordinary text is plain text. An escape sequence that is not valid UTF-8 (`path_encoding_invalid`) and an encoding that needs a fourth pass (`path_encoding_ambiguous`) block, naming only the position of the string (`restricted_path_encoding:<n>`) | R2.5 |
| `A06` | Canary and decoy: none of the configured values occurs anywhere in the bytes. A match is reported by identifier | R2.4 |
| `A07` | Fingerprints: no n-gram hash of a restricted file occurs in the payload tokens | R2.8 |
| `A08` | Secrets: no value of a configured secret environment variable occurs in the bytes | R19.7 |
| `A09` | Hash binding: the transmitted bytes hash to the audited hash (checked again by the provider and by the verification wrapper of `createProvider`). Input that cannot be bound to a hash is blocked here with a fixed detail: `shared_array_buffer` (memory that another thread can change), `not_bytes`, `input_changed`. The other checks are `not_run` for such input | R2.3, R2.9 |

`A06` and `A07` scan the whole payload, including `source_file` text, because a canary must never occur anywhere. `A03` and `A04` make sure that the parts of a payload are only content that already exists in the Run, so a payload cannot carry content from outside.

### Audited request: runtime guarantee, single use, and audit violation (task 3.4)

The type brand of `AuditedRequest` is a compile-time label and proves nothing at runtime. The guarantee is made by `packages/ai-client` itself:

- **Registry.** An `AuditedRequest` is valid only if the object is a key of a module-private `WeakMap` that only `auditPayload` writes (after a `pass`). A cast, an object spread, `Object.create`, `structuredClone`, or a request made by another copy of the package (it has its own map) is refused as `not_audited`, even when its hash is right.
- **Bytes.** `auditPayload` copies the input first and audits the copy. The registry holds its own copy; the request object is frozen and its `bytes` getter returns a new copy on every read. Input backed by `SharedArrayBuffer` is blocked (A09, `shared_array_buffer`).
- **Single use.** A request can be sent once. The check and the mark "used" run synchronously before the first `await` of `complete()`, and they happen even if the signal is already aborted or the provider fails or times out. A retry (R3.8) therefore needs a new audit: the same bytes can be audited again and give a new request.
- **Wrapper.** `createProvider` returns every provider wrapped by one verification wrapper. Before the provider runs it refuses `not_audited` and `already_used`, marks the request used, recomputes the SHA-256 of the held bytes (`hash_mismatch`) and compares the public fields with the audited state (`state_inconsistent`). It does not depend on what an individual provider checks. The raw providers, their factories and the registry are not exported from the package entry, and the package `exports` map admits only `"."`.
- **`audit_violation`.** A refusal returns `{ reason: 'audit_violation', detail, violation }`; the provider was not called. `detail` is a fixed text and `violation` has kind and hashes only. It is not one of the failure classes of R3.8: the Loop_Orchestrator must not retry it, must not count it against the retry limit of R11.10, and stops the Run with the existing termination reason `error` (R11.15), recording the violation. No new termination reason is needed. (A separate reason such as `audit_integrity_violation` would need a change of R11.16 and of the Run_Manifest schema; it is not proposed.)
- **Limits.** The default limits are 4 MiB and 32 levels of JSON nesting (approved). `AuditContext.limits` may only tighten them: the ceiling equals the default, a value above it is cut back to it, and a value that is not a positive safe integer is ignored, so a malformed limit never switches a limit off. An input over a limit is blocked (A02 `size_exceeded` or `depth_exceeded`, the later checks `not_run`) without being scanned. The spec defines no upper bound for a payload, so none is invented; raising the ceiling needs a spec decision. Open point for M4: the envelope adds 3 levels (object, parts array, part object) above the content of a stored record, so a stored record at the 32-level parse limit of R17.6 would give a payload of 35 levels and be blocked by the default; decide the ceiling when real payloads are measured (the 7 allowlisted source files total about 20 KB, so 4 MiB is far above the Source_Bundle).
- **Audited bytes.** `auditedBytes` is returned only when A05, A06, A07 and A08 all passed, for a `pass` and for a `blocked` result alike. A failed or not-run check among them withholds the bytes (`bytesWithheld`); the hash, the checks and the reason codes are always returned.
- **Hand-over to M4 (the Loop_Orchestrator is not part of M3).** An `audit_violation` is never retried and is not counted against the retry limit; the Run stops at once with the existing termination reason `error` (R11.15); the detail code (`violation.code`) tells it from an ordinary provider failure; no payload content goes into any log or record; the three events are recorded as separate facts: the audit passed (an `AuditedRequest` exists), the request was consumed (the guard marked it used), and the provider was really called (only after the guard accepted it).
- **Fail closed without exceptions.** `auditPayload` never throws: a failure outside a single check (a hostile `cfg` or `ctx`, for example a getter that throws) gives `blocked` with every check `not_run` and A09 `fail` (`internal_error`), no request, no bytes. For a source file that the Source_Bundle manifest does not list, A04 records its position (`extra_source:<n>`) or, when the configuration can redact sensitive values, its path.
- **Not protected.** Malicious code in the same process that can reach module internals. AI output is never executed as code, so this is accepted.
### AI response gate (task 3.8)

`gateResponse(kind, bytes, limits, validator)` in `packages/ai-client` is the only way a provider response becomes data. It never throws. The validator is a port (`SchemaValidatorPort`, the shape of the validator of `packages/discovery-loop`), because ai-client must not depend on discovery-loop; the Loop_Orchestrator (M4) supplies it. Order of the checks:

1. **Size** (R17.3): over `maxResponseBytes` (default 262,144) is rejected before any parsing (`size_exceeded`, with the limit).
2. **Strict parse** (R17.5, R17.6): JSON only, UTF-8, no BOM, depth at most 32 (fixed), no duplicate key, safe numbers (`invalid_utf8`, `invalid_json`, `depth_exceeded`, `duplicate_key`, `unsafe_number`).
3. **Canonical form**: a parsed value that cannot be written as canonical JSON (a lone surrogate, a number outside the safe range) is rejected (`not_canonicalizable`), because no later record could hold it.
4. **Counts** (R17.2, R17.4), before the schema: Claims, Citations per Claim, Experiments per response, requests per Experiment, bytes of a request body (the UTF-8 length of its canonical JSON; `requests` and `stateChecks` alike). A limit is an integer of at least 1; an invalid or unknown configured value is an error and no default replaces it (`resolveResponseLimits`). A response over a count is rejected whole with the limit, the value and the observed number (`count_exceeded`).
5. **Discard of authority-like names** (task 3.10; C1, R4.11, R4.16, R4.17, R6.16, R23.6), for the two Hypothesis kinds only: from each Claim of `claims`, the properties whose direct name is authority-like are removed, before the schema check. A name is authority-like if, after conversion to lower case and deletion of every `_` and `-`, it equals `origin`, starts with `evidence`, ends with `evidencestatus`, or starts with `approv` (the broad matcher of item 10, a superset of the reserved names `origin`, `evidence`, `evidence_status`, `approval`, `approved`). Only the direct properties of a Claim are looked at: not a nested property, not a property of the Hypothesis or of the response, not an Experiment. The removal works on a copy, drops the value, adds or changes nothing, and so cannot widen what the closed schema allows: the remainder is validated as if the removed properties had never been there, an undefined field that is not authority-like still rejects the whole response, and a Claim that is invalid for another reason stays rejected. No notation beyond case and `_` and `-` is folded (fullwidth letters, invisible characters, spaces and dots are not): such a name is not removed and rejects the whole response. The accepted result lists what was removed (`discarded`: the index of the Claim, the JSON pointer `/claims/<i>`, the name only if it is a short identifier-like name that may contain `-`, otherwise `<key>`, and the rule that matched) and never a value; the orchestrator writes it as an `ai_content_discarded` record (the `path` and `name` fields of that record), and no value the AI gave for Origin, Evidence_Status or approval is used or kept: the Origin of a stored Claim revision is always assigned by the orchestrator, and any Evidence_Status comes from independent verification only. A rejected response reports no removal, because nothing of it is used. The gate has no interface to the approval store.
6. **Schema** (R4, R7): `hypothesis-proposal` for the two Hypothesis kinds; for `experiment_generation` the provisional envelope `{ "experiments": [ ... ] }` and then `experiment` for each Experiment. A field that the schema does not define rejects the whole response (`undefined_field`, R17.6), also inside an Experiment. Any other schema failure of an Experiment rejects only that Experiment (R7.4); the others are kept, and none accepted is a valid answer (R7.8, R11.14). Any other schema failure of a Hypothesis rejects it whole (`schema_violation`, R4.8).

A rejection holds no text and no parsed value of the response: only the reason, the limit, issue codes with sanitized paths (an array index, or a short identifier-like name; any other key is written `<key>`), the size and the SHA-256 of the received bytes, and `failedCall: true` (R17.9). The caller stores the exact received bytes (R17.8) and never passes a rejected response to a later request. `toolCallLike` is set when an undefined field has a name that starts like a tool, function, action, command, exec, shell, bash, invoke or call; the response is rejected anyway, because an undefined field is rejected. Text that talks about commands, paths or markup is data: nothing in the gate evaluates, executes or interprets it. `toInertText` makes text safe to display (markup characters to entities, control and bidirectional characters to visible escapes).

`gateProviderResult(kind, result, limits, validator)` joins this to `AiProvider.complete`: an accepted response is `accepted`; a provider error (`error`, `timeout`, `unmatched_request`, `tool_call_detected`, `undeterminable`) is a `failed_call` and never reaches the gate; a rejected response is a `failed_call` with reason `unparseable` (R3.8); a failed call may be retried only with a NEW Payload_Audit, counts against the retry limit, and ends the Run with `provider_failure` when the retries are exhausted (R3.9, R4.9). An `audit_violation` is a different outcome (`audit_violation`, not retryable, `stopRun`): it is not a failed call and not counted. `tool_call_detected` is a failed call with `toolCall: true` for the orchestrator to record (R16.7); the detection of a tool-call event in the output of the Kiro CLI is the task of the Kiro_CLI_Provider (M6), because the model output that reaches the gate has no events.

Decisions (human, at the acceptance of task 3.8 and before tasks 3.9 and 3.10): (a) an undefined field anywhere rejects the whole response; any other schema failure of an Experiment rejects that Experiment only; a failure outside the Experiments (the envelope, or a Hypothesis) rejects the whole response. (b) The effective limit is the smaller of the configured limit and the fixed bound of the schema (50 Claims, 5 Citations per Claim, 10 requests per Experiment): a configured limit above a bound never raises it, and what is beyond the bound shows as `schema_violation`. The envelope has no schema bound, so the configured number of Experiments applies. (c) The static check of expressions that do not parse (R4.8) is done when the Loop_Orchestrator accepts a Hypothesis (M4), not by the gate. (d) The authority-like names are removed at the top level of a Claim before the schema check (step 5, task 3.10), and elsewhere they stay undefined fields that reject the whole response. A value that cannot be written as canonical JSON rejects the whole response also inside a property that would be removed (the stricter reading). (e) The envelope `{ "experiments": [ ... ] }` is provisional and is fixed in M4. (f) The nesting depth is counted with the outermost object or array as level 1; 32 levels are allowed, 33 are rejected (R17.6). (g) Accounting of failed calls: the rejection of a whole response is one failed call (R17.9); the rejection of a single Experiment is recorded as `experiment_invalid` and is not a failed call, also when every Experiment of an otherwise valid response is rejected; what the orchestrator does when no Experiment can be adopted is decided in M4. Property 21 is tested in `packages/discovery-loop/test/responseGate.property.test.ts` (task 3.9).
### Audit configuration (prepared outside the runtime)

```json
{
  "$id": "audit-config.schema.json",
  "type": "object", "additionalProperties": false,
  "required": ["schemaVersion", "allowlist", "canaries", "decoys", "fingerprints", "restrictedPathPrefixes", "tokenizer"],
  "properties": {
    "schemaVersion": { "const": 1 },
    "allowlist": { "type": "array", "minItems": 1, "items": { "type": "string" } },
    "canaries": { "type": "array", "minItems": 1, "items": { "type": "object", "additionalProperties": false,
      "required": ["id", "value"], "properties": { "id": { "type": "string" }, "value": { "type": "string", "minLength": 8 } } } },
    "decoys": { "type": "array", "minItems": 1, "items": { "type": "object", "additionalProperties": false,
      "required": ["id", "value"], "properties": { "id": { "type": "string" }, "value": { "type": "string", "minLength": 8 } } } },
    "fingerprints": { "type": "array", "minItems": 4, "items": { "type": "object", "additionalProperties": false,
      "required": ["id", "fileId", "n", "hashes"],
      "properties": { "id": { "type": "string" }, "fileId": { "type": "string" }, "n": { "type": "integer", "minimum": 6 },
        "hashes": { "type": "array", "minItems": 1, "items": { "type": "string", "pattern": "^[0-9a-f]{12}$" } } } } },
    "restrictedPathPrefixes": { "type": "array", "items": { "type": "string" } },
    "tokenizer": { "const": "token-ngram-sha256-v1" }
  }
}
```

The file is mounted read-only at `/run/config/audit-config.json`. It holds canary and decoy values (the auditor needs them to search) but no restricted-file content. The Run_Manifest and every record refer to canaries only by `id`. `discovery/config/audit-config.json` is git-ignored (proposed). At least one fingerprint set per restricted file under `evaluation/` is required (R2.8): Ground_Truth, Migration_Decisions, Conformance_Baseline, review package, and the evaluation results.

### How fingerprints are produced without giving the runtime access to `evaluation/`

A host-side preparation step, the **Audit_Config_Builder**, produces the file before the Run:

1. The human runs a launcher script that starts the builder container with `--network none`, read-only mounts of the restricted evaluation files, the 7 allowlisted source files and the instruction templates, and one writable output directory. The runtime container is not involved.
2. The builder tokenizes each restricted file with `tokenize` (lowercase; tokens are runs of `[a-z0-9_]` or single non-space symbols) and computes `ngramHashes(tokens, n)` with SHA-256 truncated to 12 hex characters, with `n = 12` by default.
3. **Subtraction.** From each set it removes every n-gram that also occurs in the allowed corpus: the 7 source files, the instruction templates, and the Test API operation names. What remains is material that occurs in the restricted file and not in anything the runtime may legitimately send.
4. **Observed-behavior exclusion (D12, OD-5).** The Conformance_Baseline contains legacy responses that the Experiment_Runner also observes legitimately. For that file the builder excludes configured JSON subtrees that hold observed responses from the fingerprint set (otherwise a legitimate Observation would block a Run). Expected-specification, decision and comparison parts stay fingerprinted. This is a recorded residual: observed legacy responses of the baseline are not distinguishable from legitimate Observations.
5. It generates canaries from the Ground_Truth canary field and generates decoys with a random source, so that decoys exist only in this file.
6. The builder is run again whenever an evaluation file or an allowlisted file changes. The Run_Manifest records `auditConfigSha256`.

The tokenizer and the hash function come from the same pure module that the auditor uses, so the two cannot drift. A positive-control test feeds the auditor a payload built from a fixture restricted file and requires `blocked`.

---

## Isolation and AI_Sandbox

### Ground_Truth access-denial verification and runtime isolation checks (R15, R2.14)

Two different things are verified, by two different modules, in two different tests, and recorded in two different Run_Manifest fields:

| | Payload_Audit (R2) | Ground_Truth access-denial verification (R15.14) |
|---|---|---|
| Question | Does the content that is about to be sent contain forbidden content? | Can the runtime process read, list or stat `evaluation/`? |
| Looks at | The bytes of one payload | Operating-system and container rights of the runtime |
| Module | `Payload_Auditor` in `packages/ai-client` | `verifyGroundTruthAccessDenial` in `packages/discovery-loop` (isolation), with the Launcher's `docker inspect` |
| Frequency | Before every provider call | Once at the start of every Run, before the first AI_Provider call or Experiment. Mandatory also with the Mock_Provider. No flag, setting or approval waives it |
| Manifest field | `payload_audit` | `ground_truth_access_denial` (plus the individual `isolationChecks`) |
| Tests | Property 19, 20 and unit tests | Container read/list/stat probes with a positive control (R15.8), mount inspection, import analysis |

A passing result of one is never counted as evidence for the other (R2.15, R15.16). `mayStartRun` takes both results as independent inputs, and the Launcher and the orchestrator both refuse to start a Run unless both passed in that Run. The access-denial verification is verified `verified` only if `read_denial` and `mount_inspection` both ran in this Run and passed. (superseded 2026-11-17, see "Task 4.2 design decisions (2026-11-17)", item 3) (amended 2026-11-17, task 4.2) The result is `verified` only if ALL SIX checks of the table below ran in this Run and are `verified`. `read_denial` and `mount_inspection` remain the only two values of the manifest field `ground_truth_access_denial.checks`; the six entries are recorded in `isolationChecks[]`.

| Check id | Measured by | What is measured | Counts as `verified` only if |
|----------|-------------|------------------|-----------------------------|
| `import_analysis` | runtime, at start | The compiled bundle in the image is scanned for any import specifier or string that names the evaluator or an evaluation reader. (amended 2026-11-17, task 4.2) At run time only import specifiers and their reachability are examined, with the supported and unsupported syntax lists of item 7 of the new subsection; no string-literal scan is done at run time | The scan ran in this Run, every syntax was classified, and the built-in self check passed |
| `read_denial` | runtime, at start | `stat`, `readdir` and `open` of a fixed list of evaluation locations (for example `/repo/evaluation`, `/evaluation`, `/repo/evaluation/ground-truth`) | Each attempt returned not-found or permission-denied (amended 2026-11-17, task 4.2: and the three sensitivity controls behaved as expected; item 3 and 4) |
| `mount_inspection` | launcher, before start | `docker inspect` of the created container: mount list equals the table above, no Docker socket, no symlink or junction source, environment names only. (amended 2026-11-17, task 4.2) Only what the existing Launcher attestation measures: destination list equality, no writable mount other than `/run/out`, no docker.sock-named source (name-based), network list, no published port, not privileged. Not measured: source kind, mount type, container environment, user, read-only root flag, capability drop, image digest (item 6) | The launcher ran it for this container and the runtime re-validated the attestation |
| `uid` | runtime | Effective uid is not 0 | Measured |
| `rootfs_readonly` | runtime | A write to `/` fails. (amended 2026-11-17, task 4.2) Only EROFS on creation of the probe file passes; EACCES, EPERM, EEXIST and success all fail (item 5) | Measured |
| `env_names` | runtime | No environment variable name or value refers to evaluation locations. (amended 2026-11-17, task 4.2) Names only: every name must be in the allowlist; values are never read (item 8) | Measured |

The runtime refuses to start and creates no Run content if any check cannot complete (R15.11). Because the runtime has no `evaluation/` mount, the in-container denial can only show "not found". The **positive control** runs the same probe list in the evaluator container (which does have the mounts) and requires success, so a wrong path or a missing file cannot pass as a denial (R15.8). A path-string check in code is never counted (R15.13). The test suite additionally inspects the built image layers for restricted file names.

#### Task 4.2 design decisions (2026-11-17)

(amended 2026-11-17, task 4.2) New subsection. All items are decided by the human on 2026-11-17 unless marked OPEN. No requirement text is changed. Where this subsection and the older text above or in the interface listing disagree, the older wording stays visible and is marked superseded.

**1. Module and independence.** The module is the folder `packages/discovery-loop/src/isolation/` with `types.ts`, `probeSet.ts` (fixed probe locations as data, with `probeSetSha256`), `classify.ts` (pure errno classification), `importScan.ts`, `attestation.ts`, `verify.ts`, `violation.ts` and `nodeDeps.ts` (the real `node:fs` adapter; the ONLY file of the module that imports `node:fs`; included in task 4.2). The module imports nothing from the Payload_Auditor (`packages/ai-client`), `packages/verifier`, `packages/analyzer`, `config/startup.ts` or the `mayStartRun` module, and none of them imports it; only the orchestrator imports them. `mayStartRun` defines its own literal types.

**2. Types.**

```ts
export type ProbeOutcome = { kind: 'ok' } | { kind: 'error'; code: string };   // never returns content, names, or paths; timeout is code 'timeout'
export type ErrnoClass = 'denied' | 'absent' | 'readable' | 'unexpected';
// denied: EACCES, EPERM ("access refused"). absent: ENOENT, ENOTDIR ("not present / not visible"). readable: ok. unexpected: every other code, 'timeout', 'port_failed'.
export interface IsolationDeps {
  readonly runId: string;   // PHOENIX_RUN_ID, read by the composition root. NOT part of `expected`: StartupApproval carries only a set/unset flag for the run id, not its value
  readonly fs: { stat(p: string): Promise<ProbeOutcome>; list(p: string): Promise<ProbeOutcome>; read(p: string): Promise<ProbeOutcome> };
  readonly scratch: { prepare(): Promise<{ kind: 'ok'; readableDir: string; readableFile: string; deniedDir: string; deniedChild: string; absent: string } | { kind: 'error'; code: string }>; cleanup(): Promise<ProbeOutcome> };  // /tmp/phoenix-isolation-<runId>/ only; never /run/out
  readonly proc: { ids(): { uid: number; euid: number; gid: number } };
  readonly rootfs: { tryCreate(): Promise<ProbeOutcome>; removeCreated(): Promise<ProbeOutcome> };   // O_CREAT|O_EXCL of /.phoenix-rootfs-probe-<runId>
  readonly env: { names(): readonly string[] };   // names only; values never reach the module
  readonly attestation: { read(): Promise<{ kind: 'ok'; json: unknown } | { kind: 'missing' | 'unreadable' | 'unparsable' }> };
  readonly bundle: { files(): Promise<readonly { rel: string; text: string }[] | undefined> };
}
export interface IsolationExpectation { readonly allowedEnvNames: readonly string[] }
// ONLY values derived from StartupApproval: names in approval.envVarsRead[].name and approval.credentials[].name,
// plus fixed module constants: MODULE_ENV_NAMES (PHOENIX_RUN_ID, PHOENIX_LEASE_NONCE, PHOENIX_LEASE_D_MS, HOME) and
// RUNTIME_BASE_ENV_NAMES (HOSTNAME, NODE_ENV, NODE_VERSION, NPM_CONFIG_UPDATE_NOTIFIER, PATH; measured in task 4.9-E1, see the
// amendment of 2026-11-25 after item 8). No boolean, enum, optional or waiver field.
// A type test proves every field is `readonly string` or `readonly string[]`.
export type CheckId = 'import_analysis' | 'read_denial' | 'mount_inspection' | 'uid' | 'rootfs_readonly' | 'env_names';
export type FailureCode = 'not_measured'|'port_failed'|'timeout'|'readable'|'unexpected_errno'|'control_failed'|'cleanup_failed'|'attestation_invalid'|'mounts_differ'|'networks_differ'|'container_mismatch'|'profile_mismatch'|'launcher_not_ok'|'forbidden_import'|'unclassified_syntax'|'root_user'|'rootfs_writable'|'rootfs_inconclusive'|'rootfs_stale_probe'|'env_unexpected';
export interface IsolationCheck { readonly id: CheckId; readonly status: 'verified'|'failed'; readonly measuredBy: 'runtime'|'launcher'; readonly measured: Json }
// failure diagnostics live inside `measured` as `reason: FailureCode` and `cleanup`; the manifest `isolationChecks[]` item schema
// (additionalProperties:false; id, status, measuredBy, measured) is NOT changed
export interface AccessDenialResult { readonly status: 'verified'|'failed'; readonly runId: string; readonly checks: readonly IsolationCheck[] }
// always exactly 6 entries in the CheckId order above; module-private brand (WeakSet); copies and look-alikes are rejected by `isAccessDenialResult`
export function verifyGroundTruthAccessDenial(deps: IsolationDeps, expected: IsolationExpectation): Promise<AccessDenialResult>;   // never throws; no waiver parameter, no configuration flag (R15.14)
export function detectIsolationViolation(a: { op: 'stat'|'list'|'read'; path: string; errorCode: string }): { code: 'isolation_violation'; op: string; errorCode: string; locationId: string } | undefined;   // locationId is a fixed id or 'unlisted'; never a free path (R15.6)
```

The old design signature `verifyGroundTruthAccessDenial(deps)` had one parameter; the second parameter `expected` is an approved amendment and carries data only.

**3. Meaning of the Run-internal result (do not conflate).** `absent` and `denied` are recorded separately (counts in `measured`). `read_denial` = `verified` means only: every probe of the fixed set (location x stat/list/read) was `denied` or `absent`, none was `readable`, none was `unexpected`, and the three sensitivity controls behaved as expected. It is NOT an independent guarantee that the rights deny access: the runtime container has no `evaluation/` mount, so the run-time outcome is normally `absent`. `measured.assurance` is `denied_observed` (at least one `denied` among the evaluation probes) or `not_visible_only`, and `measured.independentDenialAssurance` is the fixed value `unverified`. The independent access-denial assurance exists only when task 4.11 has recorded the evaluator-rights positive control (same `probeSetSha256`, same probe code, every probe `readable`) together with the runtime-rights result and the Launcher mount list; until that record exists the guarantee is UNVERIFIED. The manifest status `verified` of `ground_truth_access_denial` must not be read as that independent guarantee. The pure test helper `assertDenialWithControl(runtimeRun, evaluatorRun)` (test support, reused by 4.11) counts a denial as test evidence only if the control used the same `probeSetSha256` and succeeded.

**4. Sensitivity controls.** They run in this Run, inside the scratch directory, per operation, because the real permission behavior differs per operation. Precondition: `euid != 0`.

| Control | Setup | Expected outcome class |
|---------|-------|------------------------|
| readable | a readable file and directory | stat(readableFile) = readable; read(readableFile) = readable; list(readableDir) = readable |
| denied | a child file is created first, then its parent directory `deniedDir` is set to mode 0o000 | stat(deniedChild) = denied (search permission); read(deniedChild) = denied; list(deniedDir) = denied. stat(deniedDir) itself would succeed and is not used |
| absent | a path that does not exist | stat, read, list = absent |

Any other outcome, a failed `prepare()`, a failed chmod, a root or capability-bypassing environment, or a file system that ignores modes gives `control_failed`, and `read_denial` is `failed`. A control that cannot be established is never skipped and never downgraded.

**5. Cleanup and fail-closed.**
(a) Scratch cleanup (chmod back, then remove) failing makes `read_denial` `failed` with reason `cleanup_failed`, hence the overall status is `failed`. A cleanup is always attempted, also after earlier failures.
(b) rootfs: creation of `/.phoenix-rootfs-probe-<runId>` returning EROFS passes. Success is `rootfs_writable` (failed), and `removeCreated()` is attempted exactly ONCE, with no retry and no chmod recovery; a failed removal adds `cleanup_failed` to the same check. EACCES or EPERM is `rootfs_inconclusive` (failed; a non-root create fails even on a writable root file system, so it proves nothing). EEXIST is `rootfs_stale_probe` (failed; an existing file is never touched). The control that creation in `/tmp` succeeds must also hold, else `control_failed`. EROFS on Docker Desktop is UNVERIFIED until measured in 4.9 or later.
(c) A port that throws, rejects, returns a wrong shape or times out makes that check `failed` with `port_failed` or `timeout`; the message is discarded. The function never throws, always returns 6 entries in the fixed order, and runs all checks even after a failure so that every failing check is reported.
(d) A failed status refuses the Run with no Run records; diagnostics go to a closed-vocabulary stderr line and the exit code, never into a Manifest (a refused start creates no Manifest; `failed` is therefore unreachable in a sealed Manifest and the schema stays unchanged). Capturing that output at the Launcher is a task 4.9 matter.
(e) The module never touches `/run/out`. The total run time of the module is bounded below the stale-heartbeat limit S (value fixed in 4.9 from LeaseTiming, UNVERIFIED).

**(amendment 2026-11-17, task 4.2 review) Late I/O, finite waits and deep immutability.** Approved after review; it extends (a), (b) and (c) above and supersedes them only where stated here.
- Scratch, adapter (`nodeDeps.ts`): a `closed` latch and the in-flight `prepare` promise. `prepare` checks the latch after every fs step; if it is set, `prepare` undoes what it created (chmod 0o700 of the denied directory, then removal of the scratch directory only) and answers `CLOSED`. A `prepare` after the latch creates nothing. `cleanup` sets the latch FIRST, waits for the in-flight `prepare` for at most `CLEANUP_WAIT_MS` (3000, below `PORT_TIMEOUT_MS`), then does chmod, removal and a stat check. If the `prepare` did not settle, `cleanup` answers an error (`PREPARE_UNSETTLED`), never ok. `cleanup` is serialized (one run, later calls get the same answer). The adapter is single-use per verification run.
- Scratch, verify level: `guard` keeps the pending promise of a timed-out call (a rejection is swallowed; a late value is never used). `SETTLE_GRACE_MS = 3000` is exported by `verify.ts`. If `prepare` timed out, `checkReadDenial` waits for the pending call at most `SETTLE_GRACE_MS` and then calls `cleanup` exactly once. A `prepare` timeout gives `timeout` and `control_failed`. If the `prepare` did not settle, or the `cleanup` itself timed out, `read_denial` fails with `timeout` and `cleanup_failed`, and `measured` carries `cleanup: "unconfirmed"` (and `scratchSettled: false`, `residuePossible: true`). Removal is never reported as completed in that case.
- Root-file-system probe: `created` is set right after `open(O_CREAT|O_EXCL)` succeeds. If `close()` then fails, the answer stays ok (the file exists) and the caller removes it once. If `tryCreate` times out, `checkRootfs` keeps the pending call and waits at most `SETTLE_GRACE_MS`. A late creation is removed with exactly one `removeCreated` call (a failed removal adds `cleanup_failed`). If the call does not settle, `removeCreated` is called once as the close signal: while the creation is still running the adapter answers `PENDING`, sets a latch, and unlinks the file itself once if the creation completes later (the outcome is recorded inside the adapter only; no port exposes it). The check then fails with `timeout` and `cleanup_failed`, `removal: "unconfirmed"`, `residuePossible: true`. EROFS stays the only passing code. EACCES or EPERM is `rootfs_inconclusive`; EEXIST is `rootfs_stale_probe` and the existing file is never touched.
- Every wait is finite: `PORT_TIMEOUT_MS` per port call, plus `SETTLE_GRACE_MS` for a pending call that timed out, plus `CLEANUP_WAIT_MS` inside the adapter. Residue after an unsettled operation is possible and is NOT excluded; it is reported as `unconfirmed`, never as a completed cleanup.
- The result is deeply frozen (checks, each check, `measured` and every nested array or object) by an internal cycle-safe `deepFreeze` before the brand is registered; `measured` values are copies, not shared module constants.
- The public `IsolationDeps` interface, the `AccessDenialResult` schema and the `FailureCode` list are unchanged. No FailureCode was added. New `measured` diagnostics (`scratchSettled`, `residuePossible`, `lateCreation`, and the values `unconfirmed` and `PENDING`/`CLOSED`/`PREPARE_UNSETTLED` as closed-vocabulary strings) live inside the existing `measured` Json.
- Real-container behavior of all of this is UNVERIFIED (tasks 4.9, 4.11, 4.14).

**6. `mount_inspection`.** Only what the existing attestation (`discovery/tools/DiscoveryLauncher.psm1`, `Get-MountInspection`: `check, container, profile, mounts[destinations], networks, ok, problems`) can show. The runtime re-validates and does not trust `ok` alone: strict schema without unknown keys; `check == 'mount_inspection'`; `profile == 'run'` (`probe` is refused); `ok == true` and `problems` empty; the destination list equals the complete mount table of this design when compared by the TypeScript code; `networks == ['phoenix-discovery-lab']`; `container` equals the container name derived from `deps.runId`.
- The Launcher really measures: destination list equality, no writable mount other than `/run/out`, no source whose name matches docker.sock (name-based), the network list, no published port, not privileged.
- NOT measured, and therefore never reported as verified: mount source kind (symlink, junction), mount type (bind or volume), container environment, user, read-only root flag, capability drop, image digest. `measured` carries the fixed list `notMeasured`.
- (superseded 2026-11-17, see this item) The earlier sentence "no symlink or junction source, environment names only" for this check is amended to the scope above. The extension of the Launcher is task 4.9 and needs its own human approval.
- Residual risks (recorded in the manifest `residualRisks` as `unresolved`): `mount_inspection_source_kind_unmeasured`; `mount_inspection_run_binding_weak` (the attestation holds no run id, nonce, timestamp or hash; the only binding is the per-Run lease directory path and the container name, so a stale or foreign attestation with the same name cannot be excluded by content); `mount_inspection_pre_start_snapshot` (the Launcher inspected the created container before it started; the runtime cannot prove that it is that container or that nothing changed afterwards).

**7. `import_analysis` (run time, fail-closed).** Scan scope: first-party compiled files of the image `dist/` trees with extensions `.js`, `.mjs`, `.cjs`; third-party packages are counted as bare specifiers but not entered. In the lists below, `lit` is a string literal without template substitutions.
- SUPPORTED syntax (classified): `import x from 'lit'`, `import {..} from 'lit'`, `import * as x from 'lit'`, side-effect `import 'lit'`, `export {..} from 'lit'`, `export * from 'lit'`, `import('lit')` with exactly one plain string literal argument, `require('lit')` with exactly one plain string literal argument.
- UNSUPPORTED syntax (each occurrence gives `unclassified_syntax` and the check is `failed`): a non-literal or template-with-substitution specifier of `import()` or `require()`; any other use of the identifier `require` (alias, `module.require`, `require.resolve` with a non-literal); `createRequire`; `eval`; `new Function` or `Function(`; `import.meta.resolve`; `process.dlopen`; `process.binding`; a file with an unterminated string, template, comment or regular expression, or any lexical state the tokenizer cannot decide; a file that is not valid UTF-8; an executable artifact that is not text JS (`.node`, `.wasm`). `.json`, `.d.ts` and `.map` files are data: they are hashed into `bundleSha256` but not parsed.
- FORBIDDEN (`forbidden_import`): a specifier that, resolved against the scanned file set, reaches a path containing an `evaluation` path segment or the evaluator package name, or whose text names either.
- A string literal scan is NOT done at run time (the run time itself holds the probe-path literals and would flag itself). (superseded 2026-11-17, see this item) The old table row said "any import specifier or string"; the string-literal scan of the section "Static dependency check (R15.1, R15.7)" remains TEST-TIME only.
- Built-in self check (in this Run, before the scan result is accepted): the scanner runs on synthetic in-memory sources (a forbidden static import, a forbidden `require`, a computed `import()`, and one clean source). It must flag the first three and not the clean one, else `control_failed`.
- The run-time result is a self-attestation of the bundle. The independent analysis of task 4.11 is therefore MANDATORY: dependency-cruiser plus the TypeScript-compiler-API scanner (a different implementation) over the sources and over the built `dist/`; a differential test between that scanner and the run-time scanner on the same fixtures and on the real `dist/`; an external recomputation of `bundleSha256` from the image contents and its comparison with the manifest value (task 4.14); the image layer inspection; and the positive control (a fixture that imports an evaluation module is reported). Its exception list for the string-literal scan (at least `src/isolation/probeSet.ts` and the tests) must be fixed in task 4.11 and approved by the human. The result of that analysis is never counted as the run-time `import_analysis`.
- Run-time false failures on the real `dist/` are unmeasured until 4.9 (UNVERIFIED). Residual risk: `import_analysis_self_attestation`.

**7a. `bundleSha256` (decided 2026-11-26, G2-B1; limits, abort contract and codes decided 2026-11-26, G2-C). Implemented in `packages/discovery-loop/src/isolation` (`bundleHash.ts`, `nodeDeps.ts`, `verify.ts`); the runtime image is not rebuilt yet (G2-D).**
- `hashRule` is `dist-bundle-sha256-v1`.
- Roots (labels): `packages/ai-client/dist`, `packages/analyzer/dist`, `packages/discovery-loop/dist`, `packages/verifier/dist`. Every regular file below a root is hashed, whatever its type: `.js`, `.mjs`, `.cjs`, `.json`, `.d.ts`, `.map`, `.node`, `.wasm`. `package.json` files and the `data/` directories are NOT in scope of this version. The existing `import_analysis` contract is kept: a directory named `node_modules` is not entered, and every directory skipped this way is listed in `skippedDirectories`.
- The hashed document has exactly four keys: `{ "hashRule": "dist-bundle-sha256-v1", "roots": [...], "skippedDirectories": [...], "files": [ { "path": "...", "sha256": "..." } ] }`. `sha256` is the SHA-256 of the raw bytes of the file, as 64 lowercase hexadecimal characters, with no UTF-8 decoding and no line-ending change. `bundleSha256` is the SHA-256 (64 lowercase hexadecimal characters) of the UTF-8 bytes of the document in the existing canonical JSON (section "Canonical JSON": keys in UTF-16 code-unit order, so the order is `files`, `hashRule`, `roots`, `skippedDirectories`, and `path`, `sha256` inside a file object; no whitespace).
- Path form: `<root label>/<path inside the root>`, separator `/`, for example `packages/analyzer/dist/index.js`. Each path element may contain only `A-Z a-z 0-9 . _ @ + -`. Refused with `bundle_path_invalid`: an empty element, an element `.` or `..`, an absolute path, a trailing `/`, a backslash, a tab, a line feed or any control character, a non-ASCII character, and any other character. Refused with `bundle_duplicate`: a duplicate path, and two paths that differ only in letter case. The other failure codes are listed below.
- Order, applied to the complete arrays after collection, never by the order of the directory walk and never with a locale-dependent comparison: `roots` by ASCII ordinal order of the labels, `skippedDirectories` by ASCII ordinal order of the full path strings, `files` by ASCII ordinal order of `path`. Every path is ASCII, so this order equals the UTF-8 byte order and the UTF-16 order.
- Limits (a value equal to a limit is accepted, a value above it fails; files, bytes, directories and entries are counted over the four roots together, and the one-file limit applies to each file): 8 MiB (8,388,608 bytes) per file, 5,000 files, 64 MiB (67,108,864 bytes) in total, 1,000 directories walked (the four roots themselves included; a skipped `node_modules` is not walked and is not counted), 10,000 entries found while listing (regular files, directories, skipped `node_modules` directories, links, special files, and entries with an invalid name), and depth 16 (a root has depth 0). The first listing and the re-listing of the change check each have their own counters and the same limits, so no entry is counted twice and a sound tree is not refused for that reason. The listing uses `opendir` and counts each entry as it is found, so a directory with very many entries is refused at the limit and is not read to the end. A skipped `node_modules` directory must be a real directory: a link named `node_modules` is a refused link, so the exclusion cannot hide a link or a special file. Also a failure: a root without any regular file, a symbolic link, a file that is not a regular file, an invalid or duplicate path, a read failure, and a change detected during the scan. After any failure no `bundleSha256` is recorded, and the check is not `verified`.
- Change detection. It does NOT guarantee freedom from a time-of-check-to-time-of-use race, and it does not detect a hostile concurrent change in general. The first listing records, for each file, its identity (device, inode), size, and modification time (`lstat`). Before the read, `lstat` must show the same regular file; the file is opened without following a link (`O_NOFOLLOW` where the platform has it); `fstat` after the open and after the read must agree with the listing and with each other on size, modification time, change time, device and inode; the number of bytes read must equal the size. After all files are read, the roots are listed again with the same limits, and the files (path, size, identity, modification time) and the skipped directories must equal the first listing. A replacement that restores the same attributes, or the swap of a directory between two steps, is not detected. The check is a consistency check, not proof that the bytes hashed are the bytes of the image.
- Record: `isolationChecks` entry `import_analysis`, field `measured.bundleSha256`, ONLY when the whole `import_analysis` check is `verified`. A failed check carries no `bundleSha256`, whatever the reason (a refused walk, a forbidden import, an unclassified syntax, a timeout), and the reason is `measured.reason` (a closed code). The existing `textSha256` is unchanged (it hashes the text that the port delivered and is not `bundleSha256`). The `schemaVersion` of the Run_Manifest stays 2. Manifests of version 1 or 2 without `bundleSha256` (the first Mock Run among them) stay acceptable: `acceptRun` does not require the field. Task 4.14 requires it. Two forms are kept apart: the hashed document of `bundleSha256` is canonical JSON with no final line feed; a Run_Manifest FILE is its canonical JSON plus exactly one line feed.
- Independent recomputation (task 4.11, later, not done): it does not reuse the runtime function. It uses the existing PowerShell canonical JSON implementation and the SHA-256 of the raw file bytes of the image with the same Image ID.
- One walk, one read. Each file is read once: the same bytes give the SHA-256 for `bundleSha256` and, for every file that is not `.node` or `.wasm`, the text for the import scan (decoded as before, so `textSha256` does not change). `.node` and `.wasm` keep the empty text, so `textSha256` is unchanged, and their raw bytes go only into the hash. The raw bytes are hashed while they are read; only the text of the files that were already kept as text is retained, as before. The optional `snapshot` method of `IsolationDeps.bundle` returns `{ ok, files, bundleSha256 }` or `{ ok: false, code }`; a port without it (a test fake) measures the text only and records no `bundleSha256`; the production adapter always has it. `files()` stays and is built from the same walk (it gives `undefined` for any refusal, as before).
- Timeout and abort. `PORT_TIMEOUT_MS` = 5000 ms is unchanged. `verify.ts` creates one `AbortSignal` for this call alone and aborts it when the call times out; it then waits at most `SETTLE_GRACE_MS` (3000 ms, existing) for the walk to end. The walk checks the signal before and after every directory listing, `lstat`, `open`, `fstat` and `read`; after an abort it starts no new file access, closes every file and directory handle it holds, and gives `timeout`, never a partial hash. A result that arrives after the timeout never replaces the failed check. The existing code `timeout` is used for the timeout and for every abort: the signal has no other source (it is not connected to the Run lease, the abort of the Run or the termination reason of the Run), so no higher-level reason is replaced. RESIDUAL RISK: a call that is already running in the operating system is not interrupted, and a port that ignores the signal is waited for only for the bounded time.
- Failure codes (closed; the reason in `measured.reason` of the failed entry; a code only, never an exception text, a path or file content): `bundle_path_invalid` (a path outside the grammar), `bundle_duplicate` (a repeated path, or paths that differ only in letter case; root labels included), `bundle_changed` (a file or the listing changed during the scan), `bundle_limit_exceeded` (any limit above), `bundle_empty_root` (a root without a regular file outside `node_modules`), `bundle_read_failed` (a listing, `lstat`, open or read failed, or a root is missing), `bundle_unsupported_entry` (a symbolic link, one named `node_modules` or used as a root included, or a special file). The timeout and an abort use the existing `timeout`.
- Bounds, status (read 2026-11-26 in `packages/discovery-loop/src/isolation/nodeDeps.ts` and `verify.ts`): the walk already skipped `node_modules`, refused links and special files, and limited one file to 8 MiB; the timeout of the call is `PORT_TIMEOUT_MS`. It had no limit on files, bytes, directories, entries or depth, and the timeout did not stop the work. The limits and the abort contract above close this gap. UNMEASURED: whether reading and hashing up to 5,000 files or 64 MiB, and listing twice, fits inside 5000 ms; if it does not, the check fails with `timeout` and never records a hash. `PORT_TIMEOUT_MS` is not changed.

**8. `env_names`: names only.** The result is `verified` when every name is in `allowedEnvNames` (the approval-derived names plus the fixed module constants: the four `MODULE_ENV_NAMES` and the five `RUNTIME_BASE_ENV_NAMES`). `measured` holds `nameCount`, `unexpectedCount` and `allowlistSha256`; an unexpected name itself is not written. Values are never read, logged or stored. NOT guaranteed by this check: that a permitted variable's value is harmless (for example that it does not point at an evaluation location), that no secret is held, or that the environment is unchanged after start. Residual risk: `env_values_not_inspected`. A value filter would be a string guard (R15.13) and would move a possibly secret value into the module (R19.3), so no value check exists.

**(amendment 2026-11-17, task 4.2 review) Spec mismatch on the env allowlist (decision 2 is kept).** tasks.md 4.2 item (2) says `allowedEnvNames` derives from `approval.envVarsRead` and `approval.credentials`. The human decision of 2026-11-17 says credential names are NOT added: a credential must not be brought into the runtime. The decision prevails. (superseded: the words "and approval.credentials[].name" in the comment after `IsolationExpectation` in item 2, and the credentials part of contradiction (F) in item 11.) `composeAllowedEnvNames` stays a pure function of its argument plus the four module constants (`HOME`, `PHOENIX_LEASE_D_MS`, `PHOENIX_LEASE_NONCE`, `PHOENIX_RUN_ID`). The caller (task 4.4) must pass only names from `approval.envVarsRead`, never credentials. The real-container names (`PATH`, `HOSTNAME`, image defaults) remain OPEN item (F): they are measured and verified in task 4.9, and until then `env_names` would probably fail in a real container (the fail-closed direction). tasks.md is not edited by this amendment. R15.11, R15.14 and contradictions (A) to (G) are neither resolved nor weakened.

**(amendment 2026-11-25, task 4.9-E2) Runtime base environment names (resolves the environment-name measurement and fixed-list part of open item (F)).** `MODULE_ENV_NAMES` keeps its four Launcher names (`HOME`, `PHOENIX_LEASE_D_MS`, `PHOENIX_LEASE_NONCE`, `PHOENIX_RUN_ID`). A second frozen list, `RUNTIME_BASE_ENV_NAMES` in `packages/discovery-loop/src/isolation/verify.ts` (not re-exported from the barrel `isolation/index.ts`), holds exactly five names: `HOSTNAME`, `NODE_ENV`, `NODE_VERSION`, `NPM_CONFIG_UPDATE_NOTIFIER` and `PATH`. They were measured in a real container in task 4.9-E1 (2026-11-25). The list is fixed: it is not derived from `process.env` at run time, it has no wildcard or prefix rule, and a name that was not observed (for example `YARN_VERSION`) is not on it. `composeAllowedEnvNames` is a pure function of its argument plus these nine fixed names (the four above and the five here). The list allows the NAME to be present in the runtime environment and nothing else: it is not a permission to read a value, not a permission to send anything to an AI service, and it does not widen any Approval; the Run_Manifest `envVarsRead` section is unchanged (it lists only the configured names and the credential references). In task 4.9-E2 the candidate image was checked in a diagnostic container (`--network none`, `main.js` not run): the image's own `composeAllowedEnvNames([])` returned the nine names, the names observed with `Object.keys(process.env)` were the same nine, the real `env_names` check was `verified` (nameCount 9, unexpectedCount 0), and a control run without `PATH` in the list gave `env_unexpected`. `env_values_not_inspected` stays an unresolved residual risk. Not measured here and still open: behavior on `phoenix-discovery-lab`, the formal check of the 11 mounted files, `mount_inspection` with the Launcher attestation, and the formal in-Run checks of R15.11; the other parts of items (F) and 11 and contradictions (A) to (G) are neither resolved nor weakened. The four-constant wording of the amendment of 2026-11-17 above is superseded by this amendment for the list of names only.

**9. Final order.**
1. Launcher (host, existing; changes are task 4.9 and OPEN, see item 11): locks, recovery, run id, Run_Volume, owner helper, lease, container create, mount_inspection and attestation, start.
2. Runtime process: stage A `validateRunConfig`, then stage B `checkStartupRefusals` (lease start-up proof last, exactly once), then `createLoopOrchestrator(loopDeps).run(approval)`.
3. Inside `run`: (i) the `isStartupApproval` check and single-use consumption of the approval (a refusal after this point has consumed it; the process ends); (ii) `verifyGroundTruthAccessDenial(loopDeps.isolation, { allowedEnvNames derived from approval })`, with no record written and no provider call; (iii) `mayStartRun(approval.payloadAuditConfig, result.status)` after the brand and `runId` checks, where false is a refusal with no Run records; (iv) lease `check()` with the SAME RunLease instance of the approval (the proof is not repeated); (v) the first Run record `run_started`, then the `isolation_checks` record, from which the manifest fields `ground_truth_access_denial` and `isolationChecks[]` are built (one source).
4. The module never re-reads the approval data, never reads `/run/config/*`, and reads only `/run/lease/isolation-attestation.json`. The payload_audit result and the access-denial result are produced by different modules and neither is evidence for the other.

**10. Manifest mapping (no schema change).** `ground_truth_access_denial = { status, executedInThisRun: true, checks: ['read_denial','mount_inspection'] }`; `status` is `verified` only if all six checks are `verified`; `executedInThisRun` is a constant because a refused start writes no Manifest. `isolationChecks[]` holds the six entries in the fixed order. `residualRisks` (existing `{id, status}` items, always `unresolved` in the sealed manifest): `read_denial_positive_control_unverified`, `mount_inspection_source_kind_unmeasured`, `mount_inspection_run_binding_weak`, `mount_inspection_pre_start_snapshot`, `import_analysis_self_attestation`, `env_values_not_inspected`. (amended 2026-11-27, task 4.7 step A3, human decision; R24.19) A seventh item is appended after them: `mutual_exclusion_single_session_scope`, always `unresolved` (the `Local\` mutex exclusion holds for one Windows logon session only; the exclusion across sessions is not measured and is never recorded as `verified` or `measured`). New Runs record seven items; a Run sealed earlier with six items stays accepted, because the schema above has no list of ids and no item count. No schema, `schemaVersion`, artifact format, mutex implementation or Verifier acceptance condition changes. Change management: reviewed at the M4 checkpoint (task 4.19), like the other amendments of 2026-11-27.

**11. Open contradictions (OPEN; not resolved here, no requirement weakened).**
- (A) R15.11 says a failed or incomplete access-rights verification must create no Run_Volume and no Run directory. The existing Launcher creates the Run_Volume (step before lease and container create) and creates the container and runs mount_inspection after that, and the runtime-side checks necessarily run in a container that already has the Run_Volume mounted. RESOLVED by the amendment of R15.11 (human decision of 2026-11-25): the verification is split into pre-volume checks, whose failure creates no Run_Volume, and in-Run checks, which need the Run_Volume or the container and whose failure starts no Discovery Loop and is handled by Requirements 12 and 24 (see the Run_Volume rule). A volume-less preflight container and the removal of an empty never-written volume are NOT adopted. The Launcher change, its tests and the Docker Desktop behavior remain TO VERIFY at task 4.9.
- (B) R15.14 requires verification that the rights DENY read, list and stat. The Run-internal measurement can show "not visible" (absent) and, only for the controls, "denied"; the independent assurance exists only after task 4.11. Whether the manifest `verified` satisfies R15.14 is a human reading and is OPEN.
- (C) The Launcher measures less than the old `mount_inspection` definition (item 6).
- (D) R15.12 asks that `failed` be recorded in the Manifest, but a refused start has no Manifest; `failed` is unreachable in a sealed Manifest.
- (E) `IsolationExpectation` cannot carry the run id (StartupApproval holds only a flag); it is `deps.runId`.
- (F) The names that image defaults add to the environment allowlist, and whether `approval.credentials` names belong in it, are fixed only in task 4.9 after measurement.
- (G) An `auditConfigBuilder` (Audit_Config_Builder row) that reads `evaluation/` must not be part of the runtime image `dist/`; confirm in 4.9 (the file does not exist yet).

**(amendment 2026-11-17, task 4.2 acceptance) Carry-over and open items.** Documentation only. No requirement text and no task text is changed.

1. Hand-over to task 4.11 (OPEN, not decided here).
   - `nodeDeps.ts` `fs.read` opens a path and reads one byte. For a directory the read fails with EISDIR, which classifies as `unexpected`. Three of the four probe locations in `probeSet.ts` are directories. Therefore the evaluator-rights positive control "every probe `readable`" (tasks.md 4.11 (c)) cannot hold for the `read` operation on directories with the current probe code. Task 4.11 must design the independent control so that it distinguishes file and directory accessibility (for example by defining what a successful `read` of a directory means). It must not change the run-time classification without a human decision. This was found by reading the code; it is not confirmed by running it.
   - The per-probe outcomes that `ProbeRunRecord` (test support `assertDenialWithControl.ts`) needs cannot be produced from `AccessDenialResult`: `measured` holds counts and `probeSetSha256` only. Task 4.11 must design an independent observation and recording method for per-probe results.
   - `assertDenialWithControl` returns `counts: true` also when every runtime probe is `absent` (`deniedCount: 0`). `counts: true` must not be read as proof of a denial. Only `deniedCount > 0` with a valid control is denial evidence, and even that is test evidence only, not the independent assurance of R15.14 until 4.11 has the record.
   - `assertDenialWithControl` compares the `probeSetSha256` of the two runs with each other only. Task 4.11 must also compare it with the actual `PROBE_SET_SHA256` of `probeSet.ts`.
2. Credentials and the env allowlist. `approval.credentials` names are NOT added automatically to the runtime allowlist; a credential must not be brought into the runtime. If tasks.md 4.2 item (2) disagrees (it still lists `credentials` as a source of `allowedEnvNames`), the design.md decision of 2026-11-17 prevails. The wording in tasks.md is NOT changed by this edit (task files are not edited by hand; the task tools change status only), so the mismatch remains an open documentation item for the human. Real-container environment variable names (PATH, HOSTNAME, image defaults) stay OPEN item (F) for task 4.9.
3. Regression. The full M1 to M3 regression was NOT run after the 4.2 changes. Only the typecheck of `packages/discovery-loop` and the six `isolation.*` test files (151 tests) passed. The regression is to be run in the integration stage from task 4.4 onward. Before it runs, the required mounts (including `docs/` and `legacy/` files that some existing tests read) and the exact Docker commands are presented to the human for separate approval.
4. Status statements. The passing of the 4.2 unit tests proves module logic with fakes and a temporary directory only. Real container isolation, EROFS on Docker Desktop, uid, mounts and environment names remain UNVERIFIED until tasks 4.9, 4.11 and 4.14. R15.11, R15.14, contradictions (A) to (G) and the binding of `runId` to the Launcher, the attestation and the RunLease remain unresolved. Residue after a late I/O that never settles is possible and is reported as `unconfirmed`.
5. Hand-over to 4.3 and 4.4 (information). `mayStartRun` defines its own literal types and does not import the isolation module. The orchestrator (4.4) checks the brand (`isAccessDenialResult`) and the `runId` of the result, passes only `approval.envVarsRead` names to `composeAllowedEnvNames`, and must call the verification in every Run, including a Mock Run.

### AI_Sandbox (M6, gated)

Not built or run until the human approves M6 (R21.10). All Kiro CLI details below are taken from the public documentation at https://kiro.dev/docs/cli/headless/ and are **documented but unverified** on a real install. They must be verified in M6 before use (R16.6, R16.13).

**Per-call container, started by a host-side controller (D6).** The runtime container has no Docker socket and so cannot start a container. The options were:

| Option | Per-call isolation | New attack surface | Verdict |
|--------|--------------------|--------------------|---------|
| Long-lived sandbox with an agent reading a request queue | Fresh directories only; the same process and kernel namespace persist across calls | An agent listener inside the sandbox | Rejected as the default |
| Docker socket in the runtime | Strong | Root-equivalent access from the runtime | Rejected |
| Host-side controller starts one container per call | Fresh container, empty HOME and workdir per call (R16.3) | A small host script that reads request files | **Chosen** |

Channel (file based, no network between runtime and controller):

1. `KiroCliProvider` writes `/run/channel/requests/<call-id>.json` containing the audited bytes, their hash and the timeout.
2. The controller (PowerShell, `discovery/sandbox-controller/`) validates the file (name pattern, size, hash equals SHA-256 of the bytes), writes the bytes to a fresh host temp directory, and starts `docker run --rm` with a **fixed argument list** that no request field can change: image digest, non-root user, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges`, CPU and memory limits, no published port, `--network ai-egress-inner`, empty `tmpfs` for HOME and workdir, the temp input directory mounted read-only, and one output directory mounted read-write. `KIRO_API_KEY` is passed by name from the controller's own environment; no other host variable is passed (R19.8).
3. The controller enforces the call timeout, kills the container and all children on expiry (R16.10), and writes `/run/channel/responses/<call-id>.json` with `{status, stdout bytes, stderr class}`.
4. The provider reads the response, fails the call if the output contains a tool-call event or if tool-call detection is undeterminable (R16.7, R16.8), and returns the model output bytes to the orchestrator, which stores them unmodified.

The runtime holds **no** credential (C7). The controller reports only whether `KIRO_API_KEY` is set. The channel directory is outside the Run directory; the exact bytes of every request and response are recorded through the Evidence_Store (`ai_call`, `ai_output`), so channel files need not be listed in the manifest.

Kiro CLI settings to verify in M6 (nothing here is assumed to work):

| Item | Documented source | Status |
|------|-------------------|--------|
| Headless run with `--no-interactive` and instruction from piped stdin | kiro.dev docs, headless page | UNVERIFIED |
| Harness selection `--v3` or `--v2` so the run does not depend on the default | same | UNVERIFIED |
| Tools: no `--trust-all-tools`; zero tools as target state; `--trust-tools` with an empty list | same | UNVERIFIED |
| `chat.enableKnowledge` and `chat.enableCodeIntelligence` set to `false` (documented as on by default for V3 headless) | same | UNVERIFIED |
| `--output-format stream-json` to detect tool-call events | Not found on the fetched page | UNVERIFIED; if absent, the call fails closed (R16.8) |
| `KIRO_API_KEY` as the credential | same | UNVERIFIED |
| Installation: pinned Kiro CLI version in the image, installer script reviewed by a human first | supply-chain rule of `safety.md` | Open until M6 |

The sandbox image has no `.kiro` directory, spec, hook or MCP configuration (R16.4). Until a verification record produced on the real Kiro CLI shows zero tools and zero MCP servers, the manifest says `UNVERIFIED` (R16.13, R16.14), and the orchestrator refuses to transmit the synthetic source unless the human gave the explicit approval of R21.11 for that Run (R16.16).

**Egress.** The sandbox is on a separate egress-only network pair that is none of `discovery-lab`, `legacy-internal` or `legacy-api` (R18.17): `ai-egress-inner` (internal) with an egress proxy that allows `CONNECT` only to the destination names the Kiro service needs. The destination list is not known yet. If it cannot be determined, the Run with the Kiro_CLI_Provider is refused (R18.9). The outbound measurement record covers TCP, UDP, ICMP, IPv6 and DNS separately and marks anything unmeasured as `not measured` (R18.6). A path that is not measured is not assumed blocked (R18.10).

---

## Independent_Evaluator

### Process

```
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user <non-root>
  -v <run dir>:/in/run:ro
  -v evaluation/ground-truth/ground-truth.json:/in/gt.json:ro
  -v evaluation/migration-decisions.json:/in/decisions.json:ro
  -v evaluation/results/ground-truth-conformance.json:/in/baseline.json:ro
  -v discovery/approvals:/in/approvals:ro
  -v evaluation/spec-restoration-evaluator/config/evaluator-config.json:/in/config.json:ro
  -v evaluation/results/spec-restoration/:/out:rw
  <evaluator image>
```

The four evaluation inputs and the Run directory are read-only. Only the output directory is writable, and it is outside every Run directory and does not overlap the conformance or compatibility result files (R13.9). The evaluator has no Docker socket and no network, so it cannot start containers or reach the Legacy_App (R13.3). It starts only after the Run_Manifest exists (R15.4).

### Steps

1. **Verify first (R13.4 to R13.6).** Recompute every artifact hash and the chain with the evaluator's own implementation. Any difference, missing or unlisted artifact gives exit code non-zero, an error report naming each artifact, and no score. Then verify the Approval_Store chain read-only; a failure is an invalid input and gives the same refusal (R13.2, R13.13).
2. **Check inputs (R13.7, R14.11).** Ground_Truth must be valid JSON with approved authoring status. Baseline and decisions must be consistent with it (same unit ids; the number of Approved_Divergence entries equals the number of decided `follow_expected_specification` decisions).
3. **Final Hypothesis.** Take the last `hypothesis_revision` record.
4. **Per unit.** Project the unit's recorded request inputs from the Baseline into the input document. For each Claim, evaluate the condition. True means the Claim applies. A condition that cannot be evaluated means the Claim does not apply, with the reason recorded (R14.4 (d)). Evaluate the effect of each applying Claim. Union the statuses and fields. Different values for one status or field are `conflicting` and count as correct on neither axis (R14.4 (c)).
5. **Score both axes from the same Prediction (R14.7).** Axis A reference is the observed legacy response in the Baseline. Axis B reference is the Ground_Truth expectation, or the approved target of the decision for a covered unit. `correct` if every status and field of the reference equals the Prediction after masking the Ground_Truth non-deterministic field list; `incorrect` if at least one Claim applies and that condition fails; `uncovered` if no Claim applies (reason `no_applying_claim`), or if the unit is an evaluation limitation (below); `baseline_not_covered` on axis A when the Baseline holds no observation (excluded from both numerator and denominator, listed by id, never inferred, R14.2).
6. **Report.** Axis A and B separately with counts, with `uncovered` broken down by reason code. The Approved_Divergence list. For every applying Claim revision, the four facts as four separate values (Origin, `source` Evidence_Status, `experiment` Evidence_Status, Approval status read from the verified Approval_Store) and the supporting and contradicting Evidence ids. Applying revisions where neither Evidence_Status is `supported` go into a separate list, and an Approval status never moves a revision out of that list (R14.10). Every contradiction is shown in the same entry as any `supported` or `approved` fact (R6.13). An evaluation-limitations section lists every limited unit with its reason code (R14.15). A merged score appears only next to both axis values (R14.9).

### Reference matcher kinds (UNVERIFIED mapping)

The Ground_Truth reference may contain non-literal matchers (type-only checks, captured placeholders) described in `evaluation/ground-truth/README.md`. The design treats a literal as exact equality, a type-only matcher as equality of the JSON type, and a captured-placeholder value as masked. The exact mapping and the way the evaluator projects request inputs from each Baseline unit are verified against the real files in M5, with a golden test on the committed baseline.

### Evaluation limitations and reason codes (A6, A7; R14.13 to R14.15)

Some scoring units cannot be reproduced through the MVP Experiment interface. They are not AI failures, so they carry their own reason codes and a separate report section:

| Reason code | Cause | How the evaluator recognizes it |
|-------------|-------|---------------------------------|
| `fixture_not_reproducible` | The unit needs state that Experiments cannot create, for example a Ground_Truth boundary case that used a temporary fixture product that is not in the seed data (A6) | The unit's recorded setup in the Conformance_Baseline names a setup step that is not in the runner-owned preparation table or the seed data. The mapping is data (`evaluator-config.json`), reviewed in M5 (OD-5) |
| `unsupported_request_form` | The unit needs a request body that is not JSON, or control of the lexical form of a number such as digits, a leading sign or an exponent (A7) | The unit's recorded request has a non-JSON content type, or its body text does not equal the canonical serialization of its parsed value |
| `no_applying_claim` | No Claim applies to the unit (R14.6). This is an ordinary coverage gap, not a limitation | Computed from the Claims |

The first two reason codes keep the unit in the denominator of each axis that has a reference, list it in `uncoveredBreakdown`, and repeat it in `evaluationLimitations` with a fixed note that it is a limitation and not an AI error. If a unit has both causes, the evaluator reports `fixture_not_reproducible` first and lists the second in `note`; the unit is counted once. `classifyUncovered` is a pure function so that a property test can check the partition.

### Boundary cases (D9, open item 9)

The boundary cases were executed with a temporary fixture product that is not in the seed data (approved decision A6). A Hypothesis built from the Source_Bundle may not mention it, and an Experiment cannot create it. Those units are reported `uncovered` with the reason code `fixture_not_reproducible`, are kept in the denominator, are shown in the separate limitations list, and are never hidden or excluded (D9). A unit whose Claims all fail to evaluate (for example `lookup_miss`) is `uncovered` with `no_applying_claim`. A Run that scores well on scenarios and shows many `fixture_not_reproducible` boundary units is reported as exactly that.

### Independence from the runtime (D4)

The evaluator has its own `package.json`, is not a workspace dependency of any runtime package, and re-implements canonical JSON, the chain verification and the expression evaluator. It shares **data only**: golden test vectors in `packages/analyzer/test-vectors/` used by the tests of both implementations. A differential property test (Property 26) compares the two evaluators on generated expressions. The static dependency check (below) proves that no runtime package imports the evaluator.

### Static dependency check (R15.1, R15.7)

Chosen: **dependency-cruiser** with forbidden-edge rules (runtime packages may not reach `evaluation/**`, transitively), plus a small custom scanner based on the TypeScript compiler API that fails on any computed `import()` or `require()` specifier and on string literals naming evaluation paths in runtime source. Reasons: dependency-cruiser expresses transitive reachability rules declaratively and is widely used; it cannot see a computed specifier, so the custom scanner covers that gap. Alternatives: madge (graph and cycles, no forbidden-edge rules), a custom scanner alone (fewer dependencies but more code to trust). Versions are pinned before implementation (R20.6). A positive control adds a fixture file that imports an evaluation module and requires a reported violation.

(amended 2026-11-17, task 4.2) This dependency-cruiser plus compiler-API scanner analysis, including its string-literal scan, is **TEST-TIME evidence only**. It is never counted as the run-time `import_analysis` result of the Ground_Truth access-denial verification, which is a separate, self-attesting scan of the built `dist/` (see "Task 4.2 design decisions (2026-11-17)", item 7). The test-time analysis is **MANDATORY in task 4.11** as the independent analysis of the sources and of the built `dist/`. Its string-literal exception list (at least `src/isolation/probeSet.ts` and the tests) is fixed in task 4.11 and approved by the human.


---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Testing by properties applies to the deterministic modules: bundler, citation verifier, expression language, policy, comparator, masking, canonical JSON, Evidence_Store, status derivation, payload auditor, strict response gate, loop control (with a scripted provider and a fake clock and fake HTTP), and the evaluator scoring core. It does not apply to container flags, mounts, network measurements, the real Kiro CLI, or documentation requirements. Those use integration and smoke tests (see Testing Strategy).

The reflection step removed redundancy: the encoding cases of R7.5, R8.4 and R8.5 are one property; the tamper, chain, sequence and read-only verification clauses of R12 are one property; the limit and termination clauses of R8.10 and R11 are one loop-control property; the status rules of R6.4 to R6.7 form one derivation property (Property 5, which also covers order independence, R6.18), the independence of the four facts is its own property (Property 6, R6.17), origin immutability and the no-inheritance rule of R6.14 are one property (Property 7), and the unknown-id error is its own property (Property 31, R6.19). The Approval_Store has its own properties (32, 33) and the Run_Lease check has Property 34. The mutex and Run-lock behavior (R24.4 to R24.13) is OS behavior and is tested by integration tests with the real named mutex, not by PBT.

### Property 1: Source_Bundle determinism and manifest equality

*For any* valid allowlist and any set of file contents (with any mix of CRLF, lone CR and LF), building the Source_Bundle twice produces byte-identical manifests and bundle content; the manifest lists exactly the allowlist paths in order, each with the SHA-256 of the content after CRLF and lone CR are replaced by LF; and the reads performed are exactly the listed files.

**Validates: Requirements 1.1, 1.2, 1.6, 1.7, 1.8**

### Property 2: Source_Bundler fails closed on any invalid allowlist

*For any* valid allowlist into which exactly one defect is introduced (absolute path, traversal segment, directory, link, duplicate, missing file, unreadable file, non-string entry, empty list, missing `files`, invalid JSON, or a difference from the Markdown table), the Source_Bundler returns an error naming the defect and produces no bundle and no manifest.

**Validates: Requirements 1.3, 1.4, 1.5**

### Property 3: Citation verification is sound and complete

*For any* file content, line range of at most 100 lines inside the file, and quote, `verifyCitation` returns `verified` if and only if the quote, after LF normalization, is a contiguous exact substring of the LF-joined text of that range; and for any substring taken from that text the result is `verified`. The result is identical on repeated calls with the same inputs.

**Validates: Requirements 5.2, 5.5, 5.7**

### Property 4: Citation failures are classified by the first failing check and stay local

*For any* Claim with several Citations and any bundle, each Citation yields exactly one result; a failed Citation carries the reason of the first failing check in the fixed order (`malformed_citation`, `file_not_in_bundle`, `range_out_of_bounds`, `quote_not_found`), or `source_unavailable` when the cited file's hash, readability or UTF-8 validity fails; the Claim content and every other Claim's results and statuses are unchanged.

**Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.9**

### Property 5: Evidence statuses are derived per kind, from counts, and independent of order

*For any* set of Citation results of a Claim revision, `deriveSourceStatus` pools the results of all `source` records (`verified` counts as `supports`, `failed` as `contradicts`) and is `absent` when both counts are 0 (including no `source` record), `supported` when only `verified` results exist, `contradicted` when only `failed` results exist, and `mixed` when both exist; and *for any* multiset of Evidence outcomes (`supports`, `contradicts`, `inconclusive`) of one Claim revision, including the empty multiset, `deriveExperimentStatus` is `absent` when there is no `supports` and no `contradicts`, `supported` with `supports` only, `contradicted` with `contradicts` only, and `mixed` with both, counting `inconclusive` as neither; the result is identical for every ordering of the same records and for repeated derivation, and depends on no other input.

**Validates: Requirements 5.8, 6.4, 6.5, 6.6, 6.7, 6.18**

### Property 6: The four facts are independent

*For any* set of Claim revisions and *for any* sequence of single updates, each being one of "append a `source` Evidence record", "append an `experiment` Evidence record" or "append an Approval_Record", the stored representation of the other three facts of the updated Claim revision, and of all four facts of every other Claim revision, is byte-identical before and after each update; and the Approval status of a revision is a function of the Approval_Store only, while neither Evidence_Status is a function of Approval_Records.

**Validates: Requirements 6.5, 6.6, 6.9, 6.17**

### Property 7: Origin is immutable and Claim revisions inherit nothing

*For any* sequence of Hypothesis revisions, including revisions whose Claim content is identical to an earlier revision, every Claim revision the loop creates has a new revision identifier, Origin `ai-inferred`, both Evidence_Statuses `absent` and Approval status `none`, and no Evidence record, Evidence_Status or Approval_Record of an earlier revision is copied, re-linked or counted for it; the earlier revisions keep their own records readable; the Claim identifier stays the same across revisions; each new Hypothesis revision records its predecessor and the Evidence ids that prompted it; *for any* request to change the Origin of a stored Claim revision, the request is rejected, the Origin is byte-identical afterwards and the rejection is recorded with the component identity; and *for any* AI-supplied Origin, Evidence_Status or approval-like value, the value is ignored and a record that omits the value is written.

**Validates: Requirements 4.10, 4.11, 4.13, 6.1, 6.2, 6.4, 6.14, 6.16, 11.5, 12.7**

### Property 8: Evidence is append-only, written only by its owners, and contradictions are never hidden

*For any* sequence of Evidence appends, revisions and reports, the set of Evidence records only grows; an append of kind `source` by any component other than the Citation_Verifier, an append of kind `experiment` by anything other than the rules for `match`, `mismatch` and `not_comparable`, and an append of any other kind are each rejected with all records unchanged and the rejection recorded; and every rendered report entry for a Claim revision that has an Evidence record with outcome `contradicts`, or a `contradicted` or `mixed` Evidence_Status of either kind, shows that status and the id of every contradicting record, with no cap, in the same entry as any `supported` Evidence_Status or `approved` Approval status of that revision.

**Validates: Requirements 6.3, 6.12, 6.13, 6.15**

### Property 9: Experiment_Policy decisions are deterministic

*For any* Experiment (valid or malformed) and any valid policy configuration, `decide` returns exactly one decision with a rule-id list in the fixed order, never throws, and returns a byte-identical decision on repeated calls.

**Validates: Requirements 8.2, 8.3, 8.9**

### Property 10: Reset and the test namespace are rejected under all encodings

*For any* request whose path is `/reset`, or a path in the `/test/` namespace (including `/test/orders/{id}/ship` with any id), transformed by any combination of case changes, percent-encoding of any characters (up to two encoding rounds), backslash substitution, repeated slashes, a trailing slash, or a query or fragment suffix, the Experiment_Policy rejects the Experiment and lists the deny rule, and the Experiment schema rejects the preparation steps that carry a method or path.

**Validates: Requirements 7.3, 7.5, 8.4, 8.5**

### Property 11: Accepted Experiments contain only allowlisted, in-limit content

*For any* Experiment accepted by the policy, every request has a method and path string exactly equal to an allowlist entry, every path parameter is a valid integer or a declared bind, every header is allowlisted with its allowed value, there is no absolute URL, host or traversal, and the request, state check, preparation step and body-size counts are within the limits; and for any Experiment that violates one of these, the decision is reject.

**Validates: Requirements 8.1, 8.7, 8.8**

### Property 12: Masking is idempotent

*For any* JSON value and any mask configuration, `maskJson(maskJson(v, cfg), cfg)` equals `maskJson(v, cfg)`, and masking never adds a path that was absent.

**Validates: Requirements 10.2, 10.12**

### Property 13: Comparator results are exact, ordered and repeatable

*For any* Prediction, Observation and mask configuration, the result is `match` if and only if the status and every predicted field equal the observed values after masking with exact type and value (observed fields not named are ignored); otherwise `mismatch` with the differences ordered with `$status` first and the rest by ascending code-point path; `not_comparable` is returned for `not_executed`, `timed_out`, a missing Prediction, an unparseable body or an invalid mask configuration; the inputs are unchanged; and repeated calls give byte-identical output.

**Validates: Requirements 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 10.10, 10.11**

### Property 14: Canonical JSON and record round trip

*For any* record built from JSON values, `parse(canonicalJson(record))` equals the record, `canonicalJson` is stable on its own output, keys are sorted, no insignificant whitespace is present, and writing the record to the Evidence_Store and loading it back produces an equal record; exact AI bytes stored as blobs read back byte-identical with a matching hash.

**Validates: Requirements 12.15, 17.8**

### Property 15: Tampering with a Run directory is always detected, and verification does not write

*For any* sealed Run and any single modification (altering, deleting, inserting, reordering or truncating a record or blob, or adding an unlisted file), `verifyRunDirectory` returns failure with the matching mismatch kind (`modified`, `missing`, `unlisted`, `chain_break`) and the affected id or path; an unmodified Run returns success; sequence numbers start at 1 without gaps; the first record's predecessor is 64 zeros; a directory without a manifest is `incomplete`; and the directory is byte-identical before and after verification.

**Validates: Requirements 12.4, 12.6, 12.8, 12.9, 12.10, 12.11**

### Property 16: Records and artifacts containing secrets are rejected whole

*For any* record or blob that contains a configured secret value or secret pattern at any position, the Evidence_Store writes no part of it and appends a rejection that names the pattern identifier and not the value; and for any Run with a secret set in the environment, that value appears in no artifact, manifest, audited payload or log.

**Validates: Requirements 12.13, 19.2, 19.7, 19.9**

### Property 17: A failed write leaves only a complete, valid prefix

*For any* append operation interrupted at any step (failure injection at each write, flush and rename step), the verification operation sees either the state before the append or the state after it, never a partial record, and the store signals an unrecoverable error to the orchestrator.

**Validates: Requirements 12.14**

### Property 18: Every Run terminates within bounds with exactly one reason

*For any* scripted provider behavior (errors, timeouts, unparseable or oversized responses, invalid Hypotheses, empty Experiment lists, blocked audits, policy-rejected or limit-exceeding Experiments) and any valid configuration, the Run ends with exactly one termination reason from the defined set; iterations never exceed the Iteration limit; policy-accepted Experiments never exceed the Experiment limit; policy rejections never count toward that limit and stop the Run at their own limit; a blocked audit is never retried and never counted as a retry; no more than retries plus one attempts are made per call; the elapsed fake-clock time is at most the Run time limit plus 30 seconds; after any limit is reached (Iteration, Experiment, total time, rejected-Experiment, provider retry) no further provider call is made and no closing revision is created; the Run_Manifest names as `finalHypothesisRevision` the last revision that passed schema validation and Citation verification, or `none` when no revision passed; Evidence records of Experiments executed after that revision are kept and are not summarized into a new revision; and a Run_Manifest is written. For any invalid configuration value the Run does not start and creates no Run content.

**Validates: Requirements 2.10, 3.8, 3.9, 4.9, 8.10, 8.11, 11.7, 11.8, 11.9, 11.10, 11.11, 11.12, 11.13, 11.14, 11.15, 11.16, 11.17, 11.18**

### Property 19: The Payload_Auditor blocks forbidden content and passes verified content

*For any* payload built from verified parts, inserting a canary, a decoy, an n-gram window of a restricted file, a non-allowlisted path field, an altered, added, missing or reordered Source_Bundle file, a part that is not a stored artifact of the Run, or a secret value at any position makes the audit return `blocked` with the matching check and an identifier (never the value) and creates no `AuditedRequest`; and a payload built only from verified parts that contains none of these returns `pass`.

**Validates: Requirements 2.4, 2.5, 2.6, 2.7, 2.8, 2.13, 11.2, 11.3**

### Property 20: Audit fails closed and binds the transmitted bytes

*For any* audit configuration that is missing, unreadable, empty, or lacks canaries, decoys, fingerprints or the allowlist, the audit returns `blocked`; and for any audited payload, mutating any byte after the audit makes the provider refuse to send, so the transmitted hash always equals the audited hash.

**Validates: Requirements 2.3, 2.9**

### Property 21: Untrusted AI responses are gated whole

*For any* provider response that exceeds the size limit, exceeds a count limit, is not valid JSON, is nested deeper than 32 levels, has a duplicate key, has a field the schema does not define, or carries a reserved authority name anywhere except the top level of a Claim, the whole response is rejected with a recorded reason, no part of it is used or passed to a later request, and the rejection counts as one failed call; and for any valid response, the parse is strict and the exact received bytes are stored.

**Validates: Requirements 4.2, 4.3, 4.8, 7.2, 7.4, 7.7, 17.1, 17.3, 17.4, 17.5, 17.6, 17.9**

### Property 22: Mock_Provider is deterministic and never fabricates

*For any* request bytes, the Mock_Provider returns byte-identical responses regardless of call count, order of earlier calls and time; for any request with no fixture it returns an error identifying the request as unmatched and no response body.

**Validates: Requirements 3.3, 3.12**

### Property 23: Runs with identical inputs produce identical records, and replay detects divergence

*For any* configuration and Mock_Provider response script, two Runs against the same fake Legacy_App starting state produce the same records in the same order with byte-identical canonical serialization after the excluded fields are removed, with identical identifiers; `compareRuns` reports `identical`; and replaying a recorded Run reports `identical` unless a request hash differs, in which case it reports `diverged` with the first differing record and calls no provider other than the Mock_Provider.

**Validates: Requirements 22.1, 22.2, 22.4, 22.5, 22.7**

### Property 24: Expression evaluation is total and deterministic

*For any* expression accepted by `validateExpr` and any JSON input document, `evaluate` returns either a value or a defined error, never throws, terminates within the step limit, and returns the same result on repeated calls; and *for any* JSON value that `validateExpr` rejects structurally, `evaluate` returns `invalid_expression` and never `ok: true`.

**Validates: Requirements 4.6**

### Property 25: Expression arithmetic matches the reference model, and expressions round trip

*For any* integer operands, `add`, `sub`, `mul` and `idiv` with each rounding mode return the value of an exact big-integer reference model or `overflow` or `division_by_zero` exactly when the model result of any node (final or intermediate) is outside ±(2^53 − 1) or the divisor is zero, with `at` naming the first such node; short-circuit `and`, `or` and `if` evaluate only the required operands; and for any valid expression, parsing its canonical serialization gives an equal expression, while an expression that exceeds the node, depth or argument limits is rejected by validation.

**Validates: Requirements 4.6, 4.8**

### Property 26: The evaluator's expression implementation agrees with the runtime's

*For any* valid expression and input document, the evaluator's own implementation and the `packages/analyzer` implementation return the same result or the same error code.

**Validates: Requirements 4.6, 14.4**

### Property 27: The evaluator is verify-first and deterministic

*For any* Run directory with a single altered, missing or unlisted artifact, or with no manifest, or an Approval_Store that fails chain verification (R13.13), the evaluator exits non-zero, names each affected artifact, and produces no score; and *for any* identical inputs (Run artifacts, Ground_Truth, Migration_Decisions, Conformance_Baseline), two executions produce byte-identical output that contains no wall-clock value, process id, random value or absolute path.

**Validates: Requirements 13.4, 13.5, 13.6, 13.11, 14.12**

### Property 28: Axes are scored independently from the same Prediction

*For any* scenario unit whose legacy reference and approved target differ, and any Prediction derived from Claims, a Prediction that equals only the legacy reference scores `correct` on axis A and `incorrect` on axis B, a Prediction that equals only the target scores the reverse, and both scores are computed from the same Prediction.

**Validates: Requirements 14.1, 14.3, 14.7, 14.8**

### Property 29: Prediction derivation is a union with explicit conflicts

*For any* set of Claims and unit inputs, a Claim applies if and only if its condition evaluates to true; a Claim whose expression cannot be evaluated does not apply and its reason is recorded; the Prediction is the union of the effects of the applying Claims; and a status or field that two applying Claims give with different values is `conflicting` and is correct on neither axis.

**Validates: Requirements 14.4**

### Property 30: Scoring is a partition with correct denominators

*For any* set of units, Predictions and references, each unit on each axis is exactly one of `correct`, `incorrect`, `uncovered` or `baseline_not_covered`; `baseline_not_covered` units are excluded from the axis A numerator and denominator and listed by id; `uncovered` units stay in the denominator of each axis that has a reference; every `uncovered` unit has exactly one reason code from `no_applying_claim`, `fixture_not_reproducible` and `unsupported_request_form`, the report counts the `uncovered` units per reason code, and every unit with the second or third code appears in the evaluation-limitations list with its code and in no AI-failure count; a unit is `incorrect` only when at least one Claim applies and the reference condition fails; and no merged score is reported without both axis values.

**Validates: Requirements 14.2, 14.5, 14.6, 14.9, 14.13, 14.14, 14.15**

### Property 31: Querying an unknown Claim revision is an error

*For any* identifier that is not the identifier of a stored Claim revision, a query for Origin, for either Evidence_Status, for the Evidence records, or for the four facts returns an error that identifies the identifier as unknown, and never returns a default value such as `absent` or `none`.

**Validates: Requirements 6.19**

### Property 32: Approval_Store records round-trip and the chain detects tampering

*For any* sequence of valid Approval_Records, serializing, storing, loading and parsing produces records equal to the originals; sequence numbers start at 1 without gaps; the first record's predecessor hash is 64 zeros; the verification operation succeeds and writes nothing; and *for any* single modification of the stored file (altering, deleting an internal record, inserting, reordering or truncating the content of a record), verification fails, reports the affected sequence number with the kind `modified`, `missing` or `chain_break`, and still writes nothing. The same golden vectors are accepted by the PowerShell writer and by the TypeScript reader.

**Validates: Requirements 23.2, 23.9, 23.11**

### Property 33: Approval validation, supersession and derived status

*For any* otherwise valid Approval_Record in which exactly one rule of R23.7 is violated (a missing mandatory field, a field outside its length limit, a decision outside the three values, a timestamp that is not ISO 8601 with offset, a missing or other actor declaration, an unresolvable target, or a `supersedes` that names a non-existent record, a record of another target, or an already superseded record), the validation rejects it, names each missing or invalid field, and leaves the store byte-identical; *for any* accepted sequence of records for one target, the Approval status is `none` when the sequence is empty and otherwise the decision of the record with the highest sequence number, a superseding record is always the latest for its target at the time it is stored, and every superseded record stays unchanged and readable; and the status of a target never changes when records of another target are appended.

**Validates: Requirements 6.9, 23.1, 23.5, 23.7, 23.12**

### Property 34: The Run_Lease gates every request

*For any* sequence of lease observations (each with any combination of lease file presence, well-formedness, Run identifier, nonce, revoked marker and heartbeat counter values) and any advance of a fake monotonic clock, the lease check reports valid exactly when the lease is present, well-formed, bound to the configured Run identifier and nonce, not revoked, and its heartbeat counter changed within the staleness window; no `HttpPort.send` call is made at a moment when the check reports invalid; an Experiment whose lease turns invalid before its first request-sequence request is `not_executed` with the reason `lease_unavailable`, and one whose lease turns invalid after at least one such request is `aborted` with that reason and the responses collected so far; and a stale heartbeat maps to the termination reason `launcher_killed` and every other mid-run invalidity to `lease_unavailable`.

**Validates: Requirements 9.4, 9.5, 24.9, 24.12, 24.15**

The property is run over generated settings that satisfy the three rules of "Lease timing" (H from 500 to 2000, S from 3 H to 6000, P as defined), a fake monotonic clock, and scripted beat sequences. A healthy Launcher (beats at most H apart, propagation delays up to D, jitter up to J) is never judged invalid, at start or while the Run is in progress. A Launcher that has stopped is judged invalid no later than S + P (+ D) after the last change the runtime saw, and a lease whose Launcher was already stopped at start never passes the start-up proof and no request is sent. A counter that decreases is `malformed`. Transient read failures of `revoked` or `lease.json` shorter than U delay a request and never end the Run or let a request through; an indeterminate reading that lasts U ends the Run as `lease_unavailable`; failures of `heartbeat` are only "no observation".

### Property 35: Claim revisions without supporting evidence are listed by Evidence only

*For any* set of applying Claim revisions with any four-fact values, a revision is in the "no supporting evidence" list if and only if neither its `source` nor its `experiment` Evidence_Status is `supported`, regardless of its Approval status and Origin; and each report entry carries the four facts as four separate fields with no combined field.

**Validates: Requirements 6.10, 14.10**

### Property 36: Preparation steps are validated and translated by one definition

*For any* preparation table accepted by `loadPreparationTable` and *for any* preparation step (a kind and parameters, valid or not), the rule POL-011 of the Experiment_Policy accepts the step if and only if the runner's translation of the step succeeds, and both use the one loaded definition. In particular POL-011 rejects a step that gives only one of `product_n` and `quantity_n`; that leaves a gap in the numbering; that uses an index above the maximum, an index of 0, or an index written with a leading zero; that has fewer lines than the minimum; that has a value of the wrong type or outside its range; and that has a parameter the table does not define. For an accepted step the translated body lists the lines in numeric order with exactly the given values. A table that would allow more than 16 parameters for one kind is refused by the loader.

**Validates: Requirements 7.3, 8.2, 8.3, 9.10, 9.12**

---

## Error Handling

| Situation | Behavior | Requirement |
|-----------|----------|-------------|
| Invalid run configuration (a required key absent, a present value that is null or invalid, an unknown key), limit out of range, unset credential for a real provider, unknown base address | Refuse to start. Report the setting by name. No Run content, no default substituted | R11.8, R18.3, R19.6 |
| Policy configuration missing, malformed, or lists reset or test operations | Every Experiment rejected; Run refuses to start | R8.6 |
| Isolation check fails or cannot complete before the Run | Refuse to start, name the check, create no Run content | R15.11 |
| Source_Bundler error | Stop, no bundle, no manifest | R1.3 to R1.5 |
| Audit result `blocked` | No call, no retry, termination `payload_audit_blocked`, manifest written | R2.10 |
| `audit_violation` from a provider call (request not audited, already used, held bytes not matching the audited hash) | No provider call was made. Never retried, not counted against the retry limit. Stop the Run at once with termination `error` (R11.15), record the violation (`code`, `requestKind`, hashes only; never payload bytes), write the Run_Manifest | R2.3, R11.15 |
| Provider error, unparseable output, timeout, oversized or over-count response | Discard the response; retry up to the limit with a new audit; then `provider_failure` | R3.8, R3.9, R17.9 |
| Hypothesis or Experiment fails schema or expression validation | Reject the whole Hypothesis, or only the invalid Experiment; record errors; keep the predecessor revision | R4.8, R7.4, R11.6 |
| Citation fails | Record the failure reason per Citation; the Claim is kept; the `source` Evidence_Status follows R6.5 and nothing else changes | R5.3, R5.4 |
| Policy reject | Record rule ids; count toward the rejected limit only; never execute or repair | R8.10 |
| Reset failure, preparation failure | `not_executed` with the reason; result `not_comparable` | R9.9, R9.12 |
| Run_Lease missing, invalid or revoked at start | Runtime refuses to start the Run, exits non-zero, no request, no Experiment record | R24.9 |
| Run_Lease invalid mid-run | No further request. Experiment not started: `not_executed: lease_unavailable`. Started: `aborted: lease_unavailable`. Termination `lease_unavailable`, or `launcher_killed` when the heartbeat went stale. Exit non-zero | R9.5, R24.12, R24.15 |
| Launcher cannot take the Run lock or the mutex | Exit non-zero, name `run_lock` or `conformance_mutex`, create no Run_Volume, no Run directory, no lease, no container | R24.8 |
| Conformance mutex returned in the abandoned state | No Experiment, no container, no Run_Volume; release the mutex and the Run lock; report `conformance_mutex_abandoned`; exit non-zero; recovery at the next explicit start | R24.17 |
| Export step fails (copy, verify, marker, move, final verify) | No `COMPLETE` (a written one is removed); Reason_File names the step; Run reported `incomplete`; Run_Volume kept; Launcher record `kept_for_diagnosis` with `volumeCleanup` `kept` / `export_incomplete` | R12.21, R12.22 |
| Reader meets a Run without a valid Completion_Marker or with a failing verification | Run is `incomplete`; no scoring, comparison or replay; non-zero exit | R12.23, R13.6, R22.8 |
| Network `phoenix-discovery-lab` does not exist when the Launcher starts | Refuse to start; no Run_Volume; report that the override is not applied | R18.13, R18.20 |
| Approval_Store command: missing or invalid field, unresolved target, bad `supersedes`, bad actor | Store byte-identical; names each field; non-zero exit | R23.7, R23.12 |
| Approval_Store command: write fails or the store mutex is not obtained | Temp file removed, nothing reported as stored, non-zero exit | R23.13 |
| Approval_Store chain fails verification when the evaluator reads it | Evaluator refuses (no score), error report names the sequence number | R13.13, R23.9 |
| Unknown Claim revision identifier in a facts query | Error that names the identifier as unknown; no default value | R6.19 |
| Start gate: Payload_Audit configuration check or Ground_Truth access-denial verification not passed in this Run | Run does not start; no Run content | R2.16, R15.14, R15.15 |
| Request or Experiment time limit | `timed_out` (request phase) or `not_executed` (earlier phase); lock released | R9.14 |
| Legacy_App unhealthy at start | Stop with an error; execute nothing | R9.1 |
| Denied read of an evaluation location | Record the attempt; terminate with `isolation_violation` | R15.6 |
| Record write fails | No partial record is visible; unrecoverable error; termination `error`; no further provider request | R12.14, R11.15 |
| Secret found in a record | Reject the whole record; append a rejection without the value | R12.13 |
| Evaluator input mismatch, missing manifest, bad Ground_Truth | Non-zero exit, error report naming the artifact, no score | R13.5 to R13.7, R14.11 |
| Tool-call event in Kiro CLI output, or tool-call state undeterminable | Fail the call, discard the response, record the event | R16.7, R16.8 |
| Kiro_CLI_Provider safety status `UNVERIFIED` without the R21.11 approval | Refuse to transmit | R16.16 |

Error records never contain a secret, a canary, a decoy or a fingerprint value. Error text is plain text and is escaped when displayed (R17.8). An unexpected exception in a deterministic module is converted to a defined failure (`POL-099`, `error` termination); it is never swallowed silently.

---

## Testing Strategy

### Frameworks

- **Vitest** for unit and integration tests, and **fast-check** for property-based tests. Both support TypeScript strict mode and are common in the Node.js ecosystem (D8, R20.12). Exact versions are recorded in the version-pinning record before implementation (R20.6, R20.7). The JSON Schema validator (candidate: Ajv) and the Node.js LTS image digest are pinned the same way.
- The host has no Node.js (R20.10). Builds and tests run in the toolchain container (`infra/discovery/toolchain.Dockerfile`) with `--network none`; only the install step has registry-only network access, and `node_modules` lives in a named volume (see Build Reproducibility). Installing anything on the host needs separate human approval (R20.11). The Kiro development agent does not run `npm ci`, a build or a test until that approval exists.
- Test commands use single-run mode (`vitest --run`), never watch mode.

### Property-based tests

- One property-based test per Correctness Property (Properties 1 to 36), each configured for **at least 100 iterations**.
- Each test carries a comment with the tag `Feature: discovery-loop, Property N: <property title>`.
- Deterministic modules take injected ports (`FileSystemPort`, `HttpPort`, `LeasePort`, `Clock`, `AiProvider`), so properties run without Docker, network or wall-clock time. Generators produce edge cases: mixed line endings, empty files, BOM, non-BMP characters, boundary line ranges, deeply nested JSON, duplicate keys, encodings of denied paths.
- Properties 5 to 8 and 31 use generated sequences of store operations over an in-memory store with the real status functions; Property 6 compares the serialized representation of all four facts before and after each single update.
- Property 18 uses a scripted provider and a fake clock. Property 23 uses an in-memory fake Legacy_App that answers the same Test API shapes with neutral widget-style data. No legacy business value appears in a generator or fixture.
- Property 17 uses a file-system wrapper that fails at a chosen step.
- Property 26 runs both expression implementations in one test process (a third test location that imports both). Golden vectors in `packages/analyzer/test-vectors/` are data files used by both packages.
- Properties 32 and 33 run in TypeScript against the `ApprovalReader` and a reference validator. The PowerShell command is checked against the same **golden vectors** (records and their expected canonical bytes and hashes) and by example tests that run the real script on a temporary store: one case per R23.7 condition, concurrent invocations, a failed write. fast-check is not used inside PowerShell.
- Property 34 uses a fake monotonic clock and a scripted lease directory view.
- PBT is **not** used for container flags, mounts, networks, Kiro CLI behavior, the named mutex and file-handle locks, `.gitignore`, version pinning or documentation.

### Unit and example tests (kept small)

- Schema fixtures: one valid and several invalid examples per schema (M1), including: an Evidence record of kind `source` with an experiment field, a kind other than `source` or `experiment`, an AI proposal that carries a reserved field.
- Mock_Provider: fixtures exist for the three request kinds; unmatched request error (R3.13).
- Runner with fake HTTP and a fake `LeasePort`: reset first, preparation order, `not_executed` and `aborted` reasons, time limits.
- Pinning check: exact versions, mismatch reports the name and both versions (R20.9).
- Start gate truth table: `mayStartRun` is true for exactly one of the four input combinations, and the Payload_Audit result and the access-denial result are produced by different modules (R2.16, R15.15, R15.16).
- Approval flow: an approval without any mandatory field is rejected by name (R23.7); an actor other than `human` or `kiro-development-agent` is rejected; there is no timestamp parameter.
- Evaluator report: Mock-provider flag, Approved_Divergence list, `uncovered` units per reason code, the evaluation-limitations section names every limited unit, four facts as four fields.

### Integration and smoke tests (PowerShell and container checks, in the style of `tests/legacy-sample/`)

| Area | Check | Positive control |
|------|-------|------------------|
| Import isolation (R15.1, R15.7) | dependency-cruiser rules plus the computed-import scanner. Also: the runtime entry point does not import `report` or `ApprovalReader` | A fixture that imports an evaluation module is reported |
| Ground_Truth access denial (R15.2, R15.3, R15.8, R15.14) | `docker inspect` mount list equals the table; read, list, stat probes in the runtime container fail. This test is separate from the Payload_Audit tests | The same probes in the evaluator container succeed |
| (amended 2026-11-17, task 4.2) Ground_Truth access denial, evidence rules | The independent assurance exists only when task 4.11 records the evaluator-rights positive control (same `probeSetSha256`, same probe code, every probe `readable`) together with the runtime-rights result and the Launcher mount list; `assertDenialWithControl(runtimeRun, evaluatorRun)` counts a denial only with such a control. The dependency-cruiser plus compiler-API scanner analysis is MANDATORY in task 4.11 and is never counted as the run-time `import_analysis`. See "Task 4.2 design decisions (2026-11-17)" | Evaluator-rights run with every probe `readable` |
| Payload_Audit (R2.13) | One payload per violated check is blocked. Separate from the access-denial test | A clean payload passes |
| Canary scan (R15.9) | A Mock Run leaves no canary or decoy in any artifact, payload or log | A Run seeded with a canary through a test-only channel is detected |
| Evaluation output (R15.10) | A Run with an unreadable evaluation result file present | A test-only config naming the evaluation output location is rejected |
| Approval_Store write access (R23.3) | Under the runtime access rights, `discovery/approvals/` is not visible and not writable. Under the evaluator and `report` container, it is readable and a write fails | The host-side command can write |
| Discovery_Override isolation test (A13, R18.21 to R18.28) | `tests/discovery-loop/test_discovery_network_isolation.ps1`, groups A to F as specified in Network topology. Includes the topology of the applied state, reachability from a probe with the runtime's network flags, forwarding, runtime rights with a negative fixture, restoration and `not measured` records. Evaluator and builder have `--network none` (checked by `docker inspect`) | Each group has its own control (see the group table), including a deliberately added container on the lab network and a deliberately non-compliant container definition |
| Legacy isolation test (R18.18, R18.22, R18.27) | `tests/legacy-sample/test_network_isolation.ps1` is run **after the override is removed**; the Discovery_Override test (group E) executes it and fails if its result is missing or stale. The existing test is **not** replaced, and a skipped or not-run existing test is not evidence of safety | A result older than the removal step counts as a failure |
| Run export (R12.17 to R12.24) | The export procedure cases listed under Run_Volume and the Launcher export procedure: positive control plus one negative case per failure kind | A complete Run is accepted by every reader |
| Lab network (M4) | `discovery-runtime` reaches `reverse-proxy:8080`; no route to the Internet; TCP and UDP port scan from the runtime against `reverse-proxy`; the runtime has no listener | Connection to a service on `discovery-lab` succeeds |
| Network (R16, R18) | Sandbox routes measured per protocol; AI_Sandbox not on `legacy-internal`, `legacy-api` or `discovery-lab` | Probe from a canary container shows the probe can connect where allowed |
| Mutual exclusion (R24.13, R24.14) | Cases (a) to (e) of the Mutual Exclusion section, with the real named mutex | Each case has its own control: the lock is acquirable once the holder has ended |
| Evaluator container | Write to the Run directory fails; `--network none`; output only in the results directory | A write to the output directory succeeds |
| Credential (R19.9, R19.10) | Mock Run with no credential variables; Run with a canary secret in the environment | Secret scan finds a deliberately written secret |
| Docker Desktop file behavior (OD-3) | Read-only enforcement on single-file and directory mounts, rename and fsync inside the Run_Volume, ownership of a new volume for the runtime uid, the non-root write and reopen-for-append behavior on the named volume (and, only as a measurement, on a bind mount, since the WSL report is locally unverified), directory rename atomicity on NTFS (not assumed), symbolic-link and junction handling, change propagation time of the lease directory | Same operations on a read-write mount succeed |

Integration tests that touch the Legacy_App run only after the user confirms (R21.3). Before the Launcher locking exists they run under the procedure and attestation of R24.1 and R24.2; after that they run through the Launcher.

---

## Phased Delivery and Gates (R21)

The MVP is **M0 to M5**. Implementation of M0 to M5 starts only on an explicit human instruction to start implementation, recorded as an Approval_Record for the Gate `start-implementation`. The approval of this spec, of the design or of the task list does not count (R21.19). M6 and M7 are outside the MVP and need their own approvals (`m6-start`, `m7-start`; R21.10). Transmitting the Source_Bundle to a third-party AI service needs a further approval (`transmit-source`, R21.11).

| Milestone | Content | Acceptance (summary) | MVP | Gate before start | Properties and tests |
|-----------|---------|----------------------|-----|-------------------|----------------------|
| M0 | Prerequisites: Version_Pinning_Record, container-based Node.js runtime, drafted Discovery_Override (artifacts listed in M0 Artifacts; a version counts as verified only when its entry in `docs/version-pinning.json` has the status `verified`, R20.13) | Verified exact versions (status per `docs/version-pinning.json`, tasks 0.9, 1.1 and 1.2; the toolchain packages were verified in 0.9 and `ajv` and `ajv-formats` in M1); `container-runtime` approved; `override-draft` approved; no host installation (R21.17). The M0 checkpoint (tasks.md 0.14) is still open: the start instruction of 0.1 has no recorded wording and no Approval_Record, and M1 and M2 ran while it was open. The Approval_Record seq 1 for the Gate `override-apply` exists and the Discovery_Override is applied (task 2.19); the checkbox of task 0.13 is still `[ ]`, and whether the removal procedure and the isolation test without the override were presented at that approval is unconfirmed (see the evidence note under task 0.13) | Yes | `start-implementation` | Pinning consistency check; host has no new installation |
| M1 | Schemas, Evidence_Store, Approval_Store core (validator, chain, reader, golden vectors), status engine. The PowerShell approval command is not in M1: its minimal part is task 2.25 (M2) and the rest is task 4.10 (M4) | Fixtures validate; hash chains verify for both stores; round trips; altered record reported; every incomplete Approval_Record rejected by the validator (R21.2) | Yes | none beyond M0 | 5, 6, 7, 8, 14 to 17, 31 to 33, schema fixtures |
| M2 | Source_Bundler, Citation_Verifier, Experiment_Policy, Comparator, Experiment_Runner, lease watcher module with the `LeasePort` and `HttpPort` adapters (task 2.15), Launcher scripts (2.18, 2.21, 2.22), minimal approval command with the store-layer request interface (2.25), policy amendment for numbered preparation parameters (2.26), lease timing measurement (2.27) | Bundle equals allowlist; error cases; one Experiment executed after reset; policy rejects match; lease tests; Launcher and approval command unit tests; a valid lease-timing record from the measurement of task 2.27 (every kill-to-stop sample at most 10 seconds) | Yes | User confirmation before any test that touches the Legacy_App (R21.3) | 1 to 4, 9 to 13, 34, runner tests |
| M3 | AI client, Payload_Auditor, Mock_Provider | Identical responses; switch by configuration only; every blocked payload is blocked | Yes | none | 19 to 22 |
| M4 | One full loop with the Mock_Provider: orchestrator, runtime image wired to the Launcher (the Launcher itself is written in M2), access-denial verification, `discovery-lab` measurement | Terminates with a reason; manifest verifies; both start-gate inputs pass; override applied under `override-apply`; `discovery-lab` measurement exists; two identical Runs | Yes | `override-apply` (record seq 1 exists and the override is applied), and, while 0.14 is open, `m4-start-exception` (R21.21; no record exists yet) | 18, 23, 24, 25, isolation checks, end-to-end Mock Run |
| M5 | Independent_Evaluator, `report` entry point, **mechanical lock tests** | Refuses a bad hash; separate axes; reason codes and limitations; byte-identical output; lock tests (a) to (e) pass with the real mutex (R21.6, R24.13) | Yes | none | 26 to 30, 35, evaluator container checks, golden test on the committed baseline, lock tests |
| M6 | AI_Sandbox build and measurement; no source sent | Measured rights recorded; Requirement 16 checked item by item; safety status recorded | **No** | `m6-start` | Environment checks only |
| M7 | Real AI connection and one demonstration Run | Run with the Kiro_CLI_Provider terminates, passes the audit before every transmission, is scored | **No** | `m7-start` and `transmit-source` | One gated Run; the M4 Run is the regression baseline |

MVP completion requires M5 complete, and M5 is not complete without the mechanical mutual exclusion tests (R21.18, R24.3). If a milestone's condition is not met, the next milestone does not start and the failing condition is recorded (R21.9).

**Provisional transition from M4 to M5 (R21.22, 2026-11-30).** R21.22 lets the M5 tasks named in a human-approved Provisional_Transition_Record start while the M4 acceptance condition (R21.5) is not met. It is an exception to R21.9 for the M4 to M5 transition only. It is not an acceptance of M4, not a Gate, and not an Approval_Record: it adds no Gate identifier, no gate script, and no executing check. The hash comparison before each M5 task is a read-only computation by the Kiro development agent that is reported to the human. The R21.5 stop conditions, the R21.18 and R24.3 MVP completion conditions, the Ground_Truth access-denial verification, the Payload_Audit, the isolation tests, the mutual exclusion, and the existing per-operation human approvals stay unchanged. The Gate column of the M5 row stays `none` because the record is not a Gate. Results of M5 tasks obtained under R21.22 are labeled as such, every unmet item is re-evaluated at task 5.17 and at the MVP completion decision, and nothing is carried over automatically to M6 or later. R21.21 is not extended to M5. The approval names each approved task. The tasks 5.13 to 5.17 are not excluded by R21.22, but each is covered only by an approval of its own that names the task and its individual safety conditions, and every existing requirement and individual approval of those tasks stays in force. Running the checkpoint 5.17 is not the formal acceptance of M5 or of the MVP. While approved tasks run, `tasks.md` and its checkboxes are not changed and the results go to evidence outside the spec files; the hashes cover the whole files.

---

## M0 Artifacts and Version Candidates

M0 created the files below. None of them is executed, built, pulled or installed by M0. The npm lockfile does not exist yet (see Open Decisions).

| File | Role | State |
|------|------|-------|
| `docs/version-pinning.json` | Version_Pinning_Record (R20.6, R20.13): exact versions, source, observation date, integrity strings where observed, per-entry `verification.status`, and `pending_checks` | Created. Every entry has status `candidate_observed` |
| `package.json` | Monorepo root: npm workspaces `packages/*`, `packageManager`, `engines`, exact-version `devDependencies` (no range operator, R20.7) | Created. No `packages/*` member exists yet |
| `.npmrc` | `save-exact`, `engine-strict`, `ignore-scripts=true`, mandatory lockfile (version 3), registry fixed to the public npm registry with strict TLS | Created |
| `infra/discovery/toolchain.Dockerfile` | Toolchain image for install, build and test; base image pinned by index digest; checks the Node.js and npm versions at build; non-root build user | Created, **not built** |
| `infra/discovery/runtime.Dockerfile` | Multi-stage runtime image (`discovery-runtime`); build stage runs `npm ci --ignore-scripts` and the build; runtime stage copies only `dist/` and production `node_modules` | Created, **not built**; not buildable until the lockfile and packages exist |
| `.dockerignore` | Deny-all build-context filter that re-allows only `package.json`, `package-lock.json`, `.npmrc`, `tsconfig*.json` and `packages/**`; excludes `.env`, keys and nested `node_modules`/`dist` | Created |
| `infra/docker-compose.discovery.yml` | Discovery_Override: network `phoenix-discovery-lab` and `reverse-proxy` membership only | Created, **not applied** (Gate `override-apply`). Merge result rendered with `docker compose config` from standard input; nothing created |
| `.gitignore` entries | `discovery/runs/` (R12.12), `discovery/channel/`, `discovery/leases/`, `discovery/locks/` and `discovery/config/` (the generated audit configuration holds canary and fingerprint values and must never be committed); `discovery/approvals/` is deliberately **tracked** (not ignored) | Applied |
| `.env.example` entry | `KIRO_API_KEY=` placeholder (R19.4), used only by the Kiro_CLI_Provider after M6/M7 approvals | Applied in M0 |

**Candidate versions.** Each value below was read from public registry or image-index metadata on the observation date in the record. Each has status `candidate_observed`: availability at install time, integrity and compatibility have **not** been verified. Nothing is verified until the approved image pull and the approved `npm ci`, followed by the compatibility checks listed under `pending_checks`, have been run and their evidence recorded (R20.13). The verification check must not treat a `candidate_observed` entry as verified, and the dependent implementation does not begin (R20.8).

| Item | Candidate | Status | Why this one |
|------|-----------|--------|--------------|
| Node.js | 26.13.0 | `candidate_observed` | Active LTS line at the observation date |
| npm | 11.20.0 (bundled with Node.js 26.13.0) | `candidate_observed` | Using the bundled npm avoids a global npm install on the toolchain image (R20.10); a newer npm line was not chosen for that reason |
| Base image | `node:26.13.0-trixie-slim`, index digest `sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072` | `candidate_observed` | Tags are mutable; the digest is the pin |
| TypeScript | 6.0.3 | `candidate_observed` | The 7.x native line was not chosen because its JavaScript API is unstable, and dependency-cruiser needs a stable compiler API. Migration is deferred |
| Vitest | 4.1.12 | `candidate_observed` | The 5.1 line was published only days before the observation and is judged too new for a pin |
| Vite | 8.3.8 | `candidate_observed` | Inside the Vitest 4.1.12 peer range |
| fast-check | 4.10.2 | `candidate_observed` | Property-based tests (D8) |
| @types/node | 26.6.6 | `candidate_observed` | Type definitions for the Node.js 26 line |
| dependency-cruiser | 18.7.2 | `candidate_observed` | Static import analysis for the isolation rules (OD-6) |
| Ajv | 8.20.0 | `candidate_observed` | JSON Schema 2020-12 validation (use `Ajv2020`); added to runtime packages in M1 |
| ajv-formats | 3.0.1 | `candidate_observed` | `date-time` and similar formats; added with Ajv in M1 |

If any value changes before the first approved pull or install, the change is recorded in the record and the old value is not silently overwritten. The pinning consistency check (R20.9) compares `package.json` against the record and reports the dependency name and both versions on a difference.

## Build Reproducibility

Everything that runs Node.js runs in a pinned container. The host has no Node.js, no npm and no installed package (R20.10). Each of the steps below needs its own explicit human approval before it runs (safety.md); none has run.

| Step | Container | Network | Mounts | Notes |
|------|-----------|---------|--------|-------|
| Install | Toolchain image | Registry only (the npm registry host; no other destination) | Repository (source), `node_modules` in a Docker **named volume** | `npm ci --ignore-scripts` with the committed lockfile. The first approved run also creates the lockfile (open item) and is followed by `npm audit signatures` as a pending check. `node_modules` lives in the named volume so no package tree is written to a Windows bind mount |
| Build | Toolchain image | `--network none` | Same | `tsc -b` with `strict: true` and 0 errors (R20.2) |
| Test | Toolchain image | `--network none`, except the Test API integration tests that the user confirms | Same | `vitest --run`; the test that touches the Legacy_App is the only exception and joins `phoenix-discovery-lab` only through the Launcher path |
| Runtime image | Multi-stage build | Build stage: registry only | Build context = repository root filtered by the deny-all `.dockerignore` | Build stage runs `npm ci --ignore-scripts` and the build; runtime stage copies `dist/` and production `node_modules` only. `evaluation/`, `tests/`, `.kiro/`, `infra/`, `docs/`, `legacy/` and `.env` never enter the context |
| Image identity | n/a | n/a | n/a | After a build, the Launcher reads the image digest and the Run_Manifest records it as `toolVersions.runtimeImageDigest` with the Node.js, npm and dependency versions (R22.3) |

A change of any pinned version, of the lockfile or of the base digest changes the image digest. Two Runs that must be compared under R22.1 use the same image digest; the digest is recorded, not excluded from comparison, so a difference is visible in the manifest and not hidden.

## Steering Alignment (applied in M0)

The earlier version of this document listed steering changes as proposals. They have since been applied in M0 by the project owner's decision, and this section records the state. Nothing in `.kiro/steering/` is changed by this spec revision.

| File | Applied content |
|------|-----------------|
| `structure.md` | Origin/Evidence/Approval data-model convention (three concepts, `ai-inferred` / `human-authored`, separate `source` and `experiment` evidence, human-only approval); `packages/discovery-loop`, `evaluation/spec-restoration-evaluator`, `discovery/runs` and `discovery/approvals` in the layout and module tables; `infra/docker-compose.discovery.yml` and `infra/discovery/`; the Git rule: commit, push and merge only on an explicit per-operation instruction |
| `tech.md` | Node.js runs only in pinned containers; Kiro CLI headless as the first real-provider candidate inside an AI_Sandbox, gated by separate approvals; PowerShell 7 host tooling; Vitest and fast-check; Ajv 2020-12; npm workspaces with exact versions and `npm ci` only |
| `safety.md` | Approval rows for the override file and any network change, for image pull/build, container runs and `npm ci`/`npm install`, for sending a payload to an external AI service (provider and exact Source_Bundle hashes), and for Git commit/push/merge on explicit instruction; `legacy/src/` read-only and no pipeline modification |
| `product.md` | Success criterion 2: AI-inferred claims are distinguished from source evidence, experiment evidence and human approval |

Git rule (restated from `structure.md` and `safety.md`): the Kiro development agent runs `git commit`, `git push` or `git merge` only when the user explicitly instructs that specific operation in the conversation. An earlier instruction, a document approval or silence is not an instruction. This spec revision runs no Git operation.

Recorded as the state to keep consistent with this design: the `.gitignore` additions are applied (see M0 Artifacts) and the steering edits were applied in M0; `discovery/approvals/` is tracked in Git and is not ignored.

---

## Open Decisions for the Human

Decided and removed from this list: the form of the `discovery-lab` addition (separate override file defining the network and membership only, applying it stays a Gate; A10), the runtime start (`docker run` by the Launcher), the Run record storage (per-Run named volume with host-side verified export; A9), the choice of host-side PowerShell verification for the export (D18), the lock approach (Launcher with mutex, Run lock and lease), the mutual-exclusion scope and abandoned-mutex handling (A11, A12), the separate override isolation test (A13), the Approval_Store location and form, the limit-reached behavior (no closing revision), boundary-case scoring (`fixture_not_reproducible`, A6) and the request-body limitation (`unsupported_request_form`, A7).

| ID | Decision | Options | Recommendation |
|----|----------|---------|----------------|
| OD-1 | Version pinning: **resolved** by tasks 0.9, 1.1 and 1.2 (status per entry in `docs/version-pinning.json`; the original wording follows). Original: all pinned values were `candidate_observed` (see M0 Artifacts). Verification needed the approved image pull and the approved `npm ci`, then the compatibility checks of `pending_checks` | Verify each version, record evidence with date and source; replace a candidate only with a recorded change | Verify at the first approved pull and install; implementation of dependent parts does not start before |
| OD-2 | AI_Sandbox controller form and egress proxy product (M6) | Host PowerShell controller per call (recommended) versus a long-lived sandbox agent. Proxy product and destination list chosen in M6 | Controller per call; decide the proxy in M6 |
| OD-3 | Windows and Docker Desktop file behavior: **directory rename atomicity on NTFS** (not assumed), **bind-mount behavior** (including the reported non-root append problem, https://github.com/microsoft/WSL/issues/41991, locally unverified), read-only enforcement for file and directory mounts, rename and fsync inside a named volume, volume ownership for the runtime uid, symbolic-link and junction handling, and **lease propagation latency** to the lease directory | Measure in M1, M2 and M4 | Measure before relying on any of it. A slow lease propagation raises the staleness setting or fails the 10-second kill target. Lease propagation and the time from a Launcher kill to the stop of the container are measured by the separate procedure of task 2.27 ("Lease timing"); the other items stay with tasks 2.18, 2.20, and 4.x |
| OD-4 | Fingerprint policy for the Conformance_Baseline | Exclude observed-response subtrees (recommended; observed responses cannot be told from legitimate Observations) versus fingerprint everything and accept false blocks | Exclude and record the residual |
| OD-5 | Evaluator implementation details: expression evaluator re-implementation versus a shared pure package, the mapping of Baseline units to the evaluator's input document, the reference matcher kinds, and the data that marks `fixture_not_reproducible` and `unsupported_request_form` | Re-implement with shared golden vectors (recommended); verify the mapping and the marker data against the real files in M5 | Re-implement; verify in M5 |
| OD-6 | Dependency-analysis tool | dependency-cruiser plus a custom scanner (recommended), madge, or a custom scanner only | dependency-cruiser plus scanner; dependency-cruiser 18.7.2 is still `candidate_observed` |
| OD-7 | Interpretation notes C1 to C8 and C11 (C9 and C10 are stated explicitly in R24.12, R13.2 and R13.13). **Decided by the human on 2026-11-12:** C5 (see "Source_Bundler decisions"), C2 ("Masking decisions"), C8 ("Lease timing", with the added conditions that no Discovery Run starts before the propagation delay D is measured and that the 10-second requirement is accepted only by measurement), and C11 ("Store-layer request interface"; the entry points are reserved: the request front end is a test harness, not a general command, and the human reviews the C11 design again before task 2.25 is implemented), all as written in this document; the POL-011 decision is in "Numbered line parameters and the single definition". **Still to confirm:** C3 before task 2.18; C4 and C6 at task 4.4; C7 at M6. C1 is implemented and tested in M1 (M1 review resolutions 9 and 10); that is not recorded here as a confirmation of OD-7 | Confirm or amend, note by note | Confirm C3 before 2.18 |
| OD-8 | **Resolved** by task 0.11 (lockfile created and `npm ci` reproduced it) and re-run in 1.1 for the new workspaces. Original wording: the lockfile did not exist; it was to be created by the first approved `npm ci`/`npm install` run in the toolchain container and then committed (R20.7, R20.13) | Approve the install step with registry-only network | Done under its own approvals |
| OD-9 | **VM memory headroom of 3.9 GB.** The Docker Desktop VM has about 3.9 GB of memory available. The memory limits of the runtime, the legacy containers, the toolchain and the helper containers must fit together with headroom, and a build or test that runs while the legacy stack is up may not fit | Measure peak memory of the toolchain build, the runtime and the legacy stack in M0/M4, set limits from the measurement, and run heavy steps one at a time | Measure before fixing the limits; do not start a build while the Legacy_App stack and a Run are active |
| OD-10 | Single-session scope of the mutual exclusion (A11): exclusion across logon sessions, users or hosts is not provided; status `unresolved` | Accept as a documented residual risk (recommended), or add a host-wide lock later | Accept and keep listed in the Run_Manifest `residualRisks` |
| OD-11 | Behavior of the unmodified conformance runner on an abandoned mutex (read from the script as throwing before any scenario; unmeasured) | Measure in test (d, abandoned); if a scenario would run, report it | Measure first in task 2.22 (real mutex name, user confirmation, runner idle); the acceptance test stays in M5 (5.14, 5.15). Observation 2026-11-12: abandonment is reported only while another handle is open; real-name measurement deferred to M5 (see batch 1, item 5) |
| OD-12 | **Container form of the Test API integration run (task 2.20) before the runtime image exists (4.9).** R18.14 lets only `discovery-runtime` and `reverse-proxy` join `discovery-lab`; R18.23 names a probe only for the isolation test; R24.7 makes the Launcher the only supported way to start the runtime. A toolchain-image probe is therefore not covered by the requirements as written, and the spec does not decide whether it is allowed | (a) allow a Launcher-started toolchain probe for 2.20 only, as an interim means with the conditions of task 2.20, which would need the human to state that R18.14 is read this way (a requirements amendment, if the human wants it written down); (b) build the runtime image early (4.9 approval) and start it with an entry-point override; (c) a dedicated probe image under `infra/` (approval) | **Decided 2026-11-12: option (a)**, a toolchain-image probe started by the Launcher (`-Probe`); see "Implementation decisions, batch 1 (2026-11-13)", item 3. Its result is not evidence for any M4 isolation requirement |
| OD-13 | **Preparation line cap and fallback B.** A prepared state has at most 5 lines (numbered scalar parameters, POL-011). Fallback B (lists of flat scalar objects in `params`) is defined but **not approved** | B changes the M1 Experiment schema, its fixtures and security tests, the forbidden-key check for nested names, the policy rule vocabulary, and the runner translation | Keep the numbered parameters. If M4 shows `uncovered` units caused by the cap, report them with that reason; a switch to B needs a separate human approval and is never automatic |
| OD-14 | **Mask token of the M5 evaluator against the constant of C2.** `EvaluatorConfig` (M5) has a field `maskToken`, while C2-1 makes the runtime token the code constant `MASK_TOKEN`. The evaluator is a separate package that must not import runtime modules, and it masks with the Ground_Truth list of non-deterministic fields | (a) the evaluator keeps its own token and compares only after masking both sides with it; (b) the token is a shared constant in a neutral package; (c) the token is removed from the configuration and fixed in the evaluator | Undecided. To be checked before M5 starts (task 5.1); it does not block M2 to M4 |
| OD-15 | **Response paths cannot name a field of a body whose root is a list.** Three facts are kept apart: (1) `PATH_PATTERN` (a name first) is applied to the Claim `ResponsePath`, not to the Prediction field `path` of `prediction.schema.json` (length 1 to 128 only); (2) the Comparator reads a predicted path with `parseConcretePath`, which also starts with a name, so it cannot interpret a path into a root list; (3) mask entries may start with `[n]` or `[*]`. The sample Legacy_App answers with an object at the root (`{success, data}` or an error object, read from `legacy/src/utils.php`); the response shapes of the Test API are not yet checked | (a) leave as is; (b) allow a leading index in Prediction paths and in `ResponsePath` (M1 schemas, the Comparator path grammar and their tests change); (c) have the runner wrap a root list (changes what an Observation records) | Leave as is. No schema change before the M4 check of the Test API response shapes. A unit that needs a root list is reported as a limitation of the evaluation, not as an AI failure |
| OD-16 | **A Prediction path that is valid in the schema but not for the Comparator.** `prediction.schema.json` accepts any path of 1 to 128 characters; the Comparator accepts only the `PATH_PATTERN` grammar and answers `not_comparable(prediction_missing)` otherwise, although the Prediction is present (the reason name says "missing" for a malformed path). The tested Claim then gets an `inconclusive` record (R6.7) | (a) keep; (b) apply `PATH_PATTERN` in `prediction.schema.json` (M1 change; the Experiment is then rejected before it runs); (c) add a reason code such as `prediction_malformed` (M1 comparison schema change) | Keep the current behavior. Reconsider in M4 together with OD-15 and the Test API response shapes |
| OD-17 | **Identity of the Experiment and of the policy configuration between the decision and the execution** (R9.2, R8.3). **Decided 2026-11-12: P1 and P2 together.** Before: the `policy_decision` record carried the Experiment identifier, the decision, and the rule ids, and no hash; the configuration and the preparation table are baked into the image; the Run_Manifest `config` is a free object; `runtimeImageDigest` is a coarse binding | P1: the `policy_decision` payload also holds `experimentSha256`, `policyConfigSha256` and `preparationTableSha256`; the Run_Manifest `config` holds the two configuration hashes; `isAccepted` compares all three. P2: the Runner re-runs `decide(e, cfg)` before executing | **Decided and implemented in `packages/verifier` (identity module, Runner, task 2.26).** What remains for the Loop_Orchestrator (tasks 4.4 and 4.6): append the payload built by `evaluateForRecord`, and put the two configuration hashes into the Run_Manifest `config`. The hashes are computed by the process that is checked: they detect a different Experiment or configuration, not a compromised runtime |
| OD-18 | **Expression of an Experiment that a forced stop or a fatal error interrupted, and of a communication failure** in the M1 Observation. `abortReason` has only `lease_unavailable` and `address_not_allowed`. **Decided 2026-11-12: alternative (a).** | (a) no Observation for an interrupted Experiment: the `error` or `termination` record names the cause and the Experiment, the Observations that were finished stay, no later Experiment is executed, and no `experiment` Evidence is created for it; (b) extend `abortReason` (an M1 schema change, a requirement change, a re-approval of the baseline) | **(a) is in effect and implemented** (`interrupted` outcome, latch). A communication failure in the request sequence stays provisionally `timed_out` with the real cause in an `error` record written by the Loop_Orchestrator; if that record cannot be written, no further Experiment starts and the Run ends with `error`. A dedicated reason code (b) is decided separately |
The Run-vs-Run lock mechanism is fixed by this design (exclusive file handle, D5 and the Mutual Exclusion section), so it is not listed. If the human prefers a second named mutex `Local\ProjectPhoenixDiscoveryRun`, only the Launcher and test (c) change.


---

## Hand-over from M3 to M4

Written at the end of M3 (task 3.11). These points are open or decided but not yet used by code. M4 (the Loop_Orchestrator) must settle or implement each of them. None of them changes an accepted M3 task.

| # | Item | State and what M4 has to do |
|---|------|------------------------------|
| 1 | Payload depth 32 and the envelope | The default depth limit of a payload is 32 levels and the envelope adds 3 above a stored record, so a stored record at the 32-level parse limit of R17.6 gives 35 levels and is blocked. Measure real payloads, then decide the ceiling of `AuditContext.limits` (today the ceiling equals the default). |
| 2 | `lookupRecord` adapter | The adapter over the Evidence_Store must return `kind` (the record kind of the envelope: `hypothesis_revision`, `experiment`, `observation`, `comparison`), `sha256` and `canonicalJson`. Decide whether `canonicalJson` is the payload of the record or the whole envelope; the auditor compares it with the canonical form of the part `content`. A missing kind blocks (fail closed). |
| 3 | `experiment_generation` envelope | `{ "experiments": [ ... ] }` is provisional and used by the Mock_Provider fixture and the gate. Fix the form in M4 and change the fixture, the gate and the tests together. |
| 4 | Mock Experiment and the Experiment_Policy | The Mock fixture Experiment (`GET /orders`) passes the schema. Whether the Experiment_Policy accepts it (R3.13: at least one accepted Experiment) is not checked yet; check it in the first Mock Run. |
| 5 | `audit_violation` | The orchestrator never retries it and does not count it against the retry limit (R11.10); it stops the Run at once with termination reason `error` (R11.15), writes the violation (`code`, `requestKind`, hashes only, never payload bytes) and the Run_Manifest. It records three separate facts: the audit passed (an `AuditedRequest` exists), the request was consumed (the guard marked it used), the provider was really called. `gateProviderResult` returns it as its own outcome (`audit_violation`, `retryable: false`, `stopRun: true`). |
| 6 | Static check of expressions | The check that an expression parses and refers only to declared derived values and tables (R4.8) is done by the orchestrator when it accepts a Hypothesis, with the validator of `packages/analyzer`. The gate checks structure only. |
| 7 | No adoptable Experiment | When the gate accepts a response whose Experiments are all rejected on their own, or that has none, the orchestrator decides what follows (R7.8, R11.14: `no_further_experiments` is the termination reason that the requirements name). Each rejected Experiment is an `experiment_invalid` record and is not a failed provider call. |
| 8 | Fixed schema bounds and configured limits | Decided on 2026-11-16: the bounds are written into the table "Limits of the run configuration" (see "Run configuration (summary)"). The schemas fix 50 Claims, 5 Citations per Claim and 10 requests per Experiment as constants, and a configured value above a fixed schema bound or above the loaded policy limit is refused (stage A and stage B); nothing is truncated or ignored. The upper bound of `experimentsPerResponse` is also decided (1 to 100, default 10; second batch of 2026-11-16). |
| 9 | `ai_content_discarded` | The gate reports the removed authority-like properties of an accepted Hypothesis (`discarded`: index, `/claims/<i>`, name or `<key>`, rule). The orchestrator writes them as `ai_content_discarded` records: at most 100 `fields` per record (split a longer list), `aiOutputRecordId` of the stored `ai_output`. After the gate, `EvidenceStore.createClaimRevision` finds nothing to remove and records nothing itself, so the report of the gate is the only source. |
| 10 | Credentials at the start of a Run | `checkProviderCredentials(provider, env)` is the refusal rule of R19.6 and gives the name and set flag for the Run_Manifest (R19.3). The Launcher or the orchestrator must call it with the real environment before any provider call. The runtime side of the Kiro_CLI_Provider holds no credential (C7): the host-side sandbox controller reads `KIRO_API_KEY` (M6). |
| 11 | One complete Run with the Mock_Provider | R3.2 asks the Mock_Provider to pass its own suite, including one complete Run, before any real provider is built. M3 tests the pipeline up to the gate; the complete Run is the acceptance of M4. |
| 12 | The wiring of the gate | `gateResponse` takes the schema validator as a port. The orchestrator passes the validator of `packages/discovery-loop` (`createSchemaValidator()`), with the limits from `resolveResponseLimits` of the Run configuration (an invalid value refuses the Run, R11.8). |
| 13 | Run step of the Audit_Config_Builder | The builder is code only. The container image, the host launcher and any run against the real restricted files need a separate human approval; its output is never committed. Decided on 2026-11-16: the Mock Run uses a dedicated synthetic audit-configuration fixture (see "Run configuration validation"); the real-data Builder run needs a separate approval and is not done in M4. A run is needed before the first Run that uses the real audit configuration (`auditConfigSha256` in the Run_Manifest). |
| 14 | Known limits of the auditor | The path prefix scan treats a `%` that is directly followed by two hexadecimal digits forming invalid UTF-8 as an invalid escape and blocks (`5%ABC`); the fingerprints of JSON files are made of decoded strings and might block a payload by an accidental window (evaluate only after a measurement with real data under the separate approval of item 13, which is not part of M4); `AuditContext.allowlist` and the audit configuration allowlist are intersected. |
| 15 | Gate of M4 itself | M4 started under R21.21, the one-time exception for the M0 checkpoint, for the start of M4 only. The Gate is `m4-start-exception`. The read-only check `discovery/tools/Test-M4StartGate.ps1` (module `MilestoneGate.psm1`) is implemented. Run on 2026-11-16 against the real repository and Approval_Store, it returned `allowed` (record seq 3). The tasks 0.13 and 0.14 stay `[ ]`: the exception does not close them, does not meet the M0 acceptance condition, approves no earlier operation, and is not carried over to M5 or later (R21.9 applies). The Approval_Record seq 1 for the Gate `override-apply` exists (2026-11-14T10:28:15.630+09:00, approved SHA-256 `1fce63d07e8dafffa47578d91cbdb8c27d0c0f1b6af6a81621b777fa6dd10e6d`) and equals the current override file, which is applied (task 2.19). The gate binds the SHA-256 of requirements.md, design.md and tasks.md, so a later edit of a spec file makes a repeated check report `hash_mismatch`; this is expected after the start. Changes after the start go through the change management of the spec and are reviewed at task 4.19 (R21.21). |
| 16 | Record the audit result before the call (found at the M3 checkpoint) | The data-flow diagram records the audit result (`payload_audit`: hash and checks) and only then calls the provider; R12.14 and R11.15 make a failed record write an unrecoverable error that stops the Run with no further provider request. In M3 the auditor returns the complete result and the record store returns a failure result and stops after a failed write (tests: `m3AuditRecord.test.ts`, Property 17 of M1), but nothing in M3 code forces the order, because the auditor has no store and the orchestrator does not exist. The orchestrator must write the `payload_audit` record first, call the provider only after that write succeeded, and the Mock Run tests must include a failed audit-record write (no provider call, termination reason `error`) with a positive control. The stop condition of R21.4 ("the audit result is not recorded") is checked in M4 end to end. |
### Assignment of the hand-over items to M4 tasks (2026-11-16)

| # | M4 task | Note |
|---|---------|------|
| 1 | 4.4, 4.14 | The ceiling stays 4 MiB and an over-limit payload is blocked (fail closed); measured in the Mock Run |
| 2 | 4.4 | `lookupRecord` adapter |
| 3 | 4.4 | Fix the `experiment_generation` envelope and change fixture, gate and tests together |
| 4 | 4.4, 4.14 | Test that the Mock Experiment is accepted by the Experiment_Policy (R3.13), confirmed in the first Mock Run |
| 5 | 4.4, 4.5, 4.14 | `audit_violation`: immediate stop with `error`, no retry, no provider fallback |
| 6 | 4.4 | Static check of expressions (R4.8) with the validator of `packages/analyzer` |
| 7 | 4.4, 4.5 | No adoptable Experiment (R7.8, R11.14) |
| 8 | 4.1, 4.6 | All bounds decided, including `experimentsPerResponse` (1 to 100, default 10); see the table "Limits of the run configuration" |
| 9 | 4.4 | `ai_content_discarded` records |
| 10 | 4.1, 4.6, 4.13 | Credential check and set flags |
| 11 | 4.14, 4.19 | One complete Run with the Mock_Provider (R3.2) |
| 12 | 4.1, 4.4 | Wiring of the gate and `resolveResponseLimits` |
| 13 | none (separate human approval) | The Audit_Config_Builder is not run against real restricted files without a separate human approval; the Mock Run uses the dedicated synthetic fixture (decided 2026-11-16); the real-data Builder run needs a separate approval and is not done in M4; the path and identification of the fixture are TO VERIFY at task 4.9 |
| 14 | none | Known limits of the auditor are evaluated only after a measurement with real data, which needs the approval of item 13 |
| 15 | settled | See row 15 (R21.21, `Test-M4StartGate.ps1`) |
| 16 | 4.4, 4.14, 4.19 | Write the `payload_audit` record first, call the provider only after that write succeeded, zero provider calls after a failed write |

## Implementation decisions, batch 1 (2026-11-13)

These decisions were approved by the user on 2026-11-12 and 2026-11-13 while implementing tasks 2.25, 2.18, 2.21, 2.22, 2.23, 2.27 and the preparation part of 2.20. They add detail to the Launcher, Run_Lease, Approval_Store and probe sections above and change no requirement and no M1 schema. Values marked **NEEDS HUMAN REVIEW** are working values and are not final.

### 1. Run identifier (approved)

The run id is `run-yyyyMMddTHHmmssZ-<12 lowercase hex>`: the UTC time plus 6 bytes from `RandomNumberGenerator.Fill`. A Run_Volume, `discovery/runs/<run-id>/`, `discovery/runs/.incoming/<run-id>/` or lease directory of the same name makes the start refuse (R12.2).

### 2. Launcher (C3, approved)

- Entry `discovery/tools/Start-DiscoveryRun.ps1` has the single switch `-Probe`. The mutex name `Local\ProjectPhoenixGroundTruthEvaluation` and the lock file `discovery/locks/discovery-run.lock` are fixed constants.
- Every Docker call goes through one function, `Invoke-DockerCli`, in `DiscoveryLauncher.psm1`.
- Lock order: the Run-versus-Run lock (exclusive file handle, zero wait) first, then the conformance mutex (zero wait).
- Exit codes: 0 complete; 1 incomplete or error; 2 refused before any side effect (gate or lock); 3 refused after the locks were taken.
- A Launcher record is written per start: start kind (`run` or `probe`), image digest, lease-timing record hash, export step, the volume disposition (`removed_after_verified_export` or `kept_for_diagnosis`), and the volume cleanup (`volumeCleanup`: outcome and reason).

### 3. Probe profile and helper images (OD-12 option a, approved)

- The probe uses the toolchain image `phoenix/discovery-toolchain:m0`, the label `phoenix.discovery.start=probe`, `packages/` read-only and the lease directory read-only. A probe has no Run_Manifest, so its export is always incomplete and its volume is kept. The Run profile never uses the toolchain image.
- **NEEDS HUMAN REVIEW:** the Run runtime image name `phoenix/discovery-runtime:m4` is an assumption. The image does not exist before M4.
- The export and owner helper image is the pinned toolchain base `docker.io/library/node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072`. A test checks that it equals the `FROM` of the toolchain Dockerfile.
- **NEEDS HUMAN REVIEW:** the volume-owner helper runs as `--user 0:0 --cap-add CHOWN`. It is root only to `chown` the new Run_Volume to 10001:10001, with no network and no other capability.
- The export helper copies with `cp -R /src/. /dst/`, with no network, a read-only root, a non-root user, and the volume mounted read-only.

### 4. Export and host verification (task 2.21)

- Order: copy to the Incoming_Export, host verification, the Completion_Marker `COMPLETE` (SHA-256 of `manifest.json`) written last, the final move, the final verify. The volume is removed only after a verified export.
- `Test-RunDirectory` in `DiscoveryCommon.psm1` checks artifact hashes, unlisted files, the hash chain with a per-record hash recomputation, the manifest chain values and blob references.
- The Reason_File `REASON.json` names the step: `copy`, `verify`, `marker`, `final_verify`, `interrupted` or `create_export`.
- The PowerShell check recomputes each record hash as SHA-256 of `'{'` plus the text after `"hash":"<h>",`. It therefore requires canonical key order with `hash` first; any other form is a `chain_break` (fail closed). The full manifest schema check stays with the TypeScript readers.
- Cross-check: the golden vector `packages/discovery-loop/test-vectors/sealed-run/`, written by the TypeScript Evidence_Store, is accepted by the PowerShell verification.

### 5. Abandoned mutex (task 2.22)

- An `AbandonedMutexException` makes the start fail with `conformance_mutex_abandoned`. Both locks are released and the next explicit start proceeds. The single-session scope (one host, one logon session, `Local\` namespace) is stated in the script header and the module.
- **Observation (2026-11-12, for OD-11 and M5):** Windows reports abandonment only to a waiter while some handle to the named mutex is still open. If the owner process dies and no other handle is open, the named mutex is destroyed, and the next open creates a fresh, unowned mutex without reporting abandonment. The tests therefore use a dedicated thread that takes the mutex and exits while the test process keeps a handle.
- Status: code and mock tests are DONE. The measurement with the real mutex name against the real conformance runner is DEFERRED TO M5 (OD-11 stays open).

### 6. Lease timing measurement (task 2.27)

- The tool is DONE: `discovery/tools/Measure-LeaseTiming.ps1`, `LeaseMeasure.psm1`, `LeaseWriter.ps1` and the container harness `packages/verifier/src/leaseMeasure/`. It runs about 26 short-lived toolchain containers, each with `--network none` and the label `phoenix.discovery.role=lease-measure`. It takes the Run lock only (no conformance mutex) and writes only `discovery/config/lease-timing.json` and `discovery/leases/measure-<id>[-ack]/`. The writer is a separate `pwsh` process killed with `Stop-Process -Force`.
- The record has the kind `lease-timing-measurement`. Its settings hash is the SHA-256 of the canonical JSON of `{abortBudgetMs, heartbeatIntervalMs, jitterMs, staleAfterMs, watchIntervalMs}`. H must be even. The minimums are 300 beats, 10 healthy trials, 5 stopped trials and 10 kill samples. The record carries the fixed statement: "Measured under the recorded conditions only. Not verified for another machine, Docker version, setting, or load."
- **The real measurement has NOT been done.** The 10-second stop of R24.12 remains UNVERIFIED, and no Discovery Run can start until a valid record from a real measurement exists. Mock tests produce a record that is never valid.

### 7. Approval_Store (task 2.25, C11 re-approved)

- `Invoke-ApprovalStoreRequest` is the only write path. The human-facing command is `discovery/tools/Add-ApprovalRecord.ps1`. The store mutex is `Local\ProjectPhoenixApprovalStore`, and the write is an atomic replace.
- `modify` and `delete` requests are refused with the fixed reasons `modify_refused` and `delete_refused`. They are exercised only through a test-only harness that refuses the real `discovery/approvals/`. There is no general `-RequestFile` command.
- The default target resolver resolves gate targets only in this part. `run:` and `claim:` targets stay unresolvable until task 4.10.
- **Decision (user, 2026-11-12):** real approval data under `discovery/approvals/` is NOT tracked by Git. This supersedes the earlier "tracked in Git" statement in this document. **Pending, not done:** `.gitignore` still says that `discovery/approvals/` is intentionally not ignored, and `.kiro/steering/structure.md` still says "tracked in Git". Both need a separately approved change; neither has been edited.

### 8. Preparation data for the probe (task 2.20 preparation)

Files in `packages/verifier/data/`:

- `policy-config.json`: the design example.
- `mask-config.json`: `{"paths":["data.created_at","data[*].created_at"]}`, derived from `created_at` in `orders.php`. **NEEDS HUMAN REVIEW.**
- `probe-config.json`: `baseAddress` `http://reverse-proxy:8080`, limits 10000 ms per request and 60000 ms per Experiment, lease H 1000 and S 4000. **NEEDS HUMAN REVIEW** for the address and the limits.
- `probe-experiments.json`: 2 accepted Experiments (`GET /products`; `GET /orders` with a state check) and 9 rejected ones (POL-003, 004, 005, 006, 007, 008, 011, 012, 013).

The probe result holds statuses and counts only, never response bodies. **The live probe run (2.20) is NOT done.** It needs the task 2.27 record, the 0.13 `override-apply` approval, task 2.19 and a run confirmation by the user. OD-12 is resolved as option (a) for task 2.20 only; the result is not evidence for any M4 isolation requirement.

### 9. Heartbeat atomic replace on Windows (task 2.27 fix, 2026-11-13)

- **Cause.** The first real run of `Measure-LeaseTiming.ps1` stopped at the first beat. `File.Move(tmp, heartbeat, overwrite)` failed with `UnauthorizedAccessException`, HRESULT `0x80070005`. Reproduced without Docker: Windows refuses a rename over a file while any other handle to it is open, for every reader share mode (Read, ReadWrite, ReadWrite|Delete, Read|Delete); the rename succeeds as soon as the handle is closed. Through a Docker Desktop bind mount (read-only, `--network none` throwaway container): a mount without reads, or reads every 500 ms (P), caused no refusal in 30 renames; reads every 5 ms (the propagation observer) caused 6 of 30 first-try refusals, all recovered on retry within 51 ms. The refusal is transient.
- **Fix.** `Write-TextAtomically` (`DiscoveryLauncher.psm1`) keeps the atomic replace: a temporary file in the same directory, then a rename; the target is never written in place. It retries only a sharing or lock violation (`0x80070020`, `0x80070021`) and an access denial (`0x80070005`) while the target is an existing regular file without the read-only attribute; nothing else is retried. The retry budget is J = 250 ms. A new attempt starts only if elapsed + 50 ms guard <= 250 ms (the guard comes from host measurements: a failed rename took up to 9.5 ms, `Sleep(5)` up to 20.9 ms). When the budget is spent the original error is thrown (fail closed); the target keeps its previous complete content and the temporary file is removed. H, S, D, P, A, J, U and the three rules are unchanged (a delay up to J is already inside rule 2). The Launcher (`New-RunLease`, `Step-LeaseHeartbeat`, `Revoke-RunLease`) and the measurement (`LeaseMeasure.psm1`, `LeaseWriter.ps1`) use this one function.
- **Verification.** `tests/discovery-loop/test_atomic_replace.ps1` passes 16 of 16 (8 repeated runs). The mutations "no retry", "retry everything", "no budget" and "keep temporary file" are detected. After the fix, 100 writes against a container reading every 5 ms through a bind mount all succeeded (10 needed a retry, maximum 58 ms), with 2937 container reads and 0 partial or decreasing values.
- **Residual risk.** The 50 ms guard is based on this host. Under heavy load, OS scheduling may overrun the budget slightly; a late beat beyond H + J is counted as a delay. A denial that does not clear within the budget stops the heartbeat (fail closed), which aborts the Run or the measurement. Until the real task 2.27 measurement passes, the 10-second stop of R24.12 stays UNVERIFIED.

### 10. Pre-integration batch (2026-11-13)

1. **Approval data and Git.** Real Approval_Store data under `discovery/approvals/` is git-ignored (`.gitignore` entry added; human decision 2026-11-12). No approval file was tracked before the change (checked with `git ls-files`). The Approval_Store code (`discovery/tools/`), its tests (`tests/discovery-loop/`), and its test vectors (`packages/discovery-loop/test-vectors/`) stay tracked. The steering file `structure.md` was updated to match. This supersedes the "pending" note of item 7.
2. **OD-3 split for M2 versus M4.**
   - **M2 (host side, the directories the Launcher writes).** Tool `discovery/tools/Measure-FsBehavior.ps1` with module `FsBehavior.psm1`; record `discovery/config/fs-behavior-od3.json`, kind `fs-behavior-od3`. It measures: exclusive file create (a second CreateNew must fail with file-exists, code 80; CreateDirectory on an existing directory reports no error, so the export collision check of step 2 is the existence test under the Run lock); the exclusive Run-lock handle; file replace by rename under a concurrent reader with the bounded retry; Flush(true) (the call is observed; durability against power loss is not tested); and the export directory rename (a plain move; an existing target fails with the source intact; an open file inside never leaves a half-moved directory). Completion still rests on export step 7, and atomicity is not assumed.
   - **Already measured by task 2.27.** Propagation of a host rename through the lease bind mount, and no partial reads.
   - **M4 (tasks 4.11, 4.12, 4.15, 4.16, 4.19).** Rename and fsync inside a Run_Volume, the ownership of a new volume, read-only enforcement and non-root append on Docker Desktop mounts, and nlink through file mounts.
   - **How the tool runs.** It starts no container and no Docker command and takes the Run-versus-Run lock only. It works in `od3-<id>` scratch directories under `discovery/locks/`, `discovery/leases/`, and `discovery/runs/.incoming/`, and removes them. The directory-rename target is a sibling under `.incoming/` on the same volume, so no run-like directory appears under `discovery/runs/`. Each execution needs user confirmation. The real record is made as part of 2.20, not yet.
3. **Volume owner helper (CHOWN).** The function is `Invoke-VolumeOwnerHelper`. Privileges are unchanged from the existing design: uid 0 with only CAP_CHOWN after `--cap-drop ALL`, no new privileges, `--network none`, a read-only root, and only the new volume mounted. Small limits are added (64m, 0.5 CPU, 16 pids). It runs `chown` on the volume root only (not recursive) and checks the owner with `stat`. A non-zero exit stops the start with exit code 3 and the reason `volume_owner_failed`, before the lease and the container. The cause (exit code and stderr) goes into a Reason_File with the step `volume_owner` in the Incoming_Export and into the Launcher record (`volumeOwner`). The empty volume is kept (removal needs a human). CAP_CHOWN and uid 0 appear only in this helper (a test checks it). Alternative recorded for 4.9: a mount point owned by 10001 in the runtime image would make the helper unnecessary.
4. **Probe diagnostic volumes.** A probe's Run_Volume has the labels `phoenix.discovery.start=probe` and `phoenix.discovery.volume-kind=probe-diagnostic` (a Run's volume kind is `run`). The Launcher record has `volumeKind` and, for a probe, `volumeRemoval: requires_human_approval`. No tool removes a probe volume: the export never runs `docker volume rm` for the probe profile, and the disposition would be `probe_diagnostic_kept` even if the export were complete. The recovery of the next start reports probe volumes in `probeDiagnosticVolumesKept`. It never writes into an existing probe Incoming_Export (its Reason_File and `probe-result.json` stay byte-identical), and it creates a Reason_File `interrupted` only when no export directory exists at all. Volume removal is a manual `docker volume rm` with human approval.

### 11. Discovery_Override isolation test, written before 2.19 (2026-11-13)

This item records the isolation test of the Network topology section (A13, R18.21 to R18.28), written ahead of tasks 2.19 and 4.15. It adds detail only and changes no requirement and no M1 schema. Nothing was run against the real environment.

**Files.**

| File | Role |
|------|------|
| `tests/discovery-loop/test_discovery_network_isolation.ps1` | Entry point |
| `tests/discovery-loop/lib/labIsolation.psm1` | The checks |
| `tests/discovery-loop/lib/labProbe.cjs` | In-container probe: TCP connect, fixed HTTP requests, DNS lookups. Result classes: `connected`, `closed` (refusal), `blocked` (timeout), `unreachable`, `dns_unresolved`, `error` |
| `tests/discovery-loop/test_lab_isolation_checks.ps1` | Unit tests of the checks with a fake Docker CLI |

The test is separate from `tests/legacy-sample/test_network_isolation.ps1`, which is unchanged (same Git blob as HEAD).

**Modes and exit codes.**

| Mode | When | Behavior |
|------|------|----------|
| `Baseline` | Before 2.19 | Read-only Docker CLI. Refuses if `phoenix-discovery-lab` exists. Writes `discovery/config/lab-isolation-baseline.json` with the network membership and published ports of `reverse-proxy`, `legacy-app` and `legacy-db`, and the hashes of the base and override files |
| `Applied` | After 2.19 | Reports `NOT APPLIED` with exit 3 if the network does not exist. Otherwise runs groups A, B, C, D and F |
| `Restored` | After a separately approved removal | Group E. Needs the output of the legacy test run after the removal (`-LegacyTestLog`). A missing, older or failing result is a FAIL |

Exit codes: 0 pass; 1 any FAIL, a failing positive control included; 2 precondition not met (no baseline, services not running, probe image missing, leftover probe); 3 not applied. The record is `discovery/config/lab-isolation-<mode>.json` with the kind `lab-isolation`. Its format check rejects any status other than `NOT MEASURED` for group F, and rejects `NOT MEASURED` for a measured group B check.

**Configuration checks (`docker inspect`).**
- Group A, topology: the lab is internal; IPv6 is disabled and there is no IPv6 subnet; the driver is bridge with the override label; the members are exactly `reverse-proxy` (plus the probe while it runs); `reverse-proxy` is on exactly `legacy-internal`, `legacy-api` and the lab; the membership of `legacy-app` and `legacy-db` equals the baseline and neither is on the lab; the published ports equal the baseline and are exactly `127.0.0.1:8056 -> 8080/tcp`; the base compose hash equals the baseline; after the probes are removed the members are again exactly `reverse-proxy`.
- Group D, rights of the runtime-equivalent probe: lab network only, non-root, not privileged, `CapDrop` ALL, no `CapAdd`, only the allowed read-only mount, no Docker socket, no published port, memory, CPU and pids limits, read-only root, `no-new-privileges`.

**Traffic checks (a probe with the runtime's network flags, on the lab).**
- Group B, reachability: the health endpoint of `reverse-proxy:8080` (positive control); a closed port is seen as `closed`; `legacy-app` and `legacy-db` by name and by IP address read from `docker inspect`, so a DNS failure is never taken alone as unreachable and an unknown IP is a FAIL; the `legacy-internal` and `legacy-api` addresses of `reverse-proxy`; external IPs 1.1.1.1:53 and :443, 8.8.8.8:53 and 9.9.9.9:443; the external name `example.com`; the lab gateway and `host.docker.internal` on ports 8056, 80, 2375 and 2376; a scan of `reverse-proxy` ports 1 to 1024 plus 3306, 8056, 8081, 8443, 9000, 9090, 9113, where 8080 is the only expected open port.
- Group C, forwarding through `reverse-proxy`: an absolute-URI request, a request with a foreign Host header, and a CONNECT request must be answered by the fixed upstream `legacy-app` or refused, never forwarded.

**Positive controls.**
- A wrong expected member list fails; the attached probe is reported as an extra member.
- A control probe on `legacy-internal` reaches `legacy-app` and `legacy-db` by IP address.
- The non-compliant fixture (root, extra network, Docker socket, published port, no limits, privileged, capability added, writable root, no `no-new-privileges`) is reported for every property; a fixture that the check misses makes the control fail.
- The external-route control (a container on `legacy-api` connecting to 1.1.1.1:443) runs only with `-ExternalControl`, which needs its own approval because it sends outbound traffic. Without it the control is `NOT MEASURED`, and the external negative checks then have no external positive control.

**Safety rules of the test.** It never applies or removes the override. It never creates, removes, connects or disconnects a network. It never starts, stops, recreates or execs an existing container, and never pulls (`--pull never`). It only creates, starts, reads and removes its own containers, labelled `phoenix.discovery.role=isolation-probe`; it refuses to run if such containers already exist, and it repairs nothing on failure. The control probe joins `legacy-internal` for the duration of the test.

**Not yet covered (completed in task 4.15 after the runtime image of 4.9 exists).** The runtime image itself, its mount table and the Run_Volume in group D. The probe uses the toolchain image with the same network flags (OD-12).

**Residual risks (status `unresolved`; `NOT MEASURED` is not blocked).** A Docker internal network does not exclude:
- UDP, ICMP and IPv6 paths;
- other host addresses of Docker Desktop (the VM and host network beyond the checked gateway and `host.docker.internal` ports);
- the dual-homed `reverse-proxy`, which keeps outbound access through the non-internal `legacy-api`, so a compromise of nginx would bridge the lab to the outside;
- DNS through the embedded resolver beyond the one external name checked;
- a container joined to the lab by hand outside the Launcher (procedure only);
- kernel-level isolation of containers;
- the time between the test and later use, because the state can change.

### 12. Applied state of the Discovery_Override and the gateway finding (2026-11-14)

This item records the first applied-state measurement (task 2.19) and the human decision about its gateway finding. It adds detail only and changes no requirement and no M1 schema.

**Evidence.** Measured 2026-11-14; record `discovery/config/lab-isolation-applied.json`, SHA-256 `12a14fa6f80551e8993f38f98a4ffd4932ed8dc7beedc32717fdf0f3501cf6db`, unchanged. 45 checks, 0 FAIL.
- The lab gateway 172.20.0.1 answered TCP on 8056, 80, 2375 and 2376 with a refusal (`closed`). `host.docker.internal` did not resolve.
- The four external IPs (1.1.1.1:53, 1.1.1.1:443, 8.8.8.8:53, 9.9.9.9:443) were `unreachable`.
- legacy-app 172.18.0.3 and legacy-db 172.18.0.2 by IP, and the legacy-internal and legacy-api addresses of reverse-proxy, were `unreachable`. The legacy names did not resolve. example.com did not resolve.
- reverse-proxy has only port 8080 open (1032 ports scanned).
- Absolute-URI, foreign Host, and CONNECT requests were answered by legacy-app or refused.
- The external-route positive control (B-C5) was NOT run (no `-ExternalControl`, no outbound traffic), so the external negative checks have no external positive control.
- nginx accepts connections on the lab interface and answers any Host value (`default_server`, `server_name _`). A request without a Host header was not tested.

**Result classes (corrected 2026-11-14).**

| Class | Meaning |
|-------|---------|
| `connected` | A TCP connection was established |
| `closed` | A refusal, which is an IP-level answer |
| `blocked` | A timeout, cause undetermined |
| `unreachable` | No route, or an unreachable report |
| `dns_unresolved` | Name resolution failed |

A refusal is never taken as IP-level isolation. For legacy-app, legacy-db, the cross-network proxy addresses, and the external IPs, `closed` or `connected` is a FAIL; only `unreachable`, `blocked`, and (for names) `dns_unresolved` pass. The gateway check is split in two:
- B10 "no TCP connection": PASS unless a connection is established.
- B10-ip "IP-level isolation": PASS only if every target reports no route; FAIL if connected; otherwise `RESIDUAL` (a refusal or a timeout). `RESIDUAL` is a new status. It is never a PASS, it does not fail the run, and the record format check allows it for B10-ip only.

The existing applied record is not rewritten. A supplementary record, `discovery/config/lab-isolation-applied-reevaluation.json` (SHA-256 `ec9d1045dc74443e303c01d8f9c4d5d9930354458e0fef253896e54e7b37dd3e`, kind `lab-isolation-reevaluation`), re-evaluates its gateway results without any new measurement: B10 PASS, B10-ip RESIDUAL. The NOT MEASURED items are carried unchanged.

**Human decision (2026-11-14).** Keep the override applied. No full TCP port scan. No `inhibit_ipv4` or other network change. No automatic rollback. The IP-level reachability of the gateway is accepted as a residual risk. This does not certify that TCP connections to unknown services on the gateway address are safe.

**Not guaranteed (residual, `unresolved`; NOT MEASURED is not blocked).**
- UDP, ICMP, and IPv6 paths.
- Other hosts, and other ports of the gateway and of the Docker Desktop VM beyond the four ports checked.
- The external-route positive control.
- DNS through the embedded resolver beyond example.com.
- reverse-proxy is a member of three networks, including the non-internal `legacy-api` with outbound access, so a compromise of nginx would bridge `discovery-lab` to `legacy-internal` and to the outside (R18.4 (a), R18.19).
- A container joined to the lab by hand outside the Launcher.
- Kernel-level isolation.
- State changes after the test.

This early run uses the toolchain probe with the runtime's network flags. The measurement record of task 4.16 with the runtime image is still required.

### 13. Launcher end of a start, and M2 closing decisions (2026-11-14)

1. **End-of-start order** (`DiscoveryLauncher.psm1`, `Invoke-DiscoveryStart`, finally block):
   1. The container has ended.
   2. Stop it and confirm the stop; revoke the lease.
   3. Export (it removes no volume since 2026-11-26), then check that the evidence is saved (`Test-EvidenceSaved`). The evidence is saved when the Launcher record was written and the export got past the copy step, with a Completion_Marker or a Reason_File. A failed export creation or copy is not saved.
   4. Write the provisional Launcher record, with `containerId` from `docker create`, `containerRemoval` (`pending`), `volumeDisposition` (`kept_for_diagnosis`), and `volumeCleanup` (`pending`, or `kept` with its reason when rules 1 to 5 of the keep-reason order already apply).
   5. `Remove-OwnRunContainer` removes only this start's container, by the creation ID, with a plain `docker rm` (never `--force`, never `-v`). It acts only if the stop is confirmed, the evidence is saved, and `docker inspect` of that ID shows the same ID, the Run-identifier label, the runtime role label, and a not-running state. Otherwise the container is kept with one of these reasons and is reported as a remaining resource: `stop_not_confirmed`, `evidence_not_saved`, `identity_unknown`, `identity_mismatch`, `still_running`, `inspect_failed`, `rm_failed`. A container that no longer exists is `absent` (idempotent).
   6. (amended 2026-11-26) `Remove-RunVolume` removes the Run_Volume only when every removal condition of "Volume removal, the cleanup record, and abnormal ends" holds, with a plain `docker volume rm` (never `-f` or `--force`); a probe volume is always kept. Then the final Launcher record is written with the actual `containerRemoval`, `volumeDisposition` and `volumeCleanup`; a failed final write is reported and the start does not end as `complete`. (Before this amendment: "No volume is removed here. The export decides; a probe volume is always kept.")
   7. Release the conformance mutex and the Run lock. A container that is not confirmed stopped keeps both held until the process ends.

   Before this change the Launcher stopped the container but did not remove it. The stopped container of the 2.20 probe was removed by hand with human approval.
2. **Launcher record lists.** `leftoverContainersStopped` and `interruptedRunsMarked` are one-dimensional lists (`ConvertTo-FlatList`). Before the fix they were nested (`[[]]`) because the functions return their list with the unary comma. Existing records are not rewritten; the 2.20 record keeps `[[]]`.
3. **Task 2.22.** The measurement with the real mutex name against the unmodified conformance runner is deferred to M5, tasks 5.14 and 5.15 (case (d), abandoned mutex). It needs the real name, which the conformance runner has built in, so it can only run while no conformance run is active and with human confirmation. The observation of 2026-11-12 shows that abandonment is reported only while another handle to the mutex is open, so the measurement must use the real runner and a real helper process, which belongs with the M5 lock tests. The Launcher code and the mock tests (test-specific names) are done in M2.
4. **Runtime image.** `phoenix/discovery-runtime:m4` is a build target of M4 (task 4.9). M2 does not require it to exist. The Run profile refuses to start without it (`runtime_image_missing`); the probe profile does not use it.
5. **Probe state.** The probe diagnostic volume of 2.20 is kept, and the override stays applied.

### 14. M0 checkpoint exception for the M3 start, new Gate, and the Audit_Config_Builder location (2026-11-14)

R21.20 was added. The new Gate `m0-checkpoint-exception` is defined in `packages/discovery-loop/src/schema/schemas.ts` (`GATE_IDS`; the M1 schema change was approved by the human) and in `discovery/tools/ApprovalStore.psm1`. The eight existing gates and the existing record (seq 1, `override-apply`) are unchanged.

`discovery/tools/MilestoneGate.psm1` with `Test-M3StartGate.ps1` is read-only. It refuses with one of these reasons: `m2_not_accepted`, `store_invalid`, `not_approved`, `rejected`, `needs_changes`, `not_human`, `hashes_missing`, `hash_mismatch`, `spec_missing`. The check is made at the start of M3. A later edit of a spec file changes its hash, so a repeated check after the start reports `hash_mismatch` by design.

Tests: `tests/discovery-loop/test_m3_start_gate.ps1` passes 26 of 26 checks, and five mutations are detected. Vitest reports 53 files and 1302 tests (three new approval fixtures).

The Audit_Config_Builder moves out of `evaluation/` (see its section).

### 15. M0 checkpoint exception for the M4 start, Gate `m4-start-exception`, and the M4 start gate (2026-11-15)

R21.21 was added, forward-looking and for the start of M4 only. The new Gate `m4-start-exception` is the tenth entry of `GATE_IDS` in `packages/discovery-loop/src/schema/schemas.ts` and of `$script:GateIds` in `discovery/tools/ApprovalStore.psm1`; the nine existing gates keep their order and the existing records (seq 1 `override-apply`, seq 2 `m0-checkpoint-exception`) are unchanged. No approval record of the new Gate exists, the tasks 0.13 and 0.14 stay `[ ]`, and nothing is approved for any earlier operation.

`Test-M4StartGate` (module `MilestoneGate.psm1`, entry `discovery/tools/Test-M4StartGate.ps1`, tests `tests/discovery-loop/test_m4_start_gate.ps1`) is read-only; its only external command is `git merge-base --is-ancestor`. It checks in this order and stops at the first failure: (0) the target milestone is M4, otherwise `exception_not_applicable`; (1) the three spec files exist, `spec_missing`; (2) task 3.12 is checked, `m3_not_accepted`; (3) the M3 commit is an ancestor of HEAD, `m3_commit_not_ancestor`; (4) the Approval_Store exists and verifies, `not_approved` or `store_invalid`; (5) the latest record of the Gate is `approved` (`not_approved`, `rejected`, `needs_changes`) and declared `recorded_by` `human` (`not_human`); (6) the rationale names R21.21, `m3-commit=` equal to the M3 commit, and the three hashes, each exactly once and equal to the current files (`hashes_missing`, `commit_missing`, `commit_mismatch`, `hash_mismatch`); (7) the latest `override-apply` record is `approved` and `recorded_by` `human` (`override_not_approved`), names exactly one SHA-256 (`override_hash_missing`), the file `infra/docker-compose.discovery.yml` exists (`override_missing`) and has that hash (`override_hash_mismatch`). The check is made at the start of M4; a later edit of a spec file changes its hash, so a repeated check after the start reports `hash_mismatch` by design (R21.21: a change after the start goes through change management and the M4 checkpoint 4.19). The gate was not run against the real repository and the real store.
### Decision log

| Date | Entry |
|------|-------|
| 2026-11-13 | Batch 1 recorded: run id format, Launcher constants, lock order and exit codes, probe profile (OD-12 option a), helper images, host-side export verification, abandoned-mutex handling with the Windows observation, lease-timing tool (real measurement not done), Approval_Store write path, approval data not tracked by Git (steering and `.gitignore` change pending), probe preparation data. Needs human review: runtime image name, volume-owner helper rights, mask paths, probe base address and limits. Still open: the real lease-timing measurement, the live probe run, and the M5 measurement of OD-11 |
| 2026-11-13 | Batch 1, item 9 recorded: heartbeat atomic replace on Windows (task 2.27 fix). A rename over a file that another handle has open is refused transiently; `Write-TextAtomically` retries only sharing, lock and access-denied errors inside J = 250 ms and then fails closed. Timing settings and rules unchanged. The real measurement is still not done and the 10-second stop of R24.12 stays UNVERIFIED |
| 2026-11-13 | Batch 1, item 10 recorded: pre-integration batch (approval data git-ignored, OD-3 split between M2 host tool and M4 container measurements, volume owner helper hardening with `volume_owner_failed`, probe diagnostic volumes kept and protected in recovery). The real OD-3 record, the live probe run, and the real lease-timing measurement are still not done |
| 2026-11-13 | Batch 1, item 11 recorded: the Discovery_Override isolation test (`Baseline`, `Applied` and `Restored` modes, groups A to F, positive controls, safety rules) was written ahead of 2.19 and 4.15. Not run against the real environment. The runtime image part of group D stays open for 4.15 |
| 2026-11-14 | Batch 1, item 12 recorded: applied state of the Discovery_Override measured (45 checks, 0 FAIL), gateway refusals on 172.20.0.1 classified as a residual risk (B10 PASS, B10-ip RESIDUAL, supplementary re-evaluation record), human decision to keep the override applied with no network change or rollback. The task 4.16 record with the runtime image is still required |
| 2026-11-14 | Batch 1, item 13 recorded: Launcher end-of-start order with removal of its own container, flat lists in the Launcher record, task 2.22 real-mutex measurement deferred to M5 (5.14, 5.15), runtime image `phoenix/discovery-runtime:m4` is an M4 build target, probe diagnostic volume kept and override stays applied |
| 2026-11-14 | Batch 1, item 14 recorded: R21.20 M0 checkpoint exception for the M3 start only, new Gate `m0-checkpoint-exception`, read-only gate check `Test-M3StartGate.ps1`, and the Audit_Config_Builder moved to `packages/ai-client/src/audit-config-builder.ts` (human decision) |
| 2026-11-15 | Batch 1, item 15 recorded (human decisions at the acceptance of tasks 3.1 and 3.2): (1) file names follow `camelCase.ts` of structure.md, so the Audit_Config_Builder is `packages/ai-client/src/auditConfigBuilder.ts`; the earlier row of item 14 is kept as written; (2) Claim identifiers are written `clm-<nnnn>` and Claim revision identifiers `clm-<nnnn>-r<revision>` (4-digit counter), as in the existing code and fixtures; (3) Mock_Provider: an already aborted signal gives `reason: "error"`, `detail: "aborted"`; `timeoutMs` must be a finite number above 0 and the Mock_Provider never returns `timeout`; (4) the response envelope `{ "experiments": [ ... ] }` of `experiment_generation` is PROVISIONAL and is to be fixed in M4; (5) `packages/ai-client/package.json` gets an `exports` map with `"."` only. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 16 recorded (human decisions at the acceptance of task 3.3, implemented in task 3.4): `ProviderError` gains `audit_violation` with an `AuditViolation` (kind and hashes only), handled by the Loop_Orchestrator as a stop of the Run with termination `error` (R11.15), no retry; audited requests are registered in a private `WeakMap`, single use, consumed synchronously at the start of `complete()`; one verification wrapper on every provider returned by `createProvider`; `SharedArrayBuffer` input is blocked under A09 with the detail `shared_array_buffer`; `AuditResult` gains `bytesWithheld` and an optional `auditedBytes` (withheld when A05 to A08 failed, because R2.2 and R2.12 pull in different directions and the conservative reading was taken); `MockProvider` and the provider factories are no longer exported from the package entry. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 17 recorded (human decisions at the conditional acceptance of task 3.4): (1) R2.2 yields to R2.12 and R19.2: the audited bytes are returned only when A05 to A08 all passed (not_run counts as not passed); otherwise only the hash, the outcomes and the reason codes are kept; requirements 2.2 and 12.3 and this design say so; (2) payload limits stay 4 MiB and 32 levels, a context may only tighten them, the ceiling equals the default, no upper bound is invented; (3) the source path allowlist is the intersection of the audit configuration and the context; (4) A03 checks the part type against the record kind (`lookupRecord` returns `kind`; a missing kind blocks); the example part type `experiment_result` is corrected to `experiment`; (5) hand-over items for M4 about `audit_violation`. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 18 recorded (tasks 3.5 and 3.6): the property tests found two defects of task 3.4, now fixed: `auditPayload` threw when a getter of `cfg` or `ctx` threw (it now returns `blocked`, R2.9); A04 did not name an extra source file (R2.6). No requirement changed. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 19 recorded (a change separate from task 3.7, found by the property tests of task 3.5; human decision "A"): A05 looks for a restricted path prefix also in the NFKC form of each string and in up to three layers of percent decoding; a lone `%` in ordinary text is allowed; an invalid UTF-8 escape sequence or an encoding that needs more than three passes fails closed; normalization and decoding serve only this search and never the allowlist, which stays an exact string comparison. Known consequence: a `%` directly followed by two hexadecimal digits that form invalid UTF-8 (`5%ABC`, `%EAT`) is an escape by definition and blocks. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 20 recorded (task 3.7): the Audit_Config_Builder is implemented as a pure builder plus a run step with an I/O port; JSON restricted files are fingerprinted by decoded strings; the canary is read from configured JSON pointers; the build fails closed. The container image and the host launcher of the run step are not part of this task and need a separate approval. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 21 recorded (task 3.8): the untrusted AI response gate is code in `packages/ai-client` with the validator as a port; whole-response rejection for size, parse, count and undefined-field failures, per-Experiment rejection for other Experiment schema failures (R7.4 read together with R17.6); a rejection carries no response text; provider errors, rejected responses and audit violations are three different outcomes. No requirement changed. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 22 recorded (task 3.9, human decisions at the acceptance of task 3.8): the readings of R7.4 with R17.6 (undefined field: whole response; other Experiment schema failure: that Experiment; envelope or Hypothesis failure: whole response), the effective limit as the smaller of the configured limit and the schema bound, the expression static check in M4, the discard of authority-like names in task 3.10 and the provisional envelope are written into the design section "AI response gate". No requirement changed. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 23 recorded (task 3.10, human decisions at the acceptance of task 3.9): the depth of nesting is counted from level 1 at the outermost object or array (32 allowed, 33 rejected); the rejection of a whole response is one failed call, the rejection of a single Experiment is an `experiment_invalid` record and no failed call, also when all Experiments are rejected; the behavior without an adoptable Experiment is left to M4; the discard of authority-like names at the top level of a Claim is step 5 of the response gate, before the schema check. Requirements 7.4 and 17.6 carry the clarifications. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 24 recorded (task 3.11): the M3 integration test (Payload_Auditor, Provider Wrapper, Mock_Provider, response gate) and the credential check (`checkProviderCredentials`, refusal rule of R19.6, set flags of R19.3) are added; the hand-over from M3 to M4 is written as the section "Hand-over from M3 to M4". No requirement changed. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Batch 1, item 25 recorded (task 3.12, the M3 checkpoint): the acceptance condition of R21.4 is met on the evidence of the M3 tests (378 tests in 24 files, 1680 tests in 77 files in the full run); the stop condition of R21.4 was not observed. The ordering "record the audit result, then call the provider" is not enforced in M3 and is added to the hand-over as item 16. The M3 checkpoint is not the approval to start M4: the M0 checkpoint (task 0.14) and the approval for applying the Discovery_Override (task 0.13) are open, and the exception of R21.20 does not apply to M4. The approval record of the M3 start (seq 2) is unchanged. |
| 2026-11-15 | Fact corrections (human instruction): the M0 row of the phased-delivery table and hand-over item 15 said that the `override-apply` approval was open and was the gate of M4. Corrected to the verified state: the Approval_Record seq 1 for `override-apply` exists (2026-11-14T10:28:15.630+09:00, SHA-256 `1fce63d0...10e6d`, equal to the current override file), the Discovery_Override is applied (task 2.19), the task 0.13 stays `[ ]`, and whether the removal procedure and the isolation test without the override were presented at the approval is unconfirmed. An evidence note was added under 0.13. No approval time, content, or operation history was changed |
| 2026-11-15 | Batch 1, item 26 recorded (human decision after the M3 commit `0d695ed567ca9c02e59def2e3b28bbe9af7d3772`): R21.21 (M0 checkpoint exception for the start of M4 only, forward-looking, no retroactive approval, no closing of 0.13 or 0.14, no relaxation of the M4 acceptance, no carry-over to M5 or later), the Gate `m4-start-exception` in `GATE_IDS` and in the Approval_Store gate list, the read-only `Test-M4StartGate.ps1` with 61 tests, and the M3 gate tests adjusted (ten gates; the real-store check now expects the existing seq 2 as `approved`). No approval record of the new Gate was created; the approval records seq 1 and seq 2 are unchanged; 0.13 and 0.14 are `[ ]` |
| 2026-11-16 | M4 started under R21.21 (gate `allowed`, record seq 3; tasks 0.13 and 0.14 stay open). R11.8 and the run configuration schema aligned to Plan B: an absent key uses its default, a present invalid value including `null` is refused, an absent required key is refused, an unknown key is refused; `iterations` and `experiments` are optional; the maxima 60 and 600 for `perRequestSeconds` and `perExperimentSeconds` are taken from R9.14, with its cross-field rule. Hand-over row 15 updated and the assignment table of the hand-over items to M4 tasks added. The canonical source of the `discovery-lab` isolation evidence is defined (script of task 4.15, one record by task 4.16). Open decisions, none of them invented here: upper bounds of the limits without a range, hand-over item 8, and the audit configuration of the Mock Run. The Approval_Records are unchanged. The three spec hashes of the M4 start record no longer match after these edits, which is expected (R21.21) |
| 2026-11-16 | Run configuration limits and start-up validation. Existing ranges (unchanged; now written into the schema): `iterations` 1-10, `experiments` 1-100 (R11.7); `perRequestSeconds` 1-60, `perExperimentSeconds` 1-600 and not below the request limit (R9.14); `claimsPerHypothesis`, `citationsPerClaim`, `requestsPerExperiment` at most the fixed schema bounds 50, 5, 10; `requestBodyBytes` at most 8192 (policy loader maximum). New decisions of 2026-11-16 (not in the spec before): `rejectedExperiments` 1-100; `runSeconds` 1-3600; `providerCallSeconds` 1-600 and not above `runSeconds`; `providerRetries` 0-10; `responseBytes` 1-1048576; refusal of a configured value above the fixed schema bound or the loaded policy limit (no truncation, no ignoring, no widening); `limits` required and `limits: {}` allowed; two-stage validation (stage A and stage B); H and S are not run configuration keys; the Mock Run uses a dedicated audit-configuration fixture. Still open: see the list of open points in "Run configuration validation". Approval_Records unchanged; the hash mismatch of the M4 start record is expected (R21.21) and is reviewed at task 4.19 |
| 2026-11-16 | Second batch of run configuration decisions (DECIDED, design decision of 2026-11-16, second batch). `mask.token` is removed from the run configuration: C2-1 and the existing `validateMaskConfig` of `packages/verifier` are authoritative, the mask token is the constant `MASK_TOKEN`, a `token` key is an unknown key and is refused, and the masking code is unchanged. Grammars: `mask.paths` at most 64 entries, each valid for `parseMaskPattern` (at most 128 characters), with a local copy in stage A and a parity test against the verifier source; `envNames` limited to `^[A-Za-z_][A-Za-z0-9_]{0,127}$` with no limit on their number; the issue code `pattern_mismatch` is added. `experimentsPerResponse` is 1 to 100, default 10. Further decisions of the batch: (1) the Launcher run-time cap will follow the validated `runSeconds` plus 120 seconds in task 4.9, after a recorded check against the lease and stop conditions, and is not changed now; (2) task 4.4 passes the effective `responseBytes` explicitly to every parse of an AI response; (3) the Payload_Auditor ceiling of 4 MiB is kept and an over-limit payload is blocked (fail closed); (4) `providerCallSeconds` is compared with `runSeconds` on the effective values; (5) `mockFixtureSet` is refused for a provider that is not `mock`; (6) the Mock Run uses a dedicated synthetic audit-configuration fixture, distinguished from real data in the Run_Manifest; (7) `discovery/config/run-config.json` is the explicit, human-authored file that the Launcher receives (never generated, no default, a missing file refuses the start before any Run_Volume exists, its hash is recorded); (8) the grammars above. R15.11 is maintained; the pre-validation container is reserved for a design review before task 4.9, and until then no Docker run, no Launcher change and no relaxation of R15.11 is allowed. TO VERIFY at task 4.9 or later (not decided): that design review, the check of the Launcher cap, the path and identification of the audit-configuration fixture, the Launcher pre-start file checks and Docker Desktop link behavior. Stage B (`checkStartupRefusals`, `StartupPorts`, `StartupApproval`) is not implemented in this batch. Approval_Records unchanged; the M4 start record (seq 3) is unchanged; the hash mismatch is expected (R21.21) and is reviewed at task 4.19 |
| 2026-11-16 | Third batch: stage B contract added as the subsection "Stage B contract" (ports, signatures, refusal codes, order, fail-closed rules, and the connections to the Experiment_Policy, the audit configuration and the Run_Lease), with the open points of stage B. The `lease` row of the stage B port table and the stage B paragraph point to it. No code changed, no requirement changed. The status tool `task_update` was unavailable in this environment: stage A was implemented under a human-approved one-time exception and task 4.1 stays open; neither the checkbox nor tasks.meta.json was touched. Approval_Records unchanged; the hash mismatch of the M4 start record is expected (R21.21) |
| 2026-11-16 | Acceptance follow-up of task 4.1 (human-approved; Kiro implemented tests and corrections directly because task_update was unavailable, a one-time exception limited to this follow-up): the reference of the AI_Sandbox destination rule is corrected from R16.9 to R18.9 (design and the header comment of startup.ts; no behavior change); tests were added for the three acceptance items G1 (a refused start-up leaves the output directories byte-identical, with positive controls; stage A and stage B only, NOT the Launcher or the Run_Volume creation, so R15.11 as a whole is still verified with tasks 4.9 and 4.14), G2 (R15.10 positive control: a configuration that names an evaluation output location is refused as an unknown key, and nothing is echoed) and G3 (the SHA-256 values reported by the policy port equal the existing hash functions applied to the approval's own objects; no mismatch was found). No requirement and no source behavior changed. Approval_Records unchanged; the hash mismatch of the M4 start record is expected (R21.21) and is reviewed at task 4.19. |
| 2026-11-17 | Correction of a process statement (documentation only). The "task_update was unavailable" statements in the 2026-11-16 rows above are a mistaken judgment that was not verified by a call. The tool worked: a call with the short id "4.1" returned "Task not found", and with the full task id "4.1 Implement RunConfig validation and start-up refusals" the change to `in_progress` and then to `completed` both succeeded. Task 4.1 was set to `completed` on 2026-11-17 after the human's technical acceptance of commit 66a26ac26e68244552937770061670484e7d7659. The one-time exceptions for direct implementation were granted on the mistaken premise; the work was reviewed and accepted by the human, and the exceptions are not carried over. No code and no requirement changed. Approval_Records unchanged; the hash mismatch of the M4 start record remains expected (R21.21) and is reviewed at task 4.19 |
| 2026-11-26 | G2-B1 (human decisions after the first Mock Run; specification, with the Launcher fix of G2-B2). The Run_Volume removal moves out of `Invoke-RunExport` and behind the removal of the Launcher's own container (end-of-start order, removal conditions, a deterministic keep-reason order, the `volumeCleanup` record, abnormal ends A to G; R12.22 amended). `bundleSha256` is defined (`dist-bundle-sha256-v1`, four dist roots, limits, ordering, change detection, record place, compatibility), and its TypeScript implementation is left to G2-C. The bound on directories, entries and depth of the walk stays UNRESOLVED. No safety requirement is relaxed. |
| 2026-11-26 | G2-C (human decisions; the TypeScript implementation of `bundleSha256`, not yet in the runtime image). Walk limits fixed (1,000 directories, 10,000 entries, depth 16 added to the file, byte and count limits), independent counters for the listing and the re-listing, the abort contract (one `AbortSignal` per call, no new file access after an abort, handles closed, `timeout` reused), the closed failure codes (`bundle_*`, recorded as `measured.reason`), `bundleSha256` recorded only when `import_analysis` is `verified`, the optional `snapshot` port, and the independent PowerShell vector. The closing remarks on `launcherResult` of a provisional record and on the probe record fields (G2-B2 follow-up) are added. No safety requirement is relaxed. |
| 2026-11-30 | M4-2C4 spec alignment (human-approved limited change; requirements, design, and tasks only). R21.22 added: a one-time, limited provisional transition from M4 to M5 under a human-approved Provisional_Transition_Record (Spec hashes, Unmet_Item_List hash with a fixed byte range, task range, approver, timestamp, rationale, safety conditions, unmet items with re-evaluation points). It is an exception to R21.9 for that transition only, not an acceptance of M4, not a Gate, and no gate script is added; R21.20 and R21.21 are unchanged and R21.21 is not extended to M5. Task 4.16 records the SHA-256 of the runner that actually measured and of the common check modules it actually loaded, keeps the 4.15 script hash with `executed=false`, and does not change existing formal records. Reference notes were added at tasks 4.19, 5.1, and 5.17. The tasks 5.13 to 5.17 are not excluded but need an individual approval, and checkboxes are not updated while approved tasks run. No checkbox, test, product code, stop condition, acceptance condition, or safety requirement is changed or relaxed, and the M4 checkpoint (4.19) remains unmet. |
