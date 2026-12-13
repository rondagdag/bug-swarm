import { describe, expect, it } from "vitest";
import { detectEvent, nearestRack } from "./fx-events.ts";
import { EXIT, RACKS } from "@bugswarm/shared";

const at = (x: number, z: number, alive = true, carrying = false) => ({ x, z, alive, carrying });

describe("detectEvent", () => {
  it("ignores a bug seen for the first time", () => expect(detectEvent(undefined, at(0, 0, true, true))).toBeNull());
  it("pickup when carrying turns on", () => expect(detectEvent(at(0, 10), at(0, 10, true, true))).toBe("pickup"));
  it("delivery when carrying turns off at the exit", () =>
    expect(detectEvent(at(EXIT.x, EXIT.z + 1, true, true), at(EXIT.x, EXIT.z + 1))).toBe("deliver"));
  it("no delivery when carrying turns off away from the exit (round reset)", () =>
    expect(detectEvent(at(0, 5, true, true), at(0, 5))).toBeNull());
  it("zap with and without a token", () => {
    expect(detectEvent(at(0, 0), at(0, 0, false))).toBe("zap");
    expect(detectEvent(at(0, 0, true, true), at(0, 0, false, false))).toBe("zapDrop");
  });
  it("respawn is not an event", () => expect(detectEvent(at(0, -18, false), at(0, -18))).toBeNull());
});

describe("nearestRack", () => {
  it("finds each rack from its own spot", () => RACKS.forEach((r, i) => expect(nearestRack(r.x, r.z)).toBe(i)));
});
