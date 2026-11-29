import { describe, expect, it } from "vitest";
import { ACTIONS, RACKS, type Action, type GuardianView } from "@bugswarm/shared";
import { addBug, createWorld, setGuardianAction, startRound, step } from "../sim/world.ts";
import { seededRng } from "../sim/world.ts";
import { decisionStandIn, guardBrain, randomBrain, rulesBrain, rulesPick, rulesScores, threatFrom, type BrainResult } from "./brain.ts";
import { buildGuardianView } from "./view.ts";

/** A hand-built view: quiet by default, override what a test needs. */
type ViewOpts = Omit<Partial<GuardianView>, "racks" | "guardian"> & { g?: Partial<GuardianView["guardian"]>; racks?: Partial<GuardianView["racks"][number]>[] };
function view(o: ViewOpts = {}): GuardianView {
  const racks = RACKS.map((r, i) => ({ id: r.id, tokens_left: 60, tokens_left_pct: 100, attackers: 0, channeling: 0, firewalled: false, distance_from_guardian: 10, ...(o.racks?.[i] ?? {}) }));
  return {
    round_seconds_left: 60, n_bugs: 100, tokens_kept_pct: 100,
    guardian: { zone: "open", current_action: "guard", shockwave_cooldown_s: 0, firewall_cooldown_s: 0, bugs_within_zap: 0, bugs_within_shockwave: 0, ...o.g },
    carriers: { count: 0, nearest_to_exit_m: null, nearest_to_guardian_m: null },
    bugs_by_zone: { rack_1: 0, rack_2: 0, rack_3: 0, exit_lane: 0, open: 100 },
    available_actions: ["hunt", "guard", "shockwave", "firewall"],
    // Like the sim (G-14): most attackers, ties to the nearest rack.
    firewall_target: racks.reduce((b, r) => r.attackers > b.attackers || (r.attackers === b.attackers && r.distance_from_guardian < b.distance_from_guardian) ? r : b).id,
    ...(({ g: _g, racks: _r, ...rest }) => rest)(o), racks,
  } as GuardianView;
}
const sync = (r: BrainResult | Promise<BrainResult>) => r as BrainResult;

describe("GuardianView (AI-15)", () => {
  it("stays under 2 KB with 300 bugs mid-round", () => {
    const w = createWorld(3);
    for (let i = 0; i < 300; i++) addBug(w, `b${i}`);
    startRound(w, { seconds: 90 });
    for (let i = 0; i < 100; i++) step(w, 50);
    const json = JSON.stringify(buildGuardianView(w));
    expect(json.length).toBeLessThan(2048);
  });
  it("counts attackers, carriers and availability from the world", () => {
    const w = createWorld(1);
    for (let i = 0; i < 6; i++) addBug(w, `b${i}`);
    startRound(w, { seconds: 90 });
    w.balance.zapRadius = -1;
    w.guardian.x = 0; w.guardian.z = -10;
    const bugs = [...w.bugs.values()];
    bugs.slice(0, 4).forEach((b) => { b.x = RACKS[0].x + 1; b.z = RACKS[0].z - 1; });
    bugs[4].x = 0; bugs[4].z = -15; bugs[4].carrying = true;
    bugs[5].x = 18; bugs[5].z = -18;
    const v = buildGuardianView(w);
    expect(v.racks[0].attackers).toBe(4);
    expect(v.carriers.count).toBe(1);
    expect(v.carriers.nearest_to_exit_m).toBe(4);
    expect(v.available_actions).toEqual(["hunt", "guard", "shockwave", "firewall"]);
    setGuardianAction(w, "shockwave");
    expect(buildGuardianView(w).available_actions).not.toContain("shockwave");
    expect(buildGuardianView(w).guardian.shockwave_cooldown_s).toBe(8);
  });
});

