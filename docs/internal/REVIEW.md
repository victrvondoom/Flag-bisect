# Review of rollout-guard (branch `release`)

Commit checked: `101183ad382aa657df14c8be429be8adb394b55d`

## Check results

| Check | Result |
| --- | --- |
| `pip install -e ".[dev]"` (fresh venv, Python 3.13) | Pass |
| `pip install .` (second fresh venv) and `rollout-guard --help` | Pass |
| `pytest` | 11 passed |
| `ruff check src tests` (and `ruff format --check`) | Pass |
| `mypy` (strict) | Pass, 6 files |
| `docker build` | **Not run.** No Docker daemon here. |
| Run against a live Flagsmith | **Not done.** Nobody has done it yet. |

## Two bugs in the code (README and SUBMISSION promise the opposite)

I did not change code. Both were proven with a scratch script outside the repo.

1. **A network error during a write does not roll back.**
   `rollout.py:162` catches only `FlagsmithError` and `OSError`. `httpx` errors are neither.
   Probe: the 2nd write raised `ConnectError`. Result: step 1 stayed applied and nothing was restored.
   Ctrl-C at the confirm prompt also skips the rollback (`KeyboardInterrupt` is not caught).
   This breaks README:37-47, README:107-113 and SUBMISSION:18.
2. **The snapshot holds more than the plan touches.**
   `rollout.py:75` snapshots every segment override of the feature. A plan for segments 5 and 6 also saved segment 7.
   A rollback writes all of them back, so it can overwrite someone else's change to segment 7.
   README:73-85, README:101-105 and README:113 say "touched states" only.

## README.md: wrong against the code

- README:323 and README:346 say 10 tests. There are 11. SUBMISSION:47 says 11.
- README:325-333 lists 9 checks. The CLI token test and the `--api-url` test (tests lines 256, 270) are missing.
- README:138 says "four numbers and one key". The table lists three numbers and two keys.
- README:183 says wait until Flagsmith is healthy. `docker-compose.rollout-guard.yml:13` waits only for `service_started`.
- README:3 says "you can always go back". The Limits section says rollback can overwrite others' edits.
- README:169 says nothing is saved to a snapshot. The snapshot does save `environment_key` (`rollout.py:81`). It is not the API key, but say so.

## README.md: unclear or missing for a new reader

- `--api-url` exists (`cli.py:36`) but is never documented.
- `name` is required for each step (`plan.py:51`) but is missing from the plan field table (README:276-283).
- README:213 (step 6) is vague. Inside the container the rollback path is `/app/snapshots/<file>.json`. The `ls -t` line at README:256 does not work there.
- API key wording is mixed: "API key" (README:146, 163) and "Master API key" (README:13, 192, 223). Pick one.
- README:266 shows `ser.xxxx` for `environment_key` but README:141 calls it a client-side key. Please check this against the Flagsmith docs. I was told not to open Flagsmith.
- The maths section (README:71-113) comes before Setup. A new reader meets it before they can install.
- There is no sample dry-run output, so a reader cannot see what to expect.
- Project layout (README:362-370) omits `plans/`, `Dockerfile`, the compose file, `SUBMISSION.md` and `__main__.py`.
- Licence (README:372-374) points to a file in the Flagsmith repo. This repo has no `LICENSE` file and no licence in `pyproject.toml`.
- `examples/plan.yaml` and `plans/plan.example.yaml` are identical. README uses one in Usage and the other in Docker.

## SUBMISSION.md

- Line 41 still says `Link: TO BE ADDED`. Line 40 is a hidden to-do comment.
- Line 51 shows an internal to-do ("Run it and update this row before submitting") to judges.
- Line 5 is labelled "One-line description (350 characters)". It is 210 characters and 3 sentences.
- Lines 32-36: the quick run is not enough alone. It lacks the `curl` for Flagsmith's compose file, `export FLAGSMITH_TOKEN`, and the plan file. Compose stops without the token.
- Missing: repo URL, licence, the hackathon name (only README names Toggle Wars), team, a sample output.
- Line 47 (11 tests) and README (10 tests) disagree.

## Docker: file names and commands

- Names and commands agree across `Dockerfile`, `docker-compose.rollout-guard.yml`, README:177-215 and SUBMISSION:32-36.
  Same two compose files, same `rollout-guard` service, same `/app/plans` and `/app/snapshots` mounts.
- Not checked: that the Flagsmith compose file has a service called `flagsmith` on port 8000. That needs Flagsmith's file, which I was told not to open.
- Not checked: the image build (no Docker daemon).

## Proposed text changes (not applied)

1. README:323 and 346: "10" becomes "11". Add a bullet for the token and `--api-url` tests.
2. README:138: "You need three numbers and two keys:".
3. README:183: "wait until Flagsmith answers at http://localhost:8000".
4. README Docker step 6: replace with `... run --rm rollout-guard rollback /app/snapshots/<file>.json --apply`.
5. README plan table: add a `name` row ("Label shown in messages. Required.").
6. README Usage: add `--api-url` and `FLAGSMITH_API_URL` to the options.
7. README:3: "...so you can go back if a step fails or you stop."
8. SUBMISSION:5: change the label to "(max 350 characters)".
9. SUBMISSION:32-36: add the `curl`, the token export and the plan copy, or link to README step by step.
10. SUBMISSION:40-41 and :51: fill in the link and the live-run result. Do not leave to-do text.
11. Add a `LICENSE` file and a repo link. Which licence is your decision.

If bugs 1 and 2 are not fixed, change README:107-113 and SUBMISSION:18 so they do not promise rollback on network errors or "only touched states".
