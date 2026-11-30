/**
 * Small-crowd play (SPEC §4.6, SOLO-*): bot top-up and close calls.
 * Pure rules, so they are tested without a room. Nothing here writes to the sim or touches the brains.
 */
import type { World } from "../sim/world.ts";
import { policyFor, type Policy } from "../sim/bots.ts";

/** How many bots the room should hold (SOLO-1): fill up to the target; each human replaces one bot. */
export const botsWanted = (target: number, humans: number) => Math.max(0, Math.floor(target) - humans);

/**
 * Policies by rank among the bots in the room now (SOLO-3): k bots always get the bench's `mixed`
 * split for k (50% greedy, 30% evasive, 20% wander), whichever seats humans took.
 */
export const policiesByRank = (ids: Iterable<string>) => new Map<string, Policy>([...ids].map((id, i) => [id, policyFor("mixed", i)]));

/** Per-human tracking for close calls. */
export interface NearState { near: boolean; lastAt: number }
export const CLOSE_CALL_COOLDOWN_MS = 3000;
/** At most this many close calls per player per round, so kiting a guarding Guardian can't take over (SOLO-6). */
export const CLOSE_CALL_CAP = 5;

/**
 * A close call (SOLO-6): you came within 1 m of the Guardian's zap range and got back out past 2 m, alive.
 * Returns true once per escape; the cooldown stops jitter at the edge from farming points.
 */
export function closeCallStep(s: NearState, o: { alive: boolean; dist: number; zapRadius: number; now: number }): boolean {
  if (!o.alive) { s.near = false; return false; }
  if (o.dist <= o.zapRadius + 1) { s.near = true; return false; }
  if (s.near && o.dist > o.zapRadius + 2) {
    s.near = false;
    if (o.now - s.lastAt < CLOSE_CALL_COOLDOWN_MS) return false;
    s.lastAt = o.now;
    return true;
  }
  return false;
}

/** Dodged a shockwave: alive, and just outside its radius (within 1 m) when it went off. */
export const dodgedShockwave = (o: { alive: boolean; dist: number; radius: number }) =>
  o.alive && o.dist > o.radius && o.dist <= o.radius + 1;

export type CloseCallKind = "zap" | "shockwave";

/**
 * Close-call tracking for the humans in a room (SOLO-6). Reads the world, never writes it:
 * the room adds the +1 personal point, so the sim and the bench stay untouched.
 */
export class CloseCalls {
  private states = new Map<string, NearState>();
  private counts = new Map<string, number>(); // close calls this round
  private seenBlastAt = -1;

  add(id: string) { this.states.set(id, { near: false, lastAt: -Infinity }); }
  remove(id: string) { this.states.delete(id); this.counts.delete(id); }
  private award(id: string) {
    const n = this.counts.get(id) ?? 0;
    if (n >= CLOSE_CALL_CAP) return false;
    this.counts.set(id, n + 1);
    return true;
  }

  /** A new round respawns everyone far from the Guardian: forget who was near it, or that reads as an escape. */
  newRound() { for (const s of this.states.values()) s.near = false; this.seenBlastAt = -1; this.counts.clear(); }

  /** Every sim step while playing: who just escaped zap range. */
  escapes(w: World): string[] {
    const out: string[] = [], g = w.guardian;
    for (const [id, s] of this.states) {
      const b = w.bugs.get(id);
      if (!b) continue;
      if (closeCallStep(s, { alive: b.alive, dist: Math.hypot(b.x - g.x, b.z - g.z), zapRadius: w.balance.zapRadius, now: w.now }) && this.award(id)) out.push(id);
    }
    return out;
  }

  /**
   * Right after the Guardian acts: who dodged the shockwave it just fired, measured where everyone stood
   * at the blast (a step later, a dashing bug has moved 0.6 m of the 1 m window). Shares the 3 s cooldown.
   */
  dodges(w: World): string[] {
    const g = w.guardian;
    if (g.lastShockwaveAt < 0 || g.lastShockwaveAt === this.seenBlastAt) return [];
    this.seenBlastAt = g.lastShockwaveAt;
    const out: string[] = [];
    for (const [id, s] of this.states) {
      const b = w.bugs.get(id);
      if (!b || w.now - s.lastAt < CLOSE_CALL_COOLDOWN_MS) continue;
      if (!dodgedShockwave({ alive: b.alive, dist: Math.hypot(b.x - g.x, b.z - g.z), radius: w.balance.shockwaveRadius })) continue;
      s.lastAt = w.now;
      if (!this.award(id)) continue;
      out.push(id);
    }
    return out;
  }
}
