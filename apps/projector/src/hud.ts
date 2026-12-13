/**
 * HUD scale. The panels in index.html are laid out for a 1920x1080 window; --k scales them
 * (CSS transform from their pinned corner) so they take the same share of the screen at any size.
 * That keeps the camera auto-fit in framing.ts working below 1600x900, where fixed-px panels left no room.
 */
export const DESIGN_W = 1920;
export const DESIGN_H = 1080;
/** Below this the text gets too small to read on a laptop; the camera fit falls back instead. */
export const MIN_SCALE = 0.5;

/** The HUD scale for a window: the tighter of width and height against 1920x1080, never under MIN_SCALE. */
export function hudScale(w: number, h: number): number {
  return Math.max(MIN_SCALE, Math.min(w / DESIGN_W, h / DESIGN_H));
}

/** Sets --k on the root element for the current window and returns it. */
export function applyHudScale(w = window.innerWidth, h = window.innerHeight): number {
  const k = hudScale(w, h);
  document.documentElement.style.setProperty("--k", String(k));
  return k;
}
