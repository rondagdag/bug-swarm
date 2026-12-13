/**
 * Phone guide arrow (big-room play): where should this bug go next?
 * Not carrying -> the nearest rack that has tokens and isn't firewalled. Carrying -> the exit.
 * Reads the world, never writes it, so the sim and the bench stay untouched.
 */
import { EXIT } from "@bugswarm/shared";
import type { World } from "../sim/world.ts";

/** Unit direction (x east, z north) and distance in metres. */
export interface Aim { x: number; z: number; d: number; to: "rack" | "exit" }

export function aimFor(w: World, id: string): Aim | null {
  const b = w.bugs.get(id);
  if (!b || !b.alive || w.phase !== "playing") return null;
  let tx: number, tz: number, to: Aim["to"];
  if (b.carrying) { tx = EXIT.x; tz = EXIT.z; to = "exit"; }
  else {
    let best: { x: number; z: number; d: number } | null = null;
    for (const r of w.racks) {
      if (r.tokens <= 0 || w.now < r.firewalledUntil) continue;
      const d = Math.hypot(r.x - b.x, r.z - b.z);
      if (!best || d < best.d) best = { x: r.x, z: r.z, d };
    }
    if (!best) return null;
    tx = best.x; tz = best.z; to = "rack";
  }
  const dx = tx - b.x, dz = tz - b.z, d = Math.hypot(dx, dz);
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return d < 1e-6 ? { x: 0, z: 0, d: 0, to } : { x: r2(dx / d), z: r2(dz / d), d: Math.round(d * 10) / 10, to };
}
