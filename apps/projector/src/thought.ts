/**
 * Guardian thought bubble: what the brain is "thinking" this tick, drawn over the Guardian.
 * Pure presentation from state the projector already gets (pHunt..pReboot, pick, available,
 * scoresKind, brainSource). Nothing here changes what the brain picks.
 *
 *  - Decision with odds: its top 3 available moves and their odds, and how sure it is.
 *  - Rules: the one move its if-then list picked (its bars are display-only, so no odds).
 *  - Random: the move it rolled, out of how many.
 *  - Fallback: Decision is offline, so Rules played; say so, so the AI doesn't just look dumb.
 */
import { ACTIONS, type Action } from "@bugswarm/shared";

export interface GuardianLike {
  pHunt: number; pGuard: number; pShockwave: number; pFirewall: number; pReboot: number;
  pick: string; available: string;
  /** Decision's breaker (closed | open | half-open | budget | forced | off). Optional: tests and old replays may leave it out. */
  breaker?: string;
}
export interface ThoughtInput { brain: string; brainSource: string; scoresKind: string; guardian: GuardianLike }
export interface ThoughtRow { action: Action; pct: number; chosen: boolean }
export type Mood = "sure" | "leaning" | "torn" | "rule" | "dice" | "fallback";
export interface Thought { head: string; rows: ThoughtRow[]; mood: Mood }

/** Top of the odds at or above this reads "sure"; below TORN it reads "torn". */
export const SURE = 0.7;
export const TORN = 0.45;
export const TOP_N = 3;

const UP: Record<Action, string> = { hunt: "HUNT", guard: "GUARD", shockwave: "SHOCKWAVE", firewall: "FIREWALL", reboot: "REBOOT" };
export const actionWord = (a: string) => UP[a as Action] ?? a.toUpperCase();

function scoresOf(g: GuardianLike): Record<Action, number> {
  return { hunt: g.pHunt, guard: g.pGuard, shockwave: g.pShockwave, firewall: g.pFirewall, reboot: g.pReboot };
}

export function availableOf(g: GuardianLike): Action[] {
  const set = new Set(String(g.available || "").split(",").filter(Boolean));
  return ACTIONS.filter((a) => set.has(a));
}

/** The top `n` available moves by score, biggest first; the pick wins ties. Percentages are rounded. */
export function topMoves(g: GuardianLike, n = TOP_N): ThoughtRow[] {
  const s = scoresOf(g);
  return availableOf(g)
    .map((a) => ({ action: a, p: s[a] ?? 0 }))
    .sort((x, y) => y.p - x.p || Number(y.action === g.pick) - Number(x.action === g.pick))
    .slice(0, n)
    .map(({ action, p }) => ({ action, pct: Math.round(p * 100), chosen: action === g.pick }));
}

/** A fallback tick while the breaker is closed is a one-tick blip, not an outage (see brains/decision/brain.ts "usable"). */
export const isBlip = (breaker: string | undefined) => breaker === "closed";

export function thoughtFor(t: ThoughtInput): Thought | null {
  const g = t.guardian;
  if (!g || !g.pick) return null;
  const src = t.brainSource || t.brain;
  const pick = actionWord(g.pick);
  const one = (head: string, mood: Mood): Thought => ({ head, rows: [], mood });
  if (src === "fallback") {
    // Breaker closed = nothing failed: the first ticks of a round, or an answer a moment late or for a move that just
    // got blocked. Rules covers that one tick. Only an open breaker, budget, forced offline or no setup is "offline".
    if (isBlip(g.breaker)) return one(`🧠 Decision thinking… · rule says ${pick}`, "rule");
    return one(`⚠️ Decision offline · rule says ${pick}`, "fallback");
  }
  if (src === "random") {
    const n = availableOf(g).length || 1;
    return one(`🎲 Rolled ${pick} · 1 in ${n}`, "dice");
  }
  if (src === "rules" || src === "guard") return one(`📏 Rule says ${pick}`, "rule");
  // Decision. An answer without odds ("pickOnly") gets the same one-liner as Rules, with its own name.
  if (t.scoresKind !== "probs") return one(`🧠 Decision picked ${pick}`, "rule");
  const rows = topMoves(g);
  const top = rows[0]?.pct ?? 0;
  const mood: Mood = top >= SURE * 100 ? "sure" : top < TORN * 100 ? "torn" : "leaning";
  const head = mood === "sure" ? "🧠 Decision is sure" : mood === "torn" ? "🧠 Decision is torn…" : "🧠 Decision is leaning";
  return { head, rows, mood };
}

/** One line for screen readers and tests: "Decision is leaning: shockwave 62%, guard 30%, hunt 8%". */
export function thoughtText(t: Thought): string {
  const head = t.head.replace(/^\S+\s/, ""); // drop the emoji
  return t.rows.length ? `${head}: ${t.rows.map((r) => `${r.action} ${r.pct}%`).join(", ")}` : head;
}
