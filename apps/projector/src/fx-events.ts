/**
 * Game-feel events for the projector, read from state the projector already gets (no sim change).
 * A bug's own flags tell us what just happened between two frames:
 *   carrying off → on            = pickup
 *   carrying on → off near exit  = delivery
 *   alive on → off               = zapped (and dropped its token if it was carrying)
 * Score is not used: close calls (SOLO-6) also add personal points.
 */
import { EXIT, RACKS } from "@bugswarm/shared";

export interface BugSnap { alive: boolean; carrying: boolean; x: number; z: number }
export type FxKind = "pickup" | "deliver" | "zap" | "zapDrop";

/** A delivery happens within 1.5 m of the exit (G-8); allow for one 20 Hz patch of travel. */
export const DELIVER_NEAR_M = 3;

export function detectEvent(prev: BugSnap | undefined, cur: BugSnap): FxKind | null {
  if (!prev) return null;
  if (prev.alive && !cur.alive) return prev.carrying ? "zapDrop" : "zap";
  if (!prev.alive || !cur.alive) return null;
  if (!prev.carrying && cur.carrying) return "pickup";
  if (prev.carrying && !cur.carrying && Math.hypot(cur.x - EXIT.x, cur.z - EXIT.z) <= DELIVER_NEAR_M) return "deliver";
  return null;
}

/** Index of the rack nearest a point (where a token came from, or where a dropped one goes back, G-9). */
export function nearestRack(x: number, z: number): number {
  let best = 0, bestD = Infinity;
  RACKS.forEach((r, i) => { const d = Math.hypot(r.x - x, r.z - z); if (d < bestD) { bestD = d; best = i; } });
  return best;
}
