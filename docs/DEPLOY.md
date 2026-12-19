# Running and deploying

## Local development

```bash
npm install
cp .env.example .env          # set ADMIN_KEY and JOIN_SECRET
npm run dev                   # server :2567, projector :5173, phone :5174
```

- Projector: `http://localhost:5173/#k=<ADMIN_KEY>` — the key is moved out of the address bar after load.
- Phones: scan the QR code on the projector. For real phones on your Wi-Fi, set `PHONE_URL=http://<your-laptop-LAN-IP>:5174` in `.env` first, and restart.
- Spectator (read-only big screen): the presenter tab prints a `Spectator link:` (`?room=<roomId>&s=<token>`) in its browser console. The room ID alone no longer works, because every phone's QR link contains it.

Presenter keys: see the table in the [README](../README.md#presenter-keys). Stage flow and fallbacks: [DEMO_RUNSHEET.md](DEMO_RUNSHEET.md).

Coach locally (optional): `cd apps/coach && uv sync && uv run python -m coach`, then `COACH_URL=http://localhost:5080` in `.env`. Add `COACH_DECIDE_SECONDS=0` if slides sit between a round and the approve. Details: [apps/coach/README.md](../apps/coach/README.md).

## Checks

```bash
npm run typecheck
npm test                      # unit tests
npm run smoke                 # real server + headless phones (BOTS=300 for a bigger crowd)
cd apps/coach && uv run pytest   # Coach tests (scripted model, no Azure)
```

## Azure Container Apps (primary stage mode, DEP-1, DEP-5, issue #12)

One container runs everything: the Colyseus game server also serves the phone app at `/` and the projector at `/screen/`. Container Apps gives it HTTPS and WSS for free.

```
 phones (cellular / Wi-Fi) ──HTTPS + WSS──┐
                                          ▼
 projector laptop ──HTTPS + WSS──►  Container Apps ingress (TLS, 1 proxy hop)
                                          │
                                          ▼
                              bug-swarm container (0-1 replica)
                              Node + Colyseus :8080
                               │                      │ internal ingress + COACH_KEY
                               │ managed identity     ▼
                               │ (no key)      bug-swarm-coach (0-1 replica)
                               │               Python + Agent Framework :8080
                               ▼                      │ managed identity
                     Microsoft Decision  ◄────────────┘ chat model (e.g. gpt-4.1-mini)
                     in Foundry          same Foundry resource
```

### Why these settings

| Setting | Value | Why |
|---|---|---|
| Replicas | min 0, max 1, HTTP scale rule | Scales to zero when idle, so it costs ~nothing between talks. Max 1 because Colyseus rooms live in memory: a second replica would split the room. See [Scale to zero](#scale-to-zero). |
| CPU / memory | 1 vCPU / 2 GiB | Headroom for 400 phones (NFR-1). Re-check in the Phase 5 load test. |
| `TRUST_PROXY` | `1` | The ingress is one proxy hop, so join throttling sees real phone IPs. |
| `PHONE_URL` | empty | Phones and server share one origin. |
| `ADMIN_KEY`, `JOIN_SECRET` | Container Apps secrets | Never in the image or the repo. The server refuses to start in production without them. |
| Decision auth | system-assigned managed identity | No API key in the cloud (AI-7). |

Ingress facts: WebSockets and HTTP/2 are supported, TLS 1.2+ is terminated at the ingress, and plain HTTP redirects to HTTPS ([Microsoft Learn: Ingress](https://learn.microsoft.com/azure/container-apps/ingress-overview)). `az containerapp up --source .` builds the Dockerfile in Azure and creates the resource group, environment, Log Analytics and a registry on first run ([Microsoft Learn: containerapp up](https://learn.microsoft.com/azure/container-apps/containerapp-up)).

### First deploy

You need: an Azure subscription where you can create resources, and the Azure CLI. No Docker needed on your laptop.

```bash
az login
infra/deploy.sh
```

It prints the phone URL and the projector link with the presenter key. Save the projector link privately; the key is only shown once. On the very first run the app crash-loops for a minute (no secrets yet) until step 3 of the script applies them. That is expected.

### With Decision (Phase 4 live round)

```bash
DECISION_RESOURCE_ID="$(az resource show -g <foundry-rg> -n <foundry-resource> \
  --resource-type Microsoft.CognitiveServices/accounts --query id -o tsv)" \
AZURE_ENDPOINT=https://<foundry-resource>.services.ai.azure.com \
DEPLOYMENT_NAME=<your-deployment> \
infra/deploy.sh
```

The script turns on the app's managed identity and gives it `Cognitive Services User` on that resource. You need Owner or User Access Administrator on it to grant the role. Give it a few minutes, then press key 3 and look for `DECISION` (not `FALLBACK`) on the projector.

### With the Coach (Phase 6)

The same script deploys the Coach as a second app, `bug-swarm-coach`, in the same environment. It runs on **internal ingress** only, so just the game server can reach it. It scales from 0 to 1 replica, wakes when a round starts, and is reached through a shared `COACH_KEY` secret. The script sets `COACH_URL` and `COACH_KEY` on the game app for you.

```bash
# Real model: a chat deployment on the same Foundry resource as Decision (e.g. gpt-4.1-mini)
DECISION_RESOURCE_ID=... AZURE_ENDPOINT=... DEPLOYMENT_NAME=... \
COACH_DEPLOYMENT=gpt-4.1-mini \
infra/deploy.sh
```

- Without `COACH_DEPLOYMENT` the Coach runs its scripted model: the full agent loop runs with no Azure calls and no cost.
- With it, the Coach's managed identity gets `Cognitive Services OpenAI User` on `DECISION_RESOURCE_ID`. Allow a few minutes for the role to apply.
- `COACH_DEPLOY=0 infra/deploy.sh` skips the Coach. A failed Coach step never fails the game deploy. The game then shows its offline summary after each round.
- Cold start: the game pings the Coach's `/health` at round start, so it has the whole round to wake up.
- The deploy sets `COACH_DECIDE_SECONDS=0`, so a Coach proposal waits for `A`, `X` or the next round, with slides in between. Set `COACH_DECIDE_SECONDS=30` for a 30 s auto-keep (the server's default when run locally).

### Check it

```bash
BASE=https://<fqdn> ADMIN_KEY=<key> npm run cloud-check --workspace @bugswarm/server
BASE=https://<fqdn> ADMIN_KEY=<key> HOLD_S=300 npm run cloud-check --workspace @bugswarm/server   # 5-minute socket hold
BASE=https://<fqdn> ADMIN_KEY=<key> python tools/e2e/explore.py                                    # full browser playthrough
```

`cloud-check` opens its own room, joins two fake phones over WSS, moves them, and reports the input-to-projector delay. The hold run catches a proxy that closes quiet sockets (the ingress has a 240 s request timeout; we need to confirm it doesn't cut long-lived WebSockets).

Then do the real-phone test: [REAL_PHONE_TEST.md](REAL_PHONE_TEST.md).

### Scale to zero

The app scales to zero on its own and wakes on the next visit. How it works ([Microsoft Learn: scaling](https://learn.microsoft.com/azure/container-apps/scale-app)):

- The HTTP scale rule counts **requests**. After the last request, Container Apps waits a 300 s cool-down, then removes the last replica.
- An open WebSocket is one long request made at join time. The docs don't say it keeps a replica alive, so we don't rely on it.
- So the **projector sends `GET /health` every 45 s** while it is open. That keeps the replica up during a talk, even in a background tab.
- The first visit after a scale-to-zero is a **cold start**: roughly 10-30 s while the container starts. A phone may see a slow load or a 503 and need a refresh.

| Situation | What happens |
|---|---|
| Nobody visits for 5+ min | Scales to zero. Rooms are gone (they'd be gone anyway). ~$0. |
| You open the projector | Cold start, then a new room. Stays up while the projector is open. |
| Projector laptop sleeps or tab closes mid-talk | No more pings. ~5 min later the replica can go, and the room with it. |
| `infra/scale.sh on` | Pinned to 1 replica. No cold start, no idle risk. Billed while pinned. |

**For a real talk, pin it.** Run `infra/scale.sh on` ~10 minutes before, and `infra/scale.sh auto` right after. Auto mode is for rehearsals and playtests. `scale.sh` pins the game app only; the Coach stays 0–1 and the game wakes it at each round start.

### Every event

```bash
infra/scale.sh on             # ~10 min before the talk: pin 1 replica, warm it up
infra/deploy.sh --rotate      # new presenter key + join secret (per .env.example advice)
# ... talk ...
infra/scale.sh auto           # back to scale-to-zero
```

Redeploy after a code change: `infra/deploy.sh` (keeps the existing secrets, leaves auto mode on).

### Cost (East US, consumption plan)

| State | Approx. per month |
|---|---|
| Auto, scaled to zero most of the time | ~$0 for the app (a few dollars of active time per talk or playtest, mostly inside the free grant) |
| Pinned on and idle 24/7 (if you forget `auto`) | ~$24 |
| Pinned on and busy 24/7 (upper bound) | ~$79 |
| Container registry (Basic), always | ~$5 |
| Coach app (0.5 vCPU / 1 GiB, scales to zero) | ~$0 idle; wakes at each round start |

Rates: $0.000024/vCPU-s active, $0.000003/vCPU-s idle, $0.000003/GiB-s memory; free grant 180,000 vCPU-s + 360,000 GiB-s per month ([Azure pricing](https://azure.microsoft.com/pricing/details/container-apps/), rates via [DevZero summary of the Retail Prices API](https://www.devzero.io/blog/azure-container-apps-pricing)). A 1-hour talk at 1 vCPU / 2 GiB is about $0.11. Model calls are billed separately: Decision ≈ $0.20 per hour of play at a 500 ms tick ($0.042 per 1M input tokens, ~677 tokens per call, output free), capped by `EVENT_CALL_CAP` / `DAILY_CALL_CAP`. The Coach on gpt-4.1-mini is ≈ $0.002–0.003 per round, capped by `COACH_CALL_CAP`.

### Tear down

`infra/scale.sh down` deletes the whole resource group (asks first).
