# Bug Swarm vs. the Guardian

A browser game for live talks. The audience joins on their phones as bugs and tries to steal tokens from three server racks. One Guardian bot defends them, and a decision model picks its moves twice a second.

It's a demo of one pattern: a **fast decision model** for repeated, fixed-option choices, a **rules fallback** when the network fails, and a **slow agent** that reviews each round and proposes one improvement.

> Status: Phase 1. Phones join from a QR code and move their bugs on the big screen. Tokens, the Guardian's moves and the AI brains arrive in Phases 2–4.

## What's in here

| Path | What it is |
|---|---|
| `docs/SPEC.md` | Technical spec (v0.2). Requirement IDs like `G-7` or `AI-9` are used in issues, PRs and tests |
| `docs/IMPLEMENTATION_PLAN.md` | Phases, dates, tasks and done criteria |
| `packages/shared` | Game constants, balance formulas, types and names shared by every app |
| `apps/server` | Node + TypeScript + Colyseus game server, pure sim core in `src/sim` |
| `apps/projector` | Babylon.js big-screen view, served at `/screen/` |
| `apps/phone` | Phone controller, served at `/` |
| `apps/coach` | .NET Agent Framework coach *(Phase 6)* |
| `tools/latency-test` | Phase 0 spike: Decision latency + quality check |
| `.github/project` | Milestones and issues for the plan, plus a script to create them |

## Run it

```bash
npm install
cp .env.example .env     # set ADMIN_KEY and JOIN_SECRET
npm run dev              # then open http://localhost:5173/#k=<ADMIN_KEY>
```

Phones, spectators, tests and cloud deploy: [`docs/DEPLOY.md`](docs/DEPLOY.md).

## Phase 0 spike

Phase 0 checks whether Microsoft Decision is fast and sensible enough before any game code depends on it:

```bash
cp .env.example .env                 # fill in AZURE_ENDPOINT, DEPLOYMENT_NAME, AZURE_API_KEY
cd tools/latency-test && npm install
npm run test:quality                 # 15 situations, pass at 11
npm run test:latency                 # p50 / p95 and a tick-rate verdict
```

Details: [`tools/latency-test/README.md`](tools/latency-test/README.md).

## Project tracking

Every task in the plan is a GitHub issue, grouped into one milestone per phase. To create them on a fresh repo:

```bash
gh auth login
node .github/project/create-issues.mjs <owner>/bug-swarm --dry   # preview
node .github/project/create-issues.mjs <owner>/bug-swarm         # create
```

## Rules of the road

- The simulation core stays pure: no network, no clock calls. The server, the benchmark and the tests all run the same code.
- No secrets in client code or git history. CI runs a secret scan.
- A behaviour change updates `docs/SPEC.md` in the same PR.
