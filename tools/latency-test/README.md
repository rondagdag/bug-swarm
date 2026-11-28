# Phase 0 spike: Decision latency + quality

Answers four questions before any game code depends on them (see `docs/IMPLEMENTATION_PLAN.md`, Phase 0):

1. Is Decision fast enough for the brain tick? (OQ-2)
2. Does it pick sensibly in game situations? (quality gate: 11 of 15)
3. Where do per-option scores live in the response? (OQ-1)
4. Does a second question cost extra latency? (OQ-3)

## Setup

```bash
cd tools/latency-test
npm install
cp ../../.env.example ../../.env   # then fill in:
#   AZURE_ENDPOINT=https://<your-foundry-resource>.services.ai.azure.com   (no path)
#   DEPLOYMENT_NAME=<your Decision deployment name>
#   AZURE_API_KEY=<key>   (or leave empty and run `az login`)
```

## The runs (about 30 minutes total)

```bash
# Quality: 15 situations x 3 repeats = 45 calls
npm run test:quality

# Latency, raw speed and at game pacing (2 ticks/sec)
LABEL=home-raw npm run test:latency
LABEL=home-2tps TICK_MS=500 npm run test:latency

# OQ-3: same pacing with the second question on
LABEL=home-2tps-2q TICK_MS=500 QUESTIONS=2 npm run test:latency

# If you can: repeat home-2tps from Azure Cloud Shell in the same region as the deployment
LABEL=azure-2tps TICK_MS=500 npm run test:latency
```

Options: `N` (500), `WARMUP` (10), `CONCURRENCY` (1), `TICK_MS` (0), `TIMEOUT_MS` (3000), `QUESTIONS` (1 or 2), `REPEATS` (3, quality mode), `LABEL`.

## Reading the results

| Check | Result → action |
|---|---|
| p95 ≤ 400 ms | `BRAIN_TICK_MS=500` |
| p95 400–900 ms | `BRAIN_TICK_MS=1000` (all brains) |
| p95 > 900 ms | `BRAIN_TICK_MS=1000`; lean on the lockstep benchmark |
| Quality ≥ 11/15 | Proceed |
| Quality < 11/15 | Edit the wording in `packages/shared` (`OPTION_SET_V1`) or the view fields, rerun. Keep notes: it's article material |
| 2 questions add < 50 ms at p95 | Turn on `DECISION_ASK_THREAT` |

Each run prints the **first raw response**. Save one as `docs/decision-response-sample.json`.

## Editing the situations

`scenarios.ts` holds the 15 situations. Each has a one-line story, the move(s) a sensible person would pick, and the game view sent to Decision. If two moves are both reasonable, list both in `expected`. Don't tune them until Decision passes; that's overfitting the test.
