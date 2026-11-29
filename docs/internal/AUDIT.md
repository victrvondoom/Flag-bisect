# AUDIT: what the repository claims and what I could check

Checked on `main` at `256ac7acf7f9f290ca4d6b6d3745f2ea4dfa0bd7`, 29 Nov 2026, about 12:50 IST.
This file is internal working paper. Remove it, or move it out of the root, before judges see the repo.

**Environment limits.** No Docker daemon here (`failed to connect to the docker API at unix:///var/run/docker.sock`).
So nothing below says an image was built or Flagsmith was started. I was told not to open Flagsmith's own repo, so
every claim about Flagsmith's source or UI is marked "unchecked".

Legend: OK = matched what I ran or read. MISMATCH = wrong. UNVERIFIED = cannot be checked from this repo or this machine.

## 1. rollout-guard (`src/`, `tests/`, root `README.md`, `SUBMISSION.md`)

| # | Claim (where) | Check | Result |
|---|---|---|---|
| 1 | 14 tests (README:347, SUBMISSION:46) | `pytest -q` in a fresh venv: `14 passed` | OK |
| 2 | **"Tests (10)"** (README:370) | same run | **MISMATCH.** It is 14. README:347 says 14. |
| 3 | Ruff and mypy strict pass (README:371-372, SUBMISSION:47-48) | `ruff check src tests`, `ruff format --check src tests`, `mypy`: all clean | OK |
| 4 | Clean install from the package (SUBMISSION:49) | `pip install .` in a second fresh venv, then `rollout-guard --help` | OK |
| 5 | Only touched states are snapshotted (README:83-95, 111-115) | `rollout.py` builds `touched` from `plan.segment_ids`; test `test_run__plan_touches_some_overrides__snapshot_holds_only_those` passes | OK |
| 6 | Any failure or Ctrl-C restores the start (README:117-123) | `rollout.py` catches `BaseException`; tests `network_error_mid_rollout` and `operator_interrupts` pass | OK. Not covered: the restore itself failing halfway. It would stop and leave a mixed state. The README does not say so. |
| 7 | Dry run writes nothing; `--apply`, `--yes`, `--api-url`, `FLAGSMITH_API_URL`, rollback dry run (README:244-282) | read `cli.py`; tests for dry run, token check and `--api-url` pass | OK |
| 8 | Test list lists 9 checks (README:349-357) | 14 tests exist | **MISMATCH.** Network error, Ctrl-C, touched-only snapshot, token and `--api-url` tests are not listed. |
| 9 | Docker step 6 rollback command (README:226) | The line ends in `\\` (two backslashes). I ran the same pattern in bash: the next line runs as its own command (`b: command not found`) | **MISMATCH.** The command is broken. It needs one backslash. |
| 10 | "uses only the public REST API" (README:5, SUBMISSION:22) | `client.py` calls only the three paths in README:333-337 | OK. Whether those paths are open-source in Flagsmith: UNVERIFIED. |
| 11 | Example `environment_key: "ser.xxxx"` (README:289, `examples/plan.yaml`, `plans/plan.example.yaml`) while README:154 calls it the client-side key | `flag-bisect-demo/sidecar/flagsmith_keys.py` uses `environment.api_key` as the environment key | **Likely wrong.** The `ser.` prefix is normally a server-side key. UNVERIFIED without Flagsmith docs. |
| 12 | "Master API key" at README:13, 202 vs "API key, Account settings" at README:156 | text only | Inconsistent wording. Where the key lives in Flagsmith's UI: UNVERIFIED. |
| 13 | Docker overlay builds and runs (README:181-232, SUBMISSION:30-36) | `docker compose -f docker-compose.rollout-guard.yml config -q` correctly refuses without `FLAGSMITH_TOKEN` (the guard works). No daemon. | **UNVERIFIED.** Image never built. SUBMISSION:56 says so. |
| 14 | Flagsmith's compose file has a service `flagsmith` on port 8000 (README:232, overlay `depends_on`) | The sidecar compose in this repo uses the same service name and port, but that is our own file | UNVERIFIED. README:132 and :190 also fetch Flagsmith's `main` compose file unpinned. |
| 15 | Live run against Flagsmith (README:373, SUBMISSION:50) | none exists | Honestly stated as not done. |
| 16 | Licence (README:403) | no root `LICENSE`; GitHub API reports `license: None`. `variantshield/LICENSE` is BSD-3-Clause. | Honest, but the repo has no licence. |
| 17 | SUBMISSION covers Track 3 form questions | text only covers rollout-guard; no repo link; no three-question answers | Gap. See `TRACK3_MATCH.md`. |
| 18 | Demo video link (SUBMISSION:40) | says `TO BE ADDED` | Gap. |

