# Evidence: live runs on 29 November 2026

Everything here was produced in one sitting, on one Linux sandbox, with Docker 29.9.3, from this repository.
The files in this folder are the raw outputs. Nothing was edited by hand.

**What "live" means here.** Flagsmith was Flagsmith's own published image, unmodified. The flag changes, the canary
segment, the segment overrides, the restore and the read-back were real calls to its REST API. The load was
**simulated**. In run 3 (the final build) the simulated shoppers call a sample shop whose new tax code has a real bug, so
the failures are exceptions thrown by real code, and the shop itself reports each outcome. In runs 1 and 2 the shoppers
decided failures with a random number (9% with `new_tax_engine` on, 1% otherwise). No real users, no real production traffic.

## Environment

| Item | Value |
|---|---|
| Images | see [`images.txt`](images.txt) (Flagsmith image created 2026-11-23; IDs recorded) |
| Registry | Docker Hub rate-limited this network (HTTP 429), so the same images were pulled from `mirror.gcr.io` through the `FLAGSMITH_IMAGE`, `POSTGRES_IMAGE` and `NODE_IMAGE` variables |
| Docker | The sandbox had no running daemon. I started `dockerd` by hand |
| Sidecar image | Built from a copy of `variantshield/` whose `Dockerfile` differs from the repository's only by two lines that add this sandbox's proxy certificate (`COPY ca-bundle.crt ...` and `ENV NODE_EXTRA_CA_CERTS=...`), and built with `--network host`. On a normal network you build the repository's own `Dockerfile` |
| Stack | `docker compose --profile demo up -d --no-build` from the repository root (run 2), or from `flag-bisect-demo/sidecar/compose.yaml` (run 1) |
| Flagsmith project | project `Checkout`, environment `Production`, v2 feature versioning **off** |

## Run 3: the final build (sample shop, per-person tokens, cluster-robust Judge)

Folder: [`run3/`](run3/). Started from the root `compose.yaml`; played by the committed
[`flag-bisect-demo/drive_demo.py`](../../../flag-bisect-demo/drive_demo.py) with alice's and bob's own tokens.
Flag Bisect ran in `bisect` mode with named approvers. The shoppers called the sample shop, which asked Flagsmith for each
shopper's flags and reported every outcome itself.

| Time (UTC) | Event |
|---|---|
| 08:32:00 | Failure rate onset (0.90% baseline, then 8% to 9%) |
| 08:34:00 to 08:34:10 | Incident opened. Alice approved the envelope (gate 1) |
| 08:34:10 to 08:39:56 | Four probes. Round 4 is the confirmation probe |
| 08:40:00 | Alice proposed the fix |
| 08:40:10 | Alice tried to approve her own proposal **while claiming to be bob**: HTTP 403 `self_approval_forbidden`. Bob approved with his own token |
| 08:40:10 | `new_tax_engine` restored for everyone and read back from Flagsmith |
| 08:42:06 | Incident RESOLVED |

| Round | Reverted for the 10% canary | Result | Canary failures | Everyone else |
|---|---|---|---|---|
| 1 | `promo_banner`, `new_tax_engine`, `dark_mode_default` | healed | 0.67% | 6.59% |
| 2 | `address_autocomplete`, `search_reranker`, `fast_checkout`, `new_tax_engine` | healed | 0.64% | 8.57% |
| 3 | `address_autocomplete`, `promo_banner`, `search_reranker`, `fast_checkout`, `dark_mode_default` | not healed | 9.94% | 9.00% |
| 4 (confirmation) | `new_tax_engine` only | healed | 0.00% | 8.74% |

Culprit **`new_tax_engine`**: 95.2% when confirmed, 98.3% for the single-change explanation at the end.
The driver's four checks all passed (`run3/driver.log`). The gaps are reported with their confidence intervals, for example
round 3: "gap -0.94 pp ± 4.87 pp". These intervals are wider than in runs 1 and 2 on purpose (see finding 9 below).

