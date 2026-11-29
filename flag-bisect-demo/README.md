# flag-bisect-demo: the one-command demo

This folder is what `docker compose --profile demo up` runs from the repository root. Start with the
[top-level README](../README.md) and [SETUP.md](../SETUP.md).

| Path | What it is |
|---|---|
| `sidecar/compose.yaml` | Postgres, Flagsmith's own published image, a key bootstrap job, the Flag Bisect sidecar (built from `../variantshield`), and, with `--profile demo`, a sample shop with a real bug behind a flag, plus simulated shoppers that call it |
| `sidecar/flagsmith_keys.py` | Runs once inside Flagsmith's image (`flagsmith shell`). Creates an API key for Flag Bisect and writes the connection settings to a shared volume. It prints the project name and the environment's client-side key, which is not a secret |
| `drive_demo.py` | Plays the two people (alice and bob, each with their own token), waits for the incident, and checks the result, including that alice cannot approve her own proposal even by claiming to be bob. Exit code 0 only if all four checks pass. This is the integration check: it needs the live stack. It runs in CI on every push |

Run the integration check while the demo stack is up:

```bash
python3 flag-bisect-demo/drive_demo.py
```

| `recorder/record.mjs` | Records a **draft demo video** of one real run with captions, driving the Incident Room (as alice, then bob) and Flagsmith's own web UI, then edits it to under three minutes. The long probing wait is sped up and labelled "TIME-LAPSE". There is no voice. See [DEMO_SCRIPT.md](../DEMO_SCRIPT.md) |

Record a draft (the stack must be up and the incident not yet approved; needs `npx playwright install chromium` and `ffmpeg`):

```bash
docker compose --profile demo up --build -d
cd variantshield
FLAGSMITH_ENVIRONMENT_KEY=<the 22-character key> node ../flag-bisect-demo/recorder/record.mjs   # writes demo-out/demo-draft.mp4
```

It keeps the raw recording and its timeline, so if the edit fails you can redo only the edit with `node ../flag-bisect-demo/recorder/record.mjs --edit`. Signing in to Flagsmith and waiting for the incident are cut from the video; the probing wait and the wait for recovery are sped up and labelled "TIME-LAPSE".

The older material for the optional "built into Flagsmith" version (patch, `demo.py`, logs and screenshots) is
in [`../flagsmith-changes/`](../flagsmith-changes/).

Every secret in `sidecar/compose.yaml` is a local placeholder. Do not reuse them anywhere real.