## 2. `flag-bisect-demo/`

| # | Claim (where) | Check | Result |
|---|---|---|---|
| 19 | "A sidecar that runs beside an unmodified Flagsmith" (README:3-23) | `sidecar/compose.yaml` builds `../../variantshield` and runs `apps/api/src/main.ts` | **The sidecar is VariantShield.** It is a Node app with the whole VariantShield codebase. `flag-bisect-demo/` itself only holds compose, a key bootstrap script, a Python demo and screenshots. Removing `variantshield/` breaks the sidecar. |
| 20 | `docker compose -f flag-bisect-demo/sidecar/compose.yaml --profile demo up` (README:73) | `docker compose ... --profile demo config -q`: exit 0 | Syntax and interpolation OK. Never brought up here. |
| 21 | Second command uses `flag-bisect-demo/docker-compose.yml` (README:113) | file does not exist | **MISMATCH.** Missing file. That section describes the patched Flagsmith, not this repo. |
| 22 | Links `../api/README.md`, `../frontend/README.md` (README:140) | link check script | **MISMATCH.** Both broken. |
| 23 | "Where the code is" table (README:186-193): `api/features/flag_bisect/`, `frontend/...`, `docs/docs/...` | paths do not exist in this repo | **MISMATCH.** They exist only after the patch is applied to Flagsmith. |
| 24 | "This repository's Flagsmith" (README:14, 117) | this repo has no Flagsmith code | **MISMATCH.** Wording refers to the fork. |
| 25 | Archivist reads "every change ... from Flagsmith's own history" (README:39) | `variantshield/docs/guides/BISECT.md` says the sidecar uses a poll-and-diff watcher, because the audit log is empty by default on self-hosted open source (`audit_log_visibility_days = 0`) and webhooks to private addresses are refused | **MISMATCH for the sidecar.** True only for the built-in (patch) version, which is unrun. |
| 26 | Live run beside the official image: `new_tax_engine` at 99.3%, 88,941 requests, all 12 rounds (README:145-149, VERIFICATION.md:27) | only screenshots are in the repo. No log, no transcript. | UNVERIFIED. I cannot reproduce it without Docker. |
| 27 | Live run on the patched Flagsmith, 67,776 requests (README:151-164) | no log in the repo; the patch was never applied or run here | UNVERIFIED |
| 28 | 99 backend tests at 100% line coverage (README:170) | these tests are inside the patch | UNVERIFIED |
| 29 | Sign in with the token `flag-bisect-demo-admin-token` (README:80) | placeholder in `compose.yaml` | OK for a local demo. Must say "demo only". |
| 30 | Shoppers are simulated (README:78) | `scripts/storefront.ts`; RUN_LOG:59 says failure behaviour is the only synthetic part | OK. The demo must say so out loud. |
| 31 | `demo.py` drives the demo | It needs Flagsmith's Experimentation events API, i.e. the patched Flagsmith. It is not used by the sidecar. | The sidecar uses `variantshield/scripts/storefront.ts`. |
| 32 | rollout-guard's engine is used by Flag Bisect | `grep` finds no use of `rollout_guard`. Flag Bisect is TypeScript; rollout-guard is Python. | **No link exists** between the two. |

## 3. `flagsmith-changes/`

| # | Claim | Check | Result |
|---|---|---|---|
| 33 | 54 files, about 7,200 lines (README:5) | `wc -l` = 7,171 lines; `grep -c "^diff --git"` = 54 | OK |
| 34 | Applies cleanly to Flagsmith `main` at `be2bd72` (README:6) | needs Flagsmith's repo, which I may not open | UNVERIFIED |
| 35 | The patch was run | README says only "checked with `git apply --check`" | Not run. Do not claim it works. |

