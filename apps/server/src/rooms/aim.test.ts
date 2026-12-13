import { describe, expect, it } from "vitest";
import { EXIT, assistInput } from "@bugswarm/shared";
import { aimFor } from "./aim.ts";
import { addBug, createWorld, setInput, startRound, step } from "../sim/world.ts";

const roundWith = (x: number, z: number) => {
  const w = createWorld(7);
  addBug(w, "me");
  startRound(w, { seconds: 90, seed: 7 });
  const b = w.bugs.get("me")!;
  b.x = x; b.z = z; b.alive = true; b.entering = false;
  w.guardian.x = 18; w.guardian.z = -18; // far away: nothing zaps the test bug
  return { w, b };
};

describe("guide arrow (aimFor)", () => {
  it("points at the nearest rack with tokens, then at the exit once carrying", () => {
    const { w, b } = roundWith(-10, 2); // 6 m south of rack_1
    expect(aimFor(w, "me")).toEqual({ x: 0, z: 1, d: 6, to: "rack" });
    b.carrying = true;
    const a = aimFor(w, "me")!;
    expect(a.to).toBe("exit");
    expect(a.d).toBeCloseTo(Math.hypot(EXIT.x + 10, EXIT.z - 2), 1);
  });
  it("skips empty and firewalled racks, and is null outside a round", () => {
    const { w } = roundWith(-10, 2);
    w.racks[0].firewalledUntil = w.now + 4000;
    expect(aimFor(w, "me")!.x).toBeGreaterThan(0); // now heads east, to another rack
    for (const r of w.racks) r.tokens = 0;
    expect(aimFor(w, "me")).toBeNull();
    expect(aimFor(createWorld(1), "nobody")).toBeNull();
  });
});

describe("auto-grab assist", () => {
  it("is off far from a rack and while carrying", () => {
    expect(assistInput({ x: 1, z: 0, d: 9, to: "rack" })).toBeNull();
    expect(assistInput({ x: 1, z: 0, d: 2, to: "exit" })).toBeNull();
    expect(assistInput(null)).toBeNull();
  });
  it("letting go 6 m from a rack walks the bug in and lands the grab with the real sim rules", () => {
    const { w, b } = roundWith(-10, 2);
    // The phone sees a status 5 times a second; the sim steps every 50 ms.
    let ms = 0;
    for (; ms < 5000 && !b.carrying; ms += 50) {
      if (ms % 200 === 0) { const i = assistInput(aimFor(w, "me")) ?? { dx: 0, dz: 0 }; setInput(w, "me", i.dx, i.dz, false); }
      step(w, 50);
    }
    expect(b.carrying).toBe(true);
    expect(ms).toBeLessThan(3000); // walk in + 1 s grab
  });
});
