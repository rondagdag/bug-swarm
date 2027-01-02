# Bug Swarm vs. the Guardian — Technical Spec

Status: **draft v0.6** · Owner: Ron Dagdag · Last updated: 2026-12-13
Changes from v0.1: see [§17 Changelog](#17-changelog). Requirement IDs are referenced by the plan and by tests.

---

## 1. Purpose and story

A browser-based, real-time 3D multiplayer game for live talks. Every audience member controls a **bug** from their phone and tries to steal tokens from server racks. One **Guardian** boss defends the racks. Its moves come from a decision model (**Microsoft Decision** in Microsoft Foundry), with a rules-based fallback.

### 1.1 What the demo must show

1. A decision model making fast, explainable choices: live probability bars over the boss.
2. Three brains compared on the same game: **Random → Rules → Decision**.
3. "System 1 plays, System 2 coaches": an Agent Framework Coach reviews each round and proposes one change the presenter can approve.
4. Graceful degradation: the game survives bad networks by falling back to rules, visibly.

### 1.2 The story, whoever wins (STORY-1)

- **The live rounds are an illustration; the benchmark (§10) is the evidence.** The crowd changes between rounds (it learns, it grows), so no live result is presented as proof.
- **If Decision beats Rules:** show why, using the probability bars and the replay view (§8.4).
- **If Decision ties or loses:** that becomes the lesson. The Coach proposes a change to state or option design (CO-5). The presenter approves it on stage and replays Decision. "Designing the state and options *is* the prompt engineering."
- Either way, the talk's claims rest on three things that hold regardless of the score: speed, explainability and fail-safe design.

### 1.3 Non-goals (v1)

- Client-side prediction or lag compensation.
- Accounts, persistence, cross-session leaderboards.
- Free-text input from players.
- Native apps. WebXR spectating is a stretch goal (DEP-4).

---

## 2. Glossary

| Term | Meaning |
|---|---|
| Bug | A player avatar, one per phone |
| N | Number of bugs in the room at round start |
| Guardian | The AI-controlled boss |
| Rack | One of 3 token stores the Guardian defends |
| Token | A unit bugs steal from a rack and carry to the exit |
| Brain | A strategy that scores the Guardian's 5 actions (`random`, `rules`, `decision`) |
| Brain tick | How often any brain is asked for a move (`BRAIN_TICK_MS`, same for all brains) |
| Sim step | Fixed physics step, 50 ms (20 Hz) |
| GuardianView | The compact JSON summary of the world that brains see |
| Lockstep mode | Benchmark mode where the sim pauses until the brain answers |
| Coach | The Python Agent Framework service that reviews rounds |

---

## 3. System overview

```mermaid
flowchart LR
  P[Phones<br/>2D controller] -- input on change, ≤10 Hz --> S[Game server<br/>Node + TS + Colyseus]
  S -- own status 5 Hz --> P
  S -- world state 20 Hz --> J[Projector<br/>Babylon.js]
  J -- presenter commands --> S
  S -- per brain tick, non-blocking --> D[Microsoft Decision<br/>Foundry /systemone]
  S -. fallback .-> R[Rules brain<br/>in-process]
  S -. after each round .-> C[Guardian Coach<br/>Python Agent Framework]
```

| Component | Path | Tech |
|---|---|---|
| Shared contract | `packages/shared` | TypeScript: constants, types, names, balance formulas |
| Simulation core | `apps/server/src/sim` | Pure TypeScript, seeded RNG, injectable clock. No Colyseus imports |
| Game server | `apps/server` | Node 22, TypeScript, Colyseus 0.18.x, @colyseus/schema 5.x (versions pinned) |
| Projector | `apps/projector` | Vite, Babylon.js 9, HTML overlay HUD |
| Phone controller | `apps/phone` | Vite, plain TypeScript + HTML/CSS |
| Coach | `apps/coach` | Python 3.12 + FastAPI + Microsoft Agent Framework (`agent-framework-core`, `agent-framework-openai`) |
| Bench | `tools/bench` | Headless runner over the sim core (no network) |
| Bots | `tools/bots` | Networked bot clients (load tests and rehearsal) |
| Latency/quality spike | `tools/latency-test` | Node, fetch |

- **ARCH-1** The server is authoritative. Clients never decide positions, hits or scores.
- **ARCH-2** Only the server calls Decision and the Coach. No AI credentials ever reach a browser.
- **ARCH-3** The simulation core is pure and deterministic given (seed, inputs, brain answers). The live server, the benchmark and tests all run the same core.
- **ARCH-4** Without Azure config, the whole stack runs on one machine (the Decision brain reports `fallback`).

---

## 4. Game rules

All tunable numbers live in `packages/shared` as constants or formulas. Values marked *(tune)* are starting points for the balance sweep (§10.3).

### 4.1 Arena and zones

- **G-1** Square arena, x and z in [−20, 20], in meters.
- **G-2** Three racks at (−10, 8), (0, 12), (10, 8). Exit port at (0, −19). Bugs spawn along the south edge (z = −18 ± 1).
- **G-3** Zones are defined around what matters, not by grid lines. A point is in the first zone that matches:
  1. `rack_1` / `rack_2` / `rack_3`: within 6 m of that rack
  2. `exit_lane`: z < −10
  3. `open`: anywhere else
- **G-4** `ATTACK_RADIUS` = 4 m. A bug within 4 m of a rack counts as an attacker of that rack. Used everywhere "attackers" appears.

### 4.2 Balance scaling (BAL)

Scaled once at round start from N (minimum N = 5 for the formulas):

| ID | Quantity | Formula *(tune)* |
|---|---|---|
| BAL-1 | Tokens per rack | `clamp(round(22 + 1.25·N), 20, 800)` |
| BAL-2 | Zap radius | `clamp(2.2 · sqrt(N / 30), 2.2, 4.0)` m |
| BAL-3 | Shockwave radius | `clamp(6 · sqrt(N / 30), 6, 10)` m |
| BAL-4 | Reboot rate | `max(0.25, N / 100)` tokens/s |

Also tuned: carry speed **3.5 m/s** (G-5) and pickup time **1.0 s** (G-7). All knobs live in `TUNING` (`packages/shared`), set by the sweep in Phase 3 (see §10.3 and `docs/results/balance-phase3.md`).

- **BAL-5** Balance target: under the **Rules** brain, the Guardian's win rate is 40–60% at N = 20, 100 and 300 with the default bot mix (§10.2). Random should do clearly worse, so action choice visibly matters.

### 4.3 Bugs

- **G-5** Speed 6 m/s; while carrying a token, 3.5 m/s *(tuned)*.
- **G-6** Dash: 12 m/s for 0.4 s, cooldown 3 s. Not allowed while carrying.
- **G-7** Pickup is a **channel**: a non-carrying bug must stay within 1.5 m of a rack with tokens that isn't firewalled for 1.0 s *(tuned)*. Moving out of range or being zapped cancels it. Only then is 1 token taken.
- **G-8** Delivery: a carrying bug within 1.5 m of the exit scores +1 personal point. The token counts as stolen.
- **G-9** Zap: a bug within the zap radius (BAL-2) of the Guardian is zapped. A carried token returns to the **nearest rack, even if that rack is firewalled**. The bug respawns after 3 s.
- **G-10** Bugs are clamped to the arena bounds. During `lobby`, bugs can move freely, but racks are inactive.

### 4.4 Guardian actions

The Guardian runs exactly one action. Movement speed is 5 m/s (`TUNING.guardianSpeed`): slower than a walking bug (6 m/s), faster than a carrier (3.5 m/s). **Every action zaps bugs within the zap radius while it runs**, except while standing still in `reboot`.

| ID | Action | Behaviour | Constraint (action is *unavailable* when…) |
|---|---|---|---|
| **G-11** | `hunt` | Move toward the centroid of the zone with the most bugs | — |
| **G-12** | `guard` | Move to the rack with the most attackers | — |
| **G-13** | `shockwave` | Instantly zap all bugs within the shockwave radius, then behave as `guard` until the next tick | on cooldown (8 s) |
| **G-14** | `firewall` | Lock the most-attacked rack for 4 s (no pickups; channels in progress cancel), then behave as `guard` | on cooldown (10 s) |
| **G-15** | `reboot` | Stand still; return stolen tokens to the emptiest rack at the reboot rate (BAL-4). Only `tokensStolen` drops; **personal scores are kept** | any bug within ATTACK_RADIUS of the Guardian, or no tokens stolen yet |

### 4.5 Rounds

- **G-16** Phases: `lobby` → `playing` → `ended` → `lobby`.
- **G-17** The presenter starts a round and picks a brain. Default length 90 s (`ROUND_SECONDS`).
- **G-18** At round start: compute balance (BAL), refill racks, reset `tokensStolen`, reset the Guardian to (0, 4), respawn all bugs. Personal scores accumulate across rounds.
- **G-19** The Guardian wins if tokens kept ≥ 60% of tokens total at the end.
- **G-20** At round end: broadcast `RoundResult` (§7.4), write the round log (§11), post to the Coach (§6).
- **G-21** Bugs can join at any phase; joining mid-round spawns after 3 s. The presenter can **lock** the room (no new joins).

### 4.6 Small crowds: bot teammates (SOLO)

With 1–2 players, every Rules threshold except hunt is out of reach (shockwave needs 5 bugs in range, firewall 4 attackers, guard 3 carriers), so the Guardian only ever hunts. Bot teammates fix this without changing the rules or the brains.

- **SOLO-1** Bots fill the room up to `BOT_TARGET` bugs (default 20). Each human replaces a bot; at ≥ 20 humans there are none. The presenter changes the target with `[` / `]` (steps of 5, 0–100). 0 = true 1v1, a test mode where Rules only hunts.
- **SOLO-2** Bots are grey, 25% smaller, named "bot", with no pun names. Their steals count toward the team total (G-19), but never in Top Thieves or on the results card. `RoundResult.bots` records how many played.
- **SOLO-3** Bots run the bench's `mixed` policies (§10.2) from the sim core, so "Rules wins ~43% at N = 20" holds in solo play. They stand still outside a round.
- **SOLO-4** The Guardian doesn't know who is human: the GuardianView and every brain are unchanged.
- **SOLO-5** Danger sense: each phone's status carries the Guardian's move and distance. The phone shows "HUNTING · 6 m" and, inside zap radius + 2 m, "DANGER" with a short vibration (at most once a second).
- **SOLO-6** Close calls: coming within 1 m of zap range and escaping past 2 m alive, or being alive within 1 m outside a shockwave when it fires, gives +1 personal score and a "CLOSE CALL!" flash. 3 s cooldown per player, at most 5 per player per round (so kiting a guarding Guardian can't take over). Team tokens are unaffected.
- **SOLO-7** Personal goal: ★ / ★★ / ★★★ for 2 / 4 / 6 tokens in a round, on the phone during and after the round and on the results card.
- **SOLO-8** Spotlight: when 1–3 humans play among bots, the projector outlines them and keeps their name tags up. World labels sit under the HUD panels.
- **SOLO-9** Rally squad: during a round, a human's 📣 RALLY button pulls the 6 nearest free bots (within 30 m) into their squad for 8 s (12 s cooldown; no cooldown if no bot is free). Followers trail the leader in a ring; when the leader is within 6 m of an open rack they fan out inside pickup range and grab there; a follower that picks up runs to the exit. Squad bots wear a ring in the leader's colour on the projector, with a "RALLY!" pop and horn. Live room only: the bench never runs it, and bots return to their bench policy when the rally ends, so SOLO-3 holds whenever nobody is rallying.

---

## 5. Brains

### 5.1 Interface

```ts
interface Brain {
  name: BrainName;                          // "random" | "rules" | "decision" | "guard" (AI-4b)
  decide(view: GuardianView, available: Action[]): Promise<BrainResult> | BrainResult;
}
interface BrainResult {
  scores: ActionScores;                     // per action, 0..1
  scoresKind: "probs" | "pickOnly" | "uniform";
  pick: Action;                             // the brain's own choice, always ∈ available
  threat: Threat;
  source: BrainSource;                      // "random" | "rules" | "decision" | "guard" | "fallback"
  snapshotAt: number;                       // sim time the view was taken
  latencyMs?: number;
}
```

- **AI-1** All brains implement this interface. Future brains (LLM, local WebGPU model, router) plug in the same way.
- **AI-2** `available` = actions not blocked by the constraints in §4.4. **Each brain picks from `available` itself**; the server never re-picks by argmax with tie-breaks.
- **AI-3** All brains run on the same `BRAIN_TICK_MS` (default 500). Between ticks, the Guardian continues its current action. If the current action becomes unavailable mid-tick (e.g. a bug enters reboot range), it switches to `guard`.

### 5.2 Random brain

- **AI-4b** **Guard baseline**: always `guard`, `scoresKind = "pickOnly"`, source `guard`. A floor for the bench and a brain that never chases, for mechanics tests. No presenter key; reachable only by a presenter-authenticated `start` message.
- **AI-4** `pick` = uniform random from `available` (seeded RNG). `scores` = uniform over `available`, 0 elsewhere. `scoresKind = "uniform"`. Threat comes from the rules threat function (AI-5c).

### 5.3 Rules brain

- **AI-5a** Strict precedence. The first matching row whose action is available wins:

| # | Condition | Pick |
|---|---|---|
| 1 | ≥ max(5, 0.08·N) bugs within the shockwave radius | `shockwave` |
| 2 | the rack the firewall would lock (`firewall_target`: most attackers, ties to the nearest) has ≥ max(4, 0.05·N) attackers, isn't firewalled, **and** is more than `ATTACK_RADIUS` + 2 m from the Guardian | `firewall` |
| 3 | emptiest rack < 60% of its start **and** tokens stolen > 0 | `reboot` |
| 4 | ≥ 3 bugs carrying tokens | `guard` |
| 5 | otherwise | `hunt` |

- **AI-5b** `scores` for display: the pick gets 0.6. The remaining 0.4 is split over other available actions in the order of this table. `scoresKind = "probs"` is **not** claimed; it is `"pickOnly"` with a ranking.
- **AI-5c** Threat function (shared by all brains for display; Decision may override): `high` if kept is within 5 points of the Guardian's win line (< 65% with the 60% line) or any rack < 25%; `medium` if any rack has attackers ≥ max(3, 0.03·N); else `low`.
- **AI-5d** Table tests must show every action is reachable.

### 5.4 Decision brain

- **AI-6** Request: `POST {AZURE_ENDPOINT}/providers/microsoft/v1/systemone`
  ```json
  {
    "model": "<DEPLOYMENT_NAME>",
    "state": { "...GuardianView...": "", "available_actions": ["hunt", "guard"] },
    "questions": {
      "next_move": { "type": "choice", "instructions": "<OPTION_INSTRUCTIONS>", "criteria": { "<only available actions>": "..." } }
    }
  }
  ```
  - **Only available actions are sent as criteria**, so Decision can never pick a blocked action.
  - `threat_level` as a second question is **optional** (`DECISION_ASK_THREAT`); off by default until Phase 0 shows no latency cost (OQ-3). Otherwise threat uses AI-5c.
  - Instructions and criteria wording come from a versioned **option set** (`optionSet` id, e.g. `v1`, `v2-coached`), so a Coach-approved change is traceable (CO-5).
- **AI-7** Auth: `api-key` header when `AZURE_API_KEY` is set (local and rehearsal). In Azure: managed identity bearer token for scope `https://cognitiveservices.azure.com/.default`, cached until 60 s before expiry.
- **AI-8** Parsing:
  - `pick` = `answers.next_move.choice`. Must be in `available`; otherwise the call counts as a failure.
  - Scores: `answers.next_move.probabilities`, a map of action → probability (confirmed in Phase 0, OQ-1; see `docs/decision-response-sample.json`) → `scoresKind = "probs"`. The response also has `answers.next_move.confidence` (one number); it is not used.
  - If the response has no scores: one-hot on `pick`, `scoresKind = "pickOnly"`. The HUD labels this "pick only".
- **AI-9** Non-blocking (realtime mode):
  - At most one call in flight. Each brain tick uses the latest completed answer.
  - The answer's age is measured from its **`snapshotAt`** (when the view was taken), not from when the response arrived.
  - If the age > 2 × `BRAIN_TICK_MS`, the answer's pick is no longer available, or the breaker isn't `closed` (open, half-open, budget or forced), the tick uses Rules with `source = "fallback"`.
- **AI-10** Timeout = `0.9 × BRAIN_TICK_MS` (derived, not separately configured). A timed-out call counts as a failure.
- **AI-11** Circuit breaker: `closed` → `open` after **5** consecutive failures. `open` lasts 10 s (Rules, `fallback`). Then `half-open` allows one trial call: success → `closed`, failure → `open`.
- **AI-12** Budgets:
  - `EVENT_CALL_CAP` per room (default 5,000). The presenter can raise it on the spot.
  - `DAILY_CALL_CAP` per server process.
  - `BENCH_CALL_CAP` for the benchmark only.
  - Over a cap, the breaker stays open and the HUD says "budget".
- **AI-13** Presenter "force offline" opens the breaker until toggled off (to demo the fallback on stage).
  - The HUD badge names the reason for any fallback: `offline`, `budget`, `breaker open`, `retrying`, `waiting` (no fresh answer yet) or `not set up` (breaker state `off`: no Decision settings on this server; key 3 plays Rules).
- **AI-14** Every brain tick is logged (§11): snapshot, available actions, scores, pick, source, latency, breaker state.

### 5.5 GuardianView (brain input)

- **AI-15** Built at each brain tick from world state. Must serialize to < 2 KB. Numbers rounded to 0.1.

```ts
{
  round_seconds_left: number,
  n_bugs: number,
  tokens_kept_pct: number,
  guardian: {
    zone: Zone,
    current_action: Action,
    shockwave_cooldown_s: number,      // 0 = ready
    firewall_cooldown_s: number,
    bugs_within_zap: number,
    bugs_within_shockwave: number,
  },
  racks: [{
    id, tokens_left, tokens_left_pct,
    attackers: number,                 // within ATTACK_RADIUS
    channeling: number,                // bugs mid-pickup
    firewalled: boolean,
    distance_from_guardian: number,
  }],
  carriers: {
    count: number,
    nearest_to_exit_m: number | null,  // closest carrier's distance to the exit
    nearest_to_guardian_m: number | null,
  },
  bugs_by_zone: Record<Zone, number>,
  firewall_target: string,             // the rack a firewall would lock now, from the sim (G-14)
  available_actions: Action[]
}
```

---

## 6. Coach (System 2)

- **CO-1** `POST {COACH_URL}/coach` once per round end. 8 s timeout. Never blocks the game loop.
- **CO-2** Request: the `RoundResult`, session `history`, the round's tick-log summary (action counts, fallback share, top 5 moments where the Guardian lost the most tokens), and the current option set.
- **CO-3** Response:
  ```json
  { "text": "≤ 280 chars", "proposal": { "kind": "criteria" | "instructions", "action": "reboot", "before": "...", "after": "..." } | null }
  ```
- **CO-4** The server broadcasts `coach` with the text. On timeout or error it broadcasts a local summary (`source: "offline"`).
- **CO-5** If there's a proposal, the projector shows the before/after diff. The presenter approves it (`A`) or rejects it (`X`). Approving creates a new option set (e.g. `v2-coached`) used by Decision from the next round on. Approved changes are logged.
- **CO-6** The Coach uses Microsoft Agent Framework (Python) with a Foundry chat model (OQ-6). Its proposals may only change wording of instructions or criteria, never game rules.
- **CO-7** `GET /health` returns 200.
- **CO-8** Agent Framework is the harness, not a thin chat call: an Agent Framework `Agent` with read tools (`get_round_summary`, `get_worst_moments`, `get_session_history`, `get_option_set`) and one write tool, `propose_wording_change`, which enforces CO-6 (known actions, wording only, one per round, ≤ 300 chars). Function middleware logs each tool call; the final answer is structured output. The response adds `trace: [{ tool, note }]`, `model` and `ms`; the projector shows the trace as chips.
- **CO-5b** While a proposal waits, the card pulses and says who decides (A = use it next round, X = keep the old wording) with a 30 s countdown (`COACH_DECIDE_SECONDS`, 0 = no limit: it waits for A, X or the next round). No answer, or starting a round, keeps the old wording (`coachDecision.auto`). The verdict says what happens next ("Press 3 to play Decision with it"), and the card always shows the next-round keys, so the stage never looks frozen.
- **CO-9** At round end the server first broadcasts `coach` with `source: "thinking"`, then the review or the offline summary. A late answer for an older round is dropped. Only the projector and spectators get coach messages.
- **CO-10** A scripted stand-in model (`COACH_MODE=scripted`, the default without a deployment) runs the same harness with no Azure and no cost: for tests, CI and as a stage backup. The Coach caps tool round-trips per review (`COACH_MAX_ITERATIONS`) and reviews per process (`COACH_CALL_CAP`, then 429 → offline summary). Optional shared secret `COACH_KEY` (`x-coach-key`).

---

## 7. Networking

### 7.1 Transport, rooms, join

- **NET-1** One Colyseus room type `arena`, one room per talk. Phones join by room ID with **`joinById`** only; they can never create rooms.
- **NET-2** The QR code encodes `PHONE_URL/?r=<roomId>&j=<joinToken>`. `joinToken` is an HMAC of the room ID with a per-event secret. Joins without a valid token are rejected. Typing the visible 4-letter room code works only while the presenter allows "open join".
- **NET-3** Presenter auth: the projector URL carries the presenter key in the **fragment** (`/#k=…`). The page moves it to `sessionStorage` and strips it with `history.replaceState`. The key is rotated per event (`ADMIN_KEY`).
- **NET-4** Max 400 clients per room. The presenter can lock the room.
- **NET-5** Sim step 50 ms (20 Hz).

### 7.2 What each client receives

- **NET-6** **Phones receive no world state.** Implementation: Colyseus per-client state filtering (`StateView`, confirmed in Phase 1). Phones also receive the small top-level scalars (phase, timer, counts). Beyond that, a phone gets only:
  - `status` message at 5 Hz: `{ alive, respawnAt, carrying, channelPct, dashReadyAt, score, phase, timeLeft, nearRack }`
  - `you` message on join/reroll: `{ name, shape, color }`
- **NET-6b** Optional phone 3D view (#68, off by default): a phone that turns it on also gets, through its own `StateView`, its own bug, the Guardian, the racks and the 24 nearest bugs within 14 m (they leave past 17 m), re-picked 4 times a second (`apps/server/src/rooms/near.ts`). Turning it off removes the bugs again. Inputs are unchanged (NET-8); the phone turns its camera-relative stick into world `{ dx, dz }`.
- **NET-7** The projector receives the full `ArenaState` at 20 Hz. Positions are quantized: `int16` decimeters.

### 7.3 Synchronized state (projector only)

`apps/server/src/rooms/state.ts`:

- `ArenaState`: `phase, round, brain, brainSource, scoresKind, optionSet, timeLeft, tokensTotal, tokensStolen, nBugs, locked, bugs (map), racks (array), guardian, roomCode, openJoin, budgetUsed, budgetCap`
- `Bug`: `name, color, shape, xd, zd (int16 dm), carrying, channelPct, alive, respawnAt, score, pingUntil`
- `Rack`: `id, xd, zd, tokens, tokensStart, firewalledUntil`
- `Guardian`: `xd, zd, action, threat, pHunt, pGuard, pShockwave, pFirewall, pReboot, shockwaveReadyAt, firewallReadyAt, lastShockwaveAt, zapRadius, breaker, available, pick, decisionMs`
  - `breaker` is one of closed, open, half-open, budget, forced, off. `pick` is the brain's pick; `action` can differ after an override.

### 7.4 Messages

| Message | Direction | Payload | Rule |
|---|---|---|---|
| `input` | phone → server | `{ dx, dz, dash? }` | Sent on change, ≤ 10/s. Non-finite values reject the message. Clamped to [−1, 1]. Over budget (20 msgs/s) → dropped. (NET-8) |
| `reroll` | phone → server | — | Lobby only, max 5 per session |
| `ping` | phone → server | — | Your bug pulses with your name on the projector for 1.5 s. Cooldown 5 s (NET-9) |
| `presenter` | projector → server | `{ cmd: "start", brain } \| { cmd: "botTarget", n } \| "stop" \| "forceOffline" \| "lock" \| "openJoin" \| "approve" \| "reject" \| "raiseBudget" \| "reset"` | Presenter-authenticated only |
| `status`, `you` | server → phone | see NET-6 | |
| `roundResult` | server → all | `RoundResult` | |
| `coach` | server → projector | `CoachMsg` with optional proposal | |

`RoundResult` adds to v0.1: `n, seed, optionSet, decisionP95Ms, decisionPending` (calls still unanswered at round end, not counted in failures or latency), `fallbackShare` (share of ticks with source `fallback`), and `valid` (false if the Decision round's fallback share > 5%).

---

## 8. Projector (big screen)

- **PJ-1** Babylon.js scene: ground grid, 3 racks (height scales with tokens, labelled "LOCKED" when firewalled), exit port, the Guardian, bugs as small meshes with 8 colors × 4 shapes (32 identities), a token glow on carriers, a channel ring on bugs mid-pickup, and a ring effect on shockwave.
- **PJ-1b** Game feel (presentation only, read from state diffs, no sim change): a pickup flashes the rack cap and flies a token to the bug, carriers get a big bobbing gold orb and a ground halo, a delivery flies the token into the exit with a burst and "+1 Name", a zap throws sparks and flies a dropped token home. A faint red disc shows the Guardian's zap radius. The camera shakes briefly on shockwaves. The phone turns gold while carrying, with "GOT ONE!", "STOLEN! +1" and "ZAPPED!" flashes and distinct buzz patterns.
- **PJ-1c** Clarity (presentation only): a lobby how-to panel (story + Grab / Steal / Dodge + the win line) on the projector and the phone; a heist meter under the round stats ("bugs stole X% · need 40%"). Bugs are *drawn* pushed apart when they overlap (capped 2 m from their true spot) so crowds read as crowds; the sim still has no bug-to-bug collision.
- **PJ-1d** Sound (projector only, synthesized with WebAudio, no asset files): pickup bloop, delivery cha-ching, zap crackle, shockwave boom, firewall lock buzz, round start/win/lose stings, a tick each second in the last 10 s, and a bass pulse that speeds up as time runs out or the bugs near the win line. Per-sound throttles keep a 300-bug crowd readable. `M` mutes. Audio starts on the first key or click (browser autoplay rules).
- **PJ-1e** Look (draw only, built in code from Babylon.js shapes, no asset files): a Guardian robot that acts out each move in that move's colour (guard blue shield, hunt red searchlight, shockwave yellow blast, reboot green beams, firewall orange wall), server-cabinet racks with 20 token lights (one dark per 5% stolen) and a small %, beetle bugs (colour shell, shape on the back; bots grey and smaller), carriers with a coin overhead and a gold trail, zapped bugs flipped over. The zap disc stays red. Lobby camera slowly orbits and can be dragged; a round start snaps it home; `C` sends it home. Holiday skin (`H` or `?theme=holiday`): "Glitches of Christmas", same sim.
- **PJ-1f** Warm-up lobby: a banner with an "N bugs joined" counter that bumps per join; a new phone's bug waves with a `👋 name` tag for 4 s; during a round the QR shrinks to a corner tile for latecomers; key `1` is labelled *Practice* and shows "PRACTICE ROUND · THE GUARDIAN IS GUESSING".
- **PJ-1g** Thought bubble under the Guardian: Decision shows its top 3 available moves with odds and a mood (sure ≥ 70%, leaning, torn < 45%); Rules shows the rule's pick; Random shows the roll; fallback says Decision is offline and names the rule's pick. Read from state the projector already gets.
- **PJ-1h** Highlight reel: the projector records what it draws at 10 fps (≤ ~5 min) and, at round end, plays a ~5 s replay of the best moment (closest call, biggest heist or Guardian combo) before the results card, which adds MVP / heist / close-call / combo tiles. `Enter` skips it. Presentation only.
- **PJ-1i** The HUD scales with the window (`--k = max(0.5, min(w/1920, h/1080))`), so the arena stays clear of the panels from 1280×720 to 4K.
- **PJ-2** Positions are interpolated between patches for smooth 60 fps.
- **PJ-3** HUD (HTML overlay, high contrast, ≥ 28 px body text at 1080p):
  - Round, brain, option set, timer, tokens kept %.
  - **Brain badge**, always as text: `RANDOM`, `RULES`, `DECISION · 154 ms` when live, or amber `DECISION → FALLBACK (<reason>)` with the AI-13 reason (`budget` is one of them).
  - The highlighted bar is the brain's `pick`.
  - **5 probability bars**, each with action name + percentage; blocked actions shown greyed out "n/a". Label `pick only` or `uniform` when `scoresKind` isn't `probs`.
  - Threat as a word (LOW/MEDIUM/HIGH), never color alone.
  - Lobby: QR code + "open join" room code when enabled; player count.
  - Top-5 thieves, results card, coach card with diff and approve/reject hints.
  - A small **health chip**: Decision p95 and breaker state.
- **PJ-4** Presenter panel (`P` toggles), keyboard:

| Key | Command | Key | Command |
|---|---|---|---|
| `1`/`2`/`3` | Start Random / Rules / Decision | `S` | Stop round |
| `O` | Toggle force offline | `L` | Lock/unlock room |
| `J` | Toggle open join (room code) | `B` | Raise event budget +1,000 |
| `A` / `X` | Approve / reject coach proposal | `V` | Replay view (§8.4, not built yet) |
| `R` `R` | Reset session (two presses within 2 s) | `P` | Show/hide panel |
| `M` | Sound on/off (remembered) | `C` | Camera home (stops the lobby orbit) |
| `H` | Holiday skin on/off (also `?theme=holiday`) | | |
| `[` / `]` | Bot target −5 / +5 (SOLO-1) | `Q` | Show/hide the QR |
| `Enter` / `Esc` | Close results + coach card; `Enter` also skips the highlight reel | | |

`C`, `H` and mouse-drag orbit work for any viewer (draw only). The rest are presenter only.

- **PJ-5** Without a presenter key, the projector page is a read-only spectator view.

### 8.4 Replay view (stretch, REPLAY-1)

After a Decision round, the presenter can open a replay of 3 key moments from the tick log. Each shows the same recorded GuardianView with **Decision's pick and Rules' pick side by side**. Rules is computed offline from the logged view. This is the fair, same-state comparison.

## 9. Phone controller

- **PH-1** First-load JS < 100 KB gzipped; joins in ≤ 5 s on a mid-range Android over 4G.
- **PH-2** Join: open the QR link → auto-join with the token → show name + shape + color → play. No typing.
- **PH-3** Left: virtual joystick (touch + mouse). Right: big "BYTE" dash button with cooldown ring. "PING" button to find yourself on the big screen.
- **PH-4** Shows: name, shape/color swatch, reroll (lobby), status (alive / zapped countdown / carrying / channeling %), score, round phase, "near rack 2" hint.
- **PH-4b** One-glance state card: `WARM-UP` → `GO GRAB` (arrow to the nearest open rack) → `GRABBING` (progress ring) → `RUN HOME` (arrow to the exit) → `ZAPPED n` / `GET READY`. The arrow comes from a read-only `aim` (direction + metres) the server adds to each phone status. **Auto-grab assist:** letting go of the stick within 6 m of an open rack (`ASSIST_RADIUS_M`) walks the bug in until the grab lands. It only changes phone input; the sim's pickup rule is unchanged and the bench never sees it.
- **PH-5** Mobile hardening: `touch-action: none`, no pinch or double-tap zoom, no pull-to-refresh (`overscroll-behavior: none`), Screen Wake Lock where supported, a "open in your browser" hint when inside an in-app browser.
- **PH-6** Privacy line on the join screen: "Anonymous. We keep a random bug ID for this session only."
- **PH-7** Reconnect after drop or app switch with Colyseus reconnection (`allowReconnection`, 30 s). Score and identity survive.

## 10. Benchmark and bots

### 10.1 Headless benchmark (BENCH)

- **BENCH-1** `tools/bench` runs the sim core in-process with a virtual clock. No network, no Colyseus.
- **BENCH-2** **Paired seeds:** each seed fixes spawn positions and bot randomness. Every brain plays the same seeds.
- **BENCH-3** Grid: N ∈ {20, 100, 300} × bot mix ∈ {greedy, evasive, mixed} × brain ∈ {random, rules, decision}.
- **BENCH-4** Sizes: Random and Rules, ≥ 1,000 rounds per cell (minutes of CPU). Decision, ≥ 100 rounds per N on the `mixed` mix, in **lockstep** mode (the sim pauses for each answer, so we measure choice quality, not latency).
- **BENCH-5** Decision also runs ≥ 20 rounds in **realtime** mode (answers arrive with real latency against the virtual clock) to measure end-to-end effect.
- **BENCH-6** Report: Guardian win rate and mean kept % with 95% confidence intervals, per cell; paired differences (Decision − Rules) on shared seeds; action-mix histograms; Decision p50/p95. Rounds with `valid = false` are excluded and counted.
- **BENCH-7** Cost estimate before running: calls ≈ rounds × (ROUND_SECONDS × 1000 / BRAIN_TICK_MS). Example: 300 rounds × 180 = 54,000 calls. Must stay under `BENCH_CALL_CAP`.
- **BENCH-8** Output: `docs/results/bench-<date>.csv` + `summary.md`. The article labels results "bots only".
- **BENCH-9** Coach test (`npm run coach-test`, [docs/COACH_TEST.md](COACH_TEST.md)): coaching chains on practice seeds with every valid proposal approved, then an exam on held-out seeds for v1, the coached wordings, a hand-made repair and Rules. One call cap and one dollar cap cover all workers and restarts. Resumable. Option set files (`--option-set`) replay any frozen wording.

### 10.2 Bot policies

| Policy | Behaviour |
|---|---|
| `greedy` | Nearest rack with tokens → channel → exit by the straight line |
| `evasive` | As greedy, but keeps > zap radius + 1 m from the Guardian when possible, and scatters when bugs within shockwave range > 5 |
| `wander` | Random walk; 20% of the `mixed` population |
| `mixed` | 50% greedy, 30% evasive, 20% wander |

### 10.3 Balance sweep (BAL-6)

`npm run sweep` varies the `TUNING` knobs with Random and Rules only, plus a degenerate **reboot-spam** brain ("reboot whenever allowed") that the balance must not reward. The goal is BAL-5. The chosen values are committed to `packages/shared` **before** any published benchmark run.

### 10.4 Networked bots

- **BOT-1** `tools/bots` connects N real clients using the bench policies, for load tests and rehearsals.
- **BOT-2** Load tests run bots on a **different machine** from the server.

## 11. Telemetry

- **TEL-1** Per round, a JSONL tick log: one line per brain tick (AI-14) plus round start/end lines.
- **TEL-2** Stored locally in `logs/` and, in Azure, in a storage container. Kept 30 days.
- **TEL-3** Logs hold session IDs and generated names only. No IP, user agent or device data.

## 12. Configuration

Env vars (see `.env.example`): `PORT, ADMIN_KEY, JOIN_SECRET, PHONE_URL, ROUND_SECONDS, BRAIN_TICK_MS, AZURE_ENDPOINT, DEPLOYMENT_NAME, AZURE_API_KEY, DECISION_ASK_THREAT, EVENT_CALL_CAP, DAILY_CALL_CAP, BENCH_CALL_CAP, COACH_URL, COACH_KEY, COACH_TIMEOUT_MS, LOG_DIR, BOT_TARGET`. The Coach's own settings are in `apps/coach/README.md`. For local tests without Azure, `tools/fake-decision` serves the same API (plumbing only). Missing Decision config → the Decision brain reports `fallback`, the breaker shows `off`, and the server logs one warning (never fatal).

## 13. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 | 300 bugs: server sim step p95 < 10 ms, patch encode + broadcast p95 < 15 ms |
| NFR-2 | `/metrics` (JSON, `Authorization: Bearer <ADMIN_KEY>`): clients, sim step p50/p95, encode time, egress bytes/s, Decision calls/failures/p50/p95, breaker state, budget used. Encode time and egress are measured in the Phase 5 load test. 20 wrong keys from one IP in 10 minutes → 429 for the rest of that window. |
| NFR-3 | Per phone: < 3 KB/s down, < 1 KB/s up on average |
| NFR-4 | No secrets in client bundles or git history: CI secret scan (gitleaks) + grep of `dist/` |
| NFR-5 | Public hosted rooms: rate-limit **room creation** (not joins); solo rooms only; Decision calls in public rooms share a global daily cap |
| NFR-6 | Telemetry privacy per TEL-3 |
| NFR-7 | Accessibility: bug identity = shape + color; every color meaning also has a text label; palette checked for colorblind safety |
| NFR-8 | Browsers: current Chrome, Edge, Firefox; Safari iOS 17+; tested on real iOS and Android devices from Phase 1 |
| NFR-9 | Assets: CC0 or self-made sounds and models, sources listed in `ASSETS.md` |

## 14. Deployment and stage modes

- **DEP-1 Primary stage mode: cloud.** Azure Container Apps (server + built static apps) over HTTPS/WSS. Phones join over cellular or any Wi-Fi. Decision is called from inside Azure with managed identity.
- **DEP-2 Local mode** for development and rehearsal, or on stage with a **known travel router** (≤ 50 phones). Never rely on a phone hotspot for players.
- **DEP-3 No-phone backup:** networked bots fill the room (`BOTS=150`), and a recorded video of all three rounds is on the laptop.
- **DEP-4** Stretch: WebXR spectator mode.
- **DEP-5** Deploy early: a working cloud URL by the end of Phase 1, so every playtest runs on real HTTPS.

## 15. Acceptance criteria (v1, "beta ready")

1. In the cloud deployment, 150 networked bots + 5 real phones (iOS and Android) play 3 rounds with no server errors, and NFR-1 and NFR-3 hold.
2. Force-offline mid-round flips the badge to FALLBACK within 1 tick, and the game continues.
3. Decision rounds show live bars (or a "pick only" label), and every pick is an available action.
4. A results card and a coach message (or offline summary) appear within 10 s of round end; approving a proposal changes the option set for the next round.
5. Balance meets BAL-5 in the sweep; the benchmark produces CIs for every cell in BENCH-3/4.
6. A phone goes from QR scan to playing in ≤ 5 s, and survives a 20 s app switch with its score intact.

## 16. Open questions

| ID | Question | Resolved by |
|---|---|---|
| OQ-1 | Field name of per-option scores in Decision responses | **Resolved:** `answers.next_move.probabilities` (docs/results/phase0.md) |
| OQ-2 | Decision p95 from Azure and from a home network | **Resolved (home):** p95 196–206 ms → `BRAIN_TICK_MS=500` (docs/results/phase0.md) |
| OQ-3 | Does a 2nd question (`threat_level`) add latency? | **Resolved:** +11 ms p95, but it shifts picks toward `guard`; keep `DECISION_ASK_THREAT=false` (docs/results/phase0.md) |
| OQ-4 | Final game name | Ron |
| OQ-5 | Plano date, crowd size, slot length; main-talk crowd size | Ron |
| OQ-6 | Coach's Foundry chat model | **Proposed:** gpt-4.1-mini (tools + structured output, no reasoning tokens, ~$0.002–0.003 per review at list price). Ron to confirm the deployment |
| OQ-7 | ~~Does Colyseus 0.18 `StateView` support excluding phones from state cleanly?~~ **Resolved in Phase 1: yes.** World fields are tagged `.view()`; viewers add the state and each bug explicitly (items added to a filtered collection later must be added to every viewer's view). Measured: ~570 B/s per phone with 300 phones | Phase 1 spike |
| OQ-8 | Decision output-token pricing and deployment rate limits | Phase 0 |
| OQ-9 | Terms check for publishing benchmark comparisons | Ron, before the article |

## 17. Changelog

**v0.6** (demo polish, Dec 13): projector look, warm-up lobby, thought bubble, highlight reel and HUD scaling (PJ-1e..PJ-1i); phone state card, guide arrow and auto-grab assist (PH-4b); optional per-phone 3D view (NET-6b); presenter keys `C`, `H`, `Q`, `Enter`/`Esc` and `R` `R` (PJ-4); Coach approve window `COACH_DECIDE_SECONDS` (CO-5b, cloud deploy uses 0 = wait); the Coach deploys as a second Container App. All draw-only or input-only: sim, brains, balance and the benchmark are unchanged.

**v0.5** (Coach, Phase 6 started early for the Dec 14 demo): Coach moves from the planned .NET service to Python + Agent Framework (Ron, Dec 13) with tools, a guardrail tool, middleware trace and structured output (CO-8); thinking/offline flow (CO-9); scripted model, caps and shared secret (CO-10); approve/reject and versioned option sets wired end to end (CO-5). Decision's client takes the room's option set per call; brains, sim and bench are unchanged (bench still uses v1).

**v0.4** (small-crowd play, Phase 4.5): bot teammates fill rooms to 20 (SOLO-1..4); danger sense, close calls, a star goal and a spotlight for the humans (SOLO-5..8). No change to the sim rules, the brains, the balance or the headless benchmark.

**v0.3** (from building Phases 3 and 4):
- Balance, after the sweep and a playtest: tokens per rack 22 + 1.25·N; pickup 1.0 s; carry 3.5 m/s; Guardian 5 m/s (was 7), slower than a walking bug (6 m/s). Rules wins 43 / 57 / 45% at N = 20 / 100 / 300; Random 28 / 25 / 0%; a reboot-spam exploit brain 3 / 0 / 0% (BAL-5, G-5..G-7). Every knob lives in `TUNING`.
- Brains: Rules row 2 judges the rack the firewall will actually lock (`firewall_target` in the view, from the sim). Threat HIGH = within 5 points of the win line (AI-5c). New guard baseline brain for the bench and tests, no presenter key (AI-4b).
- HUD: bars at 28 px; the highlight follows the brain's pick, not the live action; the badge names the reason for any fallback; breaker state `off` when Decision isn't configured (AI-13).
- Decision: each call's timeout covers getting the Entra ID token too (AI-10); one call in flight per room, across rounds (AI-9); lockstep stops the bench after 5 failures in a row (BENCH-4).
- Operations: `/metrics` behind the presenter key, with a lockout (NFR-2); a local fake Decision server for tests (plumbing, not a model).
- Still open: where the per-option probabilities sit in the response (issue #4); the parser accepts a map or a list of `{option, probability}` until a raw sample is saved.

**v0.2** (from an independent review):
- Balance: token scaling with N, pickup channel, carry slowdown, scaled zap/shockwave radii, reboot blocked near bugs, balance target + sweep (BAL-1..6, G-5..G-7, G-15).
- Brains: each brain picks from available actions (fixes Random always picking `hunt` and Rules reaching only 2 actions); Rules uses strict precedence; Decision only sees available actions; staleness measured from snapshot time; timeout derived from the tick; breaker at 5 failures; per-event/daily/bench budgets (AI-2..AI-12).
- GuardianView: richer, per-rack data, carrier distances, cooldown seconds (AI-15). Zones redrawn around racks (G-3). `ATTACK_RADIUS` defined (G-4).
- Network: phones get no world state, quantized positions, input on change (NET-6..8). Signed join tokens, `joinById`, presenter key in URL fragment, room lock (NET-1..4).
- Stage: cloud is the primary mode; no hotspot for players; no-phone backup; deploy in Phase 1 (DEP-1..5).
- Benchmark: headless, seeded, paired, lockstep Decision, CIs, validity rule, cost formula (BENCH-1..8).
- Coach: proposals the presenter can approve, versioned option sets (CO-2..CO-5). Story for any outcome (STORY-1). Replay view (REPLAY-1).
- Phones: shapes × colors, ping, mobile hardening, reconnection (PH-3..PH-7). Telemetry logs (TEL). Asset licensing (NFR-9).
