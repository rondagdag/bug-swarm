/**
 * Bot policies (SPEC §10.2). A policy turns the world into one bug's stick input.
 * Shared by the headless bench and the live room's bot teammates (SOLO-1), so solo play runs
 * against the same crowd the balance was measured on.
 * Bots see the true world (humans don't), which is fine: they stand in for a crowd, not a person.
 */
import { EXIT } from "@bugswarm/shared";
import type { SimBug, World } from "./world.ts";

export type PolicyName = "greedy" | "evasive" | "wander";
export interface Input { dx: number; dz: number; dash: boolean }
/**
 * Per-tick context shared by every bot.
 * `rngFor(id)` is that bot's OWN random stream, separate from the world's and from other bots',
 * so a different brain (different zaps and respawns) doesn't change what the other bots decide (BENCH-2).
 * `crowdNearGuardian` is computed once per tick, not once per bot.
 */
export interface BotContext { rngFor: (id: string) => () => number; memory: Map<string, number>; crowdNearGuardian: number }
export type Policy = (w: World, b: SimBug, ctx: BotContext) => Input;

/** Streams keyed by bot id, derived from the round seed. */
export function botStreams(seed: number, make: (s: number) => () => number) {
  const streams = new Map<string, () => number>();
  return (id: string) => {
    let r = streams.get(id);
    if (!r) {
      let h = (seed ^ 0x9e3779b9) >>> 0;
      for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
      r = make(h);
      streams.set(id, r);
    }
    return r;
  };
}

export function botContext(w: World, rngFor: (id: string) => () => number, memory: Map<string, number>): BotContext {
  let crowd = 0;
  for (const o of w.bugs.values())
    if (o.alive && Math.hypot(o.x - w.guardian.x, o.z - w.guardian.z) <= w.balance.shockwaveRadius) crowd++;
  return { rngFor, memory, crowdNearGuardian: crowd };
}

const toward = (b: SimBug, x: number, z: number, stopWithin = 0): Input => {
  const dx = x - b.x, dz = z - b.z, d = Math.hypot(dx, dz);
  if (d <= stopWithin || d === 0) return { dx: 0, dz: 0, dash: false };
  return { dx: dx / d, dz: dz / d, dash: false };
};

/** Nearest rack that still has tokens and isn't locked; stand 1 m south of it to grab. */
function rackGoal(w: World, b: SimBug) {
  let best: { x: number; z: number } | null = null, bd = Infinity;
  for (const r of w.racks) {
    if (r.tokens <= 0 || w.now < r.firewalledUntil) continue;
    const d = Math.hypot(r.x - b.x, r.z - 1 - b.z);
    if (d < bd) { bd = d; best = { x: r.x, z: r.z - 1 }; }
  }
  return best;
}

/** Straight line: nearest open rack, grab, carry to the exit. */
export const greedy: Policy = (w, b) => {
  if (b.carrying) return toward(b, EXIT.x, EXIT.z);
  const g = rackGoal(w, b);
  if (!g) return toward(b, 0, -5, 1); // nothing to take: loiter
  const inp = toward(b, g.x, g.z, 0.4);
  // dash toward the rack when it's still far
  inp.dash = Math.hypot(g.x - b.x, g.z - b.z) > 8;
  return inp;
};

/** Greedy, but keeps clear of the Guardian's zap range and scatters from a crowd near it. */
export const evasive: Policy = (w, b, ctx) => {
  const base = greedy(w, b, ctx);
  const gx = w.guardian.x, gz = w.guardian.z;
  const d = Math.hypot(b.x - gx, b.z - gz);
  const danger = d < w.balance.zapRadius + 1.5 || (ctx.crowdNearGuardian > 5 && d < w.balance.shockwaveRadius + 1);
  if (!danger || d === 0) return base;
  // Step away from the Guardian, keeping some of the goal direction.
  const ax = (b.x - gx) / d, az = (b.z - gz) / d;
  const x = ax * 0.8 + base.dx * 0.2, z = az * 0.8 + base.dz * 0.2, l = Math.hypot(x, z) || 1;
  return { dx: x / l, dz: z / l, dash: !b.carrying };
};

/** Random walk: a new heading about once a second. */
export const wander: Policy = (_w, b, ctx) => {
  let heading = ctx.memory.get(b.id);
  const rng = ctx.rngFor(b.id);
  if (heading === undefined || rng() < 0.1) { heading = rng() * Math.PI * 2; ctx.memory.set(b.id, heading); }
  return { dx: Math.cos(heading), dz: Math.sin(heading), dash: false };
};

export const POLICIES: Record<PolicyName, Policy> = { greedy, evasive, wander };

export type MixName = PolicyName | "mixed";
/** `mixed` = 50% greedy, 30% evasive, 20% wander, assigned by bot index. */
export function policyFor(mix: MixName, index: number): Policy {
  if (mix !== "mixed") return POLICIES[mix];
  const k = index % 10;
  return k < 5 ? greedy : k < 8 ? evasive : wander;
}
