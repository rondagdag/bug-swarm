# Bug Swarm vs. the Guardian

A browser game for live talks. The audience joins on their phones as bugs and tries to steal tokens from three server racks. One Guardian bot defends them, and a decision model picks its moves twice a second.

It's a demo of one pattern: a **fast decision model** for repeated, fixed-option choices, a **rules fallback** when the network fails, and a **slow agent** that reviews each round and proposes one improvement.

> Status (Dec 2026): Phases 0–4.5 are merged. A full round plays on phones and the big screen: tokens, zaps, rounds, the Random / Rules / Decision brains with breaker and budgets, and bot teammates for small crowds. Next: the benchmark and article (Phase 5, freeze Jan 2), then polish (Phase 6). The Agent Framework Coach is in early (Phase 6, tasks 1–3). Still open: one live Azure Decision round, the Azure deploy and a real-phone test. Progress table: [`docs/IMPLEMENTATION_PLAN.md`](docs/IMPLEMENTATION_PLAN.md#progress-as-of-2026-12-13).

## What's in here

| Path | What it is |
|---|---|
| `docs/SPEC.md` | Technical spec (v0.4). Requirement IDs like `G-7` or `AI-9` are used in issues, PRs and tests |
| `docs/IMPLEMENTATION_PLAN.md` | Phases, dates, tasks, done criteria and the progress table |
| `docs/results` | Balance sweep results (Phase 3) |
| `packages/shared` | Game constants, balance formulas, types and names shared by every app |
| `apps/server` | Node + TypeScript + Colyseus game server, pure sim core in `src/sim` |
| `apps/projector` | Babylon.js big-screen view, served at `/screen/` |
| `apps/phone` | Phone controller, served at `/` |
| `apps/coach` | Python Microsoft Agent Framework Coach: reviews each round with tools, proposes one wording change ([guide](apps/coach/README.md)) |
| `tools/latency-test` | Phase 0 spike: Decision latency + quality check |
| `tools/bench` | Headless runner, balance sweep and benchmark (`npm run bench`, `npm run sweep`) |
| `tools/fake-decision` | Local stand-in for the Decision endpoint, for tests without Azure |
| `tools/e2e` | Browser end-to-end runs (`explore.py`, `solo.py`, `coach.py`) |
| `.github/project` | Milestones and issues for the plan, plus a script to create them |

## Run it

```bash
npm install
cp .env.example .env     # set ADMIN_KEY and JOIN_SECRET
npm run dev              # then open http://localhost:5173/#k=<ADMIN_KEY>
```

Phones, spectators, tests and cloud deploy: [`docs/DEPLOY.md`](docs/DEPLOY.md).

### The Coach (optional)

```bash
cd apps/coach && uv sync && uv run python -m coach   # Python 3.12; scripted model by default, no Azure needed
# in .env: COACH_URL=http://localhost:5080
```

After each round the projector shows the Coach's tip, the tools it called and its proposed wording change. Press `A` to approve or `X` to reject. With a Foundry chat deployment, set `COACH_DEPLOYMENT` (and `az login`). Details: [`apps/coach/README.md`](apps/coach/README.md).

## The big screen at a glance

Everything is a chunky toy model built in code from Babylon.js shapes (no asset files): `apps/projector/src/models.ts`.

- **Towers** are server cabinets with 20 gold token lights. One light goes dark per 5% stolen, and the small % beside each tower says how full it is.
- **Bugs** are beetles in their player's colour, with their shape (ball, cube, cone, ring) on their back. Bots are grey and smaller.
- **Carriers** hold a gold coin over their head and leave a gold trail to the exit. **Zapped** bugs flip onto their back, spark and shrink away until they respawn.
- **The Guardian** is a robot that acts out its move. Its visor, chest and belt, and its move tag, take the move's colour (`apps/projector/src/actions.ts`). The floor circle is always red: that's its zap range. A ring in the move's colour sits just outside it, and a big call-out ("🔧 REBOOT") pops over the robot each time it switches move.
- **Shockwave reach:** while the shockwave is charged, a faint yellow ring shows how far it really reaches. When it fires: crouch, white flash over the whole radius, thick yellow wave, big shake.
- **Shockwave dodge moment:** the sim fires a shockwave the moment it's picked (no wind-up), so the warning uses the earliest honest signal: it's charged and either enough bugs are inside its reach (`shockWarning` in `packages/shared`, about 60% of the Rules trigger) or Decision rates it the top move. Then the reach ring pulses red, "💥 SHOCKWAVE INCOMING!" flashes in front of the robot with an alarm, and phones inside the reach flash red and buzz.
- **Voice lines:** each move call-out carries a taunt ("Have you tried turning it off and on?"), with Santa-bot lines in the holiday skin (`apps/projector/src/voice.ts`).

| Move | Colour | What you see |
|---|---|---|
| 🛡 Guard | blue | stands at a tower, arms up, blue shield dome |
| 🎯 Hunt | red | red searchlight sweeping ahead of it |
| 💥 Shockwave | yellow | crouches, flashes white, yellow blast ring |
| 🔧 Reboot | green | kneels, green beams pour tokens into the emptiest tower |
| 🔥 Firewall | orange | points at a tower; an orange wall rises around it while it's locked |

**Camera:** in the lobby it slowly orbits, and you can drag it with the mouse. It snaps back to the game view when a round starts. `C` sends it home and stops the orbit.

**Holiday skin 🎄:** press `H` (or open `/screen/?theme=holiday`). Gremlins of Christmas: grumpy green gremlins in Santa hats steal wrapped presents from present-stack towers, guarded by a Santa-bot, in the snow, with sleigh bells. It's draw only: the sim, the bench and the rules are the same.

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
