import { describe, expect, it } from "vitest";
import { MAX_OFFSET_M, spread, type Spot } from "./spread.ts";

const run = (spots: Spot[], seconds: number) => { for (let t = 0; t < seconds; t += 1 / 60) spread(spots, 1 / 60); };
const drawn = (s: Spot) => [s.x + s.ox, s.z + s.oz];

describe("spread", () => {
  it("pulls a stack of bugs on one spot apart", () => {
    const spots = Array.from({ length: 12 }, () => ({ x: -10, z: 6.5, r: 0.4, ox: 0, oz: 0 }));
    run(spots, 2);
    let minD = Infinity;
    for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++) {
      const [ax, az] = drawn(spots[i]), [bx, bz] = drawn(spots[j]);
      minD = Math.min(minD, Math.hypot(ax - bx, az - bz));
    }
    expect(minD).toBeGreaterThan(0.35);
  });
  it("never draws a bug more than MAX_OFFSET_M from its true spot", () => {
    const spots = Array.from({ length: 60 }, () => ({ x: 0, z: 0, r: 0.45, ox: 0, oz: 0 }));
    run(spots, 3);
    for (const s of spots) expect(Math.hypot(s.ox, s.oz)).toBeLessThanOrEqual(MAX_OFFSET_M + 1e-9);
  });
  it("leaves bugs with room alone, and offsets drift back once a crowd clears", () => {
    const a = { x: 0, z: 0, r: 0.4, ox: 0, oz: 0 }, b = { x: 5, z: 5, r: 0.4, ox: 0, oz: 0 };
    run([a, b], 1);
    expect(a.ox).toBe(0); expect(b.oz).toBe(0);
    const c = { x: 0, z: 0, r: 0.4, ox: 1, oz: 0 };
    run([c], 3);
    expect(Math.abs(c.ox)).toBeLessThan(0.02);
  });
});
