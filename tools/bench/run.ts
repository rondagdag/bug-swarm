/**
 * Headless benchmark (SPEC §10.1, Phase 2 skeleton). Runs the same sim core as the server,
 * with a virtual clock: no network, no waiting.
 *
 *   npm run bench -- --n 20,100,300 --seeds 20 --mix mixed --seconds 90
 *
 *   npm run bench -- --brain random,rules --n 20,100,300 --seeds 50
 *
 *   npm run bench -- --brain decision,rules --n 20 --seeds 5 --fake   # lockstep plumbing check
 *   npm run bench -- --brain decision --n 20 --seeds 5 --fake --option-set tools/bench/option-sets/repair.json   # other wording
 *
 * Brains: guard (fixed baseline), random, rules, and decision in lockstep (BENCH-4: the sim waits for each
 * answer, so we measure choice quality, not latency). Decision needs AZURE_ENDPOINT + DEPLOYMENT_NAME and is
 * capped by BENCH_CALL_CAP; `--fake` points it at a local fake instead (plumbing check, not a result).
 */
import { SIM_STEP_MS, type Action, type GuardianView } from "@bugswarm/shared";
import { guardBrain, randomBrain, rulesBrain, type Brain, type BrainResult } from "../../apps/server/src/brains/brain.ts";
import { buildGuardianView } from "../../apps/server/src/brains/view.ts";
import type { LockstepDecisionBrain, RealtimeDecisionBrain } from "../../apps/server/src/brains/decision/brain.ts";
import {
  addBug, createWorld, seededRng, setGuardianAction, setInput, startRound, step, type RoundSummary, type World,
} from "../../apps/server/src/sim/world.ts";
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
  const brain: Brain = b === "random" ? randomBrain(seededRng((seed ^ 0x85ebca6b) >>> 0)) : b === "guard" ? guardBrain() : rulesBrain();
  return (w) => (brain.decide(buildGuardianView(w)) as BrainResult).pick;
}

/**
 * The round loop, shared by the sync and lockstep runners. It yields the world whenever the brain must pick,
 * and takes the pick back. Same opts in, same summary out (paired seeds, BENCH-2).
 */
function* roundSteps(o: Omit<RunOpts, "brain">): Generator<World, RoundSummary, Action> {
  const w = createWorld(o.seed);
  for (let i = 0; i < o.n; i++) addBug(w, `bot${i}`);
  startRound(w, { seconds: o.seconds, seed: o.seed });
  const brainTick = o.brainTickMs ?? 500, botTick = o.botTickMs ?? 100;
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
    if (t % brainTick === 0) setGuardianAction(w, yield w);
    res = step(w, SIM_STEP_MS);
    t += SIM_STEP_MS;
  }
  return res;
}

/** One full round with a sync brain. */
export function runRound(o: RunOpts): RoundSummary {
  const brain = makeBrain(o.brain ?? "rules", o.seed);
  const g = roundSteps(o);
  let r = g.next();
  while (!r.done) r = g.next(brain(r.value));
  return r.value;
}

/** Sees every tick of a lockstep round: sim time, what the brain saw and what it answered. Throw to abandon the round. */
export type TickWatcher = (now: number, view: GuardianView, answer: BrainResult) => void;

/** One full round in lockstep: the sim waits for every answer (BENCH-4). */
export async function runRoundLockstep(o: Omit<RunOpts, "brain">, brain: LockstepDecisionBrain, watch?: TickWatcher): Promise<RoundSummary> {
  const g = roundSteps(o);
  let r = g.next();
  while (!r.done) {
    const view = buildGuardianView(r.value), answer = await brain.decide(view);
    watch?.(r.value.now, view, answer);
    r = g.next(answer.pick);
  }
  return r.value;
}

/**
 * One round in realtime (BENCH-5): the sim is paced to the wall clock, so Decision answers arrive with
 * their real latency against the virtual clock. Build the brain with `now: () => clock.t`.
 * A 90 s round takes ~90 s of wall time.
 */
export async function runRoundRealtime(o: Omit<RunOpts, "brain">, brain: RealtimeDecisionBrain, clock: { t: number }): Promise<RoundSummary> {
  const g = roundSteps(o);
  const start = performance.now();
  let r = g.next();
  while (!r.done) {
    clock.t = r.value.now;
    const wait = start + r.value.now - performance.now();
    // Always yield to the event loop so finished calls land before this tick reads them.
    await new Promise((res) => setTimeout(res, Math.max(0, wait)));
    r = g.next(brain.decide(buildGuardianView(r.value)).pick);
  }
  return r.value;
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
  return statsOf(Array.from({ length: seeds }, (_, s) => runRound({ ...o, seed: firstSeed + s })), t0);
}

export interface LockstepCell extends CellStats { invalid: number; calls: number; failures: number; p50Ms: number | null; p95Ms: number | null }

/**
 * Decision in lockstep over paired seeds. A round that fell back on > 5% of ticks is invalid:
 * excluded from the stats and counted (BENCH-6).
 */
export async function cellLockstep(o: Omit<RunOpts, "seed" | "brain">, seeds: number, newBrain: () => LockstepDecisionBrain, firstSeed = 1000): Promise<LockstepCell> {
  const t0 = performance.now();
  const valid: RoundSummary[] = [], lat: number[] = [];
  let invalid = 0, calls = 0, failures = 0;
  for (let s = 0; s < seeds; s++) {
    const brain = newBrain();
    const r = await runRoundLockstep({ ...o, seed: firstSeed + s }, brain);
    calls += brain.stats.calls; failures += brain.stats.failures;
    if (brain.stats.fallbackShare > 0.05) invalid++;
    else { valid.push(r); lat.push(...brain.stats.latencies); }
  }
  const sorted = lat.sort((a, b) => a - b), q = (p: number) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]) : null);
  const base = valid.length ? statsOf(valid, t0) : { wins: 0, rounds: 0, winRate: 0, meanKept: 0, ciLow: 0, ciHigh: 0, zaps: 0, ms: 0 };
  // ms/round covers every round played, valid or not.
  return { ...base, ms: (performance.now() - t0) / seeds, invalid, calls, failures, p50Ms: q(0.5), p95Ms: q(0.95) };
}

