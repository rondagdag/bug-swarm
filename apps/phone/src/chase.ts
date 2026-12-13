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
 * Swings the camera heading toward where your bug is walking. Standing still keeps the view,
 * so the world doesn't spin while you wait. `rate` ≈ 1 / seconds to catch up (2.5 → ~0.4 s).
 */
export function chaseHeading(h: number, moveHeading: number, speed: number, dt: number, rate = 2.5): number {
  if (speed < 1) return h;
  return wrap(h + wrap(moveHeading - h) * (1 - Math.exp(-dt * rate)));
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
