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

- **The current default cap (60,000) is too small for the full plan at a 500 ms tick.** The grid refuses to start a run that is over the cap, so nothing is wasted; it just won't run.
- Realtime is an upper bound: one call in flight, so if p95 latency is above the tick, fewer calls go out.
- `BRAIN_TICK_MS` is still open until the live Azure Decision round (Phase 0/4). That choice halves or doubles the bill.

## Guesses to confirm (Ron)

1. **Realtime rounds per N.** BENCH-5 says "≥ 20 rounds"; this plan reads it as 20 per N (60 total). If it means 20 total, realtime drops to 3,600 calls.
2. **10% margin** for a smoke run, retries and re-running invalid rounds.
3. **Price per call is not in the repo.** The cost tool takes it as an input. Check the Foundry pricing page for the Decision deployment and plug it in.
4. **Realtime validity rule.** Fallback is the effect realtime measures, so it can't make a round invalid. The grid marks a realtime round invalid when more than 5% of its calls failed (an outage, not latency).
