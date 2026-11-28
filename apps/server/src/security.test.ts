import { describe, expect, it } from "vitest";
import { zoneOf } from "@bugswarm/shared";
import { FailureLimiter, ipKey, joinToken, RateLimiter, randomRoomCode, safeEqual, sanitizeInput, verifyJoinToken } from "./security.ts";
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

describe("failed code lookups", () => {
  it("block a key after max failures until the window ends", () => {
    const l = new FailureLimiter(3, 1000);
    for (let i = 0; i < 3; i++) { expect(l.blocked("ip", 0)).toBe(false); l.fail("ip", 0); }
    expect(l.blocked("ip", 500)).toBe(true);
    expect(l.blocked("other", 500)).toBe(false);
    expect(l.blocked("ip", 1000)).toBe(false);
  });
  it("key IPv6 by /64 whatever the notation, IPv4 by address", () => {
    expect(ipKey("2001:db8:0:0:a:b:c:d")).toBe("2001:db8:0:0::/64");
    expect(ipKey("2001:db8::a:b:c:d")).toBe("2001:db8:0:0::/64");
    expect(ipKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipKey("2001:db8:1:2::9")).toBe("2001:db8:1:2::/64");
    expect(ipKey("203.0.113.5")).toBe("203.0.113.5");
    expect(ipKey("::ffff:203.0.113.5")).toBe("::ffff:203.0.113.5");
  });
  it("stays bounded", () => {
    const l = new FailureLimiter(1, 1000, 2);
    l.fail("a", 0); l.fail("b", 0); l.fail("c", 0); // third key clears the map
    expect(l.blocked("a", 0)).toBe(false);
    expect(l.blocked("c", 0)).toBe(true);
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
  it("moves at dash speed only for the dash's remaining time within a long step", () => {
    const w = createWorld();
    const b = addBug(w, "a", seededRng(1));
    b.x = 0; b.z = 0;
    setInput(w, "a", 1, 0, true);
    step(w, 500); // 400 ms at 12 m/s + 100 ms at 6 m/s
    expect(b.x).toBeCloseTo(5.4);
  });
  it("is deterministic for a seed", () => {
    const a = addBug(createWorld(), "x", seededRng(7));
    const b = addBug(createWorld(), "x", seededRng(7));
    expect([a.x, a.z]).toEqual([b.x, b.z]);
  });
});
