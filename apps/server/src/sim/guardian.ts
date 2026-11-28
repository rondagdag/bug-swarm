/**
 * The Guardian's five actions (SPEC G-11..G-15) and how it moves. Pure, like world.ts.
 */
import {
  FIREWALL_COOLDOWN, FIREWALL_SECONDS, GUARDIAN_SPEED, SHOCKWAVE_COOLDOWN, zoneOf, type Action,
} from "@bugswarm/shared";
import { attackers, availableActions, zapWithin, type SimRack, type World } from "./world.ts";

/** Phase 2 placeholder until the brains arrive in Phase 3: always guard. */
export function placeholderBrain(_w: World): Action {
  return "guard";
}

/** One-off effects when an action is chosen (G-13, G-14). */
export function applyActionEffects(w: World, action: Action) {
  const g = w.guardian;
  if (action === "shockwave") {
    zapWithin(w, g.x, g.z, w.balance.shockwaveRadius);
    g.shockwaveReadyAt = w.now + SHOCKWAVE_COOLDOWN * 1000;
    g.lastShockwaveAt = w.now;
  } else if (action === "firewall") {
    const r = mostAttackedRack(w);
    r.firewalledUntil = w.now + FIREWALL_SECONDS * 1000;
    g.firewallReadyAt = w.now + FIREWALL_COOLDOWN * 1000;
  }
  if (action !== "reboot") g.rebootCarry = 0;
}

/** If the current action stopped being available mid-tick, fall back to guard (AI-3). */
export function refreshAction(w: World) {
  if (w.guardian.action === "reboot" && !availableActions(w).includes("reboot")) {
    w.guardian.action = "guard";
    w.guardian.rebootCarry = 0;
  }
}

/** Moves the Guardian toward its action's target; reboot stands still and restores tokens (G-15). */
export function moveGuardian(w: World, dtMs: number) {
  const g = w.guardian;
  if (g.action === "reboot") {
    g.rebootCarry += (w.balance.rebootPerSecond * dtMs) / 1000;
    while (g.rebootCarry >= 1 && w.tokensStolen > 0) {
      emptiestRack(w).tokens++;
      w.tokensStolen--;
      g.rebootCarry--;
    }
    return;
  }
  const target = g.action === "hunt" ? huntTarget(w) : guardTarget(w); // shockwave and firewall then guard
  if (!target) return;
  const dx = target.x - g.x, dz = target.z - g.z, d = Math.hypot(dx, dz);
  const stepLen = (GUARDIAN_SPEED * dtMs) / 1000;
  if (d <= stepLen) { g.x = target.x; g.z = target.z; }
  else { g.x += (dx / d) * stepLen; g.z += (dz / d) * stepLen; }
}

/** Centroid of the live bugs in the busiest zone (G-11). */
export function huntTarget(w: World): { x: number; z: number } | null {
  const groups = new Map<string, { n: number; x: number; z: number }>();
  for (const b of w.bugs.values()) {
    if (!b.alive) continue;
    const k = zoneOf(b.x, b.z);
    const s = groups.get(k) ?? { n: 0, x: 0, z: 0 };
    s.n++; s.x += b.x; s.z += b.z;
    groups.set(k, s);
  }
  let best: { n: number; x: number; z: number } | null = null;
  for (const s of groups.values()) if (!best || s.n > best.n) best = s;
  return best ? { x: best.x / best.n, z: best.z / best.n } : null;
}

/** Stand just south of the most-attacked rack, where the bugs come from (G-12). */
export function guardTarget(w: World): { x: number; z: number } {
  const r = mostAttackedRack(w);
  return { x: r.x, z: r.z - 2 };
}

/** Most attackers within ATTACK_RADIUS; ties go to the rack nearest the Guardian. */
export function mostAttackedRack(w: World): SimRack {
  let best = w.racks[0], bestN = -1, bestD = Infinity;
  for (const r of w.racks) {
    const n = attackers(w, r), d = Math.hypot(r.x - w.guardian.x, r.z - w.guardian.z);
    if (n > bestN || (n === bestN && d < bestD)) { best = r; bestN = n; bestD = d; }
  }
  return best;
}

export function emptiestRack(w: World): SimRack {
  return w.racks.reduce((a, r) => (r.tokens / Math.max(1, r.tokensStart) < a.tokens / Math.max(1, a.tokensStart) ? r : a));
}


/** Threat for display, shared by all brains until Decision answers it (AI-5c). */
export function threatLevel(w: World): "low" | "medium" | "high" {
  const kept = w.tokensTotal ? (w.tokensTotal - w.tokensStolen) / w.tokensTotal : 1;
  if (kept < 0.7 || w.racks.some((r) => r.tokensStart > 0 && r.tokens / r.tokensStart < 0.25)) return "high";
  const n = w.bugs.size;
  if (w.racks.some((r) => attackers(w, r) >= Math.max(3, 0.03 * n))) return "medium";
  return "low";
}
