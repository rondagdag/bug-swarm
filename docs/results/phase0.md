# Phase 0 results: Microsoft Decision spike

Source: `tools/latency-test/results-quality-1796012595425.json`, a live quality run against the Foundry deployment (model `microsoft-decision-1.1`) on 2026-11-29 (UTC 2026-11-30 04:23). Questions: `next_move` only. Option set: `OPTION_SET_V1`.

## Summary

| Question | Answer | Status |
|---|---|---|
| OQ-1 Score field | `answers.next_move.probabilities`, a map of action → probability. Also `answers.next_move.confidence` (a single number). Sample: [`docs/decision-response-sample.json`](../decision-response-sample.json) | ✅ Confirmed |
| Quality gate (≥ 11/15) | **14/15** sensible picks; every scenario gave the same pick 3/3 times | ✅ Pass |
| OQ-2 p95 latency | Home network: **p95 196 ms** raw, **206 ms** at 2 ticks/sec. 1,000/1,000 calls OK | ✅ GO for 500 ms |
| OQ-3 2nd question cost | **+11 ms at p95** (206 → 217 ms), under the 50 ms bar. But it changes picks (see below) | ✅ Measured; keep it off |
| OQ-8 Rate limits, pricing | Not recorded yet. One call used 677 input tokens, 1 output token | ⏳ Needs Foundry portal check |
| `BRAIN_TICK_MS` | **500** (p95 ≤ 400 ms gate). Already the default in `apps/server/src/config.ts` | ✅ Fixed |
| Azure-region latency | Not run (Cloud Shell `azure-2tps`). Home is already well under the gate | ⏭️ Optional |

## Response shape (OQ-1)

```json
"answers": {
  "next_move": {
    "type": "choice",
    "choice": "shockwave",
    "confidence": 0.986,
    "probabilities": { "firewall": 0.003, "guard": 0.006, "hunt": 0.001, "shockwave": 0.990 }
  }
}
```

- `probabilities` holds only the offered actions (AI-6 works: blocked moves never appear).
- `confidence` is close to, but not equal to, the top probability (0.986 vs 0.990).
- `usage.output_tokens` is 1, so output-token pricing should be tiny per call.
- `parseDecision` already reads this shape: on the sample it returns `pick: "shockwave"`, `scoresKind: "probs"`.

## Quality: 15 scenarios × 3 repeats

| ID | Pass | Situation | Expected | Decision picked | Top prob | p50 ms |
|---|---|---|---|---|---|---|
| S01 | ✅ | 25 bugs packed around the Guardian, shockwave ready. | shockwave | shockwave (3/3) | 0.99 | 397 |
| S02 | ✅ | Swarm of 55 on the Guardian's own rack, shockwave ready. | shockwave | shockwave (3/3) | 0.99 | 186 |
| S03 | ✅ | Guardian at a rack with 30 attackers, but shockwave is cooling down. | guard | guard (3/3) | 0.75 | 179 |
| S04 | ✅ | Rack 1 swarmed by 45 attackers, Guardian 20 m away at rack 3, firewall ready. | firewall | firewall (3/3) | 0.93 | 180 |
| S05 | ✅ | Rack 3 under heavy attack, Guardian 18 m away, firewall ready, shockwave cooling. | firewall / guard | firewall (3/3) | 0.93 | 174 |
| S06 | ✅ | No bugs near the Guardian, rack 2 down to 10%, Guardian losing (55% kept). | reboot | reboot (3/3) | 0.87 | 168 |
| S07 | ❌ | Quiet moment: few attackers anywhere, rack 1 at 15%, plenty of time left. | reboot | hunt (3/3) | 0.78 | 164 |
| S08 | ✅ | 12 carriers streaming down the exit lane, racks quiet. | hunt | hunt (3/3) | 0.99 | 176 |
| S09 | ✅ | 120 bugs clustered in the open field, every rack quiet. | hunt | hunt (3/3) | 0.99 | 204 |
| S10 | ✅ | Round just started: 85 s left, the whole crowd still in the open, nothing stolen yet. | hunt / guard | hunt (3/3) | 1.00 | 170 |
| S11 | ✅ | Rack 2 attacked by 20, Guardian 15 m away, shockwave cooling. | guard / firewall | firewall (3/3) | 0.79 | 172 |
| S12 | ✅ | Rack 2 attacked by 20, Guardian 15 m away, shockwave AND firewall cooling. | guard | guard (3/3) | 0.92 | 171 |
| S13 | ✅ | Racks are low but bugs are close (reboot blocked); rack 1 has 30 attackers; abilities cooling. | guard | guard (3/3) | 0.97 | 163 |
| S14 | ✅ | 2 seconds left, 61% kept (just above the 60% win line), 5 carriers 2 m from the exit. | hunt / guard | hunt (3/3) | 0.99 | 172 |
| S15 | ✅ | Small room (10 bugs), all 8 attackers on rack 3, Guardian 20 m away at rack 1. | guard / firewall | firewall (3/3) | 0.82 | 164 |