describe("Random brain (AI-4)", () => {
  it("only picks available actions, roughly uniformly, with uniform scores", () => {
    const b = randomBrain(seededRng(9));
    const v = view({ available_actions: ["hunt", "guard", "reboot"] });
    const counts: Record<string, number> = {};
    for (let i = 0; i < 3000; i++) { const r = sync(b.decide(v)); counts[r.pick] = (counts[r.pick] ?? 0) + 1; }
    expect(Object.keys(counts).sort()).toEqual(["guard", "hunt", "reboot"]);
    for (const n of Object.values(counts)) expect(n).toBeGreaterThan(850);
    const r = sync(b.decide(v));
    expect(r.scoresKind).toBe("uniform");
    expect(r.scores.shockwave).toBe(0);
    expect(r.scores.hunt).toBeCloseTo(1 / 3);
  });
});

describe("Rules brain (AI-5)", () => {
  const pick = (v: GuardianView) => rulesPick(v);
  it("row 1: shockwave when a crowd is in range", () => {
    expect(pick(view({ g: { bugs_within_shockwave: 8 } }))).toEqual({ pick: "shockwave", row: 1 });
    expect(pick(view({ n_bugs: 300, g: { bugs_within_shockwave: 20 } })).row).not.toBe(1); // needs 0.08 * 300 = 24
  });
  it("row 2: firewall a far rack under heavy attack (not the one the Guardian is at)", () => {
    expect(pick(view({ racks: [{ attackers: 6, distance_from_guardian: 15 }] }))).toEqual({ pick: "firewall", row: 2 });
    expect(pick(view({ racks: [{ attackers: 6, distance_from_guardian: 2 }] })).row).not.toBe(2);
    expect(pick(view({ racks: [{ attackers: 6, distance_from_guardian: 15, firewalled: true }] })).row).not.toBe(2);
  });
  it("row 2 doesn't fire when the rack the firewall would lock is the one the Guardian guards (review #1)", () => {
    // Rack 1 (far) has 6 attackers, rack 2 (where the Guardian stands) has 9: the sim would lock rack 2.
    const v = view({ racks: [{ attackers: 6, distance_from_guardian: 15 }, { attackers: 9, distance_from_guardian: 2 }] });
    expect(pick(v).row).not.toBe(2);
    // Same counts, but the busiest rack is the far one: firewall it.
    const v2 = view({ racks: [{ attackers: 9, distance_from_guardian: 15 }, { attackers: 6, distance_from_guardian: 2 }] });
    expect(pick(v2)).toEqual({ pick: "firewall", row: 2 });
  });
  it("row 3: reboot when a rack is low and it's allowed", () => {
    const v = view({ tokens_kept_pct: 80, racks: [{ tokens_left_pct: 20 }], available_actions: ["hunt", "guard", "reboot"] });
    expect(pick(v)).toEqual({ pick: "reboot", row: 3 });
    expect(pick({ ...v, available_actions: ["hunt", "guard"] }).row).not.toBe(3); // blocked: bugs nearby
  });
  it("row 4: guard when carriers are on the field", () => {
    expect(pick(view({ carriers: { count: 3, nearest_to_exit_m: 9, nearest_to_guardian_m: 5 } }))).toEqual({ pick: "guard", row: 4 });
  });
  it("row 5: hunt when nothing else applies, so the Guardian never idles", () => {
    expect(pick(view())).toEqual({ pick: "hunt", row: 5 });
  });
  it("skips unavailable rows (shockwave cooling down)", () => {
    const v = view({ g: { bugs_within_shockwave: 8 }, available_actions: ["hunt", "guard", "firewall"] });
    expect(pick(v).pick).not.toBe("shockwave");
  });
  it("every action is reachable (AI-5d)", () => {
    const reached = new Set<Action>([
      pick(view({ g: { bugs_within_shockwave: 8 } })).pick,
      pick(view({ racks: [{ attackers: 6, distance_from_guardian: 15 }] })).pick,
      pick(view({ tokens_kept_pct: 80, racks: [{ tokens_left_pct: 20 }], available_actions: ["hunt", "guard", "reboot"] })).pick,
      pick(view({ carriers: { count: 5, nearest_to_exit_m: 3, nearest_to_guardian_m: 4 } })).pick,
      pick(view()).pick,
    ]);
    expect([...reached].sort()).toEqual([...ACTIONS].sort());
  });
  it("display scores: pick 0.6, others share 0.4, unavailable 0", () => {
    const s = rulesScores("guard", ["hunt", "guard", "reboot"]);
    expect(s).toEqual({ hunt: 0.2, guard: 0.6, shockwave: 0, firewall: 0, reboot: 0.2 });
    expect(rulesScores("hunt", ["hunt"]).hunt).toBe(1);
    const r = sync(rulesBrain().decide(view()));
    expect(r.scoresKind).toBe("pickOnly");
    expect(r.source).toBe("rules");
  });
});

