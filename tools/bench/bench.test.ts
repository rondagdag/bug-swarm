import { describe, expect, it } from "vitest";
import { runRound } from "./run.ts";

describe("bench (BENCH-1, BENCH-2)", () => {
  it("is deterministic per seed and differs across seeds", () => {
    const a = runRound({ n: 30, seed: 7, mix: "mixed", seconds: 20 });
    const b = runRound({ n: 30, seed: 7, mix: "mixed", seconds: 20 });
    const c = runRound({ n: 30, seed: 8, mix: "mixed", seconds: 20 });
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });
  it("greedy bots actually steal tokens", () => {
    const r = runRound({ n: 30, seed: 1, mix: "greedy", seconds: 30 });
    expect(r.tokensTotal - r.tokensKept).toBeGreaterThan(0);
  });
});