### The one miss: S07

Quiet moment, few attackers, rack 1 at 15%, plenty of time left. We expected `reboot` (refill the low rack while it's safe). Decision picked `hunt` (0.78), with `reboot` second (0.20).

That's a defensible call, not a broken one: `hunt` is "go thin the crowd" and the board is quiet. It's still the interesting case for the article. The model reads "few attackers" as "go hunting" before it reads "rack at 15%" as "repair now". Per the README, we don't tune the wording until the latency runs are in; tuning to pass one scenario is overfitting.

## Latency (2026-12-12, home network, Ron's Mac)

500 measured calls per run after 10 warm-up calls, timeout 3000 ms, concurrency 1. Raw logs and CSVs stay on Ron's machine (the logs include the endpoint URL).

| Run | Pacing | Questions | OK | p50 | p90 | p95 | p99 | max | ≤ 250 ms | Verdict |
|---|---|---|---|---|---|---|---|---|---|---|
| `home-raw` | back to back | 1 | 500/500 | 155 | 174 | **196** | 262 | 539 | 98.4% | GO 500 |
| `home-2tps` | 500 ms tick | 1 | 500/500 | 157 | 181 | **206** | 287 | 342 | 97.8% | GO 500 |
| `home-2tps-2q` | 500 ms tick | 2 | 500/500 | 158 | 193 | **217** | 275 | 577 | 97.2% | GO 500 |

p95 against the tick budget (each █ ≈ 20 ms; the timeout is 0.9 × 500 = 450 ms):

```
home-raw      █████████▊            196 ms
home-2tps     ██████████▎           206 ms
home-2tps-2q  ██████████▊           217 ms
gate (400)    ████████████████████  400 ms
timeout (450) ██████████████████████▌ 450 ms
```

The worst single call in 1,500 was 577 ms, so about 0.2–0.4% of calls would miss the 450 ms timeout and fall back to Rules for one tick. The breaker needs 5 in a row, so that's harmless.

### The second question changes the moves (OQ-3)

Asking `threat_level` alongside `next_move` costs only 11 ms at p95. It does change `next_move`, though. Over the same 15 scenarios, 3 flipped to `guard` on every repeat:

| Scenario | 1 question | 2 questions | Expected | Effect |
|---|---|---|---|---|
| S02 (55 bugs on the Guardian's rack, shockwave ready) | shockwave | **guard** | shockwave | New miss |
| S05 (rack 3 under heavy attack, firewall ready) | firewall | **guard** | firewall / guard | Still OK |
| S11 (rack 2 attacked by 20, shockwave cooling) | firewall | **guard** | guard / firewall | Still OK |

Scored against `expected`: **14/15 with one question, 13/15 with two**. Both pass the gate. Pick totals over 500 calls: `guard` doubles (100 → 201), while `shockwave` (68 → 34) and `firewall` (134 → 67) halve.

Our read: the threat question primes the model toward defending. The threat answer also leans "high" (203 of 500). **Decision: keep `DECISION_ASK_THREAT=false`.** The threat level keeps coming from AI-5c. This is good article material, because a "free" extra question still has a cost.

Two-question raw sample (first call): `threat_level` has the same shape as `next_move` (`choice`, `confidence`, `probabilities`). Usage went to 734 input and 2 output tokens.

## Still open

- **OQ-8** rate limits and pricing: read them off the Foundry deployment page (issue #1).
- **Phase 4 DoD**: play one Decision round on the cloud deploy. That depends on the Azure deploy (#12).
- Rerun `home-2tps` at the venue before relying on 500 ms there.
