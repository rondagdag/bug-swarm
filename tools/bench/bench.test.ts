import { describe, expect, it } from "vitest";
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
