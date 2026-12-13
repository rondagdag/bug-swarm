/**
 * Camera framing that keeps the whole arena clear of the fixed HUD panels.
 *
 * The HUD panels are laid out for 1920×1080 and scaled with the window (hud.ts), like the arena.
 * Before that they were fixed CSS pixels, and on a 16:9 projector the bottom-left "Guardian's options"
 * panel covered the near-left corner, including part of the spawn line (humans spawned under it at 1600×900).
 * We fix the view, not the sim: moving the spawn line would change the bench and balance.
 *
 * fitCamera() pans the camera over the ground and, only if panning is not enough, pulls it back,
 * until every point on the arena's edge is on screen and outside every reserved box.
 */
import type { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";
import { ARENA_HALF } from "@bugswarm/shared";
import { hudScale } from "./hud.ts";

export interface Box { left: number; top: number; right: number; bottom: number }

/**
 * Smallest boxes the HUD panels take, from apps/projector/index.html, in 1920×1080 design px times
 * the HUD scale k. Used when a panel is hidden, so the camera doesn't jump when it appears.
 */
const MIN_BOX = {
  // #brainPanel: 600 px + padding, five 40 px bars + header, 20 px from the bottom-left.
  // The lobby's #howto (640 px + padding) takes the same corner and is a little wider, so this covers both.
  brainPanel: (w: number, h: number, k: number): Box => ({ left: 0, top: h - 330 * k, right: 712 * k, bottom: h }),
  // #join: 260 px QR + padding and text, 20 px from the top-right.
  join: (w: number, _h: number, k: number): Box => ({ left: w - 330 * k, top: 0, right: w, bottom: 400 * k }),
};

const MARGIN = 16;          // px kept between the arena edge and a panel
const BASE_RADIUS = 60;     // the original framing
const MAX_RADIUS = 84;
const MAX_PAN = 20;         // metres the target may move sideways
const MAX_PAN_Z = 6;        // metres it may move toward or away from the camera

/** Points every 2 m along the arena's edge, on the ground. */
function edgePoints(): Vector3[] {
  const pts: Vector3[] = [];
  for (let v = -ARENA_HALF; v <= ARENA_HALF; v += 2) {
    pts.push(new Vector3(v, 0, -ARENA_HALF), new Vector3(v, 0, ARENA_HALF), new Vector3(-ARENA_HALF, 0, v), new Vector3(ARENA_HALF, 0, v));
  }
  return pts;
}
const EDGE = edgePoints();

/** Union of the live rect (when the panel is shown) and its minimum box, so the camera doesn't jump when a panel appears. */
export function reservedBoxes(w: number, h: number): Box[] {
  const k = hudScale(w, h);
  return (Object.keys(MIN_BOX) as (keyof typeof MIN_BOX)[]).map((id) => {
    const min = MIN_BOX[id](w, h, k);
    const r = document.getElementById(id)?.getBoundingClientRect();
    if (!r || r.width === 0) return min;
    return { left: Math.min(min.left, r.left), top: Math.min(min.top, r.top), right: Math.max(min.right, r.right), bottom: Math.max(min.bottom, r.bottom) };
  });
}

/** How many edge points are off screen or under a panel for the camera as it is now. */
function violations(camera: ArcRotateCamera, w: number, h: number, boxes: Box[]): number {
  const m = camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
  const vp = camera.viewport.toGlobal(w, h);
  let bad = 0;
  for (const p of EDGE) {
    const s = Vector3.Project(p, Matrix.Identity(), m, vp);
    if (s.x < MARGIN || s.y < MARGIN || s.x > w - MARGIN || s.y > h - MARGIN) { bad++; continue; }
    if (boxes.some((b) => s.x > b.left - MARGIN && s.x < b.right + MARGIN && s.y > b.top - MARGIN && s.y < b.bottom + MARGIN)) bad++;
  }
  return bad;
}

/** Moves the target on the ground, keeping alpha, beta and radius (a plain setTarget would rebuild them). */
function aim(camera: ArcRotateCamera, base: Vector3, panX: number, panZ: number) {
  camera.setTarget(base.add(new Vector3(panX, 0, panZ)), false, true, true);
}

/** 0, +s, -s, +2s, -2s ... up to ±max, so the smallest move is tried first. */
function steps(max: number, step: number): number[] {
  const out = [0];
  for (let v = step; v <= max + 1e-9; v += step) out.push(v, -v);
  return out;
}
const PAN_X = steps(MAX_PAN, 0.5);
const PAN_Z = steps(MAX_PAN_Z, 1);

export interface Framing { radius: number; panX: number; panZ: number; covered: number }

/**
 * Pans, then zooms out, until the arena clears the panels; the closest camera that fits wins.
 * If nothing fits (only below the HUD's minimum scale, or a very tall or wide window), it keeps the original framing:
 * any other compromise tested worse (it pushed the exit under the options panel).
 * Runs on load and on resize only.
 */
export function fitCamera(camera: ArcRotateCamera, w: number, h: number, boxes: Box[], baseTarget: Vector3): Framing {
  for (let radius = BASE_RADIUS; radius <= MAX_RADIUS; radius += 2) {
    camera.radius = radius;
    for (const panZ of PAN_Z) for (const panX of PAN_X) {
      aim(camera, baseTarget, panX, panZ);
      if (violations(camera, w, h, boxes) === 0) return { radius, panX, panZ, covered: 0 };
    }
  }
  camera.radius = BASE_RADIUS;
  aim(camera, baseTarget, 0, 0);
  return { radius: BASE_RADIUS, panX: 0, panZ: 0, covered: violations(camera, w, h, boxes) };
}
