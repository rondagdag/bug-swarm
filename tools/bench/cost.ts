/**
 * Cost check before any paid benchmark run (BENCH-7).
 *
 *   npm run cost -w tools/bench                         # plan at 500 ms and 1000 ms ticks
 *   npm run cost -w tools/bench -- --tick 500 --usd-per-1k 0.40
 *
 * calls ≈ rounds × (ROUND_SECONDS × 1000 / BRAIN_TICK_MS). Only Decision cells cost money: Random and
 * Rules run locally. Realtime is an upper bound (one call in flight, so slow answers mean fewer calls).
 */
import { ROUND_SECONDS } from "@bugswarm/shared";

export interface PlanOpts {
  ns?: number[];
  /** BENCH-4: lockstep Decision rounds per N on the mixed mix. */
  lockstepRounds?: number;
  /** BENCH-5: realtime Decision rounds per N. GUESS: the spec says "≥ 20 rounds"; we read it as per N. */
  realtimeRounds?: number;
  seconds?: number;
  brainTickMs?: number;
  /** Head room for retries, a smoke run and re-runs of invalid rounds. GUESS: 10%. */
  margin?: number;
}

export interface PlanRow { mode: "lockstep" | "realtime"; n: number; rounds: number; calls: number }
export interface CostPlan { rows: PlanRow[]; callsPerRound: number; total: number; withMargin: number; recommendedCap: number }

/** BENCH-7 formula, per round. */
export const callsPerRound = (seconds = ROUND_SECONDS, brainTickMs = 500) => Math.ceil((seconds * 1000) / brainTickMs);

export function costPlan(o: PlanOpts = {}): CostPlan {
  const ns = o.ns ?? [20, 100, 300], seconds = o.seconds ?? ROUND_SECONDS, tick = o.brainTickMs ?? 500;
  const per = callsPerRound(seconds, tick), margin = o.margin ?? 0.1;
  const rows: PlanRow[] = [];
  for (const [mode, rounds] of [["lockstep", o.lockstepRounds ?? 100], ["realtime", o.realtimeRounds ?? 20]] as const)
    for (const n of ns) rows.push({ mode, n, rounds, calls: rounds * per });
  const total = rows.reduce((a, r) => a + r.calls, 0), withMargin = Math.ceil(total * (1 + margin));
  // Round the cap up to the next 5,000 so it reads as a deliberate number in .env.
  return { rows, callsPerRound: per, total, withMargin, recommendedCap: Math.ceil(withMargin / 5000) * 5000 };
}

/** Throws if a planned run would go past the cap. Called by the grid before the first paid call. */
export function assertUnderCap(calls: number, cap: number) {
  if (calls > cap) throw new Error(`planned ${calls.toLocaleString()} Decision calls > BENCH_CALL_CAP ${cap.toLocaleString()}; lower the rounds or raise the cap on purpose`);
}

// ---------- CLI ----------
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ticks = arg("tick") ? [Number(arg("tick"))] : [500, 1000];
  const usd = arg("usd-per-1k") ?? process.env.DECISION_USD_PER_1K_CALLS;
  const cap = Number(process.env.BENCH_CALL_CAP ?? 60_000);
  for (const tick of ticks) {
    const p = costPlan({ brainTickMs: tick, lockstepRounds: Number(arg("lockstep-rounds") ?? 100), realtimeRounds: Number(arg("realtime-rounds") ?? 20) });
    console.log(`\nBRAIN_TICK_MS=${tick} · ${ROUND_SECONDS}s rounds · ${p.callsPerRound} calls/round`);
    console.log("mode      N   rounds   calls");
    for (const r of p.rows) console.log(`${r.mode.padEnd(9)}${String(r.n).padStart(4)}${String(r.rounds).padStart(8)}${r.calls.toLocaleString().padStart(9)}`);
    console.log(`total ${p.total.toLocaleString()} · +10% margin ${p.withMargin.toLocaleString()} · recommended BENCH_CALL_CAP=${p.recommendedCap}`);
    console.log(p.withMargin <= cap ? `fits current cap ${cap.toLocaleString()}` : `OVER current cap ${cap.toLocaleString()}: raise BENCH_CALL_CAP or cut rounds`);
    if (usd) console.log(`≈ $${((p.withMargin / 1000) * Number(usd)).toFixed(2)} at $${usd} per 1k calls (price is an input, check the Azure pricing page)`);
    else console.log("price: set DECISION_USD_PER_1K_CALLS (or --usd-per-1k) from the Azure pricing page to see dollars");
  }
}
