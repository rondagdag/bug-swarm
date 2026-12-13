/**
 * Instant replay for the round-end highlight reel. The projector records what it already draws
 * (10 frames a second, compact), and plays a few seconds back through the same scene, with a short
 * slow-mo around the key moment. Presentation only: nothing is sent to the server.
 */
import type { Frame, FrameBug, Moment } from "./highlights.ts";

const RECORD_EVERY_MS = 100;
/** About 5 minutes at 10 fps: a cap, so a long custom round can't grow memory without end. */
const MAX_FRAMES = 3000;
/** Slow-mo: this fraction of normal speed within SLOW_MS of the key moment. */
export const SLOW_SPEED = 0.4;
export const SLOW_MS = 700;

interface StaticBug { name: string; color: string; shape: string; bot: boolean }
interface GuardianFrame {
  xd: number; zd: number; action: string; threat: string; pick: string; available: string;
  pHunt: number; pGuard: number; pShockwave: number; pFirewall: number; pReboot: number;
  lastShockwaveAt: number; zapRadius: number; shockwaveRadius: number; breaker: string;
}
export interface RecFrame {
  t: number;
  ids: string[];
  /** Per bug: xd, zd, flags (1 = alive, 2 = carrying), channelPct. */
  data: Int16Array;
  g: GuardianFrame;
  racks: { tokens: number; tokensStart: number; firewalledUntil: number }[];
  brain: string; brainSource: string; scoresKind: string;
}

export function createRecorder() {
  let frames: RecFrame[] = [];
  const statics = new Map<string, StaticBug>();
  let lastIds: string[] = [];

  return {
    get frames() { return frames; },
    statics,
    reset() { frames = []; statics.clear(); lastIds = []; },
    /** Records a frame if enough sim time passed; returns it (as tracker input) or null. */
    record(state: any): { rec: RecFrame; frame: Frame } | null {
      const t = state.simNow ?? 0;
      const last = frames[frames.length - 1];
      if (last && t - last.t < RECORD_EVERY_MS) return null;
      const ids: string[] = [];
      state.bugs?.forEach((_: any, id: string) => ids.push(id));
      // Reuse the id list while nobody joins or leaves.
      const same = ids.length === lastIds.length && ids.every((id, i) => id === lastIds[i]);
      if (!same) lastIds = ids;
      const data = new Int16Array(lastIds.length * 4);
      const bugs: FrameBug[] = [];
      lastIds.forEach((id, i) => {
        const b = state.bugs.get(id);
        if (!b) return;
        if (!statics.has(id) || statics.get(id)!.name !== b.name) statics.set(id, { name: b.name, color: b.color, shape: b.shape, bot: !!b.bot });
        const alive = b.alive !== false, carrying = !!b.carrying;
        data[i * 4] = b.xd; data[i * 4 + 1] = b.zd; data[i * 4 + 2] = (alive ? 1 : 0) | (carrying ? 2 : 0); data[i * 4 + 3] = b.channelPct ?? 0;
        bugs.push({ id, name: b.name, bot: !!b.bot, x: b.xd / 10, z: b.zd / 10, alive, carrying });
      });
      const g = state.guardian ?? {};
      const rec: RecFrame = {
        t, ids: lastIds, data,
        g: {
          xd: g.xd, zd: g.zd, action: g.action, threat: g.threat, pick: g.pick, available: g.available,
          pHunt: g.pHunt, pGuard: g.pGuard, pShockwave: g.pShockwave, pFirewall: g.pFirewall, pReboot: g.pReboot,
          lastShockwaveAt: g.lastShockwaveAt, zapRadius: g.zapRadius, shockwaveRadius: g.shockwaveRadius, breaker: g.breaker,
        },
        racks: (state.racks ? [...state.racks] : []).map((r: any) => ({ tokens: r.tokens, tokensStart: r.tokensStart, firewalledUntil: r.firewalledUntil })),
        brain: state.brain, brainSource: state.brainSource, scoresKind: state.scoresKind,
      };
      frames.push(rec);
      if (frames.length > MAX_FRAMES) frames.shift();
      return { rec, frame: { t, gx: (g.xd ?? 0) / 10, gz: (g.zd ?? 0) / 10, zapR: g.zapRadius ?? 0, bugs } };
    },
  };
}
export type Recorder = ReturnType<typeof createRecorder>;

