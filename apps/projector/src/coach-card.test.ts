import { describe, expect, it } from "vitest";
import { wordDiff } from "./coach-card.ts";

describe("wordDiff", () => {
  it("marks added and removed words", () => {
    expect(wordDiff("Best when quiet: restore tokens.", "Best when quiet and no rack is swarmed: restore tokens.")).toEqual([
      { text: "Best when quiet", kind: "same" },
      { text: "and no rack is swarmed:", kind: "add" },
      { text: "restore tokens.", kind: "same" },
    ]);
    expect(wordDiff("hunt the bugs now", "guard the bugs")).toEqual([
      { text: "hunt", kind: "del" },
      { text: "guard", kind: "add" },
      { text: "the bugs", kind: "same" },
      { text: "now", kind: "del" },
    ]);
  });
  it("ignores trailing punctuation", () => {
    expect(wordDiff("zap the attackers", "zap the attackers. Go first.")).toEqual([
      { text: "zap the attackers.", kind: "same" },
      { text: "Go first.", kind: "add" },
    ]);
  });
  it("handles empty sides", () => {
    expect(wordDiff("", "new words")).toEqual([{ text: "new words", kind: "add" }]);
    expect(wordDiff("old", "")).toEqual([{ text: "old", kind: "del" }]);
  });
});
