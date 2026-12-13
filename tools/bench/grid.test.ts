import { describe, expect, it } from "vitest";
import { assertUnderCap, callsPerRound, costPlan } from "./cost.ts";
import { meanCI, pairedDiff, quantile, wilson } from "./stats.ts";
import { csv, markdown, summarise, syncRows } from "./grid.ts";
import { runRound, runRoundRealtime } from "./run.ts";

describe("cost check (BENCH-7)", () => {
  it("matches the spec example: 300 rounds × 180 = 54,000 calls", () => {
    expect(callsPerRound(90, 500)).toBe(180);
    expect(300 * callsPerRound(90, 500)).toBe(54_000);
  });
  it("plans lockstep + realtime per N and rounds the cap up", () => {
    const p = costPlan({ brainTickMs: 500 });
    expect(p.total).toBe(3 * 100 * 180 + 3 * 20 * 180); // 64,800
    expect(p.recommendedCap).toBe(75_000);
    expect(costPlan({ brainTickMs: 1000 }).total).toBe(32_400);
  });
  it("refuses a plan over the cap", () => {
    expect(() => assertUnderCap(64_800, 60_000)).toThrow(/BENCH_CALL_CAP/);
    expect(() => assertUnderCap(60_000, 60_000)).not.toThrow();
  });
});

describe("stats (BENCH-6)", () => {
  it("wilson handles the edges", () => {
    expect(wilson(0, 0)).toMatchObject({ value: 0, n: 0 });
    const all = wilson(20, 20);
    expect(all.high).toBe(1);
    expect(all.low).toBeGreaterThan(0.8);
  });
  it("meanCI is centred and shrinks with n", () => {
    const small = meanCI([1, 2, 3, 4, 5]), big = meanCI(Array.from({ length: 500 }, (_, i) => (i % 5) + 1));
    expect(small.value).toBe(3);
    expect(big.high - big.low).toBeLessThan(small.high - small.low);
  });
  it("quantile uses nearest rank", () => {
    expect(quantile([], 0.5)).toBeNull();
    expect(quantile([5, 1, 3, 2, 4], 0.5)).toBe(3);
    expect(quantile([5, 1, 3, 2, 4], 0.95)).toBe(5);
  });
  it("pairedDiff only pairs shared seeds", () => {
    const a = [{ seed: 1, guardianWon: true, keptPct: 60 }, { seed: 2, guardianWon: true, keptPct: 70 }, { seed: 9, guardianWon: true, keptPct: 0 }];
    const b = [{ seed: 1, guardianWon: false, keptPct: 50 }, { seed: 2, guardianWon: true, keptPct: 60 }];
    const d = pairedDiff(a, b);
    expect(d.pairs).toBe(2);
    expect(d.winDiff.value).toBe(0.5);
    expect(d.keptDiff.value).toBe(10);
  });
});

describe("grid output (BENCH-8)", () => {
  const rows = [...syncRows("random", 20, "mixed", 5, 10), ...syncRows("rules", 20, "mixed", 5, 10)];
  it("writes one CSV line per round with a header", () => {
    const lines = csv(rows).trim().split("\n");
    expect(lines).toHaveLength(11);
    expect(lines[0]).toMatch(/^brain,mode,n,mix,seed/);
  });
  it("summary labels bots only, counts invalid rounds and pairs Rules − Random", () => {
    rows[0] = { ...rows[0], valid: false };
    const md = markdown(rows, { date: "2026-12-13", commit: "abc", csvName: "x.csv", fake: false, tickMs: 500 });
    expect(md).toMatch(/bots only/);
    expect(md).toMatch(/Invalid rounds excluded: 1 of 10/);
    expect(md).toMatch(/rules \(sync\) − random \| mixed \| 20 \| 4 \|/);
    expect(summarise(rows).find((c) => c.brain === "random")!.invalid).toBe(1);
  });
});

describe("realtime runner (BENCH-5)", () => {
  it("with instant answers and no failures, a Rules-like realtime Decision plays the Rules round", async () => {
    const { realtimeDecisionBrain } = await import("../../apps/server/src/brains/decision/brain.ts");
    const { Breaker, CallBudget } = await import("../../apps/server/src/brains/decision/breaker.ts");
    const { rulesPick } = await import("../../apps/server/src/brains/brain.ts");
    const zero = { hunt: 0, guard: 0, shockwave: 0, firewall: 0, reboot: 0 };
    const client = { optionSetId: "t", call: async (v: any) => { const pick = rulesPick(v).pick; return { pick, scores: { ...zero, [pick]: 1 }, scoresKind: "pickOnly" as const, ms: 1 }; } };
    const clock = { t: 0 }, budget = new CallBudget(1000);
    const brain = realtimeDecisionBrain({ client, breaker: new Breaker(), budgets: [budget], brainTickMs: 500, now: () => clock.t });
    const o = { n: 10, seed: 5, mix: "mixed" as const, seconds: 3 };
    const r = await runRoundRealtime(o, brain, clock);
    // Answers are one tick stale in realtime, so picks may differ from Rules; the round must still finish,
    // call once per tick and never fail.
    expect(r.seed).toBe(5);
    expect(brain.stats.calls).toBe(6);
    expect(brain.stats.failures).toBe(0);
    expect(r.tokensTotal).toBe(runRound({ ...o, brain: "rules" }).tokensTotal);
  }, 10_000);
});