function statsOf(rs: RoundSummary[], t0: number): CellStats {
  const wins = rs.filter((r) => r.guardianWon).length, n = rs.length, p = wins / n, z = 1.96;
  const den = 1 + (z * z) / n, mid = (p + (z * z) / (2 * n)) / den, half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return {
    wins, rounds: n, winRate: p, ciLow: Math.max(0, mid - half), ciHigh: Math.min(1, mid + half),
    meanKept: rs.reduce((a, r) => a + r.keptPct, 0) / n, zaps: rs.reduce((a, r) => a + r.zaps, 0) / n, ms: (performance.now() - t0) / n,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const ns = arg("n", "20,100,300").split(",").map(Number);
  const brains = arg("brain", "random,rules").split(",") as (BenchBrain | "decision")[];
  const seeds = Number(arg("seeds", "20"));
  const mix = arg("mix", "mixed") as MixName;
  const seconds = Number(arg("seconds", "90"));
  // Decision: one client and one BENCH_CALL_CAP budget for the whole run (AI-12).
  let decision: (() => LockstepDecisionBrain) | null = null, closeFake = () => {};
  if (brains.includes("decision")) {
    const { createDecisionClient } = await import("../../apps/server/src/brains/decision/client.ts");
    const { lockstepDecisionBrain } = await import("../../apps/server/src/brains/decision/brain.ts");
    const { CallBudget } = await import("../../apps/server/src/brains/decision/breaker.ts");
    const useFake = process.argv.includes("--fake");
    let endpoint = process.env.AZURE_ENDPOINT ?? "", deployment = process.env.DEPLOYMENT_NAME ?? "", apiKey = process.env.AZURE_API_KEY || undefined;
    if (useFake) {
      const { startFakeDecision } = await import("../fake-decision/server.ts");
      const f = await startFakeDecision(7097, { latencyMs: 0 });
      closeFake = () => f.server.close();
      endpoint = "http://localhost:7097"; deployment = "fake"; apiKey = undefined;
      console.log("decision: LOCAL FAKE (plumbing check only; its choices are Rules, not a model)\n");
    }
    if (!endpoint || !deployment) { console.error("decision needs AZURE_ENDPOINT and DEPLOYMENT_NAME (or --fake)"); process.exit(1); }
    // Lockstep has no tick deadline, but a hung call still needs an end: 10 s.
    const client = createDecisionClient({ endpoint, deployment, apiKey, timeoutMs: 10_000, tokenProvider: useFake ? async () => ({ token: "fake", expiresOnTimestamp: Date.now() + 3600_000 }) : undefined });
    const budget = new CallBudget(Number(process.env.BENCH_CALL_CAP ?? 75_000)), streak = { n: 0 };
    const setFile = arg("option-set", "");
    const { resolve } = await import("node:path");
    const { loadOptionSet, withWording } = await import("./option-sets.ts");
    const played = setFile ? withWording(client, loadOptionSet(resolve(process.env.INIT_CWD ?? process.cwd(), setFile))) : client;
    if (setFile) console.log(`decision: wording from ${setFile} (${played.optionSetId})\n`);
    decision = () => lockstepDecisionBrain(played, budget, streak);
  }
  console.log(`bench · mix=${mix} · ${seconds}s rounds · ${seeds} paired seeds per cell\n`);
  console.log("brain    N | Guardian wins (95% CI)     | mean kept | zaps/round | ms/round");
  for (const brain of brains) for (const n of ns) {
    if (brain === "decision") {
      let c: LockstepCell;
      try { c = await cellLockstep({ n, mix, seconds }, seeds, decision!); }
      catch (e) {
        if ((e as Error).name !== "DecisionUnreachable") throw e;
        console.error(`\n${(e as Error).message}. Check AZURE_ENDPOINT, DEPLOYMENT_NAME and auth.`);
        closeFake(); process.exit(1);
      }
      const pct = (v: number) => `${Math.round(v * 100)}%`;
      console.log(`decision${String(n).padStart(3)} | ${String(c.wins).padStart(3)}/${c.rounds} ${pct(c.winRate).padStart(4)} (${pct(c.ciLow)}–${pct(c.ciHigh)})`.padEnd(41) +
        `| ${c.meanKept.toFixed(1).padStart(6)}%  | ${c.zaps.toFixed(0).padStart(6)}     | ${c.ms.toFixed(0)}  · ${c.calls} calls, ${c.failures} failed, ${c.invalid} invalid, p50 ${c.p50Ms} ms, p95 ${c.p95Ms} ms`);
      continue;
    }
    const c = cell({ n, mix, seconds, brain }, seeds);
    const pct = (v: number) => `${Math.round(v * 100)}%`;
    console.log(`${brain.padEnd(7)}${String(n).padStart(4)} | ${String(c.wins).padStart(3)}/${seeds} ${pct(c.winRate).padStart(4)} (${pct(c.ciLow)}–${pct(c.ciHigh)})`.padEnd(41) +
      `| ${c.meanKept.toFixed(1).padStart(6)}%  | ${c.zaps.toFixed(0).padStart(6)}     | ${c.ms.toFixed(0)}`);
  }
  closeFake();
}
