/**
 * Circuit breaker (AI-11), budgets (AI-12) and force offline (AI-13).
 * Wall-clock based: Decision calls take real time, even when the sim clock doesn't.
 */
import type { BreakerState } from "@bugswarm/shared";

export interface BreakerOpts { threshold?: number; openMs?: number; now?: () => number }

export class Breaker {
  private state: "closed" | "open" | "half-open" = "closed";
  private failures = 0;
  private openedAt = 0;
  private trialInFlight = false;
  /** Presenter "force offline": open until toggled off. */
  forced = false;
  readonly threshold: number;
  readonly openMs: number;
  private now: () => number;

  constructor(o: BreakerOpts = {}) {
    this.threshold = o.threshold ?? 5;
    this.openMs = o.openMs ?? 10_000;
    this.now = o.now ?? Date.now;
  }

  /** State for the HUD and logs. Doesn't change anything. */
  get status(): "closed" | "open" | "half-open" | "forced" {
    if (this.forced) return "forced";
    if (this.state === "open" && this.now() - this.openedAt >= this.openMs) return "half-open";
    return this.state;
  }

  /** May we start a call now? In half-open, only one trial call at a time. */
  allow(): boolean {
    if (this.forced) return false;
    if (this.state === "open") {
      if (this.now() - this.openedAt < this.openMs) return false;
      this.state = "half-open";
    }
    if (this.state === "half-open") {
      if (this.trialInFlight) return false;
      this.trialInFlight = true;
    }
    return true;
  }

  success() {
    this.failures = 0;
    this.trialInFlight = false;
    this.state = "closed";
  }

  failure() {
    this.trialInFlight = false;
    if (this.state === "half-open") { this.open(); return; }
    if (++this.failures >= this.threshold) this.open();
  }

  private open() {
    this.state = "open";
    this.openedAt = this.now();
    this.failures = 0;
  }
}

/** A call cap. `raise` is the presenter's "B" key. */
export class CallBudget {
  used = 0;
  constructor(public cap: number) {
    // NaN or Infinity would never exhaust, silently removing the paid-call limit.
    if (!Number.isInteger(cap) || cap < 0) throw new Error(`call cap must be a whole number of 0 or more (got ${cap})`);
  }
  get left() { return Math.max(0, this.cap - this.used); }
  get exhausted() { return this.used >= this.cap; }
  use() { this.used++; }
  raise(by: number) { this.cap += by; }
}

/** Per-process daily cap: resets at UTC midnight. */
export class DailyBudget extends CallBudget {
  private day: string;
  constructor(cap: number, private now: () => number = Date.now) {
    super(cap);
    this.day = this.today();
  }
  private today() { return new Date(this.now()).toISOString().slice(0, 10); }
  /** Starts a new day's count after UTC midnight. /metrics calls it so an idle server doesn't show yesterday's count. */
  roll() { const d = this.today(); if (d !== this.day) { this.day = d; this.used = 0; } }
  override get exhausted() { this.roll(); return super.exhausted; }
  override get left() { this.roll(); return super.left; }
  override use() { this.roll(); super.use(); }
}

/** The breaker state shown to people: budget beats everything except a presenter's forced offline. */
export function shownState(b: Breaker, budgets: CallBudget[]): BreakerState {
  if (b.forced) return "forced";
  if (budgets.some((x) => x.exhausted)) return "budget";
  return b.status;
}