## 4. VariantShield (`variantshield/`)

| # | Claim | Check | Result |
|---|---|---|---|
| 36 | 321 tests, `npm run check` passes (README:88, 112, `.agent/verification.md`) | `npm ci` (0 vulnerabilities) then `npm run check` (strict `tsc`, ESLint, all tests): `# tests 321`, `# pass 321`, `# fail 0`, exit 0, 64 s | OK. This also ran the Playwright UI suites in this sandbox's Chromium. |
| 37 | `cp .env.example .env` (SELF_HOSTING.md:13, :26; README:102) | `variantshield/.env.example` does not exist | **MISMATCH.** The setup guide cannot be followed. |
| 38 | CI jobs `check`, `docker`, `browsers`, CodeQL pass (README:120-121, RUN_LOG:31, 42, IMPLEMENTATION_STATUS) | there is no `.github/` in this repo. REPOSITORY_AUDIT.md:20 says the workflow lives in the fork. | UNVERIFIED here. The proof is not in this repo. |
| 39 | "Flagsmith built from this repository's `api/`" (RUN_LOG:3, :59; FLAGSMITH_INTEGRATION_RESEARCH.md:3) | this repo has no `api/` | **MISMATCH in wording.** The runs used a build from the fork, not the unmodified image. |
| 40 | Docker stack (SELF_HOSTING.md "Verification status") | doc says compose was never brought up | Honest. UNVERIFIED. |
| 41 | Bisect planner is better than one-at-a-time (implied by the swarm story) | BISECT.md bench table: single culprit, 8 changes: 4.55 probes vs 4.50 for one-at-a-time | **Do not claim "faster".** Gains show only for pairs, "not a flag", and many changes. BISECT.md says this itself. |
| 42 | Worst cases fit the default envelope | BISECT.md: worst cases (13-14 probes) exceed 12 rounds and end `INCONCLUSIVE` | Say so in limits. |
| 43 | Internal notes are in the repo | `variantshield/.agent/*` (6 files), `IMPLEMENTATION_STATUS.md`, `docs/REPOSITORY_AUDIT.md`, `docs/upstream/*` drafts. They mention a "DIBS project", HawkScan, "the user's earlier decision". | Not for judges. Propose removal after your yes. |

## 5. Repository hygiene

| # | Finding | Evidence |
|---|---|---|
| 44 | No root `LICENSE`, no licence in `pyproject.toml` | `ls`, GitHub API `license: None` |
| 45 | Repo is public | GitHub API `private: False` (unauthenticated call) |
| 46 | `REVIEW.md` on `main` is an internal review | file list |
| 47 | Duplicate example plans | `examples/plan.yaml` and `plans/plan.example.yaml` are identical |
| 48 | **Running VariantShield's tests rewrites tracked files.** After `npm run check`, `git status` showed modified PNGs in `variantshield/docs/screenshots/`. | I reverted them with `git checkout` (see REPORT) |
| 49 | Secret pre-scan | regex scan of all tracked files for AWS, GitHub, OpenAI-style, Slack keys, private-key blocks and bearer headers: no match. Matches for `token = "..."` are test fixtures and local demo placeholders (`flag-bisect-demo-*`, `*-for-tests-*`). `.env` files tracked: none. A full scanner (gitleaks) is not installed here. | 
| 50 | 39 binary files tracked (screenshots) | `git ls-files` |

## 6. Numbers I measured

| Item | Measured | Claimed |
|---|---|---|
| VariantShield size | 187 files, 17,204 text lines | 187 files, about 17,200 lines |
| Patch | 7,171 lines, 54 files | about 7,200 lines, 54 files |
| rollout-guard tests | 14 | 14 (README:347) and 10 (README:370) |
| VariantShield tests | 321 pass, 0 fail | 321 |

## 7. Not checked (and why)

- Anything that needs Docker: no daemon here.
- Anything that needs Flagsmith's source or UI: I was told not to open Flagsmith's repo.
- The patch: not applied, not run.
- The two "live" Flag Bisect runs and the 27 Nov run: only screenshots and prose are in the repo.
- CI results: no workflow files in this repo.
