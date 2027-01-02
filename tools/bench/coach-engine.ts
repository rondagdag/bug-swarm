/**
 * The Coach test itself: does the Guardian win more after the Coach rewrites Decision's wording?
 *
 *   1. Practice: each chain starts from v1, plays a round, asks the Coach, approves any valid change, and repeats.
 *   2. Exam: the frozen wordings all play the same new rounds, next to v1, Ron's repair and the Rules brain.
 *
 * It reuses the live game's pieces: the same CoachRequest, the same guardrail (checkProposal) and the same merge
 * (applyProposal). The only stand-in is the presenter, who always approves.
 */
import { OPTION_SET_V1, type RoundResult } from "@bugswarm/shared";
import { applyProposal, MomentTracker, type CoachRequest, type TickSummary } from "../../apps/server/src/coach.ts";
import type { CoachMsg } from "@bugswarm/shared";
import { lockstepDecisionBrain } from "../../apps/server/src/brains/decision/brain.ts";
import type { DecisionClient } from "../../apps/server/src/brains/decision/client.ts";
import type { RoundSummary } from "../../apps/server/src/sim/world.ts";
import { runRound, runRoundLockstep } from "./run.ts";
import { trainSeed, type TestConfig } from "./coach-plan.ts";
import { wordingHash, withWording, type BenchOptionSet } from "./option-sets.ts";
import { roundTokens, sleepUnless, StopRun, type SpendMeter, type StopSignal } from "./spend.ts";
import type { ReviewEvent, RoundEvent, TestStore } from "./coach-store.ts";

/** BENCH-6: a round that fell back to Rules on more than 5% of ticks doesn't count. */
const MAX_FALLBACK = 0.05;
const ZERO = { hunt: 0, guard: 0, shockwave: 0, firewall: 0, reboot: 0 };
export const V1: BenchOptionSet = OPTION_SET_V1;

export const practiceKey = (n: number, chain: number, step: number) => `practice|${n}|${chain}|${step}`;
export const reviewKey = (n: number, chain: number, step: number) => `review|${n}|${chain}|${step}`;
export const examKey = (phase: "exam" | "noise" | "rules", n: number, hash: string, seed: number) => `${phase}|${n}|${hash}|${seed}`;

export interface EngineDeps {
  config: TestConfig; repair: BenchOptionSet; store: TestStore; meter: SpendMeter; stop: StopSignal;
  /** Retries and token counting already built in (spend.ts). */
  client: DecisionClient;
  askCoach: (req: CoachRequest) => Promise<CoachMsg>;
  workers: number;
  log?: (line: string) => void;
  coachRetryMs?: number[];
}
export interface EngineResult { status: "done" | "stopped" | "incomplete"; reason?: string; parked: string[] }

/** Runs at most `size` jobs at once, in the order they were asked for. */
function limiter(size: number) {
  let busy = 0;
  const waiting: (() => void)[] = [];
  return async <T>(job: () => Promise<T>): Promise<T> => {
    if (busy >= size) await new Promise<void>((r) => waiting.push(r)); else busy++;
    try { return await job(); } finally { const next = waiting.shift(); if (next) next(); else busy--; }
  };
}

/** The coached wording after `step` steps of a chain, from what's on disk. Null while the chain isn't that far. */
export function wordingAt(store: TestStore, n: number, chain: number, step: number): BenchOptionSet | null {
  return step === 0 ? V1 : (store.reviews.get(reviewKey(n, chain, step))?.after ?? null);
}

export interface ExamJob { phase: "exam" | "noise"; n: number; seed: number; set: BenchOptionSet; hash: string; key: string }

/** Every exam round still to play. Identical wordings share one set of rounds. Seed by seed, so an early stop leaves fair pairs. */
export function examJobs(d: Pick<EngineDeps, "config" | "repair" | "store">): ExamJob[] {
  const { config: c, store } = d, jobs = new Map<string, ExamJob>();
  const add = (phase: ExamJob["phase"], n: number, seed: number, set: BenchOptionSet | null) => {
    if (!set) return;
    const hash = wordingHash(set), key = examKey(phase, n, hash, seed);
    if (!store.rounds.has(key) && !jobs.has(key)) jobs.set(key, { phase, n, seed, set, hash, key });
  };
  const seeds = Array.from({ length: c.examSeeds }, (_, i) => c.examFirst + i);
  for (const seed of seeds) for (const n of c.ns) {
    add("exam", n, seed, V1);
    add("exam", n, seed, d.repair);
    for (const step of c.examSteps) for (let chain = 1; chain <= c.chains; chain++) add("exam", n, seed, wordingAt(store, n, chain, step));
  }
  for (const seed of seeds) for (const n of c.noiseNs) add("noise", n, seed, V1);
  return [...jobs.values()];
}

