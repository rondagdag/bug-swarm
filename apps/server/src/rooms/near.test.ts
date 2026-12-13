import { describe, expect, it } from "vitest";
import { pickNear, viewDiff, type Spot } from "./near.ts";

const me: Spot = { id: "me", x: 0, z: 0 };
const at = (id: string, x: number, z = 0): Spot => ({ id, x, z });
const o = { k: 2, rIn: 10, rOut: 12 };

describe("pickNear (phone 3D interest filter)", () => {
  it("always includes your own bug", () => {
    expect([...pickNear(me, [me], new Set(), o)]).toEqual(["me"]);
  });
  it("keeps only the k nearest inside rIn", () => {
    const s = pickNear(me, [me, at("a", 9), at("b", 2), at("c", 5), at("far", 30)], new Set(), o);
    expect([...s].sort()).toEqual(["b", "c", "me"]);
  });
  it("lets a bug already in view stay until rOut (no flicker at the edge)", () => {
    expect(pickNear(me, [at("a", 11)], new Set(), o).has("a")).toBe(false);
    expect(pickNear(me, [at("a", 11)], new Set(["a"]), o).has("a")).toBe(true);
    expect(pickNear(me, [at("a", 12.5)], new Set(["a"]), o).has("a")).toBe(false);
  });
  it("with 20 players everyone near fits under the default cap", () => {
    const bugs = Array.from({ length: 20 }, (_, i) => at(`b${i}`, (i % 5) * 2, Math.floor(i / 5) * 2));
    expect(pickNear(me, [me, ...bugs], new Set()).size).toBe(21);
  });
});

describe("viewDiff", () => {
  it("returns adds and removes", () => {
    expect(viewDiff(new Set(["a", "b"]), new Set(["b", "c"]))).toEqual({ add: ["c"], remove: ["a"] });
  });
});
