# rollout-guard: hackathon submission

**Track:** 03 – Build on Open Source Flagsmith

**Description (max 350 characters):**
Roll a Flagsmith flag out in reviewed steps on your self-hosted instance. Dry-run by default, a snapshot before every write, confirmation at each step, and automatic rollback on any failure. Built for Track 03.

## The problem

A risky flag change should go out in stages: staff, then beta, then everyone. Doing that by hand in the dashboard is slow. If a step fails halfway, nothing remembers the starting state.

## What it does

1. Reads a plan file that lists the steps.
2. Shows the changes it would make (a dry run).
3. Saves a snapshot of the starting states.
4. Applies each step after the operator confirms.
5. Restores the snapshot if a write fails or the operator stops.

## How it uses Flagsmith

It calls the open-source REST API with a Master API key:

- `GET /api/v1/environments/{key}/featurestates/` reads the default state.
- `GET /api/v1/features/featurestates/` reads the segment overrides.
- `PATCH` on a state changes its `enabled` value.

## How to run it

The full guide is in [README.md](README.md#run-with-docker). In short:

```bash
docker compose -f docker-compose.yml up -d        # Flagsmith
docker compose -f docker-compose.yml -f docker-compose.rollout-guard.yml \
  run --rm rollout-guard run /app/plans/my-plan.yaml   # dry run
```

## Demo video

Link: TO BE ADDED

## Testing: what is true today

| Check | Result |
| --- | --- |
| 14 unit and behaviour tests | Pass |
| Ruff lint and format | Pass |
| Mypy, strict | Pass |
| Clean install from the package | Pass |
| Run against a live Flagsmith | Pending. Shown in the demo video once recorded. |

The tests use an in-memory fake of the API, so they do not need Docker.

## Known limits

- Docker image not built in the author's test environment. Build it with the README steps before judging.

- On and off only. No percentage or variant rollouts.
- Segment overrides must already exist.
- Change requests are not used, because their endpoints are in Flagsmith's enterprise module.
