/**
 * One spending limit for the whole Coach test: every worker, both phases, and every restart share it.
 * It counts calls and real tokens, saves them to disk as it goes, and stops the run at whichever cap comes first.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { CallBudget } from "../../apps/server/src/brains/decision/breaker.ts";
import type { DecisionClient, DecisionError } from "../../apps/server/src/brains/decision/client.ts";
import { PRICE, REVIEW_CAP } from "./coach-plan.ts";

const SAVE_EVERY = 25;

interface Saved { calls: number; measured: number; tokens: number; reviews: number; clean: boolean }

export class SpendMeter extends CallBudget {
  /** Calls that reported their tokens, and how many they reported. */
  measured = 0;
  tokens = 0;
  reviews = 0;
  constructor(cap: number, public usdCap: number, private file?: string, readonly reviewCap = REVIEW_CAP) {
    super(cap);
    if (!Number.isFinite(usdCap) || usdCap <= 0) throw new Error(`the dollar cap must be above 0 (got ${usdCap})`);
    if (file && existsSync(file)) {
      const s = JSON.parse(readFileSync(file, "utf8")) as Saved;
      // Killed without a goodbye: up to SAVE_EVERY calls are missing from the file, so charge them all.
      this.used = s.calls + (s.clean ? 0 : SAVE_EVERY);
      this.measured = s.measured; this.tokens = s.tokens; this.reviews = s.reviews;
    }
  }
  get decisionUsd() { return ((this.tokens + (this.used - this.measured) * PRICE.worstTokens) * PRICE.decisionPer1M) / 1e6; }
  /** Upper bound so far: unreported calls and every Coach review are charged at their worst case. */
  get usd() { return this.decisionUsd + this.reviews * PRICE.reviewMax; }
  get tokensPerCall() { return this.measured ? this.tokens / this.measured : null; }
  override get exhausted() { return super.exhausted || this.usd >= this.usdCap; }
  get why() {
    return super.exhausted ? `reached the cap of ${this.cap.toLocaleString("en-US")} Decision calls` : `reached the $${this.usdCap.toFixed(2)} cap`;
  }
  override use() { super.use(); if (this.used % SAVE_EVERY === 0) this.save(false); }
  addTokens(t: number) { this.measured++; this.tokens += t; }
  /** Call before each Coach review, retries included. False = no reviews left. */
  useReview(): boolean {
    if (this.reviews >= this.reviewCap || this.exhausted) return false;
    this.reviews++; this.save(false);
    return true;
  }
  save(clean: boolean) {
    if (!this.file) return;
    const s: Saved = { calls: this.used, measured: this.measured, tokens: this.tokens, reviews: this.reviews, clean };
    writeFileSync(`${this.file}.tmp`, JSON.stringify(s));
    renameSync(`${this.file}.tmp`, this.file); // never leaves a half-written file behind
  }
}

// ---------- token counting ----------
/** Tokens used by the round that is making the current call. */
export const roundTokens = new AsyncLocalStorage<{ tokens: number; calls: number }>();

/** fetch that reads `usage.input_tokens` from each Decision answer on its way through. */
export function meteredFetch(meter: SpendMeter, impl: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const res = await impl(input, init);
    if (!res.ok) return res;
    const body = await res.text();
    try {
      const t = (JSON.parse(body) as { usage?: { input_tokens?: unknown } }).usage?.input_tokens;
      if (typeof t === "number" && t > 0) {
        meter.addTokens(t);
        const round = roundTokens.getStore();
        if (round) { round.tokens += t; round.calls++; }
      }
    } catch { /* not JSON: the client reports it, and the call stays charged at the worst case */ }
    return new Response(body, { status: res.status, headers: { "content-type": "application/json" } });
  };
}

// ---------- stopping and retrying ----------
/** Shared by all workers: once there's a reason, every round stops at its next tick. */
export interface StopSignal { reason: string | null }
export class StopRun extends Error { constructor(reason: string) { super(reason); this.name = "StopRun"; } }

/** About four minutes in total: enough for a rate-limit window, a Wi-Fi drop or a laptop waking up. */
export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000, 60_000, 60_000, 60_000];

export interface SturdyOpts { meter: SpendMeter; stop: StopSignal; delaysMs?: number[]; sleep?: (ms: number) => Promise<void>; onRetry?: (e: DecisionError) => void }

export async function sleepUnless(stop: StopSignal, ms: number) {
  for (const end = Date.now() + ms; !stop.reason && Date.now() < end;) await new Promise((r) => setTimeout(r, Math.min(250, Math.max(1, end - Date.now()))));
}

/**
 * The plain client never retries: in the live game a late answer is useless. In the bench it would swap in a Rules
 * move and spoil the round, so wait and ask again. Retries count against the caps like any other call.
 */
export function sturdyClient(base: DecisionClient, o: SturdyOpts): DecisionClient {
  const delays = o.delaysMs ?? RETRY_DELAYS_MS, sleep = o.sleep ?? ((ms: number) => sleepUnless(o.stop, ms));
  return {
    optionSetId: base.optionSetId,
    async call(view, set) {
      for (let i = 0; ; i++) {
        try { return await base.call(view, set); }
        catch (err) {
          const e = err as DecisionError, s = e.status ?? 0;
          // Signed out, no role or a wrong name: waiting rarely helps, so give it two chances.
          const setup = s === 401 || s === 403 || s === 404;
          const passing = setup || e.kind === "timeout" || e.kind === "network" || e.kind === "auth" || s === 408 || s === 429 || s >= 500;
          if (o.stop.reason || !passing) throw e;
          if (i >= (setup ? Math.min(2, delays.length) : delays.length)) {
            o.stop.reason ??= setup || e.kind === "auth"
              ? `Decision refused the sign-in or the address (${e.message}). Run az login, and check AZURE_ENDPOINT and DEPLOYMENT_NAME`
              : `Decision kept failing (${e.message})`;
            throw e;
          }
          o.onRetry?.(e);
          await sleep(delays[i]! * (0.8 + 0.4 * Math.random()));
          if (o.stop.reason || o.meter.exhausted) throw e;
          o.meter.use();
        }
      }
    },
  };
}
