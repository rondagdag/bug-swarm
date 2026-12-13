# Bug Swarm demo run-sheet

One page for stage. Glance, don't read.

> **Status (Dec 13, 3:15 PM CT):** ✅ = on `main` today. 🟡 = in an open PR or still being built. Check the 🟡 lines after tonight's merges and dry run.

## The story in three lines

1. **Pain:** most agent demos send every choice to a big chat model. That's too slow and too pricey when you need an answer twice a second.
2. **Pattern:** a **fast decision model** plays (System 1). A **rules brain** catches it when the network fails. A **slow agent** coaches between rounds (System 2).
3. **Agent Framework is the harness.** The model is the engine. Agent Framework is the vehicle: the loop, the tools, the approval step.

Closer: *"Use the right tool for the right problem. Fast model for the reflex. Agent for the review. Rules for when the Wi-Fi dies."*

## Timeline (~25 min, 90 s rounds)

| When | Beat | Keys | Say this |
|---|---|---|---|
| 0:00 | **Join.** QR on screen. | `Q` QR on/off · `J` typed room code | "Grab your phone. You're a bug. Steal tokens from the racks." |
| 0:02 | **Warm-up lobby.** Join counter, bugs wave. 🟡 #65 | `]` add 5 bots if the room is thin · `H` holiday skin · drag to orbit 🟡 | "Wiggle your thumb. Find your bug." |
| 0:04 | **Practice vs Random.** | `1` | "The Guardian is rolling dice. Learn the controls." |
| 0:06 | **Rules round.** | `2` | "Now a hand-written rule. If-this-then-that. Predictable." |
| 0:09 | **Decision round.** Thought bubble shows top 3 moves + odds. 🟡 #66 | `3` | "Same game. Now a decision model picks one of 5 moves, twice a second. Watch it think." |
| 0:11 | **Highlight reel** at round end, then results card. 🟡 #66 | `Enter` skip reel · `Esc` close card | "Closest call of the round. Who was that?" |
| 0:13 | **Break it on purpose.** Force offline, play a bit, restore. | `O` toggle offline | "Network's gone. Badge goes amber. Rules takes over. Nobody notices." |
| 0:16 | **Coach agent.** Card says *"The Coach agent is reviewing the round..."*, then shows the tip, the tools it called, and a word diff. 🟡 PR #69 | `A` approve · `X` reject (only while a proposal shows) | "This is the slow brain. It reads the stats with tools, then asks me first." |
| 0:19 | **Replay Decision** with the coached option set. | `3` | "Same model. Better options. Designing the options *is* the prompt engineering." |
| 0:22 | **Wrap.** Results, takeaways, cost slide. | `Esc` · `S` stop if mid-round | "Fast model, rules fallback, agent coach. Lego pieces." |

**Whoever wins:** live rounds are the illustration, the benchmark is the evidence. If Decision loses, that's the Coach beat. Don't argue with the score.

## Sized for ~20 players

- **Bots:** leave `BOT_TARGET=20`. The lobby looks full from minute one, and each phone that joins replaces a bot. At 20 humans you have 0 bots. If people drift off between rounds, `]` once to 25.
- **Join time:** 20 phones join in about 2 minutes. Don't wait for the last one. Latecomers scan the corner QR mid-round. 🟡 #65
- **Practice pitch (30 s, during key `1`):** "Thumb stick to move. Hold still on a rack to grab. Carry it to the exit. Red ring means zap. Dash to escape."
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
| `A` / `X` | Approve / reject Coach proposal (only while one shows). Approved wording = option set `v2-coached` from the next `3` | 🟡 PR #69 |
| `H` | Holiday skin "Gremlins of Christmas" (also `?theme=holiday`) | 🟡 looks thread |
| Mouse drag in lobby | Camera slowly orbits; drag to spin. Snaps back when a round starts | 🟡 looks thread |
| `C` | Reset camera to the game view | 🟡 looks thread |

Audio starts on your first key press. Press `M` once early to check sound.

## Before you walk on

**Tonight (dry run):** deploy, then one full run with bots + your phone on cellular.

> ⚠️ **Open:** the Coach runs on your Mac (`localhost:5080`). The Azure game server can't reach `localhost`. Pick one tonight: run the game locally too, deploy the Coach as its own container (Dockerfile exists, not built yet), or tunnel. Also: Coach not yet tested against a live Foundry deployment, so do one real round tonight.

**T−30 min**
- [ ] `infra/scale.sh on` (pins 1 replica, no cold start) 🟡 PR #55
- [ ] Open `https://<app>/screen/#k=<ADMIN_KEY>`. Key leaves the URL bar after load.
- [ ] Phone on **cellular**: scan QR, move, grab a token.
- [ ] Panel shows Decision **closed**, not "not set up".
- [ ] Coach running: `cd apps/coach && uv sync && uv run python -m coach` (port 5080). `.env`: `COACH_URL=http://localhost:5080`, `COACH_DEPLOYMENT=gpt-4.1-mini`, `az login` done. 🟡 PR #69
- [ ] Short round → Coach card shows a tip, not "offline".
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
| Coach down or slow | One-line summary marked "offline" after 8 s | Keep going. Backup: restart with `COACH_MODE=scripted` (same Agent Framework loop, scripted model, no Azure). 🟡 #69 | "Agent's offline. The game doesn't wait for it." |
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
