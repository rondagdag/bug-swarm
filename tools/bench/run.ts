/**
 * Headless benchmark (SPEC §10.1, Phase 2 skeleton). Runs the same sim core as the server,
 * with a virtual clock: no network, no waiting.
 *
 *   npm run bench -- --n 20,100,300 --seeds 20 --mix mixed --seconds 90
 *
 *   npm run bench -- --brain random,rules --n 20,100,300 --seeds 50
 *
 * Brains: guard (fixed baseline), random, rules. Phase 4 adds Decision in lockstep.
 */
import { SIM_STEP_MS, type Action } from "@bugswarm/shared";
import { randomBrain, rulesBrain, type Brain, type BrainResult } from "../../apps/server/src/brains/brain.ts";
import { buildGuardianView } from "../../apps/server/src/brains/view.ts";
import {
  addBug, createWorld, seededRng, setGuardianAction, setInput, startRound, step, type RoundSummary, type World,
} from "../../apps/server/src/sim/world.ts";
import { placeholderBrain } from "../../apps/server/src/sim/guardian.ts";
import { botContext, botStreams, policyFor, type MixName } from "./policies.ts";

export type BenchBrain = "guard" | "random" | "rules";
export interface RunOpts {
  n: number; seed: number; mix: MixName; seconds: number;
  /** A named brain, or a raw function (tests). Default: rules. */
  brain?: BenchBrain | ((w: World) => Action); brainTickMs?: number; botTickMs?: number;
}

/** Builds the brain for one round. Random gets its own stream so the bots and spawns stay paired. */
function makeBrain(b: RunOpts["brain"], seed: number): (w: World) => Action {
  if (typeof b === "function") return b;
  if (b === "guard") return placeholderBrain;
  const brain: Brain = b === "random" ? randomBrain(seededRng((seed ^ 0x85ebca6b) >>> 0)) : rulesBrain();
  return (w) => (brain.decide(buildGuardianView(w)) as BrainResult).pick;
}

/** One full round. Same opts in, same summary out (paired seeds, BENCH-2). */
export function runRound(o: RunOpts): RoundSummary {
  const w = createWorld(o.seed);
  for (let i = 0; i < o.n; i++) addBug(w, `bot${i}`);
  startRound(w, { seconds: o.seconds, seed: o.seed });
  const brain = makeBrain(o.brain ?? "rules", o.seed), brainTick = o.brainTickMs ?? 500, botTick = o.botTickMs ?? 100;
  for (const [name, v] of [["brainTickMs", brainTick], ["botTickMs", botTick]] as const)
    if (v <= 0 || v % SIM_STEP_MS !== 0) throw new Error(`${name} must be a positive multiple of ${SIM_STEP_MS} ms (got ${v})`);
  const policies = [...w.bugs.keys()].map((_, i) => policyFor(o.mix, i));
  const memory = new Map<string, number>();
  const rngFor = botStreams(o.seed, seededRng); // one stream per bot (BENCH-2)
  let t = 0, res: RoundSummary | null = null;
  while (!res) {
    if (t % botTick === 0) {
      const ctx = botContext(w, rngFor, memory);
      let i = 0;
      for (const b of w.bugs.values()) {
        const inp = b.alive ? policies[i](w, b, ctx) : { dx: 0, dz: 0, dash: false };
        setInput(w, b.id, inp.dx, inp.dz, inp.dash);
        i++;
      }
    }
    if (t % brainTick === 0) setGuardianAction(w, brain(w));
    res = step(w, SIM_STEP_MS);
    t += SIM_STEP_MS;
  }
  return res;
}

// ---------- CLI ----------
function arg(name: string, def: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}

export interface CellStats { wins: number; rounds: number; winRate: number; meanKept: number; ciLow: number; ciHigh: number; zaps: number; ms: number }

/** Win rate with a 95% Wilson interval (BENCH-6). */
export function cell(o: Omit<RunOpts, "seed">, seeds: number, firstSeed = 1000): CellStats {
  const t0 = performance.now();
  const rs = Array.from({ length: seeds }, (_, s) => runRound({ ...o, seed: firstSeed + s }));
  const wins = rs.filter((r) => r.guardianWon).length, n = rs.length, p = wins / n, z = 1.96;
  const den = 1 + (z * z) / n, mid = (p + (z * z) / (2 * n)) / den, half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return {
    wins, rounds: n, winRate: p, ciLow: Math.max(0, mid - half), ciHigh: Math.min(1, mid + half),
    meanKept: rs.reduce((a, r) => a + r.keptPct, 0) / n, zaps: rs.reduce((a, r) => a + r.zaps, 0) / n, ms: (performance.now() - t0) / n,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ns = arg("n", "20,100,300").split(",").map(Number);
  const brains = arg("brain", "random,rules").split(",") as BenchBrain[];
  const seeds = Number(arg("seeds", "20"));
  const mix = arg("mix", "mixed") as MixName;
  const seconds = Number(arg("seconds", "90"));
  console.log(`bench · mix=${mix} · ${seconds}s rounds · ${seeds} paired seeds per cell\n`);
  console.log("brain    N | Guardian wins (95% CI)     | mean kept | zaps/round | ms/round");
  for (const brain of brains) for (const n of ns) {
    const c = cell({ n, mix, seconds, brain }, seeds);
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    console.log(`${brain.padEnd(7)}${String(n).padStart(4)} | ${String(c.wins).padStart(3)}/${seeds} ${pct(c.winRate).padStart(4)} (${pct(c.ciLow)}–${pct(c.ciHigh)})`.padEnd(41) +
      `| ${c.meanKept.toFixed(1).padStart(6)}%  | ${c.zaps.toFixed(0).padStart(6)}     | ${c.ms.toFixed(0)}`);
  }
}
