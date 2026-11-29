/**
 * Decision brains.
 *  - realtime (AI-9): never blocks the tick. At most one call in flight; each tick uses the latest
 *    completed answer if it's fresh (age from the view's snapshot time) and its pick is still available.
 *    Otherwise Rules plays, labelled "fallback".
 *  - lockstep (BENCH-4): the bench waits for every answer, so it measures choice quality, not latency.
 */
import type { Action, GuardianView } from "@bugswarm/shared";
import { rulesBrain, threatFrom, type Brain, type BrainResult } from "../brain.ts";
import type { DecisionClient } from "./client.ts";
import type { DecisionAnswer } from "./parse.ts";
import { Breaker, CallBudget, shownState } from "./breaker.ts";

/** Per-round numbers for RoundResult and /metrics (NFR-2). */
export class DecisionStats {
  calls = 0;
  failures = 0;
  ticks = 0;
  fallbackTicks = 0;
  latencies: number[] = [];
  lastError = "";
  pct(p: number): number | null {
    if (!this.latencies.length) return null;
    const s = [...this.latencies].sort((a, b) => a - b);
    return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
  }
  get fallbackShare() { return this.ticks ? this.fallbackTicks / this.ticks : 0; }
}

interface DecisionBrainBase {
  name: "decision";
  stats: DecisionStats;
  /** True while a call is waiting for an answer. */
  readonly inFlight: boolean;
}
/** Realtime: answers every tick without waiting (still a Brain). */
export interface RealtimeDecisionBrain extends DecisionBrainBase { decide(view: GuardianView): BrainResult }
/** Lockstep: the caller awaits each answer. */
export interface LockstepDecisionBrain extends DecisionBrainBase { decide(view: GuardianView): Promise<BrainResult> }
export type DecisionBrain = RealtimeDecisionBrain | LockstepDecisionBrain;

export interface RealtimeOpts {
  client: DecisionClient;
  breaker: Breaker;
  /** All must have calls left. Event (per room) and daily (per process) in the server (AI-12). */
  budgets: CallBudget[];
  brainTickMs: number;
  now?: () => number;
  /** Called when a call settles (logging). */
  onSettled?: (r: { ok: boolean; ms: number; error?: string }) => void;
}

const fallbackOf = (view: GuardianView, fallback: Brain): BrainResult =>
  ({ ...(fallback.decide(view) as BrainResult), source: "fallback" });

export function realtimeDecisionBrain(o: RealtimeOpts): RealtimeDecisionBrain {
  const now = o.now ?? Date.now;
  const fallback = rulesBrain();
  const stats = new DecisionStats();
  let inFlight = false;
  let latest: (DecisionAnswer & { ms: number; snapshotAt: number }) | null = null;

  function startCall(view: GuardianView) {
    if (inFlight) return;
    if (o.budgets.some((b) => b.exhausted)) return;
    if (!o.breaker.allow()) return;
    o.budgets.forEach((b) => b.use());
    inFlight = true;
    stats.calls++;
    const snapshotAt = now();
    o.client.call(view).then(
      (ans) => {
        latest = { ...ans, snapshotAt };
        stats.latencies.push(ans.ms);
        o.breaker.success();
        o.onSettled?.({ ok: true, ms: ans.ms });
      },
      (e: Error) => {
        stats.failures++;
        stats.lastError = e.message;
        o.breaker.failure();
        o.onSettled?.({ ok: false, ms: now() - snapshotAt, error: e.message });
      },
    ).finally(() => { inFlight = false; });
  }

  return {
    name: "decision",
    stats,
    get inFlight() { return inFlight; },
    decide(view) {
      stats.ticks++;
      startCall(view);
      const t = now();
      const usable = latest && shownState(o.breaker, o.budgets) !== "forced"
        && t - latest.snapshotAt <= 2 * o.brainTickMs
        && view.available_actions.includes(latest.pick);
      if (!usable) { stats.fallbackTicks++; return fallbackOf(view, fallback); }
      const a = latest!;
      return { scores: a.scores, scoresKind: a.scoresKind, pick: a.pick, threat: a.threat ?? threatFrom(view), source: "decision", latencyMs: Math.round(a.ms) };
    },
  };
}

/** Bench only: waits for each answer. A failure plays Rules for that tick and counts as fallback. */
export function lockstepDecisionBrain(client: DecisionClient, budget: CallBudget): LockstepDecisionBrain {
  const fallback = rulesBrain();
  const stats = new DecisionStats();
  return {
    name: "decision",
    stats,
    inFlight: false,
    async decide(view) {
      stats.ticks++;
      if (budget.exhausted) { stats.fallbackTicks++; return fallbackOf(view, fallback); }
      budget.use();
      stats.calls++;
      try {
        const a = await client.call(view);
        stats.latencies.push(a.ms);
        return { scores: a.scores, scoresKind: a.scoresKind, pick: a.pick as Action, threat: a.threat ?? threatFrom(view), source: "decision", latencyMs: Math.round(a.ms) };
      } catch (e) {
        stats.failures++;
        stats.lastError = (e as Error).message;
        stats.fallbackTicks++;
        return fallbackOf(view, fallback);
      }
    },
  };
}