/** Index of the last frame at or before `t` (frames are in time order). */
export function frameAt(frames: { t: number }[], t: number): number {
  let lo = 0, hi = frames.length - 1;
  if (hi < 0) return -1;
  if (t <= frames[0].t) return 0;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (frames[mid].t <= t) lo = mid; else hi = mid - 1; }
  return lo;
}

/** Sim ms to advance for `dtMs` of real time at sim time `t`: slow-mo near the key moment. */
export function replayStep(t: number, dtMs: number, slowAt: number): number {
  return dtMs * (Math.abs(t - slowAt) <= SLOW_MS ? SLOW_SPEED : 1);
}

export function createPlayer(rec: Recorder) {
  let moment: Moment | null = null, simT = 0, lastNow = 0, idx = -1, cached: any = null, done: (() => void) | null = null;
  // Values that must not change between live and replay, or the scene would read them as events.
  let keep = new Map<string, { pingUntil: number; rallyUntil: number }>();

  function build(f: RecFrame) {
    const bugs = new Map<string, any>();
    f.ids.forEach((id, i) => {
      const s = rec.statics.get(id);
      if (!s) return;
      const flags = f.data[i * 4 + 2], k = keep.get(id);
      bugs.set(id, {
        ...s, xd: f.data[i * 4], zd: f.data[i * 4 + 1], alive: (flags & 1) !== 0, carrying: (flags & 2) !== 0, channelPct: f.data[i * 4 + 3],
        pingUntil: k?.pingUntil ?? 0, rallyUntil: k?.rallyUntil ?? 0, leader: "", score: 0, hero: id === moment?.heroId,
      });
    });
    return {
      phase: "playing", replay: true, simNow: f.t, bugs, racks: f.racks, guardian: { ...f.g },
      brain: f.brain, brainSource: f.brainSource, scoresKind: f.scoresKind,
    };
  }

  return {
    get active() { return moment !== null; },
    get moment() { return moment; },
    /** Starts a replay of `m` and calls `onDone` when it ends on its own (not on stop()). */
    play(m: Moment, live: any, onDone: () => void) {
      if (!rec.frames.length) { onDone(); return; }
      keep = new Map();
      live?.bugs?.forEach((b: any, id: string) => keep.set(id, { pingUntil: b.pingUntil ?? 0, rallyUntil: b.rallyUntil ?? 0 }));
      moment = m; simT = Math.max(m.from, rec.frames[0].t); lastNow = 0; idx = -1; cached = null; done = onDone;
    },
    /** Ends the replay early. `finish` runs the onDone callback (skip), otherwise it's dropped (new round). */
    stop(finish = false) {
      const cb = done;
      moment = null; done = null; cached = null;
      if (finish) cb?.();
    },
    /** The state to draw now. Call once per frame while active. */
    state(nowMs: number): any {
      if (!moment) return null;
      const dt = lastNow ? Math.min(100, nowMs - lastNow) : 0;
      lastNow = nowMs;
      simT += replayStep(simT, dt, moment.slowAt);
      if (simT >= moment.to || simT > rec.frames[rec.frames.length - 1].t + 200) {
        const last = cached;
        this.stop(true);
        return last;
      }
      const i = frameAt(rec.frames, simT);
      if (i !== idx) { idx = i; cached = build(rec.frames[i]); }
      return cached;
    },
    /** 0..1 through the replay, for the progress bar. */
    progress() { return moment ? Math.min(1, Math.max(0, (simT - moment.from) / (moment.to - moment.from))) : 0; },
  };
}
export type Player = ReturnType<typeof createPlayer>;
