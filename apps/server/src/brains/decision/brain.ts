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
import { normaliseScores, type DecisionAnswer } from "./parse.ts";
import { Breaker, CallBudget, shownState } from "./breaker.ts";

/** Per-round numbers for RoundResult and /metrics (NFR-2). */
export class DecisionStats {
  calls = 0;
  failures = 0;
  ticks = 0;
  fallbackTicks = 0;
  latencies: number[] = [];
  lastError = "";
  /** Calls still waiting for an answer, so not yet in failures or latencies. */
  get pending() { return this.calls - this.failures - this.latencies.length; }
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
  /**
   * "One call in flight" for the whole room (AI-9), shared across rounds: a call from a round that was
   * just stopped may still be out when the next round's brain starts.
   */
  gate?: { busy: boolean };
}

const fallbackOf = (view: GuardianView, fallback: Brain): BrainResult =>
  ({ ...(fallback.decide(view) as BrainResult), source: "fallback" });

export function realtimeDecisionBrain(o: RealtimeOpts): RealtimeDecisionBrain {
  const now = o.now ?? Date.now;
  const fallback = rulesBrain();
  const stats = new DecisionStats();
  const gate = o.gate ?? { busy: false };
  let lastLogAt = -Infinity;
  let latest: (DecisionAnswer & { ms: number; snapshotAt: number }) | null = null;

  function startCall(view: GuardianView) {
    if (gate.busy) return;
    if (o.budgets.some((b) => b.exhausted)) return;
    if (!o.breaker.allow()) return;
    o.budgets.forEach((b) => b.use());
    gate.busy = true;
    stats.calls++;
    const snapshotAt = now();
    o.client.call(view).then(
      (ans) => {
        latest = { ...ans, snapshotAt };
        stats.latencies.push(ans.ms);
        o.breaker.success();
      },
      (e: Error) => {
        stats.failures++;
        stats.lastError = e.message;
        o.breaker.failure();
        // Ops visibility (AI-11): which kind of failure trips the breaker. At most one line per 5 s.
        const t = now();
        if (t - lastLogAt >= 5000) {
          lastLogAt = t;
          console.warn(`decision call failed (${(e as { kind?: string }).kind ?? "error"}): ${e.message} [failures ${stats.failures}/${stats.calls}, breaker ${o.breaker.status}]`);
        }
      },
    ).finally(() => { gate.busy = false; });
  }

  return {
    name: "decision",
    stats,
    get inFlight() { return gate.busy; },
    decide(view) {
      stats.ticks++;
      startCall(view);
      const t = now();
      const usable = latest && shownState(o.breaker, o.budgets) === "closed"
        && t - latest.snapshotAt <= 2 * o.brainTickMs
        && view.available_actions.includes(latest.pick);
      if (!usable) { stats.fallbackTicks++; return fallbackOf(view, fallback); }
      const a = latest!;
      // The answer was scored for the actions available when it was asked; some may be blocked now.
      const shown = normaliseScores(a.scores, a.pick, view.available_actions);
      const scoresKind = a.scoresKind === "pickOnly" ? a.scoresKind : shown.scoresKind;
      return { scores: shown.scores, scoresKind, pick: a.pick, threat: a.threat ?? threatFrom(view), source: "decision", latencyMs: Math.round(a.ms) };
    },
  };
}

/** Thrown by lockstep when Decision looks down: stop the bench instead of burning BENCH_CALL_CAP on timeouts. */
export class DecisionUnreachable extends Error {
  constructor(public lastError: string) { super(`Decision failed ${LOCKSTEP_MAX_STREAK} times in a row (last: ${lastError}); stopping the bench`); this.name = "DecisionUnreachable"; }
}
export const LOCKSTEP_MAX_STREAK = 5; // same as the breaker threshold (AI-11)

/**
 * Bench only: waits for each answer. A failure plays Rules for that tick and counts as fallback.
 * `streak` is shared across rounds so an outage stops the whole run, not one round at a time.
 */
export function lockstepDecisionBrain(client: DecisionClient, budget: CallBudget, streak = { n: 0 }): LockstepDecisionBrain {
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
        streak.n = 0;
        stats.latencies.push(a.ms);
        return { scores: a.scores, scoresKind: a.scoresKind, pick: a.pick as Action, threat: a.threat ?? threatFrom(view), source: "decision", latencyMs: Math.round(a.ms) };
      } catch (e) {
        stats.failures++;
        stats.lastError = (e as Error).message;
        if (++streak.n >= LOCKSTEP_MAX_STREAK) throw new DecisionUnreachable(stats.lastError);
        stats.fallbackTicks++;
        return fallbackOf(view, fallback);
      }
    },
  };
}
