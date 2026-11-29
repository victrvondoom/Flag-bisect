# Flag Bisect: hackathon submission

**Hackathon:** Toggle Wars, the Flagsmith Experimentation Hackathon
**Track:** 03, Build on Open Source Flagsmith
**Repository:** https://github.com/victrvondoom/rollout-guard (public)
**Demo video (under 3 minutes):** TO BE ADDED BY THE TEAM. The script is in [DEMO_SCRIPT.md](DEMO_SCRIPT.md).
**Team (1 to 4, each registered on WeMakeDevs):** TO BE ADDED BY THE TEAM.

## Description (293 of 350 characters)

Flag Bisect finds which of several flag changes broke production, on your own self-hosted Flagsmith. It reverts subsets of the changes for a small canary, names the culprit, and restores it only after a second person approves. One docker compose command. Uses Flagsmith's public REST API only.

## The Track 3 questions

**1. How do you run Flagsmith (Docker, Kubernetes, something else)?**
Docker. One `docker compose --profile demo up --build` starts Flagsmith's own published image, unmodified, with Postgres. A one-off job creates an API key inside Flagsmith for the sidecar. Nothing in Flagsmith is changed, and no Flagsmith code is copied.

**2. What did you build around it: an integration, a plugin, a dashboard or a template?**
A dashboard and an integration. The dashboard is the **Incident Room**. The integration is a sidecar service that works only through Flagsmith's public REST API:

- It reads flags (the SDK endpoint) and notices which changed.
- It creates a `PERCENTAGE_SPLIT` segment, a small canary of users, and reverts subsets of the changes for that canary only, through segment overrides. Flagsmith itself decides who is in the canary on every request.
- After a person approves, it restores the culprit for everyone, reads it back from Flagsmith, and deletes the canary segment.

**3. How would another developer reuse it?**
Either run the demo as it is, or point the sidecar at their own Flagsmith:

1. Build the sidecar (`docker build -t flag-bisect-sidecar variantshield`).
2. Give it the Flagsmith URL, the environment's client-side key and a Master API key, plus four secrets (`variantshield/.env.example` lists them).
3. Make their servers `POST` each request's outcome and the flags it was served to `/api/bisect/signals`.

The exact commands, the first-run walkthrough and a troubleshooting table are in [SETUP.md](SETUP.md). BSD-3-Clause licence.

## The problem

Teams change several flags at once. When errors climb, they either roll everything back (losing the good changes) or guess one at a time. When every change already reaches 100% of users there is no control group to compare against.

## What it does

1. Detects the failure-rate rise and dates its onset.
2. Lists the flag changes made around the onset.
3. A person approves an envelope: which changes may be reverted, canary size, rounds and minutes. **Nothing changes in Flagsmith before this.**
4. Reverts subsets for a small canary, compares the canary with everyone else, and updates the odds of each explanation, including "two changes that only fail together" and "it was not a flag".
5. Confirms the culprit with a probe that reverts only that flag.
6. One person proposes the fix. **A different person approves it.** The flag is restored for everyone and read back from Flagsmith.

## What is new, and what is not

New, and provable from the code and tests: the control group is built on demand inside Flagsmith from a percentage-split segment and segment overrides; pairs of changes and "not a flag" are explicit explanations; the two gates are enforced by the API; every restore is read back and the canary segment is removed.

Not new: bisecting as an idea, CUSUM, and the always-valid sequential test (all cited in `variantshield/docs/guides/BISECT.md`).
It is **not faster** than reverting one flag at a time when there is a single culprit among a handful of changes (4.55 probes against 4.50 in the project's benchmark).

## What was verified, on 29 November 2026

Evidence, with raw logs and screenshots: [`docs/evidence/live-run-2026-11-29/`](docs/evidence/live-run-2026-11-29/README.md).

| Check | Result |
|---|---|
| Whole stack from the root `compose.yaml`, Flagsmith's published image, then `python3 flag-bisect-demo/drive_demo.py` | Pass, four checks: resolved; culprit `new_tax_engine`; restored and read back; own approval refused (HTTP 403) |
| Result checked from Flagsmith's own API afterwards | `new_tax_engine` off, the other five changes on, no canary segment left |
| `cd variantshield && npm ci && npm run check` | 321 tests, 0 failures |
| `cd rollout-guard && pytest && ruff check src tests && mypy` | 15 tests pass; clean |
| `rollout-guard/tests/live_check.py` against the live Flagsmith | 15 of 15 (after two bugs it found were fixed) |

Running it also found and fixed seven problems (see the evidence page), including one in the demo's traffic generator that stalled an incident.

## Known limits

- **The shoppers in the demo are simulated.** Flagsmith, the flag changes, the canary and the probes are real. Nothing was run on real production traffic.
- The two gates compare **names** under one shared admin token. Per-person sign-in is not built.
- It handles one culprit, or a pair that only fails together. Success and failure rates only, not latency.
- Change history comes from polling, because a self-hosted open-source Flagsmith keeps no audit-log history by default.
- Not tested: Flagsmith Cloud, Kubernetes, feature versioning (v2), other Flagsmith versions, the optional patch in `flagsmith-changes/`.
- No CI is configured in this repository.
