/**
 * Round-end highlight reel: MVP, biggest heist, closest call (or the Guardian's best combo),
 * and which few seconds to replay. Pure presentation, worked out on the projector from the state
 * it already gets (the same pickup / delivery / zap diffs as fx-events.ts). No sim change.
 *
 *  - MVP:          the human who delivered the most tokens (fewer zaps wins a tie).
 *  - Biggest heist: the most deliveries inside any HEIST_WINDOW_MS stretch (a swarm rush), 2 or more.
 *  - Closest call:  the delivered token whose carrier came nearest the Guardian's zap ring on the way.
 *  - Guardian combo: the most zaps inside COMBO_WINDOW_MS, 3 or more (the Guardian's moment).
 */
import { detectEvent, type BugSnap } from "./fx-events.ts";

export const HEIST_WINDOW_MS = 5000;
export const COMBO_WINDOW_MS = 3000;
/** A carry counts as a close call when it came within this many metres of the zap ring. */
export const CLOSE_CALL_M = 2;
/** Replay length in sim ms. */
export const REPLAY_MS = 5000;

export interface FrameBug { id: string; name: string; bot: boolean; x: number; z: number; alive: boolean; carrying: boolean }
export interface Frame { t: number; gx: number; gz: number; zapR: number; bugs: FrameBug[] }

interface Delivery { id: string; name: string; bot: boolean; t: number; minGap: number; minAt: number }
interface Carry { minGap: number; minAt: number }

export interface Mvp { name: string; tokens: number; zaps: number }
export interface Heist { count: number; from: number; to: number }
export interface CloseCall { name: string; bot: boolean; gapM: number; at: number; deliveredAt: number }
export interface Combo { count: number; from: number; to: number }
export interface Moment { kind: "close" | "heist" | "combo"; from: number; to: number; slowAt: number; heroId: string | null; caption: string }
export interface Highlights { mvp: Mvp | null; heist: Heist | null; close: CloseCall | null; combo: Combo | null; replay: Moment | null }

/** Densest window: the most event times within `win` ms, and its first and last time. */
export function densest(times: number[], win: number): { count: number; from: number; to: number } | null {
  const ts = [...times].sort((a, b) => a - b);
  let best: { count: number; from: number; to: number } | null = null;
  for (let i = 0, j = 0; j < ts.length; j++) {
    while (ts[j] - ts[i] > win) i++;
    const count = j - i + 1;
    if (!best || count > best.count) best = { count, from: ts[i], to: ts[j] };
  }
  return best;
}

const who = (name: string, bot: boolean) => (bot || !name ? "a bot teammate" : name);

export class HighlightTracker {
  private prev = new Map<string, BugSnap>();
  private carries = new Map<string, Carry>();
  private delivered = new Map<string, number>();
  private zapped = new Map<string, number>();
  private names = new Map<string, { name: string; bot: boolean }>();
  private deliveries: Delivery[] = [];
  private zaps: number[] = [];
  private lastT = -Infinity;

  reset() {
    this.prev.clear(); this.carries.clear(); this.delivered.clear(); this.zapped.clear(); this.names.clear();
    this.deliveries = []; this.zaps = []; this.lastT = -Infinity;
  }

  /** Feed one "playing" frame. Frames must come in time order; a repeated time is ignored. */
  add(f: Frame) {
    if (f.t <= this.lastT) return;
    this.lastT = f.t;
    for (const b of f.bugs) {
      this.names.set(b.id, { name: b.name, bot: b.bot });
      const cur: BugSnap = { alive: b.alive, carrying: b.carrying, x: b.x, z: b.z };
      const ev = detectEvent(this.prev.get(b.id), cur);
      this.prev.set(b.id, cur);
      if (ev === "zap" || ev === "zapDrop") {
        this.zaps.push(f.t);
        this.zapped.set(b.id, (this.zapped.get(b.id) ?? 0) + 1);
        this.carries.delete(b.id);
      } else if (ev === "deliver") {
        const c = this.carries.get(b.id);
        this.carries.delete(b.id);
        this.delivered.set(b.id, (this.delivered.get(b.id) ?? 0) + 1);
        this.deliveries.push({ id: b.id, name: b.name, bot: b.bot, t: f.t, minGap: c?.minGap ?? Infinity, minAt: c?.minAt ?? f.t });
      } else if (!cur.carrying) this.carries.delete(b.id); // dropped some other way
      if (cur.alive && cur.carrying) {
        const gap = Math.max(0, Math.hypot(b.x - f.gx, b.z - f.gz) - f.zapR);
        const c = this.carries.get(b.id);
        if (!c) this.carries.set(b.id, { minGap: gap, minAt: f.t });
        else if (gap < c.minGap) { c.minGap = gap; c.minAt = f.t; }
      }
    }
  }

  result(): Highlights {
    // MVP: humans only, like the leaderboard (SOLO-2).
    let mvp: Mvp | null = null, mvpId = "";
    for (const [id, tokens] of this.delivered) {
      const n = this.names.get(id);
      if (!n || n.bot) continue;
      const zaps = this.zapped.get(id) ?? 0;
      if (!mvp || tokens > mvp.tokens || (tokens === mvp.tokens && zaps < mvp.zaps)) { mvp = { name: n.name, tokens, zaps }; mvpId = id; }
    }
    const h = densest(this.deliveries.map((d) => d.t), HEIST_WINDOW_MS);
    const heist = h && h.count >= 2 ? h : null;
    // Closest call: prefer a human's, so the crowd sees one of their own.
    const close = (list: Delivery[]) => list.filter((d) => d.minGap <= CLOSE_CALL_M).sort((a, b) => a.minGap - b.minGap || a.t - b.t)[0];
    const c = close(this.deliveries.filter((d) => !d.bot)) ?? close(this.deliveries);
    const closeCall: CloseCall | null = c ? { name: who(c.name, c.bot), bot: c.bot, gapM: Math.round(c.minGap * 10) / 10, at: c.minAt, deliveredAt: c.t } : null;
    const k = densest(this.zaps, COMBO_WINDOW_MS);
    const combo = k && k.count >= 3 ? k : null;

    // The replay: a close call is the best single story, then a heist, then the Guardian's combo.
    let replay: Moment | null = null;
    if (c && closeCall) {
      const to = Math.min(c.t + 600, c.minAt + REPLAY_MS - 1000), from = Math.max(to - REPLAY_MS, c.minAt - 3000);
      replay = { kind: "close", from, to, slowAt: c.minAt, heroId: c.id, caption: `Closest call: ${closeCall.name}` };
    } else if (heist) {
      const to = heist.to + 600;
      replay = { kind: "heist", from: to - REPLAY_MS, to, slowAt: heist.to, heroId: mvpId || null, caption: `Biggest heist: ${heist.count} tokens in ${Math.max(1, Math.round((heist.to - heist.from) / 1000))} s` };
    } else if (combo) {
      const mid = (combo.from + combo.to) / 2;
      replay = { kind: "combo", from: mid - REPLAY_MS / 2, to: mid + REPLAY_MS / 2, slowAt: combo.from, heroId: null, caption: `Guardian combo: ${combo.count} zaps in ${Math.max(1, Math.round((combo.to - combo.from) / 1000))} s` };
    }
    return { mvp, heist, close: closeCall, combo, replay };
  }
}
