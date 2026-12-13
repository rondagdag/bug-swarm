import { describe, expect, it } from "vitest";
import { ACTIONS } from "@bugswarm/shared";
import { ACTION_COLOR, actionColor, actionTag } from "./actions.ts";
import { angleTo, lightsFor, TOWER_LIGHTS, yawFor } from "./models.ts";
import { themeFromUrl } from "./theme.ts";

describe("action colours", () => {
  it("gives every Guardian move its own colour", () => {
    const cols = ACTIONS.map((a) => ACTION_COLOR[a]);
    expect(cols.every(Boolean)).toBe(true);
    expect(new Set(cols).size).toBe(ACTIONS.length);
  });
  it("tags a move with its icon and falls back for unknown ones", () => {
    expect(actionTag("hunt")).toBe("🎯 HUNT");
    expect(actionTag("mystery")).toBe("MYSTERY");
    expect(actionColor("mystery")).toBe("#f4f4f5");
  });
});

describe("tower lights", () => {
  it("turns one light off per 1/20 of the tokens stolen, and keeps one on while any token is left", () => {
    expect(lightsFor(1)).toBe(TOWER_LIGHTS);
    expect(lightsFor(0.5)).toBe(10);
    expect(lightsFor(0.01)).toBe(1);
    expect(lightsFor(0)).toBe(0);
    expect(lightsFor(1.3)).toBe(TOWER_LIGHTS); // a dropped token can push a rack past its start
  });
});

describe("facing", () => {
  it("turns the -z front toward the way it walks", () => {
    expect(yawFor(0, -1)).toBeCloseTo(0);
    expect(Math.abs(yawFor(0, 1))).toBeCloseTo(Math.PI);
  });
  it("takes the short way round", () => {
    expect(angleTo(3, -3)).toBeCloseTo(2 * Math.PI - 6);
    expect(angleTo(0, 1)).toBeCloseTo(1);
  });
});

describe("theme", () => {
  it("reads ?theme=holiday and defaults to classic", () => {
    expect(themeFromUrl("?theme=holiday")).toBe("holiday");
    expect(themeFromUrl("?debug")).toBe("classic");
  });
});

import { LINES, pickLine } from "./voice.ts";
describe("voice lines", () => {
  it("has classic and holiday lines for every move, under 40 characters", () => {
    for (const skin of ["classic", "holiday"] as const) for (const a of ACTIONS) {
      expect(LINES[skin][a].length).toBeGreaterThan(1);
      for (const l of LINES[skin][a]) expect(l.length).toBeLessThanOrEqual(40);
    }
  });
  it("never repeats the last line", () => {
    const first = pickLine("guard", false, "", () => 0);
    expect(pickLine("guard", false, first, () => 0)).not.toBe(first);
    expect(pickLine("nope", false)).toBe("");
  });
});

import { shockWarning } from "@bugswarm/shared";
describe("shockwave warning", () => {
  it("needs a charged shockwave, then a building crowd or Decision rating it top", () => {
    expect(shockWarning(10, 20, false)).toBe(false);
    expect(shockWarning(2, 20, true)).toBe(false);
    expect(shockWarning(3, 20, true)).toBe(true);
    expect(shockWarning(10, 300, true)).toBe(false); // 5% of 300 = 15
    expect(shockWarning(0, 300, true, true)).toBe(true);
  });
});
