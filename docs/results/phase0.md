# Phase 0 results: Microsoft Decision spike

Source: `tools/latency-test/results-quality-1796012595425.json`, a live quality run against the Foundry deployment (model `microsoft-decision-1.1`) on 2026-11-29 (UTC 2026-11-30 04:23). Questions: `next_move` only. Option set: `OPTION_SET_V1`.

## Summary

| Question | Answer | Status |
|---|---|---|
| OQ-1 Score field | `answers.next_move.probabilities`, a map of action → probability. Also `answers.next_move.confidence` (a single number). Sample: [`docs/decision-response-sample.json`](../decision-response-sample.json) | ✅ Confirmed |
| Quality gate (≥ 11/15) | **14/15** sensible picks; every scenario gave the same pick 3/3 times | ✅ Pass |
| OQ-2 p95 latency | Not measured yet. The quality run hints at it: per-scenario p50 163–204 ms, median 172 ms (S01 397 ms, includes the cold first call) | ⏳ Needs `test:latency` runs |
| OQ-3 2nd question cost | Not measured yet | ⏳ Needs `QUESTIONS=2` run |
| OQ-8 Rate limits, pricing | Not recorded yet. One call used 677 input tokens, 1 output token | ⏳ Needs Foundry portal check |
| `BRAIN_TICK_MS` | Stays at 500 for now. The p50 numbers point there, but the gate is on p95 | ⏳ Fix after the latency runs |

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

## Still to run (needs the Azure key)

```bash
cd tools/latency-test
LABEL=home-raw npm run test:latency
LABEL=home-2tps TICK_MS=500 npm run test:latency
LABEL=home-2tps-2q TICK_MS=500 QUESTIONS=2 npm run test:latency
LABEL=azure-2tps TICK_MS=500 npm run test:latency   # from Azure Cloud Shell, if possible
```

Then fill OQ-2 and OQ-3 above, set `BRAIN_TICK_MS` from the gate table, and play one Decision round on the cloud deploy (Phase 4 DoD).
