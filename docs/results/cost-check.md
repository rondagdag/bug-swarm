# Benchmark cost check (BENCH-7)

Run it: `npm run cost -w tools/bench` (add `--usd-per-1k <price>` or set `DECISION_USD_PER_1K_CALLS` to see dollars).

Formula: calls ≈ rounds × (ROUND_SECONDS × 1000 / BRAIN_TICK_MS). Only Decision costs money; Random and Rules run locally.

## Planned Decision calls (mixed mix, N = 20 / 100 / 300)

| Run | Rounds per N | Calls at 500 ms tick | Calls at 1000 ms tick |
|---|---|---|---|
| Lockstep (BENCH-4) | 100 | 3 × 18,000 = 54,000 | 3 × 9,000 = 27,000 |
| Realtime (BENCH-5) | 20 | 3 × 3,600 = 10,800 (upper bound) | 3 × 1,800 = 5,400 |
| **Total** | | **64,800** | **32,400** |
| + 10% margin | | 71,280 | 35,640 |
| Recommended `BENCH_CALL_CAP` | | **75,000** | **40,000** |

## What this means

- **Decided (Dec 13): `BRAIN_TICK_MS=500`** (latency runs, PR 57: p95 196–217 ms vs the 400 ms gate), so **`BENCH_CALL_CAP=75000`** (Ron). The old 60,000 default was too small for the full plan.
- The grid refuses to start a run that is over the cap, so nothing is wasted on a plan that can't finish.
- Realtime is an upper bound: one call in flight, so if p95 latency is above the tick, fewer calls go out.

## Guesses to confirm (Ron)

1. **Realtime rounds per N.** BENCH-5 says "≥ 20 rounds"; this plan reads it as 20 per N (60 total). If it means 20 total, realtime drops to 3,600 calls.
2. **10% margin** for a smoke run, retries and re-running invalid rounds.
3. **Price per call.** Microsoft-Decision-1 is $0.042 per 1M input tokens, and output is free ([Neomanex, quoting Microsoft](https://neomanex.com/news/microsoft-decision-1-decision-model-foundry-openrouter-0-042)). Microsoft says 1.1 costs the same as 1 ([GA post](https://commandline.microsoft.com/microsoft-decision-model-ga/)). At ~677 input tokens per call (an estimate; check it against a logged request), that's about **$0.028 per 1k calls**. Full plan with margin (71,280 calls) ≈ **$2.03**; the whole 75k cap ≈ $2.13. Run `npm run cost -w tools/bench -- --usd-per-1k 0.0284`.
4. **Realtime validity rule.** Fallback is the effect realtime measures, so it can't make a round invalid. The grid marks a realtime round invalid when more than 5% of its calls failed (an outage, not latency).
