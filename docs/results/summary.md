# Benchmark results, 2026-12-13 (bots only)

Commit `b2f6bfe` · 90 s rounds · BRAIN_TICK_MS 500 · paired seeds from 1000 · raw rows: [`bench-2026-12-13.csv`](bench-2026-12-13.csv)

> Bots only (BENCH-8). Publish numbers only from a commit tagged `bench-*` with balance frozen.

## Win rate and tokens kept (95% CI)

| Mix | N | Brain | Mode | Rounds (invalid) | Guardian wins | Mean kept % | Decision p50 / p95 |
|---|---|---|---|---|---|---|---|
| evasive | 20 | random | sync | 1000 | 2% (1%–3%) | 45.9 (45.4–46.3) | – |
| evasive | 20 | rules | sync | 1000 | 3% (2%–5%) | 48.7 (48.3–49.1) | – |
| evasive | 100 | random | sync | 1000 | 8% (6%–9%) | 45.8 (45.2–46.4) | – |
| evasive | 100 | rules | sync | 1000 | 45% (42%–48%) | 57.7 (57.1–58.4) | – |
| evasive | 300 | random | sync | 1000 | 8% (7%–10%) | 44.0 (43.4–44.7) | – |
| evasive | 300 | rules | sync | 1000 | 52% (49%–55%) | 59.0 (58.3–59.6) | – |
| greedy | 20 | random | sync | 1000 | 7% (6%–9%) | 50.5 (50.1–50.9) | – |
| greedy | 20 | rules | sync | 1000 | 19% (16%–21%) | 53.4 (53.0–53.8) | – |
| greedy | 100 | random | sync | 1000 | 29% (26%–32%) | 54.4 (53.8–55.0) | – |
| greedy | 100 | rules | sync | 1000 | 14% (12%–16%) | 50.1 (49.6–50.7) | – |
| greedy | 300 | random | sync | 1000 | 20% (18%–23%) | 51.0 (50.3–51.7) | – |
| greedy | 300 | rules | sync | 1000 | 6% (5%–8%) | 46.4 (45.9–46.9) | – |
| mixed | 20 | decision | lockstep | 100 | 40% (31%–50%) | 58.2 (57.1–59.3) | 361 / 424 ms |
| mixed | 20 | decision | realtime | 20 | 20% (8%–42%) | 56.4 (54.4–58.4) | 165 / 204 ms |
| mixed | 20 | random | sync | 1000 | 29% (26%–32%) | 57.0 (56.7–57.4) | – |
| mixed | 20 | rules | sync | 1000 | 59% (55%–62%) | 60.9 (60.6–61.2) | – |
| mixed | 100 | decision | lockstep | 100 | 67% (57%–75%) | 62.2 (61.2–63.2) | 350 / 409 ms |
| mixed | 100 | decision | realtime | 20 | 35% (18%–57%) | 59.5 (57.8–61.1) | 163 / 245 ms |
| mixed | 100 | random | sync | 1000 | 17% (15%–20%) | 53.4 (53.0–53.8) | – |
| mixed | 100 | rules | sync | 1000 | 62% (58%–64%) | 62.0 (61.6–62.5) | – |
| mixed | 300 | decision | lockstep | 100 | 25% (18%–34%) | 57.1 (56.2–57.9) | 356 / 422 ms |
| mixed | 300 | decision | realtime | 20 | 30% (15%–52%) | 56.5 (53.5–59.6) | 163 / 216 ms |
| mixed | 300 | random | sync | 1000 | 7% (5%–8%) | 49.6 (49.1–50.0) | – |
| mixed | 300 | rules | sync | 1000 | 47% (44%–50%) | 59.3 (58.9–59.7) | – |

## Paired differences (same seeds)

Win diff in percentage points of win rate; kept diff in percentage points of tokens kept. An interval that doesn't cross 0 is a real gap at 95%.

| Comparison | Mix | N | Pairs | Win diff (95% CI) | Kept diff (95% CI) |
|---|---|---|---|---|---|
| rules (sync) − random | evasive | 20 | 1000 | +1.2 (-0.2 to 2.6) | +2.8 (2.3 to 3.4) |
| rules (sync) − random | evasive | 100 | 1000 | +37.4 (33.8 to 41.0) | +11.9 (11.1 to 12.8) |
| rules (sync) − random | evasive | 300 | 1000 | +44.0 (40.5 to 47.5) | +14.9 (14.0 to 15.8) |
| rules (sync) − random | greedy | 20 | 1000 | +11.2 (8.4 to 14.0) | +2.9 (2.3 to 3.4) |
| rules (sync) − random | greedy | 100 | 1000 | -15.1 (-18.6 to -11.6) | -4.3 (-5.1 to -3.5) |
| rules (sync) − random | greedy | 300 | 1000 | -14.2 (-17.1 to -11.3) | -4.6 (-5.4 to -3.8) |
| rules (sync) − random | mixed | 20 | 1000 | +29.5 (25.3 to 33.7) | +3.9 (3.4 to 4.3) |
| rules (sync) − random | mixed | 100 | 1000 | +44.3 (40.4 to 48.2) | +8.6 (8.0 to 9.3) |
| rules (sync) − random | mixed | 300 | 1000 | +40.4 (36.8 to 44.0) | +9.7 (9.1 to 10.4) |
| decision (lockstep) − rules | mixed | 20 | 100 | -18.0 (-32.6 to -3.4) | -2.5 (-4.0 to -1.1) |
| decision (lockstep) − rules | mixed | 100 | 100 | +7.0 (-5.8 to 19.8) | +0.6 (-1.1 to 2.4) |
| decision (lockstep) − rules | mixed | 300 | 100 | -19.0 (-30.4 to -7.6) | -1.8 (-3.4 to -0.2) |
| decision (realtime) − rules | mixed | 20 | 20 | -15.0 (-40.7 to 10.7) | -2.5 (-4.8 to -0.2) |
| decision (realtime) − rules | mixed | 100 | 20 | -35.0 (-64.4 to -5.6) | -3.7 (-7.3 to -0.2) |
| decision (realtime) − rules | mixed | 300 | 20 | -25.0 (-53.0 to 3.0) | -4.7 (-9.0 to -0.5) |

