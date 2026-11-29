# Flag Bisect

**Six flags changed and checkout broke. Which one did it?**

Flag Bisect finds the flag change that caused a regression, on your own self-hosted [Flagsmith](https://github.com/Flagsmith/flagsmith), without rolling everything back.
It reverts a few of the changes for a small canary of users, compares the canary with everyone else, and repeats until one change explains the problem.
A person approves before anything changes in Flagsmith. A different person approves before the fix reaches everyone.

- **Hackathon:** Toggle Wars, the Flagsmith Experimentation Hackathon. **Track 03: Build on Open Source Flagsmith.**
- **What it is:** a dashboard (the Incident Room) and a sidecar service that works through Flagsmith's public REST API. Flagsmith itself is not modified.
- **How Flagsmith is used:** Flagsmith holds the flags, the canary segment and the segment overrides. Flag Bisect reads flags, creates a `PERCENTAGE_SPLIT` segment, writes segment overrides, restores the culprit and reads it back. Flagsmith itself decides who gets which flag during every probe.
- **Run it (one command):**

  ```bash
  docker compose --profile demo up --build
  ```

  Then open http://localhost:8787. Full steps, screens and troubleshooting: [SETUP.md](SETUP.md).
- **Verified and not verified:** see [What was verified](#what-was-verified). In short, the one-command stack was run against Flagsmith's published image on 29 Nov 2026, with **simulated shoppers**. It has not been run on real production traffic.

![The Incident Room after the fix: the culprit is named, the other five changes stay on](docs/evidence/live-run-2026-11-29/run2/incident-room-resolved.png)

## Why

Teams change several flags at once all the time: a release train, a Friday clean-up, an experiment roll-out.
When errors climb an hour later, the usual choices are poor. Roll all of them back, and you throw away five good changes to undo one bad one.
Or guess one at a time, and each guess costs a deploy-and-wait cycle while customers keep failing.

When every change already reaches 100% of users there is no control group, so tools that compare a flag's own variants cannot help.
Flag Bisect builds a control group on demand from what Flagsmith already has: segments, a percentage split and segment overrides.

## How it works

1. **Sentinel** watches the failure rate per minute and dates the onset.
2. **Archivist** lists the flag changes made around the onset. It polls Flagsmith's SDK endpoint every 5 seconds and diffs the result (see [Limits](#limits) for why).
3. **Profiler** gives each change a prior from its timing. It also gives mass to "two changes that only fail together" and to "none of these".
4. **Guardian** proposes an envelope: which changes may be reverted, how big the canary is, how many rounds and minutes. **Nothing changes in Flagsmith until a person approves it (gate 1).**
5. **Prober** creates a canary segment (a 10% `PERCENTAGE_SPLIT`) and reverts a chosen subset of the changes for that segment only, through segment overrides. Everyone else keeps today's flags.
6. **Judge** compares the canary with everyone else, then updates the odds of each explanation. It picks the next subset to learn the most.
7. Before anyone acts, one more probe reverts **only** the suspected culprit.
8. **Scribe** drafts the fix. One person proposes it. **A different person must approve (gate 2).** Flag Bisect then restores the flag, reads it back from Flagsmith, and removes the canary segment.

The same state machine in one picture:

```mermaid
stateDiagram-v2
  [*] --> INVESTIGATING: Sentinel alarm
  INVESTIGATING --> AWAITING_APPROVAL: suspects and priors ready
  AWAITING_APPROVAL --> PROBING: person A approves the envelope (gate 1)
  PROBING --> CONFIRMING: one explanation is 95% or more likely
  CONFIRMING --> IDENTIFIED: reverting exactly the culprit heals the canary
  CONFIRMING --> PROBING: it does not
  IDENTIFIED --> REMEDIATION_PROPOSED: person A proposes
  REMEDIATION_PROPOSED --> REMEDIATED: person B approves (gate 2), read back verified
  REMEDIATED --> RESOLVED: failure rate back near baseline
  PROBING --> NOT_A_FLAG_CHANGE: "none of these" is 95% or more likely
  PROBING --> INCONCLUSIVE: envelope used up
  PROBING --> ABORTED: canary harmed, error, or a person stops it
```

### Architecture

```mermaid
flowchart LR
  subgraph FS["Your Flagsmith (unmodified)"]
    API["Flagsmith REST API"] --- DB[("Postgres")]
  end
  APP["Your servers"] -- "ask which flags each user gets" --> API
  APP -- "POST /api/bisect/signals<br/>outcome + flags served" --> FB
  subgraph FB["Flag Bisect sidecar :8787"]
    SW["Swarm: Sentinel, Archivist, Profiler,<br/>Guardian, Prober, Judge, Scribe"] --- SQL[("SQLite: incidents,<br/>probes, ledger")]
    UI["Incident Room dashboard"] --- SW
  end
  FB -- "read flags · create canary segment ·<br/>PATCH segment overrides · restore + read back" --> API
  A["Person A"] --> UI
  B["Person B"] --> UI
```

### One bisect run

```mermaid
sequenceDiagram
  autonumber
  participant App as Your servers
  participant FB as Flag Bisect
  participant FS as Flagsmith
  participant A as Person A
  participant B as Person B
  App->>FB: outcomes + flags served (continuously)
  FB->>FS: poll flags every 5 s, diff
  Note over FB: Sentinel dates the onset, Archivist lists the changes
  FB->>A: envelope proposed (gate 1)
  A->>FB: approve BISECT id
  FB->>FS: create canary segment (10% split)
  loop each probe until one explanation is 95% likely
    FB->>FS: override segment: revert a subset for the canary only
    App->>FS: which flags does this user get?
    FS-->>App: canary users get the reverted flags, others do not
    App->>FB: outcomes + flags served
    Note over FB: Judge compares canary with everyone else
  end
  FB->>FS: confirmation probe: revert only the culprit
  A->>FB: propose restoring the culprit
  B->>FB: approve REMEDIATE id (gate 2)
  FB->>FS: restore the culprit for everyone
  FB->>FS: read it back, delete the canary segment
```

### The two formulas that matter

A probe that reverts the set $R$ heals the canary under "change $i$ is the culprit" exactly when $i \in R$. Under "the pair $i, j$ only fails together" it heals when $i \in R$ or $j \in R$. It never heals under "none of these". After each probe, Flag Bisect updates the odds with Bayes' rule and a 5% allowance for a wrong verdict:

$$
P(H \mid \text{outcome}) \;\propto\; P(H)\,\cdot\,P(\text{outcome} \mid H, R)
$$

The next set $R$ is the one expected to teach the most (highest expected information gain). A probe needs about $1/\Delta^2$ times more traffic as the regression size $\Delta$ shrinks, so small regressions on low traffic take longer, or end as inconclusive.

## What was verified

All of this was run on **29 November 2026**, from this repository's `main`, on a Linux sandbox with Docker 29.9.3.
The evidence (logs, the full incident record, screenshots, image IDs) is in [`docs/evidence/live-run-2026-11-29/`](docs/evidence/live-run-2026-11-29/).

| What | Command | Result |
|---|---|---|
| **One-command stack on Flagsmith's published image, end to end** | `docker compose --profile demo up` from the repo root, then `python3 flag-bisect-demo/drive_demo.py` | Incident opened 07:27:08, resolved 07:34:19 (about 7 minutes). Culprit `new_tax_engine` named (95.2% when confirmed, 98.3% for the single-change explanation at the end). Alice's own approval refused (403); Bob's accepted. Restored and read back from Flagsmith. Failure rate about 8% to 9%, then about 1% again. All four checks of `drive_demo.py` pass |
| Same path, first run (earlier build, ad-hoc driver) | same stack from `flag-bisect-demo/sidecar/compose.yaml` | Same result. The shoppers use a fixed random seed, so this repeats run 2; it is not an independent sample. See the [evidence page](docs/evidence/live-run-2026-11-29/README.md) |
| Outcome checked from Flagsmith's own API | `GET /api/v1/flags/` and the project's segments | `new_tax_engine` off, the other five changes on, 0 canary segments |
| Self-approval refused | `drive_demo.py` | HTTP 403 `self_approval_forbidden` |
| Engine and API tests | `cd variantshield && npm ci && npm run check` | 321 tests, 0 failures (strict `tsc`, ESLint, all tests, including the Incident Room browser journey with two people) |
| Companion CLI, unit | `cd rollout-guard && pytest && ruff check src tests && mypy` | 15 tests pass; lint and strict types clean |
| Companion CLI, **live** | `python3 rollout-guard/tests/live_check.py` against the running Flagsmith | 15 of 15 checks pass (after two bugs it found were fixed) |

**Found by running and auditing, and fixed in this repository:**

1. The Incident Room printed the word "null" when demo mode was off.
2. The demo's shoppers crashed on a single `ECONNRESET` from Flagsmith. That stopped all traffic and stalled the incident (the first attempt at run 2 failed this way; its log is kept). Reads now retry and a failed request is skipped.
3. The `shoppers` container showed `unhealthy`, because it inherited a health check meant for another container.
4. The old "use your own Flagsmith" command left out two required secrets, so the container exited at once. `variantshield/.env.example` was documented but missing.
5. **rollout-guard had never worked on a real Flagsmith.** It crashed reading overrides and got HTTP 500 writing them. Its unit tests passed anyway, because the fake had been written from reading code. Both are fixed, the fake now matches the real server, and the live check passes.
6. Smaller things: a broken `\\` in a Docker command, a wrong test count, an example key with a prefix real keys do not have, three broken links, and a compose file reference that did not exist.

**Not verified:**

- Anything on real production traffic. The shoppers are simulated. They are the only simulated part: Flagsmith, the flag changes, the canary and the probes are real.
- Kubernetes, Flagsmith Cloud, feature versioning (v2), and other Flagsmith versions. The runs used the image `flagsmith/flagsmith:latest` as it was on 29 Nov 2026 (image created 2026-11-23; its ID is in [`images.txt`](docs/evidence/live-run-2026-11-29/images.txt)).
- Flagsmith's own web UI. I checked Flagsmith through its API.
- The optional patch to Flagsmith's own code in [`flagsmith-changes/`](flagsmith-changes/). It was not applied or run.
- Continuous integration. This repository has no CI configuration, so run the tests yourself.
- The build of the sidecar image in the sandbox needed a proxy workaround for `npm ci`. On a normal network the repository's own `Dockerfile` is used as it is.

## Limits

- **Names, not identities.** The two gates compare the name sent with each request, under one shared admin token. "Two people" means two different names. Per-person sign-in is not built.
- It handles one culprit, or a pair that only fails together. Three or more interacting changes end as inconclusive.
- Success and failure rates only. It does not test latency.
- **Change history comes from polling.** A self-hosted open-source Flagsmith keeps no audit-log history by default (`audit_log_visibility_days` is 0), and refuses webhooks to private addresses. So the Archivist polls the SDK endpoint every 5 seconds and diffs. Its history starts when the sidecar starts.
- Not faster than one-at-a-time for a single culprit among a handful of changes: the benchmark gives 4.55 probes against 4.50 for a well-ordered one-at-a-time search. It helps with pairs, with "it was not a flag", and with many changes ([`variantshield/docs/guides/BISECT.md`](variantshield/docs/guides/BISECT.md)).
- Identity overrides in Flagsmith beat segment overrides. Those identities are left out of both groups.
- Single process, SQLite. With change requests enabled on the environment, Flagsmith answers 409 and Flag Bisect stops.

## What is new, and what is not

Not new: the idea of bisecting (noisy bisection and flake-aware culprit finding are published work, cited in `BISECT.md`), CUSUM, and the always-valid sequential test.

New in this project, and provable from the code and tests:

- It builds the control group **on demand, inside Flagsmith**, from a percentage-split segment and segment overrides, on an unmodified Flagsmith. Flagsmith itself evaluates who is in the canary during every probe.
- It models "two changes that only fail together" and "it was not a flag change" as explicit explanations. On the project's seeded benchmark, a pair is named correctly 100% of the time where one-at-a-time search names one half.
- Two gates, enforced by the API: nothing changes before approval, and the fix needs a different name from the proposer.
- Every restore is read back from Flagsmith, and the canary segment is removed. Both were checked on the live runs.

## Reuse it

See [SETUP.md](SETUP.md#3-use-it-with-your-own-flagsmith). In short: build the sidecar, point it at your Flagsmith with the URL, the environment's client-side key and a Master API key, and make your servers `POST` each outcome with the flags that request was served to `/api/bisect/signals`.

## Repository map

| Path | What it is |
|---|---|
| `compose.yaml` | The one-command entry point (includes `flag-bisect-demo/sidecar/compose.yaml`) |
| `flag-bisect-demo/` | The sidecar compose file, the key bootstrap, and `drive_demo.py` (the integration check) |
| `variantshield/` | The engine and dashboard the sidecar is built from. It also holds older, unrelated features (reliability guardrails, contracts, decision ledger, MCP). Those are **not** part of this entry. See its README |
| `rollout-guard/` | A small companion CLI for staged flag roll-outs with a snapshot to roll back to. Standalone; not part of this entry |
| `flagsmith-changes/` | An **optional** patch that builds Flag Bisect into Flagsmith's own code. Not applied or run here |
| `docs/evidence/` | Logs, incident records and screenshots from the 29 Nov 2026 runs |
| `docs/internal/` | Working notes and earlier reviews. Not needed to use the project |
| `SETUP.md`, `DEMO_SCRIPT.md`, `SUBMISSION.md` | Setup and reuse, the 3-minute demo script, the hackathon form text |

## Tests

```bash
cd variantshield && npm ci && npm run check      # 321 tests
python3 flag-bisect-demo/drive_demo.py           # live check; needs `docker compose --profile demo up`
cd rollout-guard && pip install -e ".[dev]" && pytest && ruff check src tests && mypy
```

Running `npm run check` rewrites the PNGs in `variantshield/docs/screenshots/` (the browser tests save fresh screenshots there). Run `git checkout -- variantshield/docs/screenshots` afterwards if you do not want those changes.

## Licence

BSD-3-Clause. See [LICENSE](LICENSE). Flag Bisect is an independent community project. It is not an official Flagsmith product and is not endorsed by Flagsmith.
