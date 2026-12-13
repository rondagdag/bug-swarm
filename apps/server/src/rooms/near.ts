/**
 * Interest filter for the phone 3D view (#68). A phone in 3D mode gets its own bug, the Guardian,
 * the racks, and only the bugs near it, so 300 phones don't each get the whole arena.
 * Pure: the room calls this a few times a second and applies the difference to the phone's StateView.
 */
export interface NearOpts {
  /** Most other bugs in view. */
  k: number;
  /** A bug comes into view inside this radius (m)... */
  rIn: number;
  /** ...and leaves only past this one (hysteresis, so edge bugs don't flicker in and out). */
  rOut: number;
}

export const NEAR_DEFAULT: NearOpts = { k: 24, rIn: 14, rOut: 17 };

export interface Spot { id: string; x: number; z: number }

/**
 * Which bugs the phone `me` should see. `current` is what it sees now (for hysteresis).
 * Always includes `me` itself. Bugs already in view stay while inside `rOut`; new ones need `rIn`.
 * Over `k`, the nearest win.
 */
export function pickNear(me: Spot, bugs: Iterable<Spot>, current: ReadonlySet<string>, o: NearOpts = NEAR_DEFAULT): Set<string> {
  const cand: { id: string; d: number }[] = [];
  for (const b of bugs) {
    if (b.id === me.id) continue;
    const d = Math.hypot(b.x - me.x, b.z - me.z);
    if (d <= (current.has(b.id) ? o.rOut : o.rIn)) cand.push({ id: b.id, d });
  }
  cand.sort((a, b) => a.d - b.d);
  const out = new Set<string>([me.id]);
  for (let i = 0; i < cand.length && i < o.k; i++) out.add(cand[i].id);
  return out;
}

/** What to add to and remove from a view to go from `current` to `next`. */
export function viewDiff(current: ReadonlySet<string>, next: ReadonlySet<string>): { add: string[]; remove: string[] } {
  const add: string[] = [], remove: string[] = [];
  for (const id of next) if (!current.has(id)) add.push(id);
  for (const id of current) if (!next.has(id)) remove.push(id);
  return { add, remove };
}