**The failures were real exceptions.** The sample shop's new tax code throws a `TypeError` for any basket that contains a
gift card. During the incident `POST /checkout` for a gift-card shopper (`shopper-5`) returned `HTTP 500`
(observed in the first attempt of this run, with the same tax code); after the fix the same request returned `HTTP 200`,
and a shopper without a gift card returned 200 throughout.

Checked from Flagsmith's own API afterwards: `new_tax_engine` false; the other five flags true (`promo_banner` =
`black_friday`, `search_reranker` = `hybrid_v2`); **no** `vs-canary-...` segment left. Per minute (25 minutes, 41,125 requests,
2,597 failures): about 8% to 9% from 08:32 to 08:39, 2.5% in the minute the fix landed (08:40), then 0.9% and 1.1%.
Screens: [`run3/incident-room-resolved.png`](run3/incident-room-resolved.png) (the Flag Bisect-branded dashboard, signed in as alice),
[`run3/incident-room-resolved-phone.png`](run3/incident-room-resolved-phone.png), [probing](run3/incident-room-probing.png),
[confirming](run3/incident-room-confirming.png).

### The two failed attempts at run 3, and what they showed

1. **[`attempt-shop-reports-rejected/`](attempt-shop-reports-rejected/)**: no incident ever opened. The shop starts serving before any flag exists, so its first
   reports had no flags, which the sidecar rejects with HTTP 400. The shop's reporter then retried the rejected batch forever,
   blocking every later batch. Fixed: such requests are served but not reported, and a batch the sidecar rejects is dropped, not retried.
2. **[`attempt-false-healed/`](attempt-false-healed/)**: the incident opened, but the Judge called round 3 **HEALED** (canary 6.63% vs main 9.39%) although that
   round did not revert the culprit, and the incident had not concluded after six probes and about twelve minutes.
   Cause: with a real bug, the same shoppers (gift-card baskets) fail every time, and the canary is a fixed set of about 800 identities.
   Which identities it holds shifts its failure rate, and more requests from the same people do not average that out. The Judge treated
   requests as independent, so it was far too confident. Fixed: it now uses a cluster-robust variance that treats each identity as one unit
   (`clusterRateVariance`), with a test that reproduces this exact case. With it, run 3 converged in four probes.
   A paired design (compare each canary identity with itself before and after) would remove the bias instead of widening the interval. It is not built.

## Run 2: the earlier build, the committed driver, a fresh stack

Folder: [`run2/`](run2/). Started from the root `compose.yaml`; played by the committed
[`flag-bisect-demo/drive_demo.py`](../../../flag-bisect-demo/drive_demo.py) (alice and bob).

| Time (UTC) | Event |
|---|---|
| 07:24:57 to 07:25:05 | The shoppers changed six flags through Flagsmith's API |
| 07:25:00 | Failure rate onset (1.02% baseline, then 8% to 9%) |
| 07:27:08 | Incident opened. Alice approved the envelope (gate 1) |
| 07:27:08 to 07:31:58 | Four probes. Round 4 is the confirmation probe (reverts only the culprit) |
| 07:32:08 | Alice proposed the fix |
| 07:32:18 | Alice tried to approve her own proposal: **HTTP 403 `self_approval_forbidden`**. Bob approved (gate 2) |
| 07:32:19 | `new_tax_engine` restored for everyone, read back from Flagsmith: `enabled=false`, verified |
| 07:34:19 | Incident RESOLVED |

The probes:

| Round | Reverted for the 10% canary | Result | Canary failures | Everyone else |
|---|---|---|---|---|
| 1 | `promo_banner`, `new_tax_engine`, `dark_mode_default` | healed | 0.00% | 9.65% |
| 2 | `address_autocomplete`, `search_reranker`, `fast_checkout`, `new_tax_engine` | healed | 1.32% | 9.42% |
| 3 | `address_autocomplete`, `promo_banner`, `search_reranker`, `fast_checkout`, `dark_mode_default` | not healed | 9.63% | 9.52% |
| 4 (confirmation) | `new_tax_engine` only | healed | 1.32% | 11.00% |

