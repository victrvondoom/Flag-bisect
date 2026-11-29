# Setup, first run and reuse

Flag Bisect runs next to a self-hosted Flagsmith. It works only through Flagsmith's public REST API.
Nothing in Flagsmith is modified.

## What you need

| Need | Notes |
|---|---|
| Docker with Compose **v2.20 or newer** | Needed for the root `compose.yaml` (it uses `include`). Check: `docker compose version`. |
| Free ports **8000** and **8787** | 8000 is Flagsmith. 8787 is the Flag Bisect dashboard. |
| About 2 GB of free RAM and 2 GB of disk | Images: Flagsmith (about 540 MB), Postgres, Node. |
| Internet access to pull images | See the troubleshooting table if Docker Hub rate-limits you. |

## 1. One command: Flagsmith, Flag Bisect and a broken checkout

From the repository root:

```bash
docker compose --profile demo up --build
```

What it starts:

| Service | What it is |
|---|---|
| `postgres` | Flagsmith's database |
| `flagsmith` | Flagsmith's own published image, unchanged, on http://localhost:8000 |
| `flagsmith-keys` | A one-off job. It creates an API key for Flag Bisect inside Flagsmith, then exits |
| `flag-bisect` | The sidecar: the Incident Room dashboard and the swarm, on http://localhost:8787 |
| `shoppers` (only with `--profile demo`) | **Simulated** shoppers. They send 15 minutes of healthy history, change six flags through Flagsmith's API, then send live traffic where one flag, `new_tax_engine`, breaks checkout for 9% of the shoppers who get it (1% otherwise) |

Without `--profile demo` you get Flagsmith and Flag Bisect only, ready for your own traffic.

Older Compose without `include`: use the file it points to directly:

```bash
docker compose -f flag-bisect-demo/sidecar/compose.yaml --profile demo up --build
```

## 2. First-run walkthrough

1. Wait about two minutes after the shoppers start. The Sentinel needs two full minutes of bad traffic before it opens an incident.
2. Open http://localhost:8787. Sign in with the admin token `flag-bisect-demo-admin-token` (a local demo value from `compose.yaml`) and the name `alice`. Open **Incident Room** in the menu.
3. You see the failure rate jump (about 1% to about 9%), six suspects, and an incident waiting for approval.
4. **Gate 1, the envelope.** Type `BISECT <id>` (the id is shown), give a reason, approve. Nothing in Flagsmith is touched before this.
5. Watch the probes. Each probe reverts a subset of the six changes for a small canary of shoppers only. Everyone else keeps today's flags.
6. The culprit is named, then confirmed by a probe that reverts only that flag.
7. **Gate 2, the fix.** Alice proposes restoring the culprit. Open a second browser window and sign in as `bob`. Bob approves with `REMEDIATE <id>`. The same name is refused.
8. Flag Bisect switches the culprit off in Flagsmith, reads it back, and removes its canary segment. The other five changes stay on. The failure rate falls back.

Flagsmith itself is at http://localhost:8000. The link to set the admin password is in its log:

```bash
docker compose logs flagsmith | grep password
```

You can then open Flagsmith's own dashboard and see the six flags, the canary segment while it exists, and that it is gone at the end.

To stop and remove everything, including data:

```bash
docker compose --profile demo down -v
```

## 3. Use it with your own Flagsmith

You need three things from your Flagsmith: its URL, the environment's **client-side key** (Environment settings, SDK keys), and a **Master API key** (sent as `Authorization: Api-Key ...`; keep it server-side).

Build and run the sidecar on its own:

```bash
docker build -t flag-bisect-sidecar variantshield
docker run -p 8787:8787 \
  -e FLAGSMITH_URL=https://flagsmith.example.com \
  -e FLAGSMITH_ENVIRONMENT_KEY=<environment client-side key> \
  -e FLAGSMITH_ADMIN_API_KEY=<Master API key> \
  -e VARIANTSHIELD_ADMIN_TOKEN=<long random value> \
  -e VARIANTSHIELD_INGEST_KEY=<long random value> \
  -e VARIANTSHIELD_IDENTITY_SECRET=<long random value> \
  -e VARIANTSHIELD_IDENTITY_ISSUER_KEY=<long random value> \
  flag-bisect-sidecar
```

Make each random value with `openssl rand -base64 32`. The container runs in production mode, which refuses weak or missing secrets. `variantshield/.env.example` lists every setting.

Then make your servers report the outcome of each request together with the flags that request was served:

```http
POST /api/bisect/signals
X-Ingest-Key: <your ingest key>
Content-Type: application/json

{"signals":[{"identity":"user-42","ok":false,
             "flags":{"new_tax_engine":{"enabled":true,"value":null}}}]}
```

Flag Bisect never computes who is in the canary. It trusts the flags each request reports, so identity overrides and stale SDK caches simply drop out of both groups.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `429 Too Many Requests` pulling images | Docker Hub rate limit | Use mirrors: `FLAGSMITH_IMAGE=mirror.gcr.io/flagsmith/flagsmith:latest POSTGRES_IMAGE=mirror.gcr.io/library/postgres:15.5-alpine NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim docker compose --profile demo up --build` |
| `include` not recognised | Compose older than 2.20 | Use `docker compose -f flag-bisect-demo/sidecar/compose.yaml --profile demo up --build` |
| Port 8000 or 8787 already in use | Another program uses it | Stop it, or change the left side of `ports:` in `flag-bisect-demo/sidecar/compose.yaml` |
| No incident after five minutes | The shoppers are not running, or the sidecar cannot reach Flagsmith | `docker compose ps`; `docker compose logs shoppers flag-bisect` |
| Incident ends `NOT_A_FLAG_CHANGE` | No flag change was found around the onset | The watcher only sees changes made after the sidecar started. Make the change after it is up |
| Incident ends `INCONCLUSIVE` | The traffic was too low for the envelope | Raise the canary size, or the request rate. The Guardian warns before approval when no size will do |
| `Envelope approval refused` | Change requests are required on that environment | Flag Bisect does not act where change requests are required |
| Approving your own proposal is refused (403) | That is the second gate working | Sign in under a different name and approve |
| Flagsmith asks for a password | First start | `docker compose logs flagsmith \| grep password` and open the link |
| Production-mode start fails with `... is required when NODE_ENV=production` | A secret is missing or weak | Set all four `VARIANTSHIELD_*` secrets (see section 3) |

## Honest limits

- The demo traffic is simulated. In a real deployment your servers report outcomes.
- The two gates compare **names**. There is one shared admin token today, so "two people" means two different names, not two verified identities. Per-person sign-in is not built.
- It handles one culprit, or a pair that only fails together. Three or more interacting changes end as inconclusive.
- Success and failure rates only. It does not test latency.
- Single process, SQLite. The watcher's history starts when the sidecar starts.
- Identity overrides in Flagsmith take precedence over the canary. Those identities are left out of both groups.