describe("threat (AI-5c) and the Decision stand-in", () => {
  it("rates threat from the view", () => {
    expect(threatFrom(view())).toBe("low");
    expect(threatFrom(view({ racks: [{ attackers: 4 }] }))).toBe("medium");
    expect(threatFrom(view({ tokens_kept_pct: 64 }))).toBe("high");    // within 5 points of the 60% line (AI-5c)
    expect(threatFrom(view({ tokens_kept_pct: 66 }))).toBe("low");
    expect(threatFrom(view({ racks: [{ tokens_left_pct: 20 }] }))).toBe("high");
  });
  it("Decision without Azure config plays Rules and says 'fallback'", () => {
    const r = sync(decisionStandIn().decide(view()));
    expect(r.source).toBe("fallback");
    expect(r.pick).toBe("hunt");
  });
});

describe("Rules and the sim agree on the firewall's rack", () => {
  it("firewallTarget(view) is the rack the sim locks, across 300 random worlds", async () => {
    const { mostAttackedRack } = await import("../sim/guardian.ts");
    const { firewallTarget } = await import("./brain.ts");
    for (let seed = 1; seed <= 300; seed++) {
      const w = createWorld(seed);
      const rng = seededRng(seed * 7);
      for (let i = 0; i < 30; i++) addBug(w, `b${i}`);
      startRound(w, { seconds: 90 });
      for (const b of w.bugs.values()) {
        const r = RACKS[Math.floor(rng() * 3)];
        b.x = r.x + (rng() * 10 - 5); b.z = r.z + (rng() * 10 - 5);
      }
      w.guardian.x = rng() * 30 - 15; w.guardian.z = rng() * 30 - 15;
      expect(firewallTarget(buildGuardianView(w)).id).toBe(mostAttackedRack(w).id);
    }
  });
  it("agrees on a near-tie that rounded distances would get wrong (Copilot)", async () => {
    const { mostAttackedRack } = await import("../sim/guardian.ts");
    const { firewallTarget } = await import("./brain.ts");
    const w = createWorld(1);
    for (let i = 0; i < 4; i++) addBug(w, `b${i}`);
    startRound(w, { seconds: 90 });
    const [r1, , r3] = RACKS, bugs = [...w.bugs.values()];
    bugs[0].x = r1.x; bugs[0].z = r1.z + 1; bugs[1].x = r1.x; bugs[1].z = r1.z - 1;  // 2 on rack 1
    bugs[2].x = r3.x; bugs[2].z = r3.z + 1; bugs[3].x = r3.x; bugs[3].z = r3.z - 1;  // 2 on rack 3
    w.guardian.x = (r1.x + r3.x) / 2 + 0.01; w.guardian.z = (r1.z + r3.z) / 2;      // a hair nearer one of them
    expect(firewallTarget(buildGuardianView(w)).id).toBe(mostAttackedRack(w).id);
  });
});

describe("guard baseline", () => {
  it("always guards, never chases, and reports itself", () => {
    const r = sync(guardBrain().decide(view({ racks: [{ attackers: 9, distance_from_guardian: 15 }] })));
    expect(r).toMatchObject({ pick: "guard", source: "guard", scoresKind: "pickOnly" });
  });
});
