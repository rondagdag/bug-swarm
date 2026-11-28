import { describe, expect, it } from "vitest";
import { zoneOf } from "@bugswarm/shared";
import { joinToken, RateLimiter, randomRoomCode, safeEqual, sanitizeInput, verifyJoinToken } from "./security.ts";
import { addBug, createWorld, seededRng, setInput, step } from "./sim/world.ts";

describe("join tokens (NET-2)", () => {
  it("accepts the right token for the right room", () => {
    const t = joinToken("room-a", "secret");
    expect(verifyJoinToken("room-a", t, "secret")).toBe(true);
  });
  it("rejects another room's token, a wrong secret, junk and an empty secret", () => {
    const t = joinToken("room-a", "secret");
    expect(verifyJoinToken("room-b", t, "secret")).toBe(false);
    expect(verifyJoinToken("room-a", t, "other")).toBe(false);
    expect(verifyJoinToken("room-a", "nope", "secret")).toBe(false);
    expect(verifyJoinToken("room-a", 42, "secret")).toBe(false);
    expect(verifyJoinToken("room-a", t, "")).toBe(false);
  });
});

describe("presenter key compare (NET-3)", () => {
  it("never matches empty strings", () => {
    expect(safeEqual("", "")).toBe(false);
    expect(safeEqual("k", "")).toBe(false);
  });
  it("matches equal keys only", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("input validation (NET-8)", () => {
  it("rejects non-objects and non-finite values", () => {
    for (const bad of [null, undefined, 3, "x", {}, { dx: 1 }, { dx: NaN, dz: 0 }, { dx: 0, dz: Infinity }, { dx: "1", dz: 0 }])
      expect(sanitizeInput(bad)).toBeNull();
  });
  it("clamps and normalizes", () => {
    expect(sanitizeInput({ dx: 5, dz: 0 })).toEqual({ dx: 1, dz: 0, dash: false });
    const d = sanitizeInput({ dx: 1, dz: 1, dash: true })!;
    expect(Math.hypot(d.dx, d.dz)).toBeCloseTo(1);
    expect(d.dash).toBe(true);
    expect(sanitizeInput({ dx: 0.2, dz: -0.3, dash: "yes" })).toEqual({ dx: 0.2, dz: -0.3, dash: false });
  });
  it("rate-limits a flood to the budget", () => {
    const rl = new RateLimiter(20, 0);
    let ok = 0;
    for (let i = 0; i < 100; i++) if (rl.allow(0)) ok++;
    expect(ok).toBe(20);
    expect(rl.allow(50)).toBe(true); // 1 token back after 50 ms at 20/s
  });
});

describe("zones (G-3)", () => {
  it("puts racks, the exit lane and the open field in the right zones", () => {
    expect(zoneOf(-10, 8)).toBe("rack_1");
    expect(zoneOf(0, 12)).toBe("rack_2");
    expect(zoneOf(10, 8)).toBe("rack_3");
    expect(zoneOf(0, -15)).toBe("exit_lane");
    expect(zoneOf(0, 0)).toBe("open");
  });
});

describe("room codes", () => {
  it("are 4 letters without I or O", () => {
    for (let i = 0; i < 200; i++) expect(randomRoomCode()).toMatch(/^[A-HJ-NP-Z]{4}$/);
  });
});

describe("sim movement (G-5, G-6, G-10)", () => {
  it("moves at 6 m/s, dashes at 12 m/s with a cooldown, and stays in bounds", () => {
    const w = createWorld();
    const b = addBug(w, "a", seededRng(1));
    b.x = 0; b.z = 0;
    setInput(w, "a", 1, 0, false);
    step(w, 1000);
    expect(b.x).toBeCloseTo(6);
    setInput(w, "a", 1, 0, true);
    step(w, 400);
    expect(b.x).toBeCloseTo(6 + 12 * 0.4);
    setInput(w, "a", 1, 0, true); // still cooling down: no second dash
    const before = b.x;
    step(w, 100);
    expect(b.x - before).toBeCloseTo(0.6);
    step(w, 60_000);
    expect(b.x).toBe(20);
  });
  it("is deterministic for a seed", () => {
    const a = addBug(createWorld(), "x", seededRng(7));
    const b = addBug(createWorld(), "x", seededRng(7));
    expect([a.x, a.z]).toEqual([b.x, b.z]);
  });
});
