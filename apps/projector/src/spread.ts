/**
 * Crowd spacing for the projector (visual only). The sim has no bug-to-bug collision, so a crowd at a
 * rack stacks into one blob. Here each bug gets a small drawn offset that pushes overlapping bugs apart,
 * like people queueing at a counter. The true position never changes, and the offset is capped, so
 * what you see stays within MAX_OFFSET_M of where the sim says the bug is (zaps still read right).
 */
export interface Spot { x: number; z: number; r: number; ox: number; oz: number }

export const MAX_OFFSET_M = 2;
const CELL = 1.2;      // spatial hash cell (m): about two bug diameters
const PUSH = 18;       // how hard overlaps push apart (1/s)
const RETURN = 1.5;    // how fast an offset drifts back to zero once there is room (1/s)

/** Updates each spot's offset (ox, oz) in place. O(n) with a spatial hash, fine for 300 bugs at 60 fps. */
export function spread(spots: Spot[], dt: number) {
  const dtc = Math.min(dt, 0.05);
  const grid = new Map<number, number[]>();
  const key = (cx: number, cz: number) => cx * 4096 + cz;
  // A tiny per-index nudge (golden angle) so bugs on the exact same spot still split in different directions.
  const pos = spots.map((s, i) => [s.x + s.ox + 1e-3 * Math.cos(i * 2.39996), s.z + s.oz + 1e-3 * Math.sin(i * 2.39996)]);
  spots.forEach((_, i) => {
    const k = key(Math.floor(pos[i][0] / CELL), Math.floor(pos[i][1] / CELL));
    const cell = grid.get(k);
    if (cell) cell.push(i); else grid.set(k, [i]);
  });
  const fx = new Float64Array(spots.length), fz = new Float64Array(spots.length);
  spots.forEach((a, i) => {
    const cx = Math.floor(pos[i][0] / CELL), cz = Math.floor(pos[i][1] / CELL);
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (const j of grid.get(key(gx, gz)) ?? []) {
        if (j <= i) continue;
        const b = spots[j];
        let dx = pos[j][0] - pos[i][0], dz = pos[j][1] - pos[i][1];
        const min = a.r + b.r;
        let d = Math.hypot(dx, dz);
        if (d >= min) continue;
        if (d < 1e-6) continue;
        const overlap = (min - Math.min(d, min)) / min; // 0..1
        const ux = dx / d, uz = dz / d;
        fx[i] -= ux * overlap; fz[i] -= uz * overlap;
        fx[j] += ux * overlap; fz[j] += uz * overlap;
      }
    }
  });
  spots.forEach((s, i) => {
    s.ox += fx[i] * PUSH * dtc - s.ox * RETURN * dtc;
    s.oz += fz[i] * PUSH * dtc - s.oz * RETURN * dtc;
    const len = Math.hypot(s.ox, s.oz);
    if (len > MAX_OFFSET_M) { s.ox *= MAX_OFFSET_M / len; s.oz *= MAX_OFFSET_M / len; }
  });
}
