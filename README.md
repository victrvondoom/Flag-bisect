# Flag Bisect

[![CI](https://github.com/victrvondoom/rollout-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/victrvondoom/rollout-guard/actions/workflows/ci.yml)

**Six flags changed and checkout broke. Which one did it?**

Flag Bisect finds the flag change that caused a regression, on your own self-hosted [Flagsmith](https://github.com/Flagsmith/flagsmith), without rolling everything back.
It reverts a few of the changes for a small canary of users, compares the canary with everyone else, and repeats until one change explains the problem.
A person approves before anything changes in Flagsmith. A different person approves before the fix reaches everyone.

- **Hackathon:** Toggle Wars, the Flagsmith Experimentation Hackathon. **Track 03: Build on Open Source Flagsmith.**
- **What it is:** a dashboard (the Incident Room) and a sidecar service that works through Flagsmith's public REST API. Flagsmith itself is not modified. The demo includes a small **sample shop whose new tax code has a real bug behind a flag**, so the failures come from real code.
- **How Flagsmith is used:** Flagsmith holds the flags, the canary segment and the segment overrides. Flag Bisect reads flags, creates a `PERCENTAGE_SPLIT` segment, writes segment overrides, restores the culprit and reads it back. Flagsmith itself decides who gets which flag during every probe.
- **Run it (one command):**

  ```bash
  docker compose --profile demo up --build
  ```

  Then open http://localhost:8787. Full steps, screens and troubleshooting: [SETUP.md](SETUP.md).
- **Verified and not verified:** see [What was verified](#what-was-verified). In short, the one-command stack was run against Flagsmith's published image on 29 Nov 2026. The load is **simulated**; the failures are real exceptions in the sample shop. It has not been run on real production traffic.

![The Incident Room after the fix: the culprit is named, the other five changes stay on](docs/evidence/live-run-2026-11-29/run2/incident-room-resolved.png)

## See the bug yourself

With the demo running (`docker compose --profile demo up --build`), the sample shop is on http://localhost:8080. Its new tax code, behind the flag `new_tax_engine`, throws for any basket that contains a gift card (gift cards have no tax class). Before the demo's "deploy" the same request works; after it, it does not:

```bash
curl -s -X POST localhost:8080/checkout -d '{"identity":"shopper-5"}'   # a basket with a gift card
# before the deploy: HTTP 200 with the basket and its tax
# after the deploy:  {"error":"internal_error"}   (HTTP 500)
curl -s -X POST localhost:8080/checkout -d '{"identity":"shopper-1"}'   # no gift card: HTTP 200 either way
```

About 8% of shoppers have a gift card, and about 1% of all requests fail anyway (a simulated payment-gateway timeout). That is the 1% to 9% jump Flag Bisect has to explain. The shop is [`variantshield/apps/demo-shop/`](variantshield/apps/demo-shop/src/shop.ts), about 150 lines.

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
  APP["Your servers<br/>(in the demo: the sample shop)"] -- "ask which flags each user gets" --> API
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

Requests are not independent when a bug depends on **who the user is**: the same shoppers fail every time, and a canary is a fixed set of identities, so which identities it holds shifts its failure rate however long it runs. Running a real bug showed the Judge being fooled by this. It now treats each identity as one unit. For $k$ identities with $n_j$ requests and $f_j$ failures each, and $p = \sum f_j / \sum n_j$:

$$
\operatorname{Var}(p) \;=\; \frac{k}{k-1}\,\frac{\sum_j \left(f_j - p\,n_j\right)^2}{\left(\sum_j n_j\right)^2}
$$

With one request per identity this is the usual binomial variance, so independent traffic is judged as before.

## What was verified

All of this was run on **29 November 2026**, from this repository's `main`, on a Linux sandbox with Docker 29.9.3.
The evidence (logs, the full incident record, screenshots, image IDs) is in [`docs/evidence/live-run-2026-11-29/`](docs/evidence/live-run-2026-11-29/).

| What | Command | Result |
|---|---|---|
| **One-command stack on Flagsmith's published image, end to end (final build)** | `docker compose --profile demo up` from the repo root, then `python3 flag-bisect-demo/drive_demo.py` | Incident opened 08:34:00, resolved 08:42:06 (about 8 minutes). Culprit `new_tax_engine` named (95.2% when confirmed, 98.3% for the single-change explanation at the end) in four probes. The failures were **real exceptions in the sample shop**. Alice's own approval was refused (403) **even when she claimed to be bob**; bob's own token was accepted. Restored and read back from Flagsmith. Failure rate about 8% to 9%, then about 1% again. All four checks of `drive_demo.py` pass |
| The shop, before and after | `curl -X POST localhost:8080/checkout -d '{"identity":"shopper-5"}'` | `HTTP 500` while the flag was on, `HTTP 200` after the fix. A shopper without a gift card: 200 throughout |
| Outcome checked from Flagsmith's own API | `GET /api/v1/flags/` and the project's segments | `new_tax_engine` off, the other five changes on, 0 canary segments |
| Earlier runs (older builds) | same stack, random-number failures | Same result. The shoppers use a fixed random seed, so these repeat the result; they are not independent samples. See the [evidence page](docs/evidence/live-run-2026-11-29/README.md) |
| **GitHub Actions CI, on GitHub's own runners** (commit `422183c`, PR #8) | `.github/workflows/ci.yml` | **5 of 5 jobs passed**: the engine, dashboard and shop tests (2.0 min); rollout-guard on Python 3.11 and 3.13; compose validation; and **the whole stack end to end** with Flagsmith's published image and `drive_demo.py` (14.5 min). [Run 46244167913](https://github.com/victrvondoom/rollout-guard/actions/runs/46244167913) |
| Flagsmith's own web UI | A headless browser, signed in to the demo Flagsmith (version 2.295.2) | Its Features page shows `new_tax_engine` off and the other five on after the run. Screenshot: [`flagsmith-ui-features-after-run3.png`](docs/evidence/live-run-2026-11-29/flagsmith-ui-features-after-run3.png) |
| Engine, API, shop and browser tests | `cd variantshield && npm ci && npm run check` | **357 tests, 0 failures** (strict `tsc`, ESLint, all tests). Includes the approver identity tests, the sample shop's tests, the cluster-robust Judge tests, and the Incident Room browser journeys |
| Companion CLI, unit | `cd rollout-guard && pytest && ruff check src tests && mypy` | 15 tests pass; lint and strict types clean |
| Companion CLI, **live** | `python3 rollout-guard/tests/live_check.py` against the running Flagsmith | 15 of 15 checks pass (after two bugs it found were fixed) |

**Found by running and auditing, and fixed in this repository:**

1. The Incident Room printed the word "null" when demo mode was off.
2. The demo's shoppers crashed on a single `ECONNRESET` from Flagsmith. That stopped all traffic and stalled the incident (the first attempt at run 2 failed this way; its log is kept). Reads now retry and a failed request is skipped.
3. The `shoppers` container showed `unhealthy`, because it inherited a health check meant for another container.
4. The old "use your own Flagsmith" command left out two required secrets, so the container exited at once. `variantshield/.env.example` was documented but missing.
5. **rollout-guard had never worked on a real Flagsmith.** It crashed reading overrides and got HTTP 500 writing them. Its unit tests passed anyway, because the fake had been written from reading code. Both are fixed, the fake now matches the real server, and the live check passes.
6. **The failures were a random number, not a real bug.** The demo now has a sample shop with a real regression, so a failure is an exception thrown by code a person can read.
7. **The shop's first reports broke the demo, and only a real Flagsmith showed it.** Requests served before any flag existed were reported with no flags, which the API rightly rejects, and the reporter then retried the rejected batch forever, blocking every later batch. Both are fixed and tested (the first attempt at run 3 failed this way; its log is kept).
8. **"Two people" was two names.** The approver was whatever name a request carried. With named approvers the server takes the person from the credential, so alice cannot approve her own proposal by claiming to be bob. This is tested through the API and the browser, and checked live by `drive_demo.py`.
9. Smaller things: a broken `\\` in a Docker command, a wrong test count, an example key with a prefix real keys do not have, three broken links, and a compose file reference that did not exist.

**Not verified:**

- Anything on real production traffic. The shoppers are simulated. They are the only simulated part: Flagsmith, the flag changes, the canary and the probes are real.
- Kubernetes, Flagsmith Cloud, feature versioning (v2), and other Flagsmith versions. The runs used the image `flagsmith/flagsmith:latest` as it was on 29 Nov 2026 (image created 2026-11-23; its ID is in [`images.txt`](docs/evidence/live-run-2026-11-29/images.txt)).
- The optional patch to Flagsmith's own code in [`flagsmith-changes/`](flagsmith-changes/). It was not applied or run.
- My sandbox needed a proxy workaround to build the sidecar image (details in the evidence page). GitHub's runners built it from the repository's own `Dockerfile` with no workaround, so that is not a gap for you.

## Limits

- **Identity needs per-person tokens.** With `VARIANTSHIELD_APPROVERS` set (the demo does this), the server takes each person from their own credential and ignores any name in the request, so alice cannot approve her own proposal by claiming to be bob. Without it, the older mode applies: one shared admin token and self-declared names. The shared admin token stays a root credential, recorded as `admin`. There is no single sign-on, and tokens are not rotated or expired for you.
- It handles one culprit, or a pair that only fails together. Three or more interacting changes end as inconclusive.
- Success and failure rates only. It does not test latency.
- **Change history comes from polling.** A self-hosted open-source Flagsmith keeps no audit-log history by default (`audit_log_visibility_days` is 0), and refuses webhooks to private addresses. So the Archivist polls the SDK endpoint every 5 seconds and diffs. Its history starts when the sidecar starts.
- Not faster than one-at-a-time for a single culprit among a handful of changes: the benchmark gives 4.55 probes against 4.50 for a well-ordered one-at-a-time search. It helps with pairs, with "it was not a flag", and with many changes ([`variantshield/docs/guides/BISECT.md`](variantshield/docs/guides/BISECT.md)).
- Identity overrides in Flagsmith beat segment overrides. Those identities are left out of both groups.
- A canary is a fixed set of identities. The cluster-robust variance keeps the Judge honest about that, at the price of wider intervals and sometimes longer probes. A paired design (each canary identity against itself before and after) would remove the bias instead. It is not built.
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
| `flag-bisect-demo/` | The sidecar compose file, the key bootstrap, `drive_demo.py` (the integration check), and `recorder/` (records a draft demo video of a real run) |
| `.github/workflows/ci.yml` | CI: tests, lint, types, compose validation, and the whole stack end to end |
| `variantshield/` | The engine and dashboard the sidecar is built from. It also holds older, unrelated features (reliability guardrails, contracts, decision ledger, MCP). Those are **not** part of this entry. See its README |
| `rollout-guard/` | A small companion CLI for staged flag roll-outs with a snapshot to roll back to. Standalone; not part of this entry |
| `flagsmith-changes/` | An **optional** patch that builds Flag Bisect into Flagsmith's own code. Not applied or run here |
| `docs/evidence/` | Logs, incident records and screenshots from the 29 Nov 2026 runs |
| `docs/internal/` | Working notes and earlier reviews. Not needed to use the project |
| `SETUP.md`, `DEMO_SCRIPT.md`, `SUBMISSION.md` | Setup and reuse, the 3-minute demo script, the hackathon form text |

## Tests

```bash
cd variantshield && npm ci && npm run check      # 357 tests
python3 flag-bisect-demo/drive_demo.py           # live check; needs `docker compose --profile demo up`
cd rollout-guard && pip install -e ".[dev]" && pytest && ruff check src tests && mypy
```

Running `npm run check` rewrites the PNGs in `variantshield/docs/screenshots/` (the browser tests save fresh screenshots there). Run `git checkout -- variantshield/docs/screenshots` afterwards if you do not want those changes.

## Licence

BSD-3-Clause. See [LICENSE](LICENSE). Flag Bisect is an independent community project. It is not an official Flagsmith product and is not endorsed by Flagsmith.
