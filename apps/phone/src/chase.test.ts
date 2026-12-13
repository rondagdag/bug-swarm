import { describe, expect, it } from "vitest";
import { chaseHeading, screenDeg, stickToWorld, wrap } from "./chase.ts";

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

describe("chaseHeading", () => {
  it("holds still while the bug stands still", () => {
    expect(chaseHeading(0.3, 2, 0, 0.1)).toBe(0.3);
  });
  it("swings toward the walk, the short way round", () => {
    const h = chaseHeading(3, -3, 5, 0.1); // 3 → -3 rad is a short hop across ±π
    expect(Math.abs(wrap(h - 3))).toBeLessThan(0.1);
    expect(wrap(h - 3)).toBeGreaterThan(0);
  });
  it("catches up in about a second", () => {
    let h = 0; for (let i = 0; i < 30; i++) h = chaseHeading(h, 1.5, 5, 1 / 30);
    expect(h).toBeGreaterThan(1.3);
  });
});

describe("screenDeg", () => {
  it("points the card arrow relative to the camera", () => {
    close(screenDeg(0, 1, 0), 0);
    close(screenDeg(1, 0, 0), 90);
    close(screenDeg(1, 0, Math.PI / 2), 0); // a target east, camera looking east: straight up
  });
});
