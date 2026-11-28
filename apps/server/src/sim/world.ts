/**
 * Simulation core (SPEC ARCH-3). Pure: no Colyseus, no network, no Date.now().
 * Phase 1 scope: bug movement and dash. Tokens, zaps and the Guardian arrive in Phase 2.
 */
import {
  ARENA_HALF, BUG_SPEED, BUG_DASH_SPEED, DASH_SECONDS, DASH_COOLDOWN_SECONDS, SPAWN_Z, GUARDIAN_START,
} from "@bugswarm/shared";

export interface SimBug {
  id: string;
  x: number; z: number;
  dx: number; dz: number;          // last input, unit-length or less
  dashUntil: number;               // sim ms
  dashReadyAt: number;             // sim ms
  carrying: boolean;
}

export interface World {
  now: number;                     // sim ms since creation
  bugs: Map<string, SimBug>;
  guardian: { x: number; z: number };
}

export function createWorld(): World {
  return { now: 0, bugs: new Map(), guardian: { ...GUARDIAN_START } };
}

/** Spawn point along the south edge (G-2). `rng` returns [0, 1). */
export function spawnPoint(rng: () => number) {
  return { x: (rng() * 2 - 1) * (ARENA_HALF - 2), z: SPAWN_Z + (rng() * 2 - 1) };
}

export function addBug(w: World, id: string, rng: () => number): SimBug {
  const p = spawnPoint(rng);
  const bug: SimBug = { id, x: p.x, z: p.z, dx: 0, dz: 0, dashUntil: 0, dashReadyAt: 0, carrying: false };
  w.bugs.set(id, bug);
  return bug;
}

export function setInput(w: World, id: string, dx: number, dz: number, dash: boolean) {
  const b = w.bugs.get(id);
  if (!b) return;
  b.dx = dx;
  b.dz = dz;
  if (dash && !b.carrying && w.now >= b.dashReadyAt) {
    b.dashUntil = w.now + DASH_SECONDS * 1000;
    b.dashReadyAt = w.now + DASH_COOLDOWN_SECONDS * 1000;
  }
}

const clamp = (v: number) => Math.max(-ARENA_HALF, Math.min(ARENA_HALF, v));

/** Advance the world by dtMs (G-5, G-6, G-10). */
export function step(w: World, dtMs: number) {
  const t = w.now;
  w.now += dtMs;
  for (const b of w.bugs.values()) {
    // A step that crosses dashUntil moves at dash speed only for the dash's remaining time.
    const dashMs = Math.max(0, Math.min(dtMs, b.dashUntil - t));
    const dist = (dashMs * BUG_DASH_SPEED + (dtMs - dashMs) * BUG_SPEED) / 1000;
    b.x = clamp(b.x + b.dx * dist);
    b.z = clamp(b.z + b.dz * dist);
  }
}

/** Small seeded RNG (mulberry32) so tests and the bench are reproducible. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
