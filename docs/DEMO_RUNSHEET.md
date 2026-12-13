# Bug Swarm demo run-sheet

One page for stage. Glance, don't read.

Deck: [web version](https://claude.ai/artifact/66uQPG7VtT5Y7ahY57TKmm) (private until shared) · PowerPoint `deck/bug-swarm-talk.pptx` in project files. Slide 14 = backup clip slot.

> **Status (Dec 13, 3:15 PM CT, 15-min talk plan):** ✅ = on `main` today. 🟡 = in an open PR or still being built. Check the 🟡 lines after tonight's merges and dry run.

## The story in three lines

1. **Pain:** most agent demos send every choice to a big chat model. That's too slow and too pricey when you need an answer twice a second.
2. **Pattern:** a **fast decision model** plays (System 1). A **rules brain** catches it when the network fails. A **slow agent** coaches between rounds (System 2).
3. **Agent Framework is the harness.** The model is the engine. Agent Framework is the vehicle: the loop, the tools, the approval step.

Closer: *"Use the right tool for the right problem. Fast model for the reflex. Agent for the review. Rules for when the Wi-Fi dies."*

## Timeline (15 min talk, one 90 s round + one rematch)

| When | Beat | Keys | Say this |
|---|---|---|---|
| 0:00 | **Hook + join.** QR up, lobby fills, bugs wave. Bots fill the gaps. 🟡 #65 | `Q` QR · `J` typed code · `H` holiday skin 🟡 | "Grab your phone. You're a bug. Steal tokens from the racks. Thumb stick to move, hold still on a rack to grab, carry it out. Red ring means zap." |
| 1:00 | **Live Decision round.** Thought bubble shows top 3 moves + odds. 🟡 #66 | `3` | "A decision model picks one of 5 moves, twice a second. Watch it think." |
| ~2:40 | **Highlight reel**, then results + Coach card pulsing orange: *"Your call, presenter"*. It waits for you. 🟡 #66 #69 | `Enter` skips the reel only. **Don't close the cards. Don't start a round.** | "Closest call of the round. The Coach has a suggestion. Let's hold that thought." |
| 4:00 | **Slides** (fast brain + slow brain, how it was built, game feel, cost). | Switch window to the deck. Leave the projector tab open. | "System 1 plays. System 2 coaches." |
| 11:00 | **Coach reviews their round.** Back to the projector: tip, tools it called, word diff. Press `A` → green *"Approved ✓ New wording is live: v2-coached"*. 🟡 #69 | `A` approve (`X` reject) | "This is the slow brain. Agent Framework runs the tool loop. It proposes. I decide." |
| ~12:00 | **Rematch** on `v2-coached`. | `Esc` close cards · `3` | "Same model. Better options. Designing the options *is* the prompt engineering." |
| 14:00 | **Takeaways.** Back to the deck. | `S` if the round is still going | "Fast model for the reflex. Agent for the review. Rules for when the Wi-Fi dies." |

**Live dies?** Play the 60-second dry-run clip in the deck and keep talking. Don't debug on stage.

**Coach card timing:** it shows within ~8 s of round end. With `COACH_DECIDE_SECONDS=0` (the cloud default from `infra/deploy.sh`) the proposal waits for `A`/`X` with no countdown, even across a projector reload. **Starting a round keeps the old wording**, so press nothing between the round and 11:00. Running locally? Add `COACH_DECIDE_SECONDS=0` to `.env`, or you only get 30 s.

**Whoever wins:** live rounds are the illustration, the benchmark is the evidence. If Decision loses, that's the Coach beat. Don't argue with the score.

## Sized for ~20 players

- **Bots:** leave `BOT_TARGET=20`. The lobby looks full from minute one, and each phone that joins replaces a bot. At 20 humans you have 0 bots. If people drift off between rounds, `]` once to 25.
- **Join time:** you have 1 minute. Start `3` anyway; bots fill empty seats and latecomers scan the corner QR mid-round. 🟡 #65
- **Practice pitch (during the hook, no practice round):** "Thumb stick to move. Hold still on a rack to grab. Carry it to the exit. Red ring means zap. Dash to escape."
- **Expect the room to win most rounds.** At N=20, Rules wins 59% vs mixed bots but only 19% vs greedy bots. Random: 29% / 7%. A hyped room plays greedy. Let them cheer.
- **Don't promise Decision crushes Rules.** The Random-vs-Rules gap is smallest at small crowds. Sell the *why* (thought bubble, fallback) over the score. If Decision loses, that's the Coach beat.
- **Cost doesn't grow with players.** One Decision call per tick, not per phone. Still ~$0.20/hour.
- **Network:** 20 phones on cellular to Azure is easy (sized for 400). A phone hotspot only holds a handful, so bots carry the rest in Plan B.

Numbers: Dec 13 bench, 1,000 rounds per cell, bots only (`phase5/summary-preview.md`, PR #56) and `docs/results/balance-phase3.md`.

## Every presenter key

| Key | Does | Status |
|---|---|---|
| `1` / `2` / `3` | Start round: Random (practice) / Rules / Decision | ✅ (practice label 🟡 #65) |
| `S` | Stop the round | ✅ |
| `R` `R` | Reset scores (two presses within 2 s) | ✅ |
| `Enter` / `Esc` | Close results + Coach card · `Enter` also skips the reel 🟡 #66 | ✅ |
| `O` | Force offline on/off (demo the fallback) | ✅ |
| `B` | Raise event budget +1,000 calls | ✅ |
| `[` / `]` | Bots −5 / +5 (max 100) | ✅ |
| `Q` | QR on/off | ✅ |
| `J` | Open join by typed 4-letter code | ✅ |
| `L` | Lock / unlock the room | ✅ |
| `P` | Hide / show presenter panel | ✅ |
| `M` | Mute / unmute | ✅ |
| `A` / `X` | Approve / reject Coach proposal while the card pulses orange (no time limit with `COACH_DECIDE_SECONDS=0`; default 30 s). Approved = option set `v2-coached` from the next `3` | 🟡 PR #69 |
| `H` | Holiday skin "Gremlins of Christmas" (also `?theme=holiday`) | 🟡 looks thread |
| Mouse drag in lobby | Camera slowly orbits; drag to spin. Snaps back when a round starts | 🟡 looks thread |
| `C` | Reset camera to the game view | 🟡 looks thread |

Audio starts on your first key press. Press `M` once early to check sound.

## Before you walk on

**Tonight (dry run):** deploy, then one full run with bots + your phone on cellular. Record the 60 s backup clip for slide 14. Share the web deck so its QR works.

> **Coach on Azure:** `infra/deploy.sh` (PR #69 step 5) also deploys `bug-swarm-coach` (internal, scale-to-zero, managed identity) and wires `COACH_URL` + `COACH_KEY`. Add `COACH_DEPLOYMENT=gpt-4.1-mini` only if that model is deployed in Foundry; without it the Coach runs the scripted model (same agent loop, $0). `COACH_DEPLOY=0` skips it. Not yet tested against live Foundry, so do one real round tonight.

**T−30 min**
- [ ] `infra/scale.sh on` (pins 1 replica, no cold start) 🟡 PR #55
- [ ] Open `https://<app>/screen/#k=<ADMIN_KEY>`. Key leaves the URL bar after load.
- [ ] Phone on **cellular**: scan QR, move, grab a token.
- [ ] Panel shows Decision **closed**, not "not set up".
- [ ] **Test round with bots** (`3`, let it finish). Coach card shows a tip, not "offline". Press `X` so the stage round starts on v1. 🟡 PR #69
- [ ] The Coach wakes at each round start (cold start ~10–30 s, round is 90 s), so the stage round should get a real review. If not, see "If something breaks".
- [ ] `R` `R` to reset scores after the warm-up.
- [ ] Panel shows bots `fill to 20` (each phone replaces one). `M` sound check.
- [ ] Laptop power on. Sleep off. Notifications off.

**After**
- [ ] `infra/scale.sh auto` (back to scale-to-zero)
- [ ] `infra/deploy.sh --rotate` before the next event (new presenter key + join secret)

## If something breaks

| What breaks | You see | Do this | Say this |
|---|---|---|---|
| Venue Wi-Fi blocks or dies | Phones can't load | "Turn Wi-Fi off, use cellular." The Azure URL is public. Tether the laptop to your phone hotspot. | "Real networks. That's the point of a fallback." |
| Azure app down | Projector won't load | Local: `npm run dev` with `PHONE_URL=http://<laptop-IP>:5174` on your hotspot. Few phones fit on a hotspot, so lean on bots `]`. | "Plan B. Same game, smaller room." |
| Everything down | No network at all | Local, **bots only**: `]` to 30–50 bots, run `1`/`2`/`3` and narrate. Decision shows `not set up`, `3` plays Rules. | "The bots are you today." |
| Decision slow or down | Amber `DECISION → FALLBACK (reason)` | Keep playing. It's Rules now. Point at the badge. | "This is the fail-safe working live." |
| Out of budget | Badge says `budget` | `B` for +1,000 calls | "Budgets are a feature, not a bug." |
| Coach down or slow | One-line summary marked "offline" after 8 s | Talk over it, then rematch anyway; the rematch gets a fresh review. Local backup: `cd apps/coach && uv run python -m coach`, `COACH_URL=http://localhost:5080`, `COACH_MODE=scripted`. 🟡 #69 | "Agent's offline. The game doesn't wait for it." |
| Projector tab closed / laptop slept | Room gone ~5 min later on auto | `scale.sh on` prevents this. Reload `/screen/#k=…`, phones rescan. | — |
| Stray room joiners | Weird names | `L` lock the room | — |

## Cost (so you can relax)

| Piece | Rough cost |
|---|---|
| Decision at 2 calls/s (500 ms tick) | ~7,200 calls/hour ≈ **$0.20/hour** ($0.042 per 1M input tokens, ~677 tokens/call, output free) |
| Container Apps pinned on (`scale.sh on`) | ~$24/month if left on 24/7 idle ≈ **~$0.03/hour** |
| Container Apps on auto | **Scales to zero ~5 min after the last request → ~$0** |
| Container registry (Basic) | ~$5/month, always |
| Coach (gpt-4.1-mini) | ~3–5k in + 200–400 out tokens per review ≈ **$0.002–0.003 per round**. Capped at 300 reviews per process |

Sources: Dec 13 Decision cost check (`phase5/cost-check.md` in project files, PR #56) · [`docs/DEPLOY.md`](DEPLOY.md) cost table (PR #55) · [Azure Container Apps scaling](https://learn.microsoft.com/azure/container-apps/scale-app).

## Takeaways to land

1. **Right tool, right job.** Fast decision model for the 500 ms reflex. Agent for the review.
2. **Fail-safe by design.** Rules fallback, breaker, budgets. The audience never sees a crash.
3. **Agent Framework as the harness.** Tools, a loop, and a human approval step. The agent proposes. You decide.
