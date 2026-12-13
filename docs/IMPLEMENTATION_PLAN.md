# Bug Swarm vs. the Guardian — Implementation Plan

Status: **draft v0.3** · Builds against [SPEC.md](./SPEC.md) v0.4 · Last updated: 2026-12-13 · Targets: article freeze **Jan 2**, article published **Jan 6**, Plano beta **~Jan 14, 2027**

Changes from v0.1: Phase 0 now also gates on decision **quality** and cost. The sim core and headless bench come early. A balance-tuning step is added. Cloud deployment moves to Phase 1. The repo-public security gate moves before the article. A 2-day buffer is added.

---

## Progress (as of 2026-12-13, evening)

Phases 1–4.5 are merged, well ahead of the target dates. Phase 6's Coach landed early for the Dec 14 Agent Framework demo. Still open: one live Azure round (Decision + Coach), the real-phone test, and the full benchmark run.

| Phase | Status | Where |
|---|---|---|
| 0. Spike | Quality 14/15 ✅, p95 196–217 ms → `BRAIN_TICK_MS=500` ✅, sample saved ✅. Pricing known: $0.042 per 1M input tokens, output free (≈ $0.03 per 1k calls). Rate limits (OQ-8) still to record (#1) | `docs/results/phase0.md`, `docs/results/cost-check.md` |
| 1–2. Skeleton, sim core, gameplay | Merged. Azure deploy scripts merged (#55); **first live deploy + real-phone test pending** | PRs to #49, #55, `docs/REAL_PHONE_TEST.md` |
| 3. Brains + balance | Merged. Rules wins 43 / 57 / 45% at N = 20 / 100 / 300 | PR #50 |
| 4. Decision | Merged, tested against a local fake. **Needs one live Azure round** (DoD) | PR #52 |
| 4.5 Small-crowd play | Merged, plus rally squad (SOLO-9) | PRs #53, #54, #62 |
| Demo polish (Dec 13) | Merged: game feel + sound (#59–61), HUD scaling (#58), phone state card + guide arrow + auto-grab (#64), warm-up lobby (#65), thought bubble + highlight reel (#66), 3D look + holiday skin (#70), pre-demo fixes (#72), optional phone 3D view (#73/#74), run-sheet (`docs/DEMO_RUNSHEET.md`) | PRs #58–#75 |
| 5. Benchmark + article | Tasks 1–2 tooling merged (cost check, grid, #56). **Full grid run in progress** on Ron's Mac; article outline drafted | `tools/bench`, `docs/results/` |
| 6. Coach | Tasks 1–3 merged early (#69): Python + Agent Framework Coach, server flow, projector card, approve/reject, cloud deploy as a second app. Replay view not started. Needs one live run on a Foundry chat deployment | `apps/coach`, `apps/server/src/coach.ts`, `apps/projector/src/coach-card.ts`, `infra/deploy.sh` |
| 7 | Not started | |

## Overview

| Phase | Dates (target) | Outcome |
|---|---|---|
| 0. Spike | Nov 28 – Dec 1 | Decision latency, quality, cost and API shape known; StateView checked |
| 1. Skeleton + cloud | Dec 2 – Dec 8 | Real phones move dots on the projector over HTTPS in Azure |
| 2. Sim core + gameplay | Dec 9 – Dec 15 | Pure sim with tokens, channels, zaps, rounds; headless runner |
| 3. Brains + balance | Dec 16 – Dec 22 | Random + Rules, presenter panel, balance sweep meets BAL-5 |
| 4. Decision | Dec 23 – Dec 29 | Decision brain (realtime + lockstep), breaker, budgets (holiday week: small, well-defined tasks) |
| 4.5 Small-crowd play | added Nov 29 | Bot teammates fill rooms to 20; danger sense, close calls, star goal, spotlight |
| 5. Benchmark + article | Dec 30 – Jan 2 | Benchmark CSV + summary; security gate; **article freeze Jan 2** |
| 6. Coach + polish | Jan 3 – Jan 9 | Coach with approvals, replay view, sound, accessibility; **article + repo public Jan 6** |
| 7. Beta prep | Jan 10 – Jan 12 | Rehearsal on cloud with real phones, backup video, checklist |
| Buffer | Jan 13 | Slack for anything that slipped |

```mermaid
gantt
  dateFormat YYYY-MM-DD
  axisFormat %b %d
  section Build
  Spike               :p0, 2026-11-28, 4d
  Skeleton + cloud    :p1, 2026-12-02, 7d
  Sim core + gameplay :p2, 2026-12-09, 7d
  Brains + balance    :p3, 2026-12-16, 7d
  Decision            :p4, 2026-12-23, 7d
  Benchmark + article :p5, 2026-12-30, 4d
  Coach + polish      :p6, 2027-01-03, 7d
  Beta prep           :p7, 2027-01-10, 3d
  Buffer              :b,  2027-01-13, 1d
  section Milestones
  Article freeze      :milestone, 2027-01-02, 0d
  Article published   :milestone, 2027-01-06, 0d
  Plano beta          :milestone, 2027-01-14, 0d
```

**Cut order if time slips:** (1) screenshot experiment and WebXR → (2) replay view → (3) Coach as an LLM service (keep the offline summary) → (4) `azd`/Bicep (use `az containerapp up`) → (5) the `threat_level` question → (6) Decision realtime-mode benchmark (keep lockstep) → (7) the `firewall` action, **only before** the benchmark is run, never after.

---

## Phase 0 — Spike (OQ-1, OQ-2, OQ-3, OQ-7, OQ-8)

**Tasks**
1. Deploy Microsoft-Decision-1.1 in Foundry. Check the deployment's rate limits and output-token pricing (OQ-8).
2. Latency: run `tools/latency-test` from home (`home-raw`, `home-2tps`) and, if possible, from an Azure Cloud Shell or VM in the same region (`azure-2tps`).
3. 1 vs 2 questions: rerun with `next_move` only (OQ-3).
4. **Quality gate:** write 15 hand-built GuardianViews in `tools/latency-test/scenarios.ts`, each with the action a sensible human would pick (e.g. "12 bugs within shockwave range, shockwave ready" → `shockwave`). Run Decision on all 15, record agreement and probabilities.
5. Save the first raw response as `docs/decision-response-sample.json` (OQ-1).
6. Colyseus check: a 30-minute throwaway test of `StateView` to exclude phones from state (OQ-7).

**Decision gates**

| Check | Result → action |
|---|---|
| p95 from Azure ≤ 400 ms | `BRAIN_TICK_MS=500` |
| p95 400–900 ms | `BRAIN_TICK_MS=1000` (applies to every brain) |
| p95 > 900 ms | `BRAIN_TICK_MS=1000`, and the live story leans on lockstep benchmark results |
| Quality ≥ 11/15 sensible picks | Proceed |
| Quality < 11/15 | Rework criteria wording and GuardianView fields, rerun. This rework *is* article material |
| StateView works | NET-6 via StateView |
| StateView doesn't | NET-6 via a separate `controller` channel |

**DoD:** SPEC §5.4 updated with the real score field; `BRAIN_TICK_MS` fixed; quality results saved in `docs/results/phase0.md`.

---

## Phase 1 — Skeleton + cloud (ARCH-1..4, NET-1..NET-9 basics, DEP-1, DEP-5)

**Tasks**
1. Monorepo (npm workspaces), `packages/shared` constants and types. *(Started; update to v0.2.)*
2. Server: `defineServer` + `arena` room; presenter vs. phone roles; join tokens (NET-2); `joinById` only; input validation and budget (NET-8).
3. Phones excluded from world state per the Phase 0 result; `status` at 5 Hz, `you` on join.
4. Projector: Vite + Babylon scene, racks, exit; bug meshes (shape × color); interpolation (PJ-2); presenter key from the URL fragment (NET-3).
5. Phone: auto-join from QR link, joystick + dash, input on change ≤ 10 Hz, mobile hardening (PH-5), reconnection (PH-7).
6. **Deploy:** Dockerfile (server serves built static apps); `az containerapp up`; HTTPS URL working.
7. **Real devices:** test on at least one iPhone and one Android over cellular.
8. CI: typecheck, unit tests, gitleaks secret scan.

**DoD:** two real phones move their bugs on the cloud projector page over HTTPS.
**Tests:** input validation (NaN, Infinity, out of range, flood), join-token check, `zoneOf`.

---

## Phase 2 — Sim core + gameplay (ARCH-3, G-1..G-21, BAL-1..4)

**Tasks**
1. `apps/server/src/sim/`: pure world model, seeded RNG, injectable clock, fixed 50 ms step. No Colyseus imports.
2. Rules in the sim: balance scaling, channelled pickup, carry speed, delivery, zap, respawn, rounds, win check.
3. Guardian movement + all 5 actions with availability rules (§4.4), using a placeholder "always guard" brain.
4. Room adapter: maps sim state → schema (quantized), inputs → sim.
5. `tools/bench` skeleton: runs the sim headless with bot policies (`greedy`, `evasive`, `wander`) for one round.
6. Projector: results card, top thieves, channel ring, LOCKED label. Phone: status details, ping.

**DoD:** a full round plays in the browser *and* headlessly with the same seed giving the same result.
**Tests:** determinism (same seed → same RoundResult), pickup channel cancel, zap returns token to nearest (even firewalled) rack, reboot availability, win threshold.

---

## Phase 3 — Brains + balance (AI-1..AI-5, AI-15, BAL-5, BAL-6, PJ-3, PJ-4)

**Tasks**
1. `Brain` interface, `buildGuardianView()` with the size check, `availableActions()`.
2. `RandomBrain` (AI-4) and `RulesBrain` (AI-5a..c).
3. Brain tick scheduler on `BRAIN_TICK_MS`, shared by all brains (AI-3).
4. HUD: 5 bars with labels and percentages, n/a for blocked, badge, threat word, health chip.
5. Presenter panel and all keys (PJ-4).
6. **Balance sweep** (`tools/bench --sweep`): tune the *(tune)* constants at N = 20/100/300 until Rules wins 40–60% and Random does clearly worse. Commit the values.

**DoD:** BAL-5 met in the sweep; Random and Rules rounds run live from the keyboard.
**Tests:** every Rules row reachable (AI-5d); Random picks only available actions; GuardianView snapshot + < 2 KB.

---

## Phase 4 — Decision (AI-6..AI-14)

Holiday week: keep tasks small and independent.

**Tasks**
1. `DecisionClient`: request with available-only criteria, option sets, api-key / managed identity auth, timeout = 0.9 × tick.
2. Parser per AI-8, tested against `docs/decision-response-sample.json`.
3. Realtime mode: one call in flight, snapshot-age staleness, unavailable-pick fallback (AI-9).
4. Lockstep mode for the bench (sim waits for the answer).
5. Breaker (AI-11) and budgets (AI-12), force offline (AI-13), presenter "raise budget".
6. Tick log JSONL (TEL-1) and `/metrics` (NFR-2).

**DoD:** a Decision round runs live in the cloud; force offline flips to FALLBACK within 1 tick; lockstep runs headless.
**Tests:** breaker state machine; budget caps; staleness by snapshot age; parser (probs, pick-only, invalid pick).

---

## Phase 4.5 — Small-crowd play (SOLO-1..8)

Added after a playtest: with 1–2 players every Rules threshold except hunt is out of reach, so the Guardian only hunted (bench: 100% hunt at N = 2).

**Tasks**
1. Bot teammates fill the room to `BOT_TARGET` (20); each human replaces a bot; presenter `[` / `]`.
2. Bots run the bench's `mixed` policies, moved into the sim core; bots stay off the leaderboard.
3. Phone: danger sense, close calls (+1, 3 s cooldown, max 5 per round), star goal 2 / 4 / 6.
4. Projector: spotlight for 1–3 humans, "1 player + 19 bots", stars on the leaderboard.

**DoD:** one human sees all five moves in a 90 s round (met: hunt 26, guard 87, shockwave 5, firewall 7, reboot 56); no change to the sim rules, brains, balance or bench (confirm run reproduces exactly).
**Tests:** `solo.test.ts`; smoke section 8; `tools/e2e/solo.py`.
**Follow-up (fixed):** humans could spawn under the bottom-left HUD panel at 1600×900. The projector camera now pans (and zooms out only if needed) so the whole arena clears the HUD panels (`apps/projector/src/framing.ts`); the sim's spawn line is unchanged. Windows smaller than about 1600×900 keep the old framing, since the fixed-size panels can't fit; the HUD would need to scale there.

---

## Phase 5 — Benchmark + article (BENCH-1..8)

**Tasks**
1. Cost check (BENCH-7) and set `BENCH_CALL_CAP`.
2. Run the grid (BENCH-3/4/5). Exclude invalid rounds. Produce CSV, CIs, paired differences, action-mix charts.
3. Networked load test: 300 bots from a second machine against the cloud deployment; check NFR-1/NFR-3.
4. **Security gate before the repo goes public:** gitleaks on full history, `dist/` grep, presenter key and join token flows reviewed, NFR-5 limits on.
5. **Article draft → freeze Jan 2.** Results labelled "bots only"; the story follows STORY-1 whatever the numbers say.

**DoD:** `docs/results/` has the CSV and summary; the security gate passes; the article is frozen.

---

## Phase 6 — Coach + polish (CO-1..CO-7, REPLAY-1, NFR-7, NFR-9)

**Tasks**
1. ✅ `apps/coach`: Python (FastAPI) service, `/coach` + `/health`, Agent Framework agent with tools and a guardrail tool (CO-6, CO-8); scripted model for tests and backup (CO-10). Live run on the chosen Foundry model (OQ-6) still to do.
2. ✅ Server: post on round end, offline summary fallback, option-set versioning, approve/reject flow (CO-5, CO-9).
3. ✅ Projector: coach card with the word diff and tool trace. Replay view (REPLAY-1, stretch) not started.
4. Polish: ~~sounds~~ (synthesized, no asset files, PJ-1d ✅), ~~HUD scaling~~ (#58 ✅), `ASSETS.md`, colorblind check, QR legibility from 15 m.
5. ✅ Second container for the coach (`infra/deploy.sh` step 5: internal ingress, scale to zero, managed identity). Still open: hosted solo mode (bots + one phone, public-room limits).
6. **Jan 6: publish the article, make the repo public.**

**DoD:** acceptance criteria 1–6 pass in the cloud.

---

## Phase 7 — Beta prep

1. Rehearsal in the cloud with ~10 real phones + 150 bots, including a forced-offline drill and a coach approval.
2. Record the backup video of all three rounds (DEP-3).
3. Stage checklist: laptop on power, cloud URL + local fallback ready, travel router if used, presenter key rotated, event budget set, projector at 1080p, venue audio, QR legible from the back row.
4. At Plano: collect real-crowd tick logs for the article update and the main talk.

---

## Repository layout (target)

```
bug-swarm/
├─ docs/                SPEC.md, IMPLEMENTATION_PLAN.md, results/, decision-response-sample.json
├─ packages/shared/     constants, balance formulas, types, names
├─ apps/server/         main.ts, rooms/ (ArenaRoom, state), sim/ (pure core), brains/ (random, rules, decision, breaker, view), coach.ts, metrics.ts, log.ts
├─ apps/projector/      Babylon scene, HUD overlay, presenter panel, replay view
├─ apps/phone/          controller
├─ apps/coach/          Python Agent Framework service
├─ tools/bench/         headless benchmark + balance sweep
├─ tools/bots/          networked bots (load + rehearsal)
├─ tools/latency-test/  Phase 0 spike + scenarios.ts
├─ Dockerfile, ASSETS.md
└─ infra/               azure.yaml + Bicep (optional, cut 4)
```

## Working agreements

- The sim core stays pure (`sim/`, `brains/`): no Colyseus, no network, no `Date.now()`. The server, bench and tests all share it.
- Every PR names the spec IDs it implements. A behaviour change updates SPEC.md in the same PR.
- `main` always runs locally with `npm run dev` and no Azure config.
- Benchmark numbers are only published from a commit tagged `bench-*`, with balance constants frozen.
