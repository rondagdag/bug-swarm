import { describe, expect, it } from "vitest";
import { outOfTower, towerBlocks, TOWER_HX, TOWER_HZ } from "./draw.ts";

const R = [{ x: 0, z: 12 }];

describe("outOfTower (draw-only)", () => {
  it("leaves bugs outside a tower alone", () => {
    expect(outOfTower(0, 8, R)).toBeNull();
  });
  it("draws a grabbing bug at the tower's front face, not inside it", () => {
    const p = outOfTower(0, 11, R)!; // 1 m south of the centre: inside the cabinet, in pickup range
    expect(p.x).toBeCloseTo(0); expect(p.z).toBeCloseTo(12 - TOWER_HZ);
  });
  it("pushes out to the nearest side", () => {
    const p = outOfTower(1.2, 12.1, R)!;
    expect(p.x).toBeCloseTo(TOWER_HX); expect(p.z).toBeGreaterThan(12);
  });
  it("dead centre goes to the front", () => {
    expect(outOfTower(0, 12, R)).toEqual({ x: 0, z: 12 - TOWER_HZ });
  });
});

describe("towerBlocks", () => {
  it("is true when the tower is between camera and bug", () => {
    expect(towerBlocks({ x: 0, z: 20 }, { x: 0, z: 9 }, R[0])).toBe(true);
  });
  it("is false when the tower is behind the bug or off to the side", () => {
    expect(towerBlocks({ x: 0, z: 2 }, { x: 0, z: 9 }, R[0])).toBe(false);
    expect(towerBlocks({ x: 10, z: 2 }, { x: 10, z: 9 }, R[0])).toBe(false);
  });
});
