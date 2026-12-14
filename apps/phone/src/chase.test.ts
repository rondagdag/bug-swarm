import { describe, expect, it } from "vitest";
import { goalHeading, screenDeg, stickCurve, stickToWorld, wrap } from "./chase.ts";

const close = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1e-9);

describe("stickToWorld", () => {
  it("is plain world input when the camera looks north", () => {
    const w = stickToWorld(0.5, 1, 0); close(w.dx, 0.5); close(w.dz, 1);
  });
  it("stick up walks where the camera looks", () => {
    const east = stickToWorld(0, 1, Math.PI / 2); close(east.dx, 1); close(east.dz, 0);
    const south = stickToWorld(0, 1, Math.PI); close(south.dx, 0); close(south.dz, -1);
  });
  it("stick right is the camera's right", () => {
    const w = stickToWorld(1, 0, Math.PI / 2); close(w.dx, 0); close(w.dz, -1); // looking east, right is south
  });
});

describe("screenDeg", () => {
  it("points the card arrow relative to the camera", () => {
    close(screenDeg(0, 1, 0), 0);
    close(screenDeg(1, 0, 0), 90);
    close(screenDeg(1, 0, Math.PI / 2), 0); // a target east, camera looking east: straight up
  });
});

describe("goalHeading", () => {
  it("faces the towers (north) while empty-handed and never turns with the walk", () => {
    let h = 0; for (let i = 0; i < 60; i++) h = goalHeading(h, false, 1 / 30);
    expect(h).toBe(0);
  });
  it("turns to face the exit (south) after a grab, in about a second", () => {
    let h = 0; for (let i = 0; i < 45; i++) h = goalHeading(h, true, 1 / 30);
    expect(Math.abs(wrap(h - Math.PI))).toBeLessThan(0.2);
  });
});

describe("stickCurve", () => {
  it("ignores tiny thumb drift", () => {
    expect(stickCurve(0.05, 0.08)).toEqual({ x: 0, y: 0 });
  });
  it("reaches full speed at 60% of the throw and keeps the direction", () => {
    const f = stickCurve(0, 0.6); close(f.x, 0); close(f.y, 1);
    const d = stickCurve(0.5, 0.5); close(Math.hypot(d.x, d.y), 1); close(d.x, d.y);
  });
});
