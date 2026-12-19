/**
 * Switchable skins. "holiday" = Glitches of Christmas: our own grumpy green glitch critters in Santa hats
 * steal wrapped presents from present-stack towers guarded by a Santa-bot, in the snow.
 * Turn it on with ?theme=holiday or the H key (any viewer, not only the presenter). Draw only.
 */
export type Theme = "classic" | "holiday";

export function themeFromUrl(search = location.search): Theme {
  return new URLSearchParams(search).get("theme") === "holiday" ? "holiday" : "classic";
}

let current: Theme = typeof location !== "undefined" ? themeFromUrl() : "classic";
const listeners = new Set<(t: Theme) => void>();

export const getTheme = () => current;

export function setTheme(t: Theme) {
  if (t === current) return;
  current = t;
  document.body.dataset.theme = t;
  for (const f of listeners) f(t);
}

export const toggleTheme = () => setTheme(current === "holiday" ? "classic" : "holiday");

/** Calls `f` now and on every change. */
export function onTheme(f: (t: Theme) => void) {
  listeners.add(f);
  f(current);
}

if (typeof document !== "undefined") document.body.dataset.theme = current;
