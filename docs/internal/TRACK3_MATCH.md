# Track 3 match table

Hackathon: Toggle Wars, Flagsmith Experimentation Hackathon. Track 03: Build on Open Source Flagsmith.
Deadline: 8:00 PM IST, 29 Nov 2026. Late submissions are not accepted.
Checked on `main` at `256ac7a`. Internal working paper. Move it out of the root before judges see the repo.

A requirement that is not demonstrated is a gap, not a pass.
"Executed" means I ran it in this session. This sandbox has **no Docker daemon**, so nothing below was run in Docker.

## The table

| Requirement | Where it is satisfied now | Evidence | Gap to close today |
|---|---|---|---|
| **Runs Flagsmith yourself** (form Q1: Docker, Kubernetes, other) | `flag-bisect-demo/sidecar/compose.yaml`: Postgres + Flagsmith's own published image (`docker.flagsmith.com/flagsmith/flagsmith:latest`) + a one-off key bootstrap (`flagsmith_keys.py`). Also `docker-compose.rollout-guard.yml` as an overlay on Flagsmith's compose file. | Executed: `docker compose -f flag-bisect-demo/sidecar/compose.yaml --profile demo config -q` exits 0. **Not executed:** `up`. Docs claim live runs (`flag-bisect-demo/README.md:145-149`), but the repo holds only screenshots, no logs. | Run `up` on a machine with Docker. Save the terminal output and one screenshot. Pin the image tags (`:latest` today). Answer "Docker" in the form. |
| **Builds around Flagsmith: which one?** (form Q2) | Flag Bisect sidecar is a **dashboard** (the Incident Room, `variantshield/apps/dashboard/public/bisect.js`) plus an **integration** that talks to Flagsmith's REST API. rollout-guard is a **terminal tool**. `flagsmith-changes/` is a change *to* Flagsmith, not around it. VariantShield's other features are experiment guardrails. | Executed: `npm run check` = 321 tests, 0 fail (includes bisect engine, swarm API, Incident Room browser journey). | Say in one sentence on the first screen: "a dashboard and integration for incident bisecting". Today the root README does not say what the project is. |
| **Reuse by another developer: one command, documented, tested** (form Q3) | Demo: one `docker compose ... up` (`flag-bisect-demo/README.md:73`). Own Flagsmith: `docker build` + `docker run` with five env vars (`:90-98`). rollout-guard: `pip install .` + CLI. | Executed: `pip install .` and `rollout-guard --help` work. Compose config validates. **Not executed:** any end-to-end run. `variantshield/.env.example` is missing, so `SELF_HOSTING.md:13` fails. | Add `.env.example`. Write a `SETUP.md` reuse section (env vars, how your servers send outcomes to `POST /api/bisect/signals`). Run the whole path once on a clean machine. |
| **Flagsmith is a core part** | The sidecar reads flags through Flagsmith's SDK endpoint, creates a `PERCENTAGE_SPLIT` segment, PATCHes segment overrides, PATCHes the default and reads it back (`variantshield/docs/guides/BISECT.md`, integration table). Probes are evaluated by Flagsmith itself. | Fake-Flagsmith end-to-end tests pass (executed). `RUN_LOG.md:57-77` records a live run on 27 Nov, but against Flagsmith **built from the fork's source**, not the unmodified image, and with no raw log. | Run once against the official image and keep the log. Say in the demo that shopper failures are simulated (`RUN_LOG.md:59`). Do not claim the sidecar reads "Flagsmith's change history": it polls and diffs, because the audit log is empty by default on self-hosted open source. |
| **README with setup steps and how Flagsmith is used** | Root `README.md` covers rollout-guard only. Flag Bisect has its own README in `flag-bisect-demo/` with broken parts. | Executed: link check found 3 broken links; `flag-bisect-demo/docker-compose.yml` is missing; paths in its "Where the code is" table do not exist here (`AUDIT.md` #21-24). | One top-level README for the chosen project. Fix or remove the broken references. |
| **Demo video, under 3 minutes** | Nowhere. `SUBMISSION.md:40` says `TO BE ADDED`. `variantshield/docs/DEMO_SCRIPT.md` covers experiments, not bisecting. | None. | Write a timed script (below). A person must record it. I cannot. |
| **Public GitHub repository** | `victrvondoom/rollout-guard` | Executed: GitHub API `private: False`. | None. Add a licence. |
| **Licence** (not stated in the rules, but expected for open source) | `variantshield/LICENSE` (BSD-3-Clause). No root `LICENSE`. | GitHub API `license: None`. | You choose the licence. I add the file. |
| **Team 1 to 4, each registered on WeMakeDevs** | Not in the repo. | None. | You confirm names and registration. |
| **AI assistants allowed; team must understand and explain every line** | The repo holds 17,204 text lines of VariantShield and a 7,171-line patch. | Measured. | Present only the bisect path. Everyone on the team must be able to explain `packages/bisect` and the two gates. Drop the rest from the pitch. |
| **Three form questions answered** | `SUBMISSION.md` answers none of them in the form's words. | Read. | Rewrite `SUBMISSION.md`. |
| **Track entry** | See next table. | | |

## Which parts belong to Track 3

| Part | Track 3? | Why |
|---|---|---|
| Flag Bisect sidecar (`flag-bisect-demo/sidecar/` + the bisect parts of `variantshield/`) | **Yes** | Runs beside an unmodified Flagsmith with one command. A dashboard and an integration. |
| rollout-guard | Yes, but weak | A CLI. Fits "terminal tool", but small, and tested only with fakes. Not connected to Flag Bisect (`AUDIT.md` #32). |
| VariantShield guardrails, contracts, ledger, assistant, MCP | No | An experiment-guardrail product. Likely Track 1. The sidecar needs this code, so it cannot be cleanly split out today. |
| `flagsmith-changes/` patch | No | A change to Flagsmith's own code. Unapplied and unrun. Keep only as a labelled optional extra, or drop. |
| Upstream PR #9156 | Out of scope | Not touched by this work. |

## Step 3: the one project

### The default plan, tested against the evidence

| Part of the default plan | Result |
|---|---|
| 1. One `docker compose` command beside a self-hosted Flagsmith | **Exists**: `flag-bisect-demo/sidecar/compose.yaml`. Not run here. |
| 2. Detect a failure-rate rise | **Exists**: CUSUM in `packages/bisect`, with tests. |
| 2b. "Read the changes from Flagsmith's own API" | **Partly.** The sidecar polls `/api/v1/flags/` every 5 s and diffs. The audit log is empty by default on self-hosted open source. |
| 3. Find the culprit by reverting subsets for a canary | **Exists**, tested, and recorded as run live on 27 Nov (no raw log). |
| 3b. **Use rollout-guard's snapshot-and-restore for every change** | **Fails.** Flag Bisect is TypeScript, rollout-guard is Python, and nothing connects them. Flag Bisect already has its own cleanup and read-back, recorded as run live. Swapping engines is a rewrite I could only test with fakes. |
| 4. Two people approve | **Exists**: envelope gate and remediation gate, API refuses self-approval (tests). |
| 5. Every action logged and replayable | **Logged**: hash-chained ledger. **Replay: not found** in what I read. Do not claim it. |
| 6. Installable package with CLI, web screen, starter plan | **Web screen: yes.** A CLI exists but is for contracts and ledger. **No starter plan** for bisect. |

### My recommendation

**One project: Flag Bisect, the sidecar (a dashboard and integration for self-hosted Flagsmith).**
Reason: it is the only part with a one-command Docker setup, a UI, tests (321 pass) and recorded live evidence, and it fits "build around Flagsmith".

- Keep `variantshield/` in place. The sidecar is built from it. Describe it as the engine; the other VariantShield features are out of the pitch.
- Do **not** swap in rollout-guard's engine. The evidence says the cost is high and the benefit is small.
- rollout-guard stays only if you want it: as a labelled companion in its own folder ("re-release the fixed flag in steps"). A small, honest bridge is possible: Flag Bisect exports a rollout-guard plan file. That is optional, about 1-2 hours, fake-tested only.

### Alternatives

- **(a) rollout-guard alone.** Smallest and cleanest, 14 passing tests. Weakest fit: a CLI that has never touched a real Flagsmith.
- **(b) Move VariantShield to its own repo for Track 1, keep this repo Track 3 only.** Not clean: the sidecar builds from `variantshield/`. Moving it removes the Track 3 project. Only works together with (a).

Time: about 7 hours remain. Everything that needs Docker must be run on your machine.

## Demo script outline (under 3 minutes)

| Time | On screen |
|---|---|
| 0:00-0:20 | The problem: six flags changed, checkout failures rose from 1% to 9%. Which flag? |
| 0:20-0:50 | Terminal: the one `docker compose ... --profile demo up`. Flagsmith dashboard at :8000. |
| 0:50-1:20 | Say plainly: shoppers are simulated. Six flags change. The failure rate climbs in the Incident Room. |
| 1:20-2:05 | Person A approves the envelope. Probes run (cut the waiting). The culprit appears with its odds. |
| 2:05-2:40 | Person A proposes the fix. Person B (second browser) approves. Flagsmith shows only the culprit off. No canary segment left. |
| 2:40-3:00 | Reuse: point the sidecar at your own Flagsmith with the `docker run` command and one env file. |

Nothing may be shown as "live" unless it was run.

## What may be called new (and what may not)

May claim, provable from the code and tests: an on-demand control group built from a Flagsmith `PERCENTAGE_SPLIT` segment and segment overrides, on an unmodified Flagsmith; pairs of changes and "not a flag" are modelled hypotheses (bench: pair case 100%, one-at-a-time names one half); two-person gate enforced by the API; read-back and canary clean-up.

Must not claim: the bisection method itself (cited prior art), CUSUM, mSPRT; "faster than one at a time" (single culprit, 8 changes: 4.55 vs 4.50 probes); "reads Flagsmith's change history" for the sidecar; "replay"; any live result without a log.
