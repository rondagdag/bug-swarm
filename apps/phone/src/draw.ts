/**
 * Draw-only helpers for the phone 3D view (#68). The sim has no tower collision: a rack is a point,
 * and you grab within PICKUP_RANGE (1.5 m) of it, which is inside the drawn tower. So the 3D view
 * draws a bug standing at the tower's face instead of inside it. The sim and the server are unchanged.
 */
import { TOWER_SCALE } from "../../projector/src/models.ts";

/** Tower footprint half-sizes (m) plus a bug's radius, from the cabinet in models.ts (2.8 × 1.8 base, scaled). */
export const TOWER_HX = 1.4 * TOWER_SCALE + 0.45;
export const TOWER_HZ = 0.9 * TOWER_SCALE + 0.45;

/**
 * If (x, z) is inside a tower's footprint, the nearest spot on its edge, pushed straight out from the
 * centre (a bug dead centre goes to the front face, -z, where the lights are). Otherwise null.
 */
export function outOfTower(x: number, z: number, racks: readonly { x: number; z: number }[]): { x: number; z: number } | null {
  for (const r of racks) {
    const dx = x - r.x, dz = z - r.z;
    if (Math.abs(dx) >= TOWER_HX || Math.abs(dz) >= TOWER_HZ) continue;
    if (Math.hypot(dx, dz) < 1e-3) return { x: r.x, z: r.z - TOWER_HZ };
    const t = Math.min(TOWER_HX / Math.max(Math.abs(dx), 1e-6), TOWER_HZ / Math.max(Math.abs(dz), 1e-6));
    return { x: r.x + dx * t, z: r.z + dz * t };
  }
  return null;
}

/** Distance from point (px, pz) to the segment a→b on the ground. */
export function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const vx = bx - ax, vz = bz - az, len2 = vx * vx + vz * vz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / len2)) : 0;
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}

/** True when a tower stands between the camera and your bug, so the view should look over or through it. */
export function towerBlocks(cam: { x: number; z: number }, bug: { x: number; z: number }, r: { x: number; z: number }): boolean {
  // Only towers on the camera's side of the bug; a tower right behind you can't hide you.
  const toBug = Math.hypot(bug.x - cam.x, bug.z - cam.z), toTower = Math.hypot(r.x - cam.x, r.z - cam.z);
  return toTower < toBug + 1 && segDist(r.x, r.z, cam.x, cam.z, bug.x, bug.z) < Math.hypot(TOWER_HX, TOWER_HZ);
}
