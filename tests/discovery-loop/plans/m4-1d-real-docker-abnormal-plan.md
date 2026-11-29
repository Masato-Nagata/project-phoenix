# M4-1D: real-Docker abnormal-path measurement plan (task 4.18 amendment, R12.18 to R12.24, R24.11, R24.12)

Status: PLAN ONLY. Nothing in this file has been run. Every step needs the approvals in section 9 first.
The host-side tests in `tests/discovery-loop/test_launcher_abnormal.ps1` prove order and decisions with the fake Docker. They do not prove
any real Docker behavior or any real time. This plan covers what only a real daemon can show.

## 1. Questions the real run answers

| # | Question | Fake coverage today | What only real Docker shows |
|---|----------|---------------------|-----------------------------|
| Q1 | `docker volume rm` of a volume referenced by a STOPPED container is refused (exit non-zero), the volume stays | fake models the refusal | the real daemon refuses, with no force |
| Q2 | After `docker rm` of that container, the same `docker volume rm` succeeds | fake | the real daemon allows it |
| Q3 | A volume with a wrong or missing label is kept by `Remove-RunVolume` (`volume_kind_mismatch`), no `volume rm` | fake | real `docker volume inspect --format` output with absent labels (empty field) |
| Q4 | A failed removal is kept as `rm_failed` and never recorded as removed | fake | a real failure (Q1 provides it) |
| Q5 | A tampered Run_Volume gives `incomplete`, a Reason_File, no `COMPLETE`, the volume kept, and the volume content is unchanged | fake helper copy | the real export helper container copies a real volume |
| Q6 | A container that ignores SIGTERM is stopped by `docker stop --time 10` then `docker kill`, and the time is measured | fake order only | real elapsed time of stop and of kill (R24.11); R24.12 (10 s after the Launcher is killed) stays with task 2.27 and 4.19 |
| Q7 | `Stop-ContainerConfirmed` returns false when the container is truly still running | fake | not required to provoke for real; no real "unkillable" container is created |

R24.12 (a runtime stops within 10 s after the Launcher dies, by lease invalidation) is NOT measured here. It is measured with the real Launcher and the
real runtime image in task 4.19 (design, "Acceptance of the 10-second requirement", step 2). Q6 measures only `docker stop --time 10` plus `docker kill`
on a synthetic stub, and its result is recorded as a Docker measurement, not as R24.12 acceptance.

## 2. Images (exact IDs; no pull, build, or tag)

Only images that already exist locally are used. Each ID is read with `docker image inspect --format '{{.Id}}' <ref>` before the first container, and
the run stops if it differs.