Result: culprit **`new_tax_engine`**, 95.2% when it was confirmed; 98.3% for the single-change explanation in the final
record (`run2/incident.json`). The dashboard shows both numbers, and a third one, 99.8%, for the suspect's total
probability across single and pair explanations. They are different quantities.

The driver's own checks (`run2/driver.log`): `PASS incident resolved`, `PASS culprit is new_tax_engine`,
`PASS culprit restored and read back from Flagsmith`, `PASS own approval refused (403 self_approval_forbidden)`.

### Checked from Flagsmith's own side, after the run

Not from Flag Bisect's record. I queried Flagsmith directly:

| Check | Result |
|---|---|
| `GET /api/v1/flags/` with the environment key | `new_tax_engine` false; `address_autocomplete`, `fast_checkout`, `dark_mode_default` true; `promo_banner` = `black_friday`; `search_reranker` = `hybrid_v2` |
| `GET /api/v1/projects/1/segments/` with the Master API key | `[]`. No `vs-canary-...` segment left |

### Failure rate per minute (run 2, from `run2/incident.json`)

| Minute (UTC) | Requests | Failures | Rate |
|---|---|---|---|
| 07:11 to 07:24 | 400 per minute | 1 to 11 | 0.25% to 2.75% (baseline 1.02%) |
| 07:25 | 3,152 | 298 | 9.45% |
| 07:26 to 07:31 | about 3,590 per minute | 282 to 354 | 7.84% to 9.85% |
| 07:32 | 3,579 | 130 | 3.63% (the fix landed in this minute) |
| 07:33 | 3,602 | 32 | 0.89% |
| 07:34 | 1,688 | 23 | 1.36% |

Total in the incident's series: 39,176 requests, 2,422 failures.

**An honest note on "resolved".** The Sentinel's last message says "failure rate is back to 3.70% over the last
3 minutes (baseline 1.02%)". That three-minute window includes the minute the fix landed. The per-minute rows after it
(0.89% and 1.36%) are the better evidence that the rate returned to baseline.

### Screens

[`run2/incident-room-resolved.png`](run2/incident-room-resolved.png) (desktop), [`run2/incident-room-resolved-phone.png`](run2/incident-room-resolved-phone.png) (390 px wide),
[`run2/incident-room-probing.png`](run2/incident-room-probing.png), [`run2/incident-room-identified.png`](run2/incident-room-identified.png).
Taken by a headless Chromium, signed in as a read-only `observer`, while the driver acted as alice and bob.
Flagsmith's own web UI (version 2.295.2, from its footer) was also viewed in a headless browser after run 3: [`flagsmith-ui-features-after-run3.png`](flagsmith-ui-features-after-run3.png) shows `new_tax_engine` off, the other five on, and "Segment overrides 0".

## Run 1: first build

Folder: [`run1/`](run1/). The same stack, started from `flag-bisect-demo/sidecar/compose.yaml`, with an earlier build and an
ad-hoc script that played alice and bob (the committed driver was written afterwards). It reached the same result:
`new_tax_engine`, four probes, restored and read back, no segment left, self-approval refused with 403, and failures from
about 8% back to about 1% (about 36,800 requests). Flagsmith's API showed the same final flag states.

Run 1 is **not an independent sample**. The shoppers use a fixed random seed (2026), so both runs produce the same probe
sequence and the same posterior. Two runs show the result is reproducible, not that the method is right with probability X.
The statistics of the method are in `variantshield/docs/guides/BISECT.md`.

Run 1's screenshot ([`incident-room-resolved-old-build.png`](run1/incident-room-resolved-old-build.png)) shows the stray word "null" above the
"Flagsmith connected" row. That was bug 1 below. It is gone in run 2.

