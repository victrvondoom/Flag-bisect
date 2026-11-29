# flag-bisect-demo: the one-command demo

This folder is what `docker compose --profile demo up` runs from the repository root. Start with the
[top-level README](../README.md) and [SETUP.md](../SETUP.md).

| Path | What it is |
|---|---|
| `sidecar/compose.yaml` | Postgres, Flagsmith's own published image, a key bootstrap job, the Flag Bisect sidecar (built from `../variantshield`), and, with `--profile demo`, simulated shoppers |
| `sidecar/flagsmith_keys.py` | Runs once inside Flagsmith's image (`flagsmith shell`). Creates an API key for Flag Bisect and writes the connection settings to a shared volume. It prints the project name and the environment's client-side key, which is not a secret |
| `drive_demo.py` | Plays the two people (alice and bob), waits for the incident, and checks the result. Exit code 0 only if all four checks pass. This is the integration check: it needs the live stack |

Run the integration check while the demo stack is up:

```bash
python3 flag-bisect-demo/drive_demo.py
```

The older material for the optional "built into Flagsmith" version (patch, `demo.py`, logs and screenshots) is
in [`../flagsmith-changes/`](../flagsmith-changes/).

Every secret in `sidecar/compose.yaml` is a local placeholder. Do not reuse them anywhere real.
