import { describe, expect, it } from "vitest";
import type { GuardianView } from "@bugswarm/shared";
import { followText } from "./follow-text.ts";
import { runRound } from "./run.ts";

describe("bench (BENCH-1, BENCH-2)", () => {
  it("is deterministic per seed and differs across seeds", () => {
    const a = runRound({ n: 30, seed: 7, mix: "mixed", seconds: 20, brain: "random" });
    const b = runRound({ n: 30, seed: 7, mix: "mixed", seconds: 20, brain: "random" });
    const c = runRound({ n: 30, seed: 8, mix: "mixed", seconds: 20, brain: "random" });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });
  it("each bot's random stream is its own (paired seeds, BENCH-2)", async () => {
    const { seededRng, createWorld, addBug } = await import("../../apps/server/src/sim/world.ts");
    const { botContext, botStreams, wander } = await import("./policies.ts");
    const w = createWorld(1);
    const a = addBug(w, "a"), b = addBug(w, "b");
    // Run 1: only bot a decides (b is "zapped"). Run 2: a and b both decide, interleaved.
    const solo = botContext(w, botStreams(7, seededRng), new Map());
    const both = botContext(w, botStreams(7, seededRng), new Map());
    const headsSolo: number[] = [], headsBoth: number[] = [];
    for (let i = 0; i < 50; i++) {
      headsSolo.push(wander(w, a, solo).dx);
      wander(w, b, both);
      headsBoth.push(wander(w, a, both).dx);
    }
    expect(headsSolo).toEqual(headsBoth); // b's turns don't shift a's choices
  });
  it("rejects tick lengths the 50 ms step can't hit", () => {
    expect(() => runRound({ n: 5, seed: 1, mix: "greedy", seconds: 5, brainTickMs: 120 })).toThrow(/multiple of 50/);
  });
  it("greedy bots actually steal tokens", () => {
    const r = runRound({ n: 30, seed: 1, mix: "greedy", seconds: 30 });
    expect(r.tokensTotal - r.tokensKept).toBeGreaterThan(0);
  });
});

describe("lockstep Decision (BENCH-4)", async () => {
  const { runRoundLockstep, cellLockstep } = await import("./run.ts");
  const { lockstepDecisionBrain } = await import("../../apps/server/src/brains/decision/brain.ts");
  const { CallBudget } = await import("../../apps/server/src/brains/decision/breaker.ts");
  const { rulesPick } = await import("../../apps/server/src/brains/brain.ts");
  type Client = import("../../apps/server/src/brains/decision/client.ts").DecisionClient;
  const zero = { hunt: 0, guard: 0, shockwave: 0, firewall: 0, reboot: 0 };
  // A "Decision" that answers exactly like Rules, after a real (async) wait.
  const rulesLike: Client = { optionSetId: "test", call: async (v) => { await Promise.resolve(); const pick = rulesPick(v).pick; return { pick, scores: { ...zero, [pick]: 1 }, scoresKind: "pickOnly", ms: 1 }; } };

  it("waits for every answer: a Rules-like Decision reproduces the Rules round exactly (paired seeds)", async () => {
    const o = { n: 40, seed: 77, mix: "mixed" as const, seconds: 20 };
    const lock = await runRoundLockstep(o, lockstepDecisionBrain(rulesLike, new CallBudget(10_000)));
    expect(lock).toEqual(runRound({ ...o, brain: "rules" }));
  });

  it("counts calls and excludes rounds that fell back on more than 5% of ticks", async () => {
    let n = 0;
    const flaky: Client = { optionSetId: "test", call: async (v) => { if (++n % 5 === 0) throw new Error("timeout"); return rulesLike.call(v); } };
    const budget = new CallBudget(10_000);
    const c = await cellLockstep({ n: 20, mix: "mixed", seconds: 10 }, 3, () => lockstepDecisionBrain(flaky, budget));
    expect(c.invalid).toBe(3); // 20% fallback in every round
    expect(c.rounds).toBe(0);
    expect(c.calls).toBe(budget.used);
    expect(c.failures).toBeGreaterThan(0);
    expect(c.p50Ms).toBeNull();        // latency of invalid rounds isn't reported
    expect(c.ms).toBeGreaterThan(0);   // but the time they took still counts per round
  });
});

describe("follow-text (v1 wording without a model)", () => {
  const view = (n: number, attackers: number) => ({
    n_bugs: n, available_actions: ["hunt", "guard"], firewall_target: "rack_1",
    guardian: { bugs_within_shockwave: 0 },
    racks: [{ id: "rack_1", attackers, firewalled: false, distance_from_guardian: 3 }],
  }) as unknown as GuardianView;
  it("guards only when a rack reaches the limit", () => {
    expect(followText(view(20, 9), 10)).toBe("hunt");
    expect(followText(view(20, 10), 10)).toBe("guard");
    expect(followText(view(300, 59), 60)).toBe("hunt");
  });
});