| Use | Reference | Expected Image ID (source: `docs/version-pinning.json`) |
|-----|-----------|---------------------------------------------------------|
| Stub container, export helper, owner helper | `docker.io/library/node:26.13.0-trixie-slim@sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072` (the Launcher's `$script:HelperImage`) | `sha256:5adad64f9a1fca2d51972caa65983634c8a774eb300d72b20f7f2a0f60368072` (pinned index digest; the file records that `Id` and `RepoDigests` equal it). Re-read the Id on the day; if the local Id differs, stop and report. |
| Toolchain (only if the approver wants the Launcher path) | `phoenix/discovery-toolchain:m0` | `sha256:e90d4e6d1d809ad127ca9619b500da6b22c0891ce6a6204233f642bff1922e1d` |

`phoenix/discovery-runtime:m4` is NOT used (its Image ID is not pinned in `docs/version-pinning.json`; it is task 4.19 and C1a/C1c). No Legacy_App image is used.
If the node image is not present locally, the run stops. It does not pull.

## 3. Resources and names

One random nonce `N` (12 hex characters) per run. Every name carries it, so nothing can collide with a Run or a legacy resource.

| Resource | Name | Purpose |
|----------|------|---------|
| Volume V1 | `phoenix-run-m41d-<N>-a` | Q1/Q2/Q4: referenced by stopped container C1, labeled like a Run_Volume of a synthetic Run id |
| Volume V2 | `phoenix-run-m41d-<N>-b` | Q3: no labels |
| Volume V3 | `phoenix-run-m41d-<N>-c` | Q3: labels of another run id and a different volume-kind |
| Volume V4 | `phoenix-run-m41d-<N>-d` | Q5: synthetic sealed Run, then one tampered file |
| Volume V5 | `phoenix-run-m41d-<N>-e` | Q5 positive control: synthetic sealed Run, untouched |
| Container C1 | `phx-m41d-<N>-c1` | stopped container that references V1 (created and run to exit; never started again) |
| Container C2 | `phx-m41d-<N>-c2` | Q6 stub that ignores SIGTERM |
| Helper containers | `--rm`, label `phoenix.discovery.role=export-helper` | the Launcher's own export helper (Q5) |

Every resource also carries `--label phoenix.discovery.m41d=<N>` so the cleanup can select exactly this run's resources and nothing else. The `phoenix-run-`
prefix is kept on volumes only because `Remove-RunVolume` and `Get-RunVolumes` select that prefix; the `m41d-<N>` infix keeps them apart from every
real Run_Volume (real names are `phoenix-run-<run-id>` with `run-YYYYMMDDTHHMMSSZ-...`). Before creation, `docker volume ls` and `docker ps -a` confirm that no
name containing `m41d-<N>` exists.

## 4. Isolation conditions (every container)

`--network none`, `--read-only`, `--cap-drop ALL`, `--security-opt no-new-privileges:true`, `--user 10001:10001`, `--memory 128m`, `--cpus 0.5`, `--pids-limit 64`,
no published ports, no host bind mount except the Launcher export helper's own `/dst` bind into a temporary directory created for this run under the
OS temp path (never under `discovery/runs/` of the real repository), no `--privileged`, no Docker socket, no environment secrets. A temporary
repository root (`phx-m41d-<N>` under the OS temp path) stands in for the real repository: the export, the Reason_File, and any record are written there.
The real `legacy/`, real Run_Volumes, `discovery/approvals/`, Anchor, Override, Ground Truth, `evaluation/`, and credentials are not read or written.

## 5. Steps

All Docker calls go through one PowerShell script, run only after approval. It records every command, exit code, and UTC start/end time to a log in the
temporary root.

Pre-checks (no resource created yet):
1. `docker version` server answers; record the server version. `docker image inspect` of the node image: Id equals section 2.
2. Inventory: `docker ps -a -q | Measure`, `docker volume ls -q | Measure`, `docker network ls -q | Measure`, and the names of the volumes starting with `phoenix-run-`. Saved as "before".
3. No resource name containing `m41d-<N>` exists.

Q1/Q2/Q4 (volume still referenced):
4. Create V1 with labels `phoenix.discovery.role=run-volume`, `phoenix.discovery.run-id=<synthetic id>`, `phoenix.discovery.volume-kind=run`, `phoenix.discovery.m41d=<N>`.
5. Create C1 (node image, `--mount type=volume,source=V1,target=/run/out`, command `true`); run it to exit; confirm `State.Running=false`.
6. Positive control (the removal logic works when allowed): handled in step 9. Negative: call `docker volume rm V1` through `Remove-RunVolume` with all other conditions true. Expect `kept` / `rm_failed`, exit non-zero from Docker, V1 still listed, no `-f`, one call.
7. `docker rm C1` (no `-f`, no `-v`).
8. Expect `docker volume inspect` of V1 still returns its labels (unchanged by the refusal).
9. Positive control: `Remove-RunVolume` again. Expect `removed`, V1 gone from `docker volume ls`.

Q3 (labels):
10. Create V2 (no labels except the m41d sweep label, which `Remove-RunVolume` ignores) and V3 (another run id, volume-kind `probe-diagnostic`). Call `Remove-RunVolume` for each with all other conditions true. Expect `kept` / `volume_kind_mismatch`, no `volume rm` call, both volumes still listed.

Q5 (tampered export):
11. Create V4 and V5. Write a synthetic sealed Run into each with a short helper container (the fixture format of `New-TestSealedRun`; fictional content only). In V4, change one byte of `records.jsonl` after sealing.
12. Run `Invoke-RunExport` against V5 (control): expect `complete`, `COMPLETE` present, the final location accepted by `Test-CompletedRun`.
13. Run `Invoke-RunExport` against V4: expect `incomplete` at `verify`, `REASON.json`, no `COMPLETE`, V4 kept. Hash the content of V4 through a read-only helper before and after: identical.

Q6 (stop, kill, timing):
14. Create C2: node image, command `node -e "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"`. Start it. Wait until `State.Running=true`, then 2 s.
15. Record `t0`. Call `Stop-ContainerConfirmed` (it runs `docker stop --time 10` then `docker kill`). Record `t1`. Expect `true`, the elapsed time between about 10 s and the timeout bound, `docker kill` called once.
16. Record the wall-clock time of `docker stop --time 10` alone and of `docker kill` alone on two further SIGTERM-ignoring stubs (C3, C4, same conditions) as separate samples, three trials each at most. Report min, median, max. A positive control: a stub that handles SIGTERM and exits (C5) stops in well under 10 s with no kill.
17. These numbers are Docker-version-specific measurements. They do not accept R24.12.

## 6. Expected results and positive controls

| Step | Expected | If not |
|------|----------|--------|
| 6 | refused, `rm_failed`, V1 present | STOP: a real removal of a referenced volume would mean the order rule is unproven; report |
| 9 | removed | check that C1 is gone; if still failing, STOP |
| 10 | `volume_kind_mismatch`, zero `volume rm` calls | STOP |
| 12 | `complete` | the fixture or helper is wrong; STOP before step 13 (the negative result means nothing without the control) |
| 13 | `incomplete` / `verify`, volume unchanged | STOP |
| 15 | `true`, one kill | record the actual result; do not retry in a loop |

## 7. Stop conditions

Stop at once, do nothing further except the read-only inventory, and report, when: an image Id differs; a name containing `m41d-<N>` already exists; any
command targets a resource without the `m41d-<N>` infix; the inventory "before" differs from the state at step 4 in a way not explained by this run;
any container has a network other than `none`; a Docker command exits with an unexpected code; step 6 removes the volume; a step takes more than 5 minutes;
a temporary path outside the OS temp root would be written.

## 8. After the run and clean-up conditions

1. Inventory "after": `docker ps -a`, `docker volume ls`, `docker network ls` equal "before" plus only the resources of this run that the plan keeps.
2. Remove only resources that carry the label `phoenix.discovery.m41d=<N>` AND whose names contain `m41d-<N>`: containers first (`docker rm`, no `-f`; stop the
   still-running stubs with `docker stop` first), then volumes (`docker volume rm`, no `-f`). No `prune` command. Never a name pattern broader than `m41d-<N>`.
3. A volume the real `Remove-RunVolume` kept on purpose (V2, V3, V4) is part of the measurement evidence. It is removed only after the result log is saved and
   the approver confirms the removal of exactly those names.
4. The temporary repository root is kept until the report is reviewed. Its deletion is a separate request for a directory removal.
5. Final inventory equals "before". Any difference is reported, never "fixed" silently.

## 9. Approvals needed (each separate, none implied by this plan)

1. Running containers at all (the stubs and the export helper), with the exact node Image ID of section 2 (safety.md: running containers).
2. Creating volumes V1 to V5 (new volumes; safety.md: Docker state change).
3. Using the real Launcher functions (`Remove-RunVolume`, `Invoke-RunExport`, `Stop-ContainerConfirmed`) against these disposable resources only.
4. The temporary repository root and its location.
5. Removing the disposable containers and volumes at the end, by exact name.
6. No `Compose` file is changed, no override is created or applied, no Docker network is created: none of these is needed. If the approver wants a network, that is a new approval.
7. Running the compatibility or full-run suites is not part of this plan.

## 10. Not in this plan

C1a to C1e (image bundle listing, evidence wiring, runtime dist analysis, credential canary, read-denial and listener measurements), the 10-second R24.12
acceptance with the real Launcher and runtime image (task 4.19), and the evaluator (M5).

## 11. Carry-over from M4-1D1 (inspect failure and unknown state)

M4-1D1 changed the stop confirmation: a failed or unclear `docker inspect` is no longer a confirmed stop. The host tests prove the decisions with the fake
only. The items below are NOT measured yet and stay with the real-Docker run. Every safety condition and every separate approval of sections 4, 7, and 9 still applies.

1. **Inspect answer for an absent container.** Read once, with real Docker, what `docker inspect --format '{{.State.Running}}' <name>` prints and returns for a container that
   does not exist (expected: exit 1 and `No such object: <name>` or `No such container: <name>`). Run it on a disposable name that carries the `m41d-<N>` infix
   (nothing is created; the call only asks for a name that does not exist).
2. **Absent and unknown are different.** `Get-ContainerState` returns `absent` only for a non-zero exit whose message names exactly the asked container. A non-zero exit alone,
   an exception or timeout, an empty answer, and any answer other than the lowercase `true` or `false` (`TRUE`, `False`, ...) are `unknown` and never a confirmed stop.
   Confirm with real Docker that the real message and the real answers fit this reading.
3. **Exact container name.** The absence message must match the asked name as a whole (no prefix, suffix, or substring match, case-sensitive). Confirm that real Docker prints the name exactly as it was given
   (name or ID). A different format is read as `unknown`, so the run is stopped on the safe side (a stopped container reported as not confirmed), never the other way.
4. **Dependence on English error text (residual risk).** The absence check reads the English daemon message. A localized or changed message gives `unknown`, which keeps the Run lock and the volume
   (safe, but a stop that really happened is then reported as not confirmed). Record the Docker version and the exact text seen.
5. **Continuing inspect failure.** While the heartbeat loop cannot read the state, the wait does not end on its own; it ends at the run time limit (1920 s in the Launcher), and the heartbeat continues until then.
   The real time and behavior of this case are not measured.
6. **R24.12 stays unmeasured.** The 10-second stop after the Launcher dies is measured with the real Launcher and the real runtime image (task 4.19). Q6 here is only a Docker stop/kill measurement on a stub.
7. **The fake is not a measurement.** Everything in `test_launcher_abnormal.ps1` and `test_launcher.ps1` shows order and decisions only. It never replaces the real-Docker measurement above.
