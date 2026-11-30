import { describe, expect, it } from "vitest";
import { EXIT, RACKS, TUNING, balanceFor } from "@bugswarm/shared";
import {
  addBug, availableActions, createWorld, removeBug, setGuardianAction, setInput, startRound, step, summarize, type World,
} from "./world.ts";
import { placeholderBrain } from "./guardian.ts";

/** A playing world with the Guardian parked far away and zaps off, so rules can be tested one at a time. */
function quietRound(nBugs = 10, seed = 1): World {
  const w = createWorld(seed);
  for (let i = 0; i < nBugs; i++) addBug(w, `b${i}`);
  startRound(w, { seconds: 90 });
  w.balance.zapRadius = -1; // off (0 would still zap a bug at exactly the same spot)
  w.guardian.x = -19; w.guardian.z = -19;
  for (const b of w.bugs.values()) { b.x = 19; b.z = -19; } // out of the way
  return w;
}
const place = (w: World, id: string, x: number, z: number) => { const b = w.bugs.get(id)!; b.x = x; b.z = z; return b; };
const rack = (w: World, i: number) => w.racks[i];
const R1 = RACKS[0];

describe("movement (G-5, G-6, G-10)", () => {
  it("moves at 6 m/s, dashes at 12 m/s with a cooldown, and stays in bounds", () => {
    const w = createWorld();
    const b = addBug(w, "a");
    b.x = 0; b.z = 0;
    setInput(w, "a", 1, 0, false);
    step(w, 1000);
    expect(b.x).toBeCloseTo(6);
    setInput(w, "a", 1, 0, true);
    step(w, 400);
    expect(b.x).toBeCloseTo(6 + 12 * 0.4);
    setInput(w, "a", 1, 0, true); // still cooling down
    const before = b.x;
    step(w, 100);
    expect(b.x - before).toBeCloseTo(0.6);
    step(w, 60_000);
    expect(b.x).toBe(20);
  });
  it("moves at dash speed only for the dash's remaining time within a long step", () => {
    const w = createWorld();
    const b = addBug(w, "a");
    b.x = 0; b.z = 0;
    setInput(w, "a", 1, 0, true);
    step(w, 500);
    expect(b.x).toBeCloseTo(5.4);
  });
  it("carriers move at the carry speed and cannot dash", () => {
    const w = quietRound(1);
    const b = place(w, "b0", 0, 0);
    b.carrying = true;
    setInput(w, "b0", 0, 1, true);
    step(w, 500);
    expect(b.z).toBeCloseTo(TUNING.carrySpeed * 0.5);
    expect(b.dashReadyAt).toBe(0);
  });
});

describe("rounds and balance (G-16..G-19, BAL-1..4)", () => {
  it("scales tokens with the crowd at round start", () => {
    const w = createWorld();
    for (let i = 0; i < 100; i++) addBug(w, `b${i}`);
    startRound(w);
    expect(w.balance).toEqual(balanceFor(100));
    const perRack = Math.round(TUNING.tokenBase + TUNING.tokenPerBug * 100);
    expect(rack(w, 0).tokens).toBe(perRack);
    expect(w.tokensTotal).toBe(perRack * 3);
    expect(w.phase).toBe("playing");
  });
  it("keeps the floor of tokens per rack for tiny rooms", () => {
    const w = createWorld();
    addBug(w, "solo");
    startRound(w);
    // n is floored at 5 bugs, then the rack count is floored at tokenMin
    expect(rack(w, 0).tokens).toBe(Math.max(TUNING.tokenMin, Math.round(TUNING.tokenBase + TUNING.tokenPerBug * 5)));
  });
  it("ends on time and judges the 60% line", () => {
    const w = quietRound(10);
    w.tokensTotal = 60; w.tokensStolen = 24; // keeps exactly 60%
    let result = null;
    for (let i = 0; i < 90 * 20 && !result; i++) result = step(w, 50);
    expect(result).not.toBeNull();
    expect(w.phase).toBe("ended");
    expect(result!.keptPct).toBe(60);
    expect(result!.guardianWon).toBe(true);
    w.tokensStolen = 25;                      // 35 of 60 kept = 58.3%
    expect(summarize(w).guardianWon).toBe(false);
  });
  it("lets bugs join mid-round only after the respawn delay (G-21)", () => {
    const w = quietRound(2);
    const late = addBug(w, "late");
    expect(late.alive).toBe(false);
    expect(late.entering).toBe(true);   // the phone says "entering", not "zapped"
    step(w, 3000);
    expect(late.alive).toBe(true);
    expect(late.entering).toBe(false);
  });
});

