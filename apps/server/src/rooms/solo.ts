/**
 * Small-crowd play (SPEC §4.6, SOLO-*): bot top-up and close calls.
 * Pure rules, so they are tested without a room. Nothing here writes to the sim or touches the brains.
 */
import type { World } from "../sim/world.ts";
import { policyFor, type Policy } from "../sim/bots.ts";
import { EXIT, PICKUP_RANGE } from "@bugswarm/shared";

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

// ---------- Rally squad (solo play) ----------
// A human taps RALLY: the nearest free bots follow them for a few seconds and grab at the rack they lead to.
// Live room only. The bench never runs this, and bots go back to their bench policy when the rally ends
// (SOLO-3 holds whenever nobody is rallying).

export const RALLY_MS = 8000;
export const RALLY_COOLDOWN_MS = 12000;
export const RALLY_RADIUS_M = 30; // most of the arena: in a small room the bots have usually scattered to the racks
export const RALLY_MAX_FOLLOWERS = 6;
/** A leader this close to an open rack means "grab here": followers take spots around that rack. */
const RALLY_RACK_M = 6;

export interface Rally { until: number; followers: string[] }

/** The nearest alive, non-carrying bots within RALLY_RADIUS_M that aren't already in someone's squad. */
export function pickFollowers(w: World, leaderId: string, botIds: Iterable<string>, taken: Set<string>): string[] {
  const leader = w.bugs.get(leaderId);
  if (!leader) return [];
  const near: { id: string; d: number }[] = [];
  for (const id of botIds) {
    const b = w.bugs.get(id);
    if (!b || !b.alive || taken.has(id)) continue;
    const d = Math.hypot(b.x - leader.x, b.z - leader.z);
    if (d <= RALLY_RADIUS_M) near.push({ id, d });
  }
  near.sort((a, b) => a.d - b.d || (a.id < b.id ? -1 : 1));
  return near.slice(0, RALLY_MAX_FOLLOWERS).map((n) => n.id);
}

/** Where follower number `slot` should go, and the stick input to get there. */
export function followerInput(w: World, botId: string, leaderId: string, slot: number): { dx: number; dz: number; dash: boolean } {
  const b = w.bugs.get(botId), leader = w.bugs.get(leaderId);
  const still = { dx: 0, dz: 0, dash: false };
  if (!b || !leader) return still;
  if (b.carrying) return go(b, EXIT.x, EXIT.z, 0, false); // got one: run it home like any greedy bot
  // Leader at an open rack: fan out around its south side, inside pickup range, and stand still to grab.
  let target: { x: number; z: number; stop: number } | null = null;
  for (const r of w.racks) {
    if (r.tokens <= 0 || w.now < r.firewalledUntil) continue;
    if (Math.hypot(leader.x - r.x, leader.z - r.z) > RALLY_RACK_M) continue;
    const a = -Math.PI / 2 + (slot - (RALLY_MAX_FOLLOWERS - 1) / 2) * 0.5;
    target = { x: r.x + Math.cos(a) * PICKUP_RANGE * 0.7, z: r.z + Math.sin(a) * PICKUP_RANGE * 0.7, stop: 0.25 };
    break;
  }
  // Otherwise: a loose ring a step behind the leader.
  if (!target) {
    const a = (slot / RALLY_MAX_FOLLOWERS) * Math.PI * 2;
    target = { x: leader.x + Math.cos(a) * 1.6, z: leader.z + Math.sin(a) * 1.6, stop: 0.5 };
  }
  return go(b, target.x, target.z, target.stop, true);
}

function go(b: { x: number; z: number; carrying: boolean }, x: number, z: number, stop: number, dashFar: boolean) {
  const dx = x - b.x, dz = z - b.z, d = Math.hypot(dx, dz);
  if (d <= stop || d === 0) return { dx: 0, dz: 0, dash: false };
  return { dx: dx / d, dz: dz / d, dash: dashFar && !b.carrying && d > 6 };
}
