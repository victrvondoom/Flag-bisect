# flag-bisect-py (companion tool)

> **This is a standalone companion, not the hackathon entry.** The Track 3 project of this repository is **Flag Bisect**: see the [top-level README](../README.md). flag-bisect-py has unit tests against an in-memory fake, and on 29 Nov 2026 it was also run against a live Flagsmith, which found and fixed two bugs (see [Status](#status)).

flag-bisect-py changes one feature flag in steps. It saves the flag's current state first, so you can go back if a step fails or you stop.

It works with a self-hosted Flagsmith server and uses only the public REST API.

## Built for

Written during **Toggle Wars: The Flagsmith Experimentation Hackathon** (26–29 November 2026) as a small CLI beside the main project.

- **What it adds:** a way to roll a flag out in steps on a self-hosted Flagsmith, with a saved starting state and an automatic rollback.
- **Flagsmith parts used:** environment feature states, segment overrides, and the Master API key.

## Why it exists

Flagsmith can turn a flag on for a segment with one click. A safer release does this in stages:

1. Turn it on for staff.
2. Check the result.
3. Turn it on for beta users.
4. Check again.
5. Turn it on for everyone.

Doing this by hand is slow, and a mistake halfway through is hard to undo. flag-bisect-py reads a plan file, applies one step at a time, and can restore the starting state.

## How it works

```mermaid
flowchart TD
    A[Read plan file] --> B[Read current flag states from Flagsmith]
    B --> C{Every segment has an override?}
    C -- No --> X[Stop: nothing is changed]
    C -- Yes --> D[Work out the changes for each step]
    D --> E{Apply mode?}
    E -- No --> F[Print the changes and stop]
    E -- Yes --> G[Save a snapshot of the starting states]
    G --> H[Next step]
    H --> I{Operator confirms?}
    I -- No --> R[Restore the snapshot]
    I -- Yes --> J[Send the changes for this step]
    J --> K{All changes succeeded?}
    K -- No --> R
    K -- Yes --> L{More steps?}
    L -- Yes --> H
    L -- No --> M[Done]
    R --> N[Stop with an error]
```

## Architecture

```mermaid
flowchart LR
    U[Operator] --> CLI[cli.py<br/>commands: run, rollback]
    CLI --> ENG[rollout.py<br/>snapshot, steps, restore]
    CLI --> PLAN[plan.py<br/>reads and checks the YAML plan]
    ENG --> PLAN
    ENG --> CL[client.py<br/>HTTP calls]
    CL -->|REST, Api-Key header| API[Flagsmith API<br/>self-hosted]
    API --> DB[(Database)]
    ENG --> SNAP[(snapshots/ folder<br/>JSON files)]
```

| Part | File | Job |
| --- | --- | --- |
| Command line | `src/flag_bisect_py/cli.py` | Reads commands and the API key. Prints results. |
| Plan | `src/flag_bisect_py/plan.py` | Reads the YAML plan and rejects bad values before any call. |
| Engine | `src/flag_bisect_py/rollout.py` | Builds the changes, takes snapshots, applies steps, restores. |
| Client | `src/flag_bisect_py/client.py` | Makes the HTTP calls to Flagsmith. |

## The maths

Let each touched flag state be $s$. Its value is either on or off:

$$
s \in \{0, 1\}
$$

Let $S_0$ be the set of touched states at the start, before any change:

$$
S_0 = \{ (s_i, v_i) \mid i = 1, \dots, n \}
$$

Here $v_i$ is the value of state $s_i$ at the start.

A plan has $K$ steps. Step $k$ sets some states to target values $t_k(s)$. The changes in step $k$ are the states whose current value differs from the target:

$$
\Delta_k = \{\, s \in C_k \mid \mathrm{current}(s) \neq t_k(s) \,\}
$$

Here $C_k$ is the set of states that step $k$ names. A step with $\Delta_k = \varnothing$ makes no writes.

The number of write calls for a full apply is:

$$
W = \sum_{k=1}^{K} |\Delta_k|
$$

A rollback writes once for each state in the snapshot:

$$
R = |S_0| = n
$$

**Safety rule.** If any write fails, or the operator stops, the tool restores every snapshot state. After that:

$$
\forall\, s_i \in S_0 : \quad \mathrm{current}(s_i) = v_i
$$

In plain words: after a failed or stopped rollout, every touched flag state has the same value it had before the rollout started.

## Setup

### 1. Start Flagsmith

Use the official Docker Compose file. It starts Flagsmith and its database.

```bash
curl -o docker-compose.yml https://raw.githubusercontent.com/Flagsmith/flagsmith/main/docker-compose.yml
docker compose -f docker-compose.yml up
```

Open http://localhost:8000 and create an admin account.

Create these, so the plan has something to change:

- A project.
- An environment.
- A feature (a flag).
- Two segments, for example `staff` and `beta`.
- An override for each segment on that feature.

### 2. Get the IDs

You need three numbers and two keys:

| Value | Where to find it |
| --- | --- |
| `feature_id` | The number in the feature's page address |
| `environment_id` | The number in the environment's address |
| `environment_key` | The environment's client-side key, in its settings |
| `segment_id` | The number in each segment's page address |
| API key | Account settings, API keys. Copy it when created. |

### 3. Install

Needs Python 3.11 or newer.

```bash
git clone https://github.com/victrvondoom/Flag-bisect.git
cd flag-bisect-python/flag-bisect-py
python3 -m venv .venv
. .venv/bin/activate
pip install -e ".[dev]"
```

### 4. Set the API key

```bash
export FLAGSMITH_TOKEN=your-api-key
export FLAGSMITH_API_URL=http://localhost:8000/api/v1
```

`FLAGSMITH_API_URL` is optional. The value above is the default.

The key is sent only in the request header. The tool never prints it or saves it to a snapshot.

## Run with Docker

This runs the tool and Flagsmith together, with no local Python setup.

You need Docker with Compose v2.

1. Get the Flagsmith compose file into this folder:

   ```bash
   curl -o docker-compose.yml https://raw.githubusercontent.com/Flagsmith/flagsmith/main/docker-compose.yml
   ```

2. Start Flagsmith and wait until it answers at http://localhost:8000:

   ```bash
   docker compose -f docker-compose.yml up -d
   docker compose -f docker-compose.yml ps
   ```

   Open http://localhost:8000 and create the admin account, project, environment, feature, two segments and their overrides.

3. Create a Master API key in the dashboard. Export it for this shell only:

   ```bash
   export FLAGSMITH_TOKEN=your-master-api-key
   ```

4. Copy the plan template and fill in your numbers:

   ```bash
   mkdir -p plans snapshots
   cp plans/plan.example.yaml plans/my-plan.yaml
   ```

5. Build and run the tool, with a dry run first:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.flag-bisect-python.yml build flag-bisect-py
   docker compose -f docker-compose.yml -f docker-compose.flag-bisect-python.yml \
     run --rm flag-bisect-py run /app/plans/my-plan.yaml
   ```

6. Apply the plan with the same command plus `--apply`. To roll back, run:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.flag-bisect-python.yml \
     run --rm flag-bisect-py rollback /app/snapshots/<file>.json --apply
   ```

   Replace `<file>.json` with the newest file in your `snapshots/` folder.

**How the containers connect.** The tool container joins the same Docker network as Flagsmith. It reaches the API at `http://flagsmith:8000/api/v1`. Snapshots and plans are kept on your machine through the `snapshots/` and `plans/` folders.

## Troubleshooting

| Symptom | Likely cause | What to check |
| --- | --- | --- |
| `could not reach Flagsmith` | Flagsmith is not up yet | `docker compose ps` shows `healthy` |
| `Set FLAGSMITH_TOKEN` | The key is not set in this shell | `echo $FLAGSMITH_TOKEN` is not empty |
| HTTP 401 or 403 | Key is wrong, or it is an environment key | Use a Master API key, not an environment key |
| `No segment override exists` | An override is missing | Create the override for that segment in the dashboard |
| HTTP 404 | A plan id is wrong | Check `feature_id`, `environment_id` and `segment_id` |

## Usage

Copy the example plan and fill in your IDs:

```bash
cp examples/plan.yaml my-plan.yaml
```

Show the changes without writing anything:

```bash
flag-bisect-py run my-plan.yaml
```

Apply the plan, confirming each step:

```bash
flag-bisect-py run my-plan.yaml --apply
```

To use a different Flagsmith address, add `--api-url` after the command name, or set `FLAGSMITH_API_URL`:

```bash
flag-bisect-py run my-plan.yaml --api-url http://localhost:8000/api/v1
```

Apply the plan without asking, for example in a script:

```bash
flag-bisect-py run my-plan.yaml --apply --yes
```

Restore the most recent snapshot:

```bash
flag-bisect-py rollback "$(ls -t snapshots/*.json | head -1)" --apply
```

Without `--apply`, `rollback` only prints what it would restore.

## Plan file

```yaml
feature_id: 12
environment_id: 3
environment_key: "AbCdEfGhIjKlMnOpQrStUv"
steps:
  - name: staff
    segments:
      - segment_id: 5
        enabled: true
  - name: everyone
    environment_default: true
```

| Field | Meaning |
| --- | --- |
| `feature_id` | The flag to change |
| `environment_id` | The environment that holds the flag |
| `environment_key` | The environment's client-side key, used to read the default state |
| `name` | A label for the step, shown in messages. Required for every step. |
| `steps` | The steps, applied in order |
| `segments` | Segment overrides to set in this step |
| `environment_default` | Set the flag's default (`true` or `false`) in this step |

Each step must change something. A step needs `environment_default`, or at least one segment.

## Flagsmith endpoints used

```mermaid
sequenceDiagram
    participant O as Operator
    participant T as flag-bisect-py
    participant F as Flagsmith API
    O->>T: run plan --apply
    T->>F: GET environment feature states
    F-->>T: default state
    T->>F: GET feature states and feature-segment links
    F-->>T: override states and their segments
    T->>T: write snapshot file
    loop each step
        T->>O: ask to confirm
        O-->>T: yes
        T->>F: PATCH state enabled value
        F-->>T: 200 OK
    end
    Note over T,F: On any failure, PATCH every snapshot state back
```

| Purpose | Request |
| --- | --- |
| Read the default state | `GET /api/v1/environments/{environment_key}/featurestates/?feature={feature_id}` |
| Read the overrides | `GET /api/v1/features/featurestates/?environment={environment_id}&feature={feature_id}`. It also returns the default state (`feature_segment` is null). An override's `feature_segment` is a link id |
| Map each link to its segment | `GET /api/v1/features/feature-segments/?environment={environment_id}&feature={feature_id}` |
| Change the default | `PATCH /api/v1/environments/{environment_key}/featurestates/{id}/` with `{"enabled": true}` or `{"enabled": false}` |
| Change an override | `PATCH /api/v1/features/featurestates/{id}/` with `{"enabled": ..., "environment": {environment_id}}`. Without `environment`, Flagsmith answers HTTP 500 |

The tool changes only the `enabled` field. It does not change flag values or variants.

## Tests

```bash
pytest
```

There are 15 tests. They use a fake Flagsmith server in memory, so they run without Docker or a database. They check:

- bad plan files are rejected,
- steps that change nothing are rejected,
- steps that repeat the current state make no writes,
- a dry run writes nothing,
- steps are applied in order,
- declining a step restores the start,
- a failed write restores the start,
- a missing override stops the run before any write,
- restoring a snapshot brings back the start,
- a network error in the middle of a rollout restores the start,
- Ctrl-C at a confirmation prompt restores the start,
- the snapshot holds only the states the plan names,
- a missing `FLAGSMITH_TOKEN` is a clear usage error,
- `--api-url` is accepted after the command name,
- results on several pages are all read, and a `next` link to another host is not followed.

Lint and type checks:

```bash
ruff check src tests
mypy
```

## Status

| Check | Result |
| --- | --- |
| Tests (15) | Pass |
| Ruff lint and format | Pass |
| Mypy, strict | Pass |
| Run against a live Flagsmith (29 Nov 2026) | **Pass: 15 of 15 checks** with `tests/live_check.py` |
| Docker image and the Compose overlay (`Dockerfile`, `docker-compose.flag-bisect-python.yml`) | **Not built or run.** They need Flagsmith's own compose file, which I did not fetch |

The live check creates a scratch flag and two scratch segments on a running Flagsmith, runs the real command line
(dry run, apply, rollback, and two refusal cases), verifies every step through a *different* Flagsmith endpoint than the one
the tool reads, and deletes what it made. Its output is in
[`../docs/evidence/live-run-2026-11-29/flag-bisect-python-live-check.txt`](../docs/evidence/live-run-2026-11-29/flag-bisect-python-live-check.txt).
Run it yourself against any Flagsmith you can write to:

```bash
export FLAGSMITH_URL=http://localhost:8000            # no /api/v1 suffix
export FLAGSMITH_ENVIRONMENT_KEY=<client-side key>
export FLAGSMITH_TOKEN=<Master API key>
python3 tests/live_check.py
```

The first live run failed twice, then passed. The unit tests had passed all along, because the fake had been written from
reading Flagsmith's code, not from a real server:

1. Reading overrides crashed: Flagsmith returns `feature_segment` as an integer link id, not an object. Fixed, and the fake now returns the real shape.
2. Writing an override returned HTTP 500: the override `PATCH` must repeat the environment id. Fixed, and the fake now rejects the old body.

Not covered: environments with feature versioning (v2), Flagsmith Cloud, and Flagsmith versions other than the image
`flagsmith/flagsmith:latest` as it was on 29 Nov 2026.

## Limits

- Only on and off. No percentage or variant rollouts.
- Segment overrides must already exist. The tool changes them, but does not create them.
- Change requests are not used. Their HTTP endpoints are in Flagsmith's enterprise module, not the open-source server.
- No locking. If someone else edits the same flag during a rollout, a rollback overwrites their change. Roll out when no one else is editing the flag.

## Project layout

```
src/flag_bisect_py/
  __main__.py  lets you run the package with python -m
  cli.py       command line
  plan.py      plan file reader and checks
  rollout.py   snapshot, steps, restore
  client.py    HTTP calls to Flagsmith
tests/         tests against a fake server
examples/      sample plan
plans/         your plan files for Docker (the example is a template)
Dockerfile                       builds the tool image
docker-compose.flag-bisect-python.yml adds the tool to Flagsmith's compose stack
```

## Licence

MIT, the same as the rest of this repository. See [`../LICENSE`](../LICENSE).