describe("pickup, carry, delivery (G-7, G-8)", () => {
  it("takes a token only after standing at the rack for the channel time", () => {
    const w = quietRound(1);
    const b = place(w, "b0", R1.x, R1.z - 1);
    const before = rack(w, 0).tokens;
    const steps = Math.round((w.balance.channelSeconds * 1000) / 50);
    for (let i = 0; i < steps - 1; i++) step(w, 50);
    expect(b.carrying).toBe(false);
    step(w, 50);
    expect(b.carrying).toBe(true);
    expect(rack(w, 0).tokens).toBe(before - 1);
  });
  it("cancels the channel when the bug steps away", () => {
    const w = quietRound(1);
    const b = place(w, "b0", R1.x, R1.z - 1);
    for (let i = 0; i < 10; i++) step(w, 50);
    place(w, "b0", R1.x, R1.z - 3);
    step(w, 50);
    expect(b.channelMs).toBe(0);
    place(w, "b0", R1.x, R1.z - 1);
    for (let i = 0; i < 10; i++) step(w, 50);
    expect(b.carrying).toBe(false); // had to start over
  });
  it("blocks pickups at a firewalled rack and cancels channels there", () => {
    const w = quietRound(1);
    const b = place(w, "b0", R1.x, R1.z - 1);
    for (let i = 0; i < 10; i++) step(w, 50);
    expect(b.channelMs).toBeGreaterThan(0);
    for (let i = 0; i < 6; i++) w.bugs.set(`x${i}`, { ...b, id: `x${i}`, x: R1.x + 0.5, z: R1.z - 2, channelMs: 0 }); // make rack 1 the most attacked
    setGuardianAction(w, "firewall");
    expect(rack(w, 0).firewalledUntil).toBeGreaterThan(w.now);
    step(w, 50);
    expect(b.channelMs).toBe(0);
    for (let i = 0; i < 40; i++) step(w, 50);  // 2 s: still locked
    expect(b.carrying).toBe(false);
  });
  it("delivers at the exit: +1 score, +1 stolen", () => {
    const w = quietRound(1);
    const b = place(w, "b0", EXIT.x, EXIT.z + 1);
    b.carrying = true;
    step(w, 50);
    expect(b.carrying).toBe(false);
    expect(b.score).toBe(1);
    expect(w.tokensStolen).toBe(1);
  });
});

describe("zaps (G-9) and leaving", () => {
  it("returns a carried token to the nearest rack, even a firewalled one, and respawns after 3 s", () => {
    const w = quietRound(1);
    w.balance.zapRadius = 2;
    const b = place(w, "b0", R1.x + 1, R1.z - 1);
    b.carrying = true;
    rack(w, 0).tokens -= 1;
    rack(w, 0).firewalledUntil = w.now + 4000;
    const before = rack(w, 0).tokens;
    w.guardian.x = b.x; w.guardian.z = b.z;
    step(w, 50);
    expect(b.alive).toBe(false);
    expect(b.carrying).toBe(false);
    expect(rack(w, 0).tokens).toBe(before + 1);
    step(w, 2900);
    expect(b.alive).toBe(false);
    step(w, 100);
    expect(b.alive).toBe(true);
  });
  it("gives the token back when a carrier leaves", () => {
    const w = quietRound(1);
    const b = place(w, "b0", R1.x, R1.z - 1);
    b.carrying = true;
    rack(w, 0).tokens -= 1;
    const before = rack(w, 0).tokens;
    removeBug(w, "b0");
    expect(rack(w, 0).tokens).toBe(before + 1);
  });
});

describe("Guardian actions (G-11..G-15, §4.4)", () => {
  it("shockwave zaps everyone in range, then cools down for 8 s", () => {
    const w = quietRound(3);
    w.guardian.x = 0; w.guardian.z = 0;
    place(w, "b0", 3, 0); place(w, "b1", 0, 5.5); place(w, "b2", 0, 9);
    setGuardianAction(w, "shockwave");
    expect([...w.bugs.values()].map((b) => b.alive)).toEqual([false, false, true]);
    expect(availableActions(w)).not.toContain("shockwave");
    setGuardianAction(w, "shockwave"); // not available: falls back to guard
    expect(w.guardian.action).toBe("guard");
    step(w, 8000);
    expect(availableActions(w)).toContain("shockwave");
  });
  it("reboot needs stolen tokens and no bugs within 4 m, and stops when one walks in", () => {
    const w = quietRound(1);
    w.guardian.x = 0; w.guardian.z = 0;
    expect(availableActions(w)).not.toContain("reboot");
    w.tokensStolen = 3; rack(w, 2).tokens -= 3;
    expect(availableActions(w)).toContain("reboot");
    setGuardianAction(w, "reboot");
    const secsPerToken = 1 / w.balance.rebootPerSecond;
    step(w, secsPerToken * 1000 + 1);
    expect(w.tokensStolen).toBe(2);
    expect(rack(w, 2).tokens).toBe(rack(w, 2).tokensStart - 2);
    place(w, "b0", 2, 0);
    step(w, 50);
    expect(w.guardian.action).toBe("guard");
  });
  it("guard walks to the most-attacked rack, hunt chases the busiest zone", () => {
    const w = quietRound(4);
    w.guardian.x = 0; w.guardian.z = 0;
    for (const id of ["b0", "b1", "b2"]) place(w, id, RACKS[2].x, RACKS[2].z - 2);
    setGuardianAction(w, "guard");
    for (let i = 0; i < 100; i++) step(w, 50);
    expect(Math.hypot(w.guardian.x - RACKS[2].x, w.guardian.z - (RACKS[2].z - 2))).toBeLessThan(0.5);
    for (const id of ["b0", "b1", "b2", "b3"]) place(w, id, -5, -15);
    setGuardianAction(w, "hunt");
    for (let i = 0; i < 160; i++) step(w, 50);
    expect(Math.hypot(w.guardian.x + 5, w.guardian.z + 15)).toBeLessThan(0.5);
  });
  it("counts the actions chosen for the round summary", () => {
    const w = quietRound(1);
    setGuardianAction(w, placeholderBrain(w));
    setGuardianAction(w, "hunt");
    expect(summarize(w).actionCounts).toMatchObject({ guard: 1, hunt: 1, shockwave: 0 });
  });
});

