# Run notes: bench 2026-12-13

- Code: commit `b2f6bfe`, tagged `bench-2026-12-13`. Balance constants are unchanged from then to this PR (later commits touch display, phone assist and Coach only).
- Machine: Ron's Mac, Azure Decision deployment `decision` (Decision 1.1), Entra ID via `az login`. `BRAIN_TICK_MS=500`, `BENCH_CALL_CAP=75000`.
- Time: 14:28–22:37 CST on Dec 13 (8 h 9 min), paused 19:39–20:32 for filming.
- Decision: 64,743 calls, 133 failed (0.2%), 0 invalid rounds. Lockstep took about 370 ms per call end to end.
- Cost: about $1.93 (46.0M input tokens at $0.042 per 1M; output is free). Includes about 580 requests from outside the benchmark on the same deployment.

## Other load on the same Mac or Decision deployment (CST)

| Window | What |
|---|---|
| 16:46–16:57 | Azure provider registration + `infra/deploy.sh` (images built in Azure) |
| 16:57–17:03 | `npm ci` in a separate clone, `cloud-check`, Decision wiring |
| 17:35–17:50 | Two redeploys + checks |
| 19:39–20:32 | Benchmark paused; video filming used ~157 Decision calls |
| 22:24–22:32 | Redeploy, one live round (41 Decision calls), `cloud-check`, during the N=300 realtime block |

Lockstep results don't depend on latency. The realtime rows might, so read the N=300 realtime row with that in mind.

## Reading the results

- Decision beats Random at N=100 and N=300. In lockstep it ties Rules at N=100 (+7 points, CI crosses 0) and loses at N=20 (−18) and N=300 (−19).
- Decision almost never picks `reboot` (0–2% of ticks) while Rules reboots 25–49% of the time. That is the leading hypothesis for the gap, but it hasn't been tested.
- Realtime has 20 rounds per cell, so its win-rate CIs are about ±20 points.