/** Decision calls still to make if nothing goes wrong. Chains that haven't finished are counted at their maximum. */
export function roundsLeft(d: Pick<EngineDeps, "config" | "repair" | "store">): { rounds: number; reviews: number } {
  const { config: c, store } = d;
  let practice = 0, reviews = 0, unknown = 0;
  for (const n of c.ns) for (let chain = 1; chain <= c.chains; chain++) {
    for (let step = 1; step <= c.steps; step++) {
      if (!store.rounds.has(practiceKey(n, chain, step))) practice++;
      if (!store.reviews.has(reviewKey(n, chain, step))) reviews++;
    }
    unknown += c.examSteps.filter((s) => !wordingAt(store, n, chain, s)).length;
  }
  return { rounds: practice + unknown * c.examSeeds + examJobs(d).length, reviews };
}

export async function runCoachTest(d: EngineDeps): Promise<EngineResult> {
  const { config: c, store, meter, stop } = d, log = d.log ?? (() => {});
  const slot = limiter(d.workers), parked: string[] = [];
  const t0 = Date.now(), callsAtStart = meter.used;
  let played = 0;

  function checkStop() { if (stop.reason) throw new StopRun(stop.reason); }

  async function play(phase: RoundEvent["phase"], key: string, n: number, seed: number, set: BenchOptionSet, practice?: { step: number }): Promise<RoundEvent> {
    checkStop();
    // A fresh streak per round: one wording that Decision rejects must not end the other workers' rounds.
    const brain = lockstepDecisionBrain(withWording(d.client, set), meter, { n: 0 }), moments = new MomentTracker();
    moments.reset(0);
    const used = { tokens: 0, calls: 0 };
    let sum: RoundSummary | null = null;
    try {
      sum = await roundTokens.run(used, () => runRoundLockstep({ n, seed, mix: "mixed", seconds: c.seconds, brainTickMs: c.tickMs }, brain, (now, view, a) => {
        // Past the cap the brain quietly plays Rules. Here that would fake a result, so drop the round instead.
        if (a.source === "fallback" && meter.exhausted) stop.reason ??= meter.why;
        checkStop();
        moments.push(now, view, a.pick, a.source);
      }));
    } catch (e) {
      if (stop.reason) throw new StopRun(stop.reason);
      if ((e as Error).name !== "DecisionUnreachable") throw e;
      log(`  ${key}: Decision turned down this wording (${brain.stats.lastError}); the round counts as invalid`);
    }
    if (practice && !sum) throw new Error(`Decision turned down the wording (${brain.stats.lastError})`);
    const s = brain.stats, fallbackShare = Math.round(s.fallbackShare * 1000) / 1000, valid = !!sum && s.fallbackShare <= MAX_FALLBACK;
    const event: RoundEvent = {
      type: "round", key, phase, n, seed, hash: wordingHash(set), setId: set.id, valid,
      guardianWon: sum?.guardianWon ?? false, keptPct: sum?.keptPct ?? 0, zaps: sum?.zaps ?? 0, actions: sum?.actionCounts ?? { ...ZERO },
      calls: s.calls, failures: s.failures, fallbackShare, p50Ms: s.pct(50), p95Ms: s.pct(95),
      tokensPerCall: used.calls ? Math.round(used.tokens / used.calls) : null,
    };
    if (practice && sum) {
      event.result = {
        round: practice.step, brain: "decision", optionSet: set.id, n, seed, bots: n,
        tokensTotal: sum.tokensTotal, tokensKept: sum.tokensKept, keptPct: sum.keptPct, guardianWon: sum.guardianWon,
        zaps: sum.zaps, actionCounts: sum.actionCounts, decisionCalls: s.calls, decisionFailures: s.failures, decisionPending: 0,
        decisionP50Ms: s.pct(50), decisionP95Ms: s.pct(95), fallbackShare, valid, topThieves: [],
      };
      event.log = moments.summary(fallbackShare);
    }
    played++;
    return store.add(event);
  }

  async function review(n: number, chain: number, step: number, result: RoundResult, tickLog: TickSummary, history: RoundResult[], before: BenchOptionSet, approvedSoFar: number): Promise<ReviewEvent> {
    const waits = d.coachRetryMs ?? [5000, 20_000];
    for (let i = 0; ; i++) {
      checkStop();
      if (!meter.useReview()) { stop.reason ??= meter.exhausted ? meter.why : `reached the cap of ${meter.reviewCap} Coach reviews (retries count). If the Coach works now, raise it with --review-cap`; checkStop(); }
      try {
        const m = await d.askCoach({ result, history, log: tickLog, optionSet: { id: before.id, instructions: before.instructions, criteria: before.criteria } });
        const after = m.proposal ? applyProposal(before, m.proposal, approvedSoFar + 2) : before;
        return store.add<ReviewEvent>({
          type: "review", key: reviewKey(n, chain, step), n, chain, step, outcome: m.proposal ? "approved" : "no proposal",
          text: m.text, proposal: m.proposal, before, after, trace: m.trace ?? [], model: m.model ?? "", ms: m.ms ?? null,
        });
      } catch (e) {
        if (stop.reason || i >= waits.length) throw e;
        log(`  Coach review ${n} bugs, chain ${chain}, step ${step}: ${(e as Error).message}. Trying again`);
        await sleepUnless(stop, waits[i]!);
      }
    }
  }

  async function practise(n: number, chain: number) {
    let set = V1, approved = 0;
    const history: RoundResult[] = [];
    for (let step = 1; step <= c.steps; step++) {
      const key = practiceKey(n, chain, step);
      const round = store.rounds.get(key) ?? await slot(() => play("practice", key, n, trainSeed(c, n, chain, step), set, { step }));
      if (!round.result || !round.log) throw new Error(`practice round ${step} has no result`);
      const rev = store.reviews.get(reviewKey(n, chain, step)) ?? await review(n, chain, step, round.result, round.log, [...history], set, approved);
      if (rev.outcome === "approved") approved++;
      set = rev.after;
      history.push(round.result);
    }
    log(`practice: ${n} bugs, chain ${chain} done, ${approved} of ${c.steps} reviews changed the wording (${set.id})`);
  }

  /** Waits for every job to settle, so nothing is still spending when this returns. The first stop wins over other errors. */
  async function all(jobs: Promise<unknown>[]) {
    const bad = (await Promise.allSettled(jobs)).filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason as Error);
    const other = bad.find((e) => e.name !== "StopRun");
    if (other) throw other;
    if (bad[0]) throw bad[0];
  }

  try {
    // Rules is free and instant: the reference line on the exam seeds.
    for (const n of c.ns) for (let i = 0; i < c.examSeeds; i++) {
      const seed = c.examFirst + i, key = examKey("rules", n, "rules", seed);
      if (store.rounds.has(key)) continue;
      const r = runRound({ n, seed, mix: "mixed", seconds: c.seconds, brain: "rules", brainTickMs: c.tickMs });
      store.add<RoundEvent>({ type: "round", key, phase: "rules", n, seed, hash: "rules", setId: "rules", valid: true, guardianWon: r.guardianWon, keptPct: r.keptPct, zaps: r.zaps, actions: r.actionCounts, calls: 0, failures: 0, fallbackShare: 0, p50Ms: null, p95Ms: null, tokensPerCall: null });
    }

    const chains = c.ns.flatMap((n) => Array.from({ length: c.chains }, (_, i) => ({ n, chain: i + 1 })));
    await all(chains.map(({ n, chain }) => practise(n, chain).catch((e: Error) => {
      if (stop.reason) throw new StopRun(stop.reason);
      // One stuck chain shouldn't waste the night: the others go on, and a restart tries it again.
      parked.push(`${n} bugs, chain ${chain}: ${e.message}`);
      log(`  practice: ${n} bugs, chain ${chain} is on hold (${e.message})`);
    })));

    const jobs = examJobs(d), total = jobs.length;
    log(`exam: ${total} rounds to play`);
    let done = 0, lastLine = Date.now();
    await all(jobs.map((j) => slot(async () => {
      try { await play(j.phase, j.key, j.n, j.seed, j.set); }
      // An unexpected error stops the other workers too, instead of letting them play on.
      catch (e) { if ((e as Error).name !== "StopRun") stop.reason ??= (e as Error).message; throw e; }
      if (++done === total || Date.now() - lastLine > 60_000) {
        lastLine = Date.now();
        const rate = (meter.used - callsAtStart) / Math.max(1, Date.now() - t0), left = ((total - done) * c.seconds * 1000) / c.tickMs / rate / 60_000;
        log(`exam: ${done}/${total} rounds · ${meter.used.toLocaleString("en-US")} calls · at most $${meter.usd.toFixed(2)} so far${done < total ? ` · about ${Math.ceil(left)} min left` : ""}`);
      }
    })));
  } catch (e) {
    if (!stop.reason) throw e;
    return { status: "stopped", reason: stop.reason, parked };
  } finally {
    meter.save(true);
    log(`played ${played} rounds this time`);
  }
  return parked.length ? { status: "incomplete", reason: `the Coach failed in ${parked.length} practice run(s)`, parked } : { status: "done", parked };
}
