# Demo script: under 3 minutes

Goal of the video, in the hackathon's words: show the problem, what was built, and how Flagsmith fits in.

The raw run takes about 8 minutes, because the probes need real traffic. Record it once, then **cut and
speed up the waiting** in the edit. Put a small "time-lapse" label on screen whenever you speed up. Never
present a sped-up part as real time.

## A draft video is generated for you

`flag-bisect-demo/recorder/record.mjs` drives one real run through both UIs (Flag Bisect as alice and then bob, and Flagsmith's own web UI), adds captions, speeds up the probing wait with a "TIME-LAPSE" label, and writes a draft `demo-draft.mp4` under three minutes. It has no voice. Use it as it is, or as a guide for your own recording with your voice. See [`flag-bisect-demo/README.md`](flag-bisect-demo/README.md) for how to run it.

## Before you record (do this once, off camera)

```bash
docker compose --profile demo up --build
```

Wait for `docker compose ps` to show `flag-bisect` and `flagsmith` healthy. Then:

1. Set Flagsmith's admin password: `docker compose logs flagsmith | grep password`, open the link.
2. Open Flagsmith at http://localhost:8000 and sign in. Open project **Checkout**, environment **Production**, **Features**. Keep this tab ready.
3. Open the dashboard at http://localhost:8787. Sign in with Alice's token `flag-bisect-demo-alice-token`. There is no name field: the server knows who you are from the token. You land on the **Incident Room**.
4. Open a second, private browser window on http://localhost:8787. Sign in with Bob's token `flag-bisect-demo-bob-token`.
5. To rehearse: `docker compose --profile demo down -v`, then start again. The Sentinel opens the incident about two minutes after the shoppers start.

If Docker Hub rate-limits you (`429`), use the mirror variables in [SETUP.md](SETUP.md#troubleshooting).

## The 3 minutes

| Time | On screen | Say | Check before you say it |
|---|---|---|---|
| 0:00-0:20 | Incident Room: the failure-rate chart jumping from about 1% to about 8-9% | "Six flags changed. Checkout failures went from 1% to 9%. Which flag did it? Rolling all six back throws away five good changes." | The chart shows the jump and six suspects |
| 0:20-0:45 | Terminal: `docker compose --profile demo up --build`, then `docker compose ps` | "This one command starts Flagsmith, an unmodified, official image, and Flag Bisect beside it. Flag Bisect only uses Flagsmith's public REST API." | All services up; `flagsmith-keys` shows `Exited (0)` |
| 0:45-1:00 | Terminal: the two `curl` commands from "See the bug yourself" in the README. The gift-card shopper gets a 500, the other shopper a 200 | "This is a small sample shop. The new tax flag has a real bug: it throws for baskets with a gift card. The load is simulated. The failures are real exceptions, and Flagsmith, the flag changes, the canary and the probes are real." | The first `curl` prints `{"error":"internal_error"}` and HTTP 500 |
| 1:00-1:25 | Incident Room, gate 1: set the canary to 10%, type `BISECT <id>`, reason, **Approve and start probing** | "Nothing in Flagsmith changes until a person approves this envelope: which flags, how big a canary, how many rounds." | The envelope panel is on screen |
| 1:25-2:00 | **Time-lapse label.** The probes: suspects' odds change after each probe | "Each probe reverts a few of the changes for a small canary of shoppers only, using a Flagsmith segment and segment overrides. Everyone else keeps today's flags. If the canary heals, the culprit is in that group." | Round 4 reverts one flag only |
| 2:00-2:20 | Culprit named: `new_tax_engine`. Alice clicks **Propose remediation** | "It names `new_tax_engine` and confirms it by reverting only that flag." | The suspect list shows one flag far ahead |
| 2:20-2:40 | Switch to the `bob` window and approve with `REMEDIATE <id>`. If you want, show alice's own approval refused (HTTP 403) | "Restoring the flag for everyone needs a different person." | Bob's approval returns 200 |
| 2:40-3:00 | Flagsmith's Features page: `new_tax_engine` off, the other five on. Segments page empty. Dashboard: failure rate back near 1% | "Flagsmith is the source of truth. Only the bad flag is off, the canary segment is gone, and failures are back to baseline. To use it on your own Flagsmith, point the sidecar at its URL and API key." | See "Checks" below |

## Checks to read off the screen (do not skip)

- In Flagsmith: `new_tax_engine` is **off**; `address_autocomplete`, `fast_checkout`, `dark_mode_default` are **on**; `promo_banner` is `black_friday`; `search_reranker` is `hybrid_v2`.
- In Flagsmith: **Segments** has no `vs-canary-...` segment left.
- In Flag Bisect: the failure rate over the last minutes is near the baseline.

Or check from a terminal (the environment key is printed by the bootstrap job; it is a client-side key, not a secret):

```bash
KEY=$(docker compose logs flagsmith-keys | grep -o "environment '[^']*' ([A-Za-z0-9]*)" | grep -o "([A-Za-z0-9]*)" | tr -d "()")
curl -s -H "X-Environment-Key: $KEY" http://localhost:8000/api/v1/flags/ \
  | python3 -c "import sys,json; [print(f['feature']['name'], f['enabled'], f['feature_state_value']) for f in json.load(sys.stdin)]"
```

## If something goes wrong on camera

| What you see | What to do |
|---|---|
| No incident after 5 minutes | `docker compose logs shoppers flag-bisect`. See [SETUP.md](SETUP.md#troubleshooting). Restart with `down -v` and `up` |
| The incident ends `INCONCLUSIVE` | Say so. It is a real outcome. Restart and record again |
| Docker image pull fails with 429 | Use the mirror images in SETUP.md |

## What not to say

- Do not say the traffic is real. It is simulated.
- Do not call it single sign-on. In the demo, alice and bob have their own tokens, so the server knows who approves. There is no SSO, and tokens do not expire or rotate for you.
- Do not say it is faster than reverting one flag at a time. For a single culprit among a handful of changes, it is about the same. It helps most with pairs of changes that only fail together, with "it was not a flag", and with many changes.
- Do not say it was tested on Kubernetes, Flagsmith Cloud, or a real production system. It was not.