describe("determinism (ARCH-3)", () => {
  function run(seed: number) {
    const w = createWorld(seed);
    for (let i = 0; i < 20; i++) addBug(w, `b${i}`);
    startRound(w, { seconds: 20, seed });
    let res = null, t = 0;
    while (!res) {
      // scripted bots: everyone heads for rack 2, then the exit
      for (const b of w.bugs.values()) {
        const tx = b.carrying ? EXIT.x : RACKS[1].x, tz = b.carrying ? EXIT.z : RACKS[1].z - 1;
        const d = Math.hypot(tx - b.x, tz - b.z) || 1;
        setInput(w, b.id, (tx - b.x) / d, (tz - b.z) / d, false);
      }
      if (t % 500 === 0) setGuardianAction(w, t % 2000 === 0 ? "shockwave" : "guard");
      res = step(w, 50);
      t += 50;
    }
    return res;
  }
  it("same seed, same inputs: same round", () => {
    expect(run(42)).toEqual(run(42));
  });
  it("different seeds differ", () => {
    expect(run(1)).not.toEqual(run(2));
  });
});

describe("token conservation (all rules together)", () => {
  /** racks + carried + stolen must always equal the round's total. */
  const ledger = (w: World) =>
    w.racks.reduce((a, r) => a + r.tokens, 0) + [...w.bugs.values()].filter((b) => b.carrying).length + w.tokensStolen;

  it("holds on every step of 30 chaotic rounds (random actions, joins and leaves mid-round)", () => {
    const ACTS = ["hunt", "guard", "shockwave", "firewall", "reboot"] as const;
    let stolenTotal = 0, rebootSteps = 0, zapsTotal = 0, carriersLeft = 0;
    for (let seed = 1; seed <= 30; seed++) {
      const w = createWorld(seed);
      for (let i = 0; i < 40; i++) addBug(w, `b${i}`);
      startRound(w, { seconds: 30, seed });
      let t = 0, res = null, next = 40;
      while (!res) {
        for (const b of w.bugs.values()) {
          const r = w.racks[Number(b.id.slice(1)) % 3];
          const tx = b.carrying ? EXIT.x : r.x, tz = b.carrying ? EXIT.z : r.z - 1;
          const d = Math.hypot(tx - b.x, tz - b.z);
          setInput(w, b.id, d > 0.3 ? (tx - b.x) / d : 0, d > 0.3 ? (tz - b.z) / d : 0, w.rng() < 0.05);
        }
        if (t % 500 === 0) setGuardianAction(w, ACTS[Math.floor(w.rng() * ACTS.length)]);
        if (t % 1500 === 0) {                       // churn: a carrier or anyone leaves, someone joins
          const leaver = [...w.bugs.values()].find((b) => b.carrying) ?? [...w.bugs.values()][0];
          if (leaver.carrying) carriersLeft++;
          removeBug(w, leaver.id);
          addBug(w, `b${next++}`);
        }
        if (w.guardian.action === "reboot") rebootSteps++;
        res = step(w, 50);
        t += 50;
        if (w.phase === "playing") expect(ledger(w)).toBe(w.tokensTotal);
      }
      stolenTotal += res.tokensTotal - res.tokensKept;
      zapsTotal += res.zaps;
      // After the round, carried tokens went home: racks + stolen = total.
      expect(w.racks.reduce((a, r) => a + r.tokens, 0) + w.tokensStolen).toBe(w.tokensTotal);
      expect(res.tokensKept + w.tokensStolen).toBe(res.tokensTotal);
    }
    // The test only means something if every token path was exercised.
    expect(stolenTotal).toBeGreaterThan(0);
    expect(rebootSteps).toBeGreaterThan(0);
    expect(zapsTotal).toBeGreaterThan(0);
    expect(carriersLeft).toBeGreaterThan(0);
  });
});