## Action mix (share of brain ticks)

```
random sync · evasive · N=20
  hunt       ███████·············  35%
  guard      ███████·············  35%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ████················  19%
rules sync · evasive · N=20
  hunt       ██··················  10%
  guard      ██████████··········  48%
  shockwave  █···················   5%
  firewall   █···················   4%
  reboot     ███████·············  34%
random sync · evasive · N=100
  hunt       ██████··············  32%
  guard      ██████··············  32%
  shockwave  █···················   5%
  firewall   █···················   5%
  reboot     █████···············  26%
rules sync · evasive · N=100
  hunt       ██··················  10%
  guard      ███████·············  35%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     █████████···········  44%
random sync · evasive · N=300
  hunt       ██████··············  32%
  guard      ██████··············  32%
  shockwave  █···················   5%
  firewall   █···················   5%
  reboot     █████···············  26%
rules sync · evasive · N=300
  hunt       ██··················   8%
  guard      ███████·············  33%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ██████████··········  49%
random sync · greedy · N=20
  hunt       ███████·············  36%
  guard      ███████·············  36%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ████················  19%
rules sync · greedy · N=20
  hunt       ███·················  13%
  guard      ████████············  39%
  shockwave  █···················   4%
  firewall   █···················   4%
  reboot     ████████············  39%
random sync · greedy · N=100
  hunt       ██████··············  32%
  guard      ██████··············  32%
  shockwave  █···················   5%
  firewall   █···················   5%
  reboot     █████···············  25%
rules sync · greedy · N=100
  hunt       █···················   7%
  guard      █████···············  26%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ███████████·········  55%
random sync · greedy · N=300
  hunt       ██████··············  32%
  guard      ██████··············  32%
  shockwave  █···················   5%
  firewall   █···················   5%
  reboot     █████···············  26%
rules sync · greedy · N=300
  hunt       █···················   5%
  guard      █████···············  23%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ████████████········  61%
decision lockstep · mixed · N=20
  hunt       ███████████████████·  95%
  guard      ····················   0%
  shockwave  █···················   4%
  firewall   ····················   0%
  reboot     ····················   0%
decision realtime · mixed · N=20
  hunt       ███████████████████·  93%
  guard      ····················   1%
  shockwave  █···················   4%
  firewall   ····················   1%
  reboot     ····················   1%
random sync · mixed · N=20
  hunt       ███████·············  37%
  guard      ███████·············  37%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ███·················  17%
rules sync · mixed · N=20
  hunt       ███·················  13%
  guard      ███████████·········  53%
  shockwave  █···················   4%
  firewall   █···················   4%
  reboot     █████···············  25%
decision lockstep · mixed · N=100
  hunt       ████████············  39%
  guard      ██████████··········  49%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ····················   1%
decision realtime · mixed · N=100
  hunt       █████████···········  46%
  guard      ████████············  39%
  shockwave  █···················   6%
  firewall   █···················   4%
  reboot     █···················   4%
random sync · mixed · N=100
  hunt       ██████··············  32%
  guard      ██████··············  32%
  shockwave  █···················   5%
  firewall   █···················   5%
  reboot     █████···············  26%
rules sync · mixed · N=100
  hunt       █···················   6%
  guard      ███████·············  37%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     █████████···········  46%
decision lockstep · mixed · N=300
  hunt       ████················  18%
  guard      ██████████████······  68%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ····················   2%
decision realtime · mixed · N=300
  hunt       ████················  21%
  guard      ████████████········  62%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     █···················   6%
random sync · mixed · N=300
  hunt       ██████··············  32%
  guard      ██████··············  32%
  shockwave  █···················   5%
  firewall   █···················   5%
  reboot     █████···············  26%
rules sync · mixed · N=300
  hunt       █···················   5%
  guard      ███████·············  35%
  shockwave  █···················   6%
  firewall   █···················   5%
  reboot     ██████████··········  49%
```

Invalid rounds excluded: 0 of 18360 (lockstep: fallback on > 5% of ticks; realtime: > 5% of calls failed).
