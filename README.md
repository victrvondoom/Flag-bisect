# Rollout Guard

[![CI](https://github.com/victrvondoom/rollout-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/victrvondoom/rollout-guard/actions/workflows/ci.yml)

**Predict who a flag change will hit. Catch the flag combinations nobody has ever run. When production breaks anyway, find the one change that did it, fix only that, and keep a tamper-evident record of every step.**

Rollout Guard sits next to your self-hosted [Flagsmith](https://github.com/Flagsmith/flagsmith) and works only through Flagsmith's public API and its own evaluation engine. Flagsmith stays the source of truth and is not modified.

- **Hackathon:** Toggle Wars 2026, the WeMakeDevs × Flagsmith Experimentation Hackathon. **Track 03: Build on Open Source Flagsmith.** An independent community project; not an official Flagsmith product and not endorsed by Flagsmith.
- **Run it:** `docker compose --profile demo up --build`, then open http://localhost:8787 ([SETUP.md](SETUP.md)).
- **Honesty line:** the incident path was run end to end against Flagsmith's published image (evidence below). Rehearsal was also run against that image, and its prediction matched what the Flagsmith server actually served, identity for identity (see [What was verified](#what-was-verified)). Every Rehearsal population is labelled synthetic.

## The idea in one picture

Most flag tooling answers *"what is this flag set to?"*. Rollout Guard answers the questions that come before and after that, and every answer feeds the next one:

```mermaid
flowchart LR
  P["① PREDICT<br/>Rehearsal<br/>who changes, and why"] --> X["② INTERACTIONS<br/>Combination Atlas<br/>flag pairs never served before"]
  X --> G{"CI gate<br/>blast radius · new pairs · audit"}
  G -- pass --> S["Ship in Flagsmith"]
  G -- block --> P
  S --> D["③ DETECT<br/>Sentinel<br/>failure rate jumps"]
  D --> B["④ INVESTIGATE<br/>Flag Bisect<br/>canary probes inside Flagsmith"]
  B --> H1{{"Gate 1<br/>person A approves probes"}}
  H1 --> B
  B --> H2{{"Gate 2<br/>person B approves the fix"}}
  H2 --> R["Restore only the culprit<br/>read back from Flagsmith"]
  P -. "rehearsal.recorded" .-> L[("⑤ PROVE<br/>hash-chained Decision Ledger")]
  B -. "bisect.probe / concluded" .-> L
  R -. "remediation.executed / incident.resolved" .-> L
```

The out-of-the-box part is the link between ①, ② and ④. **The bugs that survive every dashboard are interactions:** flag A is fine, flag B is fine, and A and B together break checkout. Flag Bisect already models "two changes that only fail together" when it investigates. The Combination Atlas looks for those same pairs **before** release. Using Flagsmith's own engine, it maps every combination of flag values the population actually receives, and flags any change that would serve a pair of flag states nobody has ever been served. That pair has never been exercised in production, so that's where a pair-only incident would start.

## ① Rehearsal: who will a change affect?

Pick or write a change: a segment threshold, an override, a priority, a multivariate split, a default, or an identity override. Rehearsal then:

1. reads the environment document (`GET /api/v1/environment-document/`, server-side key, read-only) or the demo fixture;
2. applies the change to a **clone**, so nothing is written to Flagsmith;
3. evaluates the **same** 5,004 deterministic synthetic identities against both documents with the **official Flagsmith engine** shipped in `flagsmith-nodejs` 6.2.0, so no segment logic is reimplemented;
4. attributes every changed decision to its cause. The engine returns the winning feature state, and Rehearsal maps it back by object identity to the environment default, a segment override (with its priority) or an identity override. A change it can't attribute is shown as `unknown`, never guessed.

```mermaid
flowchart TB
  DOC["Environment document"] --> C1["clone"] --> APPLY["apply proposal ops"]
  DOC --> E0["Flagsmith engine<br/>current"]
  APPLY --> E1["Flagsmith engine<br/>proposed"]
  POP["5,004 synthetic identities<br/>(seeded, includes threshold boundaries)"] --> E0 & E1
  E0 & E1 --> DIFF["per-identity diff<br/>value · winning source · segments"]
  DIFF --> OUT["blast radius · causes · segment moves ·<br/>targeting audit · Combination Atlas · gate"]
```

**Blast radius.** For population $U$, flags $F$, and current and proposed decisions $d_0$ and $d_1$, where a decision is the pair (enabled, value):

$$
\text{changed} = \left|\{\, u \in U : \exists f \in F,\; d_1(u,f) \neq d_0(u,f) \,\}\right|,
\qquad
\text{blast radius} = 100 \cdot \frac{\text{changed}}{|U|}\ \%
$$

An identity that leaves a segment but is still served identical values by a higher-priority override is **not** counted, and the UI says so, because the difference matters. In the demo's VIP threshold change (₹1,000 → ₹1,500), 795 identities leave the VIP segment but only 529 receive a different value, so the blast radius is 10.57%.

**What you see:**
- headline numbers;
- an interactive 3D population, one point per identity (lifetime value × orders × country): red squares leave a segment, green triangles join one, amber diamonds change value;
- dashed and solid planes for the current and proposed threshold, and a what-if slider that re-runs on the server;
- click-to-inspect showing the full evaluation ladder for one identity;
- per-flag and per-segment tables, and the configuration diff;
- a 2D view, an affected-only view, filters, search, keyboard control and reduced-motion support.

The page reads the live Flagsmith document when the server has `FLAGSMITH_URL` and `FLAGSMITH_SERVER_KEY`. Otherwise it uses the demo environment and says so.

**Targeting audit.** Contradictory conditions and overrides equal to the default are reported as **definitive**, because they follow from the document. Segments matching nobody or everybody, overrides that never win, defaults nobody receives, single-value flags and unreached variants are reported as **sample-based**: true of the evaluated sample, not a proof about every identity.

## ② Combination Atlas: the interactions nobody has tested

For each identity $u$, let $S(u) = \{(f, d(u,f)) : f \in F\}$ be the set of flag states it receives. The pairs a configuration serves, and the new pairs a change introduces, are:

$$
\mathcal{P} = \bigcup_{u \in U} \binom{S(u)}{2}
\qquad\qquad
\text{new pairs} = \mathcal{P}_{\text{proposed}} \setminus \mathcal{P}_{\text{current}}
$$

This is pairwise ($t = 2$) combinatorial-interaction coverage, computed from the engine's real decisions rather than from a test plan. Most configuration faults involve one or two settings, and a pair-only failure can only reach a user who is served both states at once. A new pair is a combination **nobody has run in production yet**. For each one, the Atlas shows how many identities would receive it (the tests check this count against the engine directly) and example identities you can click. It also lists combinations that disappear.

Example from the demo (computed, not hardcoded): "Let VIP outrank Enterprise" changes 17.81% of identities. More importantly, it serves `vip_checkout = express` **together with** `free_shipping_min = 0` to 431 identities. Nobody receives that pair today, and the blast radius alone wouldn't tell you.

## The gate (CLI and CI)

$$
\text{BLOCK} \iff \text{blast radius} > \texttt{max-blast}
\;\lor\; |\text{new pairs}| > \texttt{max-novel-pairs}
\;\lor\; \big(\texttt{strict} \land \text{new high-severity finding}\big)
$$

If none of those hold, the result is **REVIEW** when anything changes and **SHIP** when nothing does.

```bash
cd variantshield && npm ci
npm run rg -- rehearsal check --demo --demo-proposal priority-swap --max-blast 15 --max-novel-pairs 0
npm run rg -- rehearsal check --live --proposal change.json --max-blast 15 --strict --out evidence.json --markdown pr-comment.md
npm run rg -- rehearsal audit --live --strict --sarif audit.sarif
```

Exit codes are `0` for pass, `1` for blocked, and `2` for invalid input or an unreachable Flagsmith. The check fails closed and never substitutes demo data for live data. `--live` reads `FLAGSMITH_URL` and `FLAGSMITH_SERVER_KEY`.

An opt-in GitHub Actions workflow is in [`variantshield/examples/ci/rehearsal.yml`](variantshield/examples/ci/rehearsal.yml): it uploads the evidence, posts one sticky PR comment and fails the check on BLOCK. Full reference: [`variantshield/docs/REHEARSAL.md`](variantshield/docs/REHEARSAL.md).

In the dashboard, **Record as evidence** re-runs the rehearsal on the server (it never trusts numbers sent from the browser) and appends it to the Decision Ledger with the proposal hash and the baseline document hash. A prediction made before a release can then be set against what actually happened.

## ③ ④ Detect and investigate: Flag Bisect

**Six flags changed and checkout broke. Which one did it?** When every change already reaches 100% of users, there's no control group, so tools that compare a flag's own variants can't help. Flag Bisect builds a control group on demand from what Flagsmith already has: a `PERCENTAGE_SPLIT` segment and segment overrides. Flagsmith itself decides who is in the canary during every probe.

1. **Sentinel** watches the failure rate per minute and dates the onset.
2. **Archivist** lists the flag changes made around the onset (it polls Flagsmith every 5 seconds and diffs).
3. **Profiler** gives each change a prior from its timing, plus some probability for "two changes that only fail together" and for "none of these".
4. **Guardian** proposes an envelope: which changes may be reverted, the canary size, the rounds and the minutes. **Nothing changes in Flagsmith until person A approves it (gate 1).**
5. **Prober** creates a 10% canary segment and reverts a chosen subset of changes for that segment only.
6. **Judge** compares the canary with everyone else, updates the odds, and picks the next most informative subset.
7. A confirmation probe reverts **only** the suspected culprit.
8. **Scribe** drafts the fix. **A different person must approve it (gate 2).** The server takes that person from their credential, not from any name in the request. The flag is restored, read back from Flagsmith, and the canary segment is removed.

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

### One bisect run, step by step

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


### The statistics

A probe that reverts the set $R$ heals the canary under "change $i$ is the culprit" exactly when $i \in R$. Under "the pair $i, j$ only fails together" (the same kind of interaction the Combination Atlas looks for before release), it heals when $i \in R$ or $j \in R$. It never heals under "none of these". After each probe, with a 5% allowance for a wrong verdict:

$$
P(H \mid \text{outcome}) \;\propto\; P(H)\,\cdot\,P(\text{outcome} \mid H, R)
$$

The next $R$ is the one with the highest expected information gain. A probe needs roughly $1/\Delta^2$ more traffic as the regression size $\Delta$ shrinks.

A canary is a fixed set of identities, and an identity-dependent bug makes the same users fail every time, so requests aren't independent. The Judge therefore treats each identity as one unit. For $k$ identities with $n_j$ requests and $f_j$ failures each, and $p = \sum f_j / \sum n_j$:

$$
\operatorname{Var}(p) \;=\; \frac{k}{k-1}\,\frac{\sum_j \left(f_j - p\,n_j\right)^2}{\left(\sum_j n_j\right)^2}
$$

With one request per identity, this reduces to the usual binomial variance.

### See the bug yourself

With the demo running (`docker compose --profile demo up --build`), the sample shop is on http://localhost:8080. Its new tax code, behind the flag `new_tax_engine`, throws for any basket that contains a gift card (gift cards have no tax class). Before the demo's "deploy" the same request works; after it, it does not:

```bash
curl -s -X POST localhost:8080/checkout -d '{"identity":"shopper-5"}'   # a basket with a gift card
# before the deploy: HTTP 200 with the basket and its tax
# after the deploy:  {"error":"internal_error"}   (HTTP 500)
curl -s -X POST localhost:8080/checkout -d '{"identity":"shopper-1"}'   # no gift card: HTTP 200 either way
```

About 8% of shoppers have a gift card, and about 1% of all requests fail anyway (a simulated payment-gateway timeout). That is the 1% to 9% jump Flag Bisect has to explain. The shop is [`variantshield/apps/demo-shop/`](variantshield/apps/demo-shop/src/shop.ts), about 150 lines.


## ⑤ Prove: the Decision Ledger

Every step above is appended to one append-only, hash-chained, HMAC-signed ledger: `rehearsal.recorded`, `incident.opened`, `bisect.envelope.approved`, every `bisect.probe`, `bisect.concluded`, `remediation.proposed`, `remediation.approved`, `remediation.executed` and `incident.resolved`.

$$
h_n = \operatorname{SHA256}\big(\text{canonical}(e_n \,\|\, h_{n-1})\big),
\qquad
\sigma_n = \operatorname{HMAC}_{k}\big(\texttt{vs-ledger:v1:}\,h_n\big)
$$

`rollout-guard ledger verify` re-checks the chain and the signatures. An exported ledger can also be checked offline against a head hash you stored elsewhere.

What this does and doesn't prove:
- Editing or reordering an entry breaks the chain.
- Removing the newest entries is only detectable if you kept the head hash somewhere else.
- Anyone holding the server's signing key can re-sign a rewritten chain. The guarantee is tamper-*evidence* against everyone else, not tamper-proofing.

## Architecture

```mermaid
flowchart LR
  subgraph FS["Your Flagsmith (unmodified)"]
    API["REST API"] --- DB[("Postgres")]
    DOCS["environment document"] --- API
  end
  APP["Your servers"] -- "which flags for this user?" --> API
  APP -- "POST /api/bisect/signals<br/>outcome + flags served" --> RG
  subgraph RG["Rollout Guard sidecar :8787"]
    REH["Rehearsal + Combination Atlas<br/>(Flagsmith engine, in process)"]
    SW["Flag Bisect swarm<br/>Sentinel · Archivist · Profiler · Guardian · Prober · Judge · Scribe"]
    LED[("SQLite: incidents · probes ·<br/>hash-chained ledger")]
    UI["Dashboard: Rehearsal · Incident Room · Ledger"]
    REH --- LED
    SW --- LED
    UI --- REH & SW
  end
  REH -- "GET environment-document (read-only)" --> DOCS
  SW -- "canary segment · overrides · restore + read back" --> API
  CI["CI: rehearsal check"] -- "same engine, same gate" --> DOCS
  A["Person A"] & B["Person B"] --> UI
```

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
| Engine, API, shop and browser tests | `cd variantshield && npm ci && npm run check` | **357 tests, 0 failures** at the time of that run (392 today, with Rehearsal and the Combination Atlas added) (strict `tsc`, ESLint, all tests). Includes the approver identity tests, the sample shop's tests, the cluster-robust Judge tests, and the Incident Room browser journeys |
| **Rehearsal vs the real Flagsmith server** (29 Nov 2026, image `flagsmith/flagsmith:latest`) | `node variantshield/scripts/rehearsal-live-check.ts` against a local, disposable Flagsmith with a real `VIP` segment (`lifetime_value > 1000`) | The environment document was read with a server-side key. Rehearsal **predicted 795 of 5,004** identities would change if VIP became `> 1500`. The change was then really made in Flagsmith, and the server's own evaluation of all 5,004 identities (`transient`, nothing stored) showed **exactly those 795** changed: 0 predicted-but-unchanged, 0 changed-but-unpredicted. A separate spot check matched 120 of 120 flag decisions at every threshold boundary (999/1000/1001, 1499/1500/1501, …). The live dashboard (1440 px and 390 px, no console errors), API, CLI gate (exit 1 at 15.89%) and ledger recording were also exercised against it |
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

### Rehearsal and Combination Atlas

- Rehearsal predicts and records; it doesn't apply changes. Make the change in Flagsmith.
- The population is synthetic (5,004 seeded identities). Importing or capturing real identity traits isn't built, and sample-based findings describe that sample only.
- The Atlas looks at pairs of flag states ($t = 2$). Three-way interactions aren't enumerated.
- Verified live against one Flagsmith version (the published `latest` image on 29 Nov 2026) and one segment shape (a numeric threshold with segment overrides). Multivariate splits and identity overrides are verified against the engine library only, not yet against a live server.
- Creating segments and restructuring rules aren't supported as proposal operations.

### Incident engine

- **Identity needs per-person tokens.** With `VARIANTSHIELD_APPROVERS` set (the demo does this), the server takes each person from their own credential and ignores any name in the request, so alice cannot approve her own proposal by claiming to be bob. Without it, the older mode applies: one shared admin token and self-declared names. The shared admin token stays a root credential, recorded as `admin`. There is no single sign-on, and tokens are not rotated or expired for you.
- It handles one culprit, or a pair that only fails together. Three or more interacting changes end as inconclusive.
- Success and failure rates only. It does not test latency.
- **Change history comes from polling.** A self-hosted open-source Flagsmith keeps no audit-log history by default (`audit_log_visibility_days` is 0), and refuses webhooks to private addresses. So the Archivist polls the SDK endpoint every 5 seconds and diffs. Its history starts when the sidecar starts.
- Not faster than one-at-a-time for a single culprit among a handful of changes: the benchmark gives 4.55 probes against 4.50 for a well-ordered one-at-a-time search. It helps with pairs, with "it was not a flag", and with many changes ([`variantshield/docs/guides/BISECT.md`](variantshield/docs/guides/BISECT.md)).
- Identity overrides in Flagsmith beat segment overrides. Those identities are left out of both groups.
- A canary is a fixed set of identities. The cluster-robust variance keeps the Judge honest about that, at the price of wider intervals and sometimes longer probes. A paired design (each canary identity against itself before and after) would remove the bias instead. It is not built.
- Single process, SQLite. With change requests enabled on the environment, Flagsmith answers 409 and Flag Bisect stops.


## Repository map

| Path | What it is |
|---|---|
| `compose.yaml` | One-command entry point (includes `flag-bisect-demo/sidecar/compose.yaml`) |
| `variantshield/packages/rehearsal/` | Rehearsal engine, targeting audit, Combination Atlas, demo fixture |
| `variantshield/packages/bisect/` | Flag Bisect: Sentinel, planner, Judge |
| `variantshield/apps/api/` | The sidecar API: Rehearsal, incident and ledger routes |
| `variantshield/apps/dashboard/` | Dashboard: Rehearsal (3D), Incident Room, Decision Ledger, and more |
| `variantshield/apps/cli/` | `rollout-guard` CLI: `rehearsal check/audit`, `ledger verify/export`, contracts |
| `variantshield/apps/demo-shop/` | The sample shop with a real bug behind a flag |
| `variantshield/examples/ci/rehearsal.yml` | Opt-in GitHub Actions gate |
| `flag-bisect-demo/` | Sidecar compose file, key bootstrap, `drive_demo.py`, demo recorder |
| `rollout-guard/` | Python companion CLI for staged roll-outs with a snapshot to roll back to |
| `flagsmith-changes/` | Optional patch that builds Flag Bisect into Flagsmith itself (not applied or run) |
| `docs/evidence/` | Logs, incident records and screenshots from the 29 Nov 2026 live runs |

The `variantshield/` folder also holds older experiment-reliability features (guardrails, contracts, MCP); see its README.

## Tests

```bash
cd variantshield && npm ci && npm run check      # 392 tests: strict tsc, ESLint, unit, API, real-browser
python3 flag-bisect-demo/drive_demo.py           # live check; needs `docker compose --profile demo up`
cd rollout-guard && pip install -e ".[dev]" && pytest && ruff check src tests && mypy
```

`npm run check` re-renders the PNGs in `variantshield/docs/screenshots/`. Run `git checkout -- variantshield/docs/screenshots` afterwards if you don't want those changes.

## Licence

BSD-3-Clause. See [LICENSE](LICENSE). Rollout Guard is an independent community project. It is not an official Flagsmith product and is not endorsed by Flagsmith.
