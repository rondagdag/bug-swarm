/**
 * Chase-cam maths for the phone 3D view (#68). Pure, so it is unit-tested without a browser.
 * Heading h: radians, 0 = north (+z, toward the racks), positive turns toward +x (east).
 */

/** Smallest signed angle from a to b. */
export function wrap(a: number): number {
  let d = a % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Goal-facing camera (Ron's playtest, Dec 13: following the walk direction made the view spin).
 * The camera faces your goal: the towers (north) while empty-handed, the exit (south) while carrying.
 * It turns only at that switch, slowly (~1 s), so while you steer the world never rotates.
 */
export function goalHeading(h: number, carrying: boolean, dt: number, rate = 2): number {
  const target = carrying ? Math.PI : 0;
  return wrap(h + wrap(target - h) * (1 - Math.exp(-dt * rate)));
}

/**
 * Stick response for 3D: a small dead zone, and full speed at 60% of the throw, so a short thumb
 * movement already walks at full speed (the sim speed is stick length × 6 m/s). Keeps the direction.
 */
export function stickCurve(x: number, y: number, dead = 0.12, full = 0.6): { x: number; y: number } {
  const len = Math.hypot(x, y);
  if (len <= dead) return { x: 0, y: 0 };
  const k = Math.min(1, (len - dead) / (full - dead)) / len;
  return { x: x * k, y: y * k };
}

/**
 * Joystick (x right, y up, each -1..1) relative to heading `h` → world input { dx, dz }.
 * Stick up = forward from where the camera looks. The server still gets plain world { dx, dz } (NET-8).
 */
export function stickToWorld(x: number, y: number, h: number): { dx: number; dz: number } {
  const s = Math.sin(h), c = Math.cos(h);
  return { dx: x * c + y * s, dz: -x * s + y * c };
}

/** A world direction (dx, dz) as a screen angle in degrees, clockwise from up, for a camera heading `h`. */
export function screenDeg(dx: number, dz: number, h: number): number {
  return (wrap(Math.atan2(dx, dz) - h) * 180) / Math.PI;
}
