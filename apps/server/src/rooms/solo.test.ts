import { describe, expect, it } from "vitest";
import { STAR_GOALS, starsFor } from "@bugswarm/shared";
import { botsWanted, closeCallStep, dodgedShockwave, type NearState } from "./solo.ts";

describe("bot top-up (SOLO-1)", () => {
  it("fills to the target and each human replaces a bot", () => {
    expect(botsWanted(20, 1)).toBe(19);
    expect(botsWanted(20, 2)).toBe(18);
    expect(botsWanted(20, 20)).toBe(0);
    expect(botsWanted(20, 150)).toBe(0); // a stage crowd never sees a bot
    expect(botsWanted(0, 1)).toBe(0);    // true 1v1 test mode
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

describe("personal goal (SOLO-7)", () => {
  it("stars at 2, 4 and 6 tokens", () => {
    expect(STAR_GOALS).toEqual([2, 4, 6]);
    expect([0, 1, 2, 3, 4, 5, 6, 9].map(starsFor)).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
  });
});
