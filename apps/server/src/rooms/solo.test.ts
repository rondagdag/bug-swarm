import { describe, expect, it } from "vitest";
import { STAR_GOALS, starsFor } from "@bugswarm/shared";
import { CLOSE_CALL_CAP, CloseCalls, botsWanted, closeCallStep, dodgedShockwave, policiesByRank, type NearState } from "./solo.ts";
import { evasive, greedy, wander } from "../sim/bots.ts";
import { addBug, createWorld, setGuardianAction, startRound, step, stopRound, type World } from "../sim/world.ts";

describe("bot top-up (SOLO-1)", () => {
  it("fills to the target and each human replaces a bot", () => {
    expect(botsWanted(20, 1)).toBe(19);
    expect(botsWanted(20, 2)).toBe(18);
    expect(botsWanted(20, 20)).toBe(0);
    expect(botsWanted(20, 150)).toBe(0); // a stage crowd never sees a bot
    expect(botsWanted(0, 1)).toBe(0);    // true 1v1 test mode
  });

  it("k bots always get the bench's mixed split for k, whichever seats humans took (SOLO-3)", () => {
    // 15 humans joined a room of bot-0..bot-19: the five left are the last ones, not five evasive/wander bots.
    const left = [15, 16, 17, 18, 19].map((i) => `bot-${i}`);
    const mix = [...policiesByRank(left).values()];
    expect(mix).toEqual([greedy, greedy, greedy, greedy, greedy]);
    const twenty = [...policiesByRank(Array.from({ length: 20 }, (_, i) => `bot-${i + 7}`)).values()];
    expect([greedy, evasive, wander].map((p) => twenty.filter((q) => q === p).length)).toEqual([10, 6, 4]);
  });
});

describe("close calls (SOLO-6)", () => {
  const zap = 2.2;
  const run = (path: { dist: number; alive?: boolean; now: number }[]) => {
    const s: NearState = { near: false, lastAt: -Infinity };
    return path.map((p) => closeCallStep(s, { alive: p.alive ?? true, dist: p.dist, zapRadius: zap, now: p.now }));
  };
  it("counts an escape from within 1 m of zap range to beyond 2 m", () => {
    expect(run([{ dist: 6, now: 0 }, { dist: 3.0, now: 100 }, { dist: 3.8, now: 200 }, { dist: 4.4, now: 300 }])).toEqual([false, false, false, true]);
  });
  it("doesn't count staying at a safe distance, or getting zapped", () => {
    expect(run([{ dist: 3.5, now: 0 }, { dist: 5, now: 100 }])).toEqual([false, false]); // never within 1 m of zap range
    expect(run([{ dist: 3, now: 0 }, { dist: 1, alive: false, now: 100 }, { dist: 5, now: 3200 }])).toEqual([false, false, false]);
  });
  it("a 3 s cooldown stops farming at the edge", () => {
    expect(run([
      { dist: 3, now: 0 }, { dist: 5, now: 100 },     // close call
      { dist: 3, now: 200 }, { dist: 5, now: 300 },   // too soon
      { dist: 3, now: 3200 }, { dist: 5, now: 3300 }, // counts again
    ])).toEqual([false, true, false, false, false, true]);
  });
  it("a shockwave dodge is being alive within 1 m outside its radius", () => {
    expect(dodgedShockwave({ alive: true, dist: 6.5, radius: 6 })).toBe(true);
    expect(dodgedShockwave({ alive: true, dist: 7.5, radius: 6 })).toBe(false);
    expect(dodgedShockwave({ alive: false, dist: 6.5, radius: 6 })).toBe(false);
  });
});

describe("close calls in a live world (SOLO-6)", () => {
  /** One human "h" in a playing round; the Guardian parked at the origin. */
  function round(): { w: World; cc: CloseCalls } {
    const w = createWorld(1), cc = new CloseCalls();
    addBug(w, "h"); cc.add("h");
    startRound(w, { seconds: 90 }); cc.newRound();
    w.guardian.x = 0; w.guardian.z = 0;
    return { w, cc };
  }
  const put = (w: World, x: number, z: number) => { const b = w.bugs.get("h")!; b.x = x; b.z = z; b.dx = 0; b.dz = 0; };

  it("being near the Guardian when a round ends is not an escape when the next round respawns you", () => {
    const { w, cc } = round();
    put(w, w.balance.zapRadius + 0.5, 0);
    expect(cc.escapes(w)).toEqual([]);   // near, waiting to get out
    stopRound(w);                         // presenter stop (round end behaves the same)
    w.now += 5000;
    startRound(w, { seconds: 90 }); cc.newRound(); // respawn ~20 m from the Guardian
    expect(cc.escapes(w)).toEqual([]);
  });

  it("judges a shockwave dodge where everyone stood at the blast, once, with the cooldown", () => {
    const { w, cc } = round();
    const r = w.balance.shockwaveRadius;
    put(w, r + 0.9, 0);                   // just outside the blast
    w.now += 20_000;                      // shockwave off cooldown
    setGuardianAction(w, "shockwave");
    expect(w.bugs.get("h")!.alive).toBe(true);
    expect(cc.dodges(w)).toEqual(["h"]);
    expect(cc.dodges(w)).toEqual([]);     // same blast, asked again (two brain ticks, no step between)
  });

  it("a bug dashing in from outside the window when the blast fires is not a dodge", () => {
    const { w, cc } = round();
    const r = w.balance.shockwaveRadius;
    put(w, r + 1.3, 0);                   // 0.3 m outside the window at the blast
    w.now += 20_000;
    setGuardianAction(w, "shockwave");
    expect(cc.dodges(w)).toEqual([]);
    w.bugs.get("h")!.dx = -1; w.bugs.get("h")!.dashUntil = w.now + 1000;
    step(w, 50);                          // a step later it is inside the window: still no dodge
    expect(cc.dodges(w)).toEqual([]);
  });

  it("caps close calls at 5 per player per round, and a new round resets the cap", () => {
    const { w, cc } = round();
    const z = w.balance.zapRadius;
    const kite = () => { w.now += 3100; put(w, z + 0.5, 0); cc.escapes(w); put(w, z + 2.5, 0); return cc.escapes(w); };
    const got = Array.from({ length: CLOSE_CALL_CAP + 3 }, kite).filter((r) => r.length).length;
    expect(got).toBe(CLOSE_CALL_CAP);
    expect(kite()).toEqual([]);
    cc.newRound();
    expect(kite()).toEqual(["h"]);
  });

  it("a dodge right after an escape waits out the 3 s cooldown", () => {
    const { w, cc } = round();
    const z = w.balance.zapRadius, r = w.balance.shockwaveRadius;
    w.now += 20_000;
    put(w, z + 0.5, 0); cc.escapes(w);
    put(w, z + 2.5, 0); expect(cc.escapes(w)).toEqual(["h"]);
    put(w, r + 0.5, 0);
    setGuardianAction(w, "shockwave");
    expect(cc.dodges(w)).toEqual([]);
  });
});

describe("personal goal (SOLO-7)", () => {
  it("stars at 2, 4 and 6 tokens", () => {
    expect(STAR_GOALS).toEqual([2, 4, 6]);
    expect([0, 1, 2, 3, 4, 5, 6, 9].map(starsFor)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});
