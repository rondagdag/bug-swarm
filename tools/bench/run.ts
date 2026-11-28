/**
 * Headless benchmark (SPEC §10.1, Phase 2 skeleton). Runs the same sim core as the server,
 * with a virtual clock: no network, no waiting.
 *
 *   npm run bench -- --n 20,100,300 --seeds 20 --mix mixed --seconds 90
 *
 * Phase 2 plays the placeholder brain (always guard). Phase 3 adds random / rules and the
 * balance sweep; Phase 4 adds Decision in lockstep.
 */
import { SIM_STEP_MS, type Action } from "@bugswarm/shared";
import {
  addBug, createWorld, seededRng, setGuardianAction, setInput, startRound, step, type RoundSummary, type World,
} from "../../apps/server/src/sim/world.ts";
import { placeholderBrain } from "../../apps/server/src/sim/guardian.ts";
import { botContext, botStreams, policyFor, type MixName } from "./policies.ts";

export interface RunOpts {
  n: number; seed: number; mix: MixName; seconds: number;
  brain?: (w: World) => Action; brainTickMs?: number; botTickMs?: number;
}

/** One full round. Same opts in, same summary out (paired seeds, BENCH-2). */
export function runRound(o: RunOpts): RoundSummary {
  const w = createWorld(o.seed);
  for (let i = 0; i < o.n; i++) addBug(w, `bot${i}`);
  startRound(w, { seconds: o.seconds, seed: o.seed });
  const brain = o.brain ?? placeholderBrain, brainTick = o.brainTickMs ?? 500, botTick = o.botTickMs ?? 100;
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const ns = arg("n", "20,100,300").split(",").map(Number);
  const seeds = Number(arg("seeds", "20"));
  const mix = arg("mix", "mixed") as MixName;
  const seconds = Number(arg("seconds", "90"));
  console.log(`bench · brain=placeholder (always guard) · mix=${mix} · ${seconds}s rounds · ${seeds} seeds\n`);
  console.log("   N | Guardian wins | mean kept | min–max kept | zaps/round | ms/round");
  for (const n of ns) {
    const t0 = performance.now();
    const rs = Array.from({ length: seeds }, (_, s) => runRound({ n, seed: 1000 + s, mix, seconds }));
    const ms = (performance.now() - t0) / seeds;
    const wins = rs.filter((r) => r.guardianWon).length;
    const kept = rs.map((r) => r.keptPct);
    const mean = kept.reduce((a, b) => a + b, 0) / kept.length;
    const zaps = rs.reduce((a, r) => a + r.zaps, 0) / rs.length;
    console.log(`${String(n).padStart(4)} | ${String(wins).padStart(4)}/${seeds} (${Math.round((wins / seeds) * 100)}%)`.padEnd(29) +
      `| ${mean.toFixed(1).padStart(6)}%  | ${Math.min(...kept).toFixed(0)}–${Math.max(...kept).toFixed(0)}%`.padEnd(26) +
      `| ${zaps.toFixed(0).padStart(6)}     | ${ms.toFixed(0)}`);
  }
}
