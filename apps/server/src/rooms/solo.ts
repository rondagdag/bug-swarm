/**
 * Small-crowd play (SPEC §4.6, SOLO-*): bot top-up and close calls.
 * Pure functions, so the rules are tested without a room. Neither touches the sim or the brains.
 */

/** How many bots the room should hold (SOLO-1): fill up to the target; each human replaces one bot. */
export const botsWanted = (target: number, humans: number) => Math.max(0, Math.floor(target) - humans);

/** Per-human tracking for close calls. */
export interface NearState { near: boolean; lastAt: number }
export const CLOSE_CALL_COOLDOWN_MS = 3000;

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
