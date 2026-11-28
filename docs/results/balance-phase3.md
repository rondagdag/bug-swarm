# Balance sweep, Phase 3 (BAL-5, BAL-6)

Bots: `mixed` (50% greedy, 30% evasive, 20% wander), 90 s rounds, paired seeds. Tool: `npm run sweep`.

## What the sweep found

1. **Reboot was an exploit.** At the Phase 2 rate (N/25 tokens/s, minimum 1), a brain that just "reboots whenever allowed" kept ~95% of tokens and won every round. Any brain, Decision included, would learn to stand still. Fixed by making reboot much slower (N/100 tokens/s, minimum 0.25). Reboot-spam now wins 0–3%.
2. **Rules waited too long to reboot** (only below 30%). Rebooting a moderately drained rack in a quiet moment is the smarter play; the threshold is now 60%.
3. Carrying at 3.5 m/s and a 1.0 s pickup gave the Guardian enough time to matter at every crowd size.

## Result (confirmation run, 40 seeds per cell)

| Brain | Win rate N=20 / 100 / 300 | Mean tokens kept N=20 / 100 / 300 |
|---|---|---|
| Rules | **45% / 55% / 43%** (target 40–60%: met) | 58.2% / 61.3% / 60.2% |
| Random | 30% / 43% / 29% | 57.1% / 58.0% / 54.2% |
| Reboot-spam | 3% / 0% / 0% | — |

Winning `TUNING`: `tokenBase 15, tokenPerBug 1.3, tokenMin 20, tokenMax 800, zapBase 2.2, zapMax 4, shockBase 6, shockMax 10, rebootPerBugs 100, rebootMin 0.25, carrySpeed 3.5, channelSeconds 1.0`.

## Open issue

**Random is only 12–15 points behind Rules on win rate, and 1–6 points on tokens kept.** BAL-5 asked for a clear gap (≥20 points). The Guardian's choices matter, but only a little: zaps from simply standing near bugs do most of the work. If Decision is meant to look visibly smarter on stage, the actions need more distinct consequences (see the Phase 3 PR for options).