## What the live runs found and fixed

| # | Found by | What was wrong | Fix |
|---|---|---|---|
| 1 | Run 1 screenshot | The Incident Room printed the word "null" when demo mode was off (`root.append(null)`) | `variantshield/apps/dashboard/public/bisect.js` |
| 2 | First attempt at run 2 ([`attempt-crashed/shoppers.log`](attempt-crashed/shoppers.log)) | One `ECONNRESET` from Flagsmith at the moment the canary segment was created killed every shopper. Traffic stopped and the incident stalled in PROBING ("main population has 0 of 150 samples") | `variantshield/scripts/storefront.ts`: reads retry, a failed request is skipped, a failed report is retried |
| 3 | `docker compose ps` in run 1 | `shoppers` showed `unhealthy`: it inherited a health check that probes an API that runs in another container | `healthcheck: disable: true` for that service |
| 4 | Audit | `variantshield/.env.example` was documented but never committed | Added |
| 5 | Testing the documented command | The README's "use your own Flagsmith" command omitted two required secrets, so the container exited at once (`VARIANTSHIELD_IDENTITY_SECRET is required when NODE_ENV=production`) | Corrected in `SETUP.md`. The corrected command was run: the container became healthy and connected to Flagsmith |
| 6 | Live check of flag-bisect-python | `flag-bisect-python` could not read overrides from a real Flagsmith: `feature_segment` is an integer link id, not an object (it crashed with `AttributeError`) | `flag-bisect-python/src/flag_bisect_py/client.py` reads the feature-segments link too, and follows pages |
| 7 | Live check of flag-bisect-python | It could not write overrides: `PATCH /features/featurestates/{id}/` without `environment` in the body returned HTTP 500 (`KeyError: 'environment'` in Flagsmith) | The client repeats the environment id for overrides. The test fake now rejects the old body like Flagsmith does |
| 8 | Run 3, first attempt | The sample shop reported requests with no flags (before any flag existed), the sidecar rejected them (400), and the reporter retried the rejected batch forever | `apps/demo-shop`: skip empty-flag reports, drop 4xx-rejected batches. Tested |
| 9 | Run 3, second attempt | With identity-correlated failures the Judge called a non-culprit probe healed, because it treated requests as independent | `packages/bisect/src/judge.ts` `clusterRateVariance`, used by `runtime.ts`. Regression tests reproduce the case |
| 10 | Review | The approver identity was a name in a request header, so "two people" was two names | `VARIANTSHIELD_APPROVERS`: the server takes the person from the credential. Tested through the API and a browser, and live (alice claiming to be bob is refused) |

Bugs 6 and 7 were invisible to the unit tests, because the fake had been written from reading code, not from a real server.

## flag-bisect-python against the live Flagsmith

Companion CLI, not the entry. File: [`flag-bisect-python-live-check.txt`](flag-bisect-python-live-check.txt), produced by
[`flag-bisect-python/tests/live_check.py`](../../../flag-bisect-python/tests/live_check.py). It creates a scratch flag and two scratch segments, runs the
real command line (dry run, apply, rollback, and two refusal cases), checks every step through a different Flagsmith endpoint
than the one flag-bisect-python reads, and deletes what it made.

| Attempt | Result |
|---|---|
| 1 | 4 of 12 passed. Crash on reading overrides (bug 6) |
| 2 | 11 of 15 passed. HTTP 500 on writing overrides (bug 7) |
| 3, after the fixes | **15 of 15 passed** |

## Not verified

- Real traffic, real users, any production system.
- Flagsmith Cloud, Kubernetes, feature versioning (v2), other versions of the Flagsmith image.
- Flagsmith's web UI. I checked Flagsmith through its API only.
- The optional patch in `flagsmith-changes/` (not applied or run).
- A paired (same-identity before and after) probe design. Only the cluster-robust interval is implemented.
- Run 1's driver log came from an ad-hoc script, not the committed `drive_demo.py`.
