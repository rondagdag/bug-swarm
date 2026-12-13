/**
 * One colour per Guardian move. The robot's visor, chest core and belt, its move effect, its move tag
 * and the thought bubble all use these, so the crowd learns "red = hunting" in a round or two.
 * Picked to stay apart for the common colour-vision types (blue / red-orange / yellow / green / orange
 * are told apart by brightness as well as hue), and all read on the dark arena.
 */
import type { Action } from "@bugswarm/shared";

export const ACTION_COLOR: Record<Action, string> = {
  guard: "#56B4E9",     // 🛡 blue shield dome at a tower
  hunt: "#FF4D4D",      // 🎯 red searchlight
  shockwave: "#F0E442", // 💥 yellow blast ring
  firewall: "#FF8C1A",  // 🔥 orange wall around a tower
  reboot: "#3DDC84",    // 🔧 green repair beams
};

export const ACTION_ICON: Record<Action, string> = {
  guard: "🛡", hunt: "🎯", shockwave: "💥", firewall: "🔥", reboot: "🔧",
};

export function actionColor(a: string): string {
  return ACTION_COLOR[a as Action] ?? "#f4f4f5";
}

/** The move tag under the Guardian's feet, e.g. "🎯 HUNT". */
export function actionTag(a: string): string {
  const icon = ACTION_ICON[a as Action];
  return icon ? `${icon} ${a.toUpperCase()}` : a.toUpperCase();
}
