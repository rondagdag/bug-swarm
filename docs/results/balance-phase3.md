# Balance sweep, Phase 3 (BAL-5, BAL-6)

Bots: `mixed` (50% greedy, 30% evasive, 20% wander), 90 s rounds, paired seeds. Tool: `npm run sweep`.

## What the sweep found

1. **Reboot was an exploit.** At the Phase 2 rate (N/25 tokens/s, minimum 1), a brain that just "reboots whenever allowed" kept ~95% of tokens and won every round. Any brain, Decision included, would learn to stand still. Fixed by making reboot much slower (N/100 tokens/s, minimum 0.25). Reboot-spam now wins 0–3%.
2. **Rules waited too long to reboot** (only below 30%). Rebooting a moderately drained rack in a quiet moment is the smarter play; the threshold is now 60%.
3. Carrying at 3.5 m/s and a 1.0 s pickup gave the Guardian enough time to matter at every crowd size.
4. **Rules was firewalling the wrong rack.** It checked "any far rack under attack", but the firewall always locks the *most*-attacked rack, which was often the one the Guardian already stood at. Now the view carries the sim's own `firewall_target`. Fixing this made Rules much stronger (68% at N=100), so `tokenPerBug` came down from 1.3 to 1.25.

## Result (confirmation run, 40 seeds per cell)

| Brain | Win rate N=20 / 100 / 300 | Mean tokens kept N=20 / 100 / 300 |
|---|---|---|
| Rules | **38% / 55% / 50%** (target 40–60%: N=100 and 300 met; N=20 2 points under, CI 24–53%) | 57.5% / 61.4% / 59.1% |
| Random | 25% / 35% / 15% | 56.0% / 56.5% / 52.5% |
| Reboot-spam | 0% / 0% / 0% | 35.7% / 36.1% / 34.2% |

Reproduce: `npm run confirm -w tools/bench` (deterministic: same seeds, same numbers).

Why `tokenPerBug` 1.25: at 1.3 Rules won 45/68/54% (N=100 too high); at 1.2 it won 23/60/35%. Win rate is steep around the 60% line, so 1.25 is the closest fit on a single knob.

Winning `TUNING`: `tokenBase 15, tokenPerBug 1.25, tokenMin 20, tokenMax 800, zapBase 2.2, zapMax 4, shockBase 6, shockMax 10, rebootPerBugs 100, rebootMin 0.25, carrySpeed 3.5, channelSeconds 1.0`.

## Open issue

**The gap to Random is now real but uneven: 13 / 20 / 35 points on win rate, 1.5–6.6 points on tokens kept.** It's smallest at N=20, where zaps from simply standing near a few bugs do most of the work. If Decision should look visibly smarter on stage at small crowds, the actions need more distinct consequences (see the Phase 3 PR for options).
