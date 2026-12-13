import { describe, expect, it } from "vitest";
import { thoughtFor, thoughtText, topMoves, type GuardianLike } from "./thought.ts";

const g = (o: Partial<GuardianLike> = {}): GuardianLike => ({
  pHunt: 0.08, pGuard: 0.3, pShockwave: 0.62, pFirewall: 0, pReboot: 0, pick: "shockwave", available: "hunt,guard,shockwave", ...o,
});

describe("topMoves", () => {
  it("lists the top 3 available moves, biggest first", () =>
    expect(topMoves(g())).toEqual([
      { action: "shockwave", pct: 62, chosen: true }, { action: "guard", pct: 30, chosen: false }, { action: "hunt", pct: 8, chosen: false },
    ]));
  it("never shows a blocked move, even with a score", () =>
    expect(topMoves(g({ pFirewall: 0.9, available: "guard,hunt" })).map((r) => r.action)).toEqual(["guard", "hunt"]));
  it("the pick wins a tie", () =>
    expect(topMoves(g({ pGuard: 0.5, pShockwave: 0.5, pick: "shockwave" }))[0].action).toBe("shockwave"));
});

describe("thoughtFor", () => {
  const dec = (o: Partial<GuardianLike> = {}, scoresKind = "probs") => thoughtFor({ brain: "decision", brainSource: "decision", scoresKind, guardian: g(o) })!;
  it("Decision shows its odds", () => expect(thoughtText(dec())).toBe("Decision is leaning: shockwave 62%, guard 30%, hunt 8%"));
  it("sure at 70% and up", () => expect(dec({ pShockwave: 0.7 }).mood).toBe("sure"));
  it("torn under 45%", () => expect(dec({ pShockwave: 0.4, pGuard: 0.35, pHunt: 0.25 }).mood).toBe("torn"));
  it("a Decision answer without odds shows the pick only", () => expect(dec({}, "pickOnly")).toMatchObject({ rows: [], head: "🧠 Decision picked SHOCKWAVE" }));
  it("Rules says its rule, no odds", () =>
    expect(thoughtFor({ brain: "rules", brainSource: "rules", scoresKind: "pickOnly", guardian: g({ pick: "guard" }) })).toEqual({ head: "📏 Rule says GUARD", rows: [], mood: "rule" }));
  it("Random says what it rolled, out of how many", () =>
    expect(thoughtFor({ brain: "random", brainSource: "random", scoresKind: "uniform", guardian: g({ pick: "hunt" }) })!.head).toBe("🎲 Rolled HUNT · 1 in 3"));
  it("fallback says Decision is offline", () =>
    expect(thoughtFor({ brain: "decision", brainSource: "fallback", scoresKind: "pickOnly", guardian: g({ pick: "guard" }) })!.mood).toBe("fallback"));
  it("a fallback tick with the breaker closed is a blip, not offline", () =>
    expect(thoughtFor({ brain: "decision", brainSource: "fallback", scoresKind: "pickOnly", guardian: g({ pick: "guard", breaker: "closed" }) })).toEqual({ head: "🧠 Decision thinking… · rule says GUARD", rows: [], mood: "rule" }));
  it("forced offline, open breaker or budget still say offline", () => {
    for (const breaker of ["forced", "open", "half-open", "budget", "off"])
      expect(thoughtFor({ brain: "decision", brainSource: "fallback", scoresKind: "pickOnly", guardian: g({ pick: "guard", breaker }) })!.mood).toBe("fallback");
  });
  it("nothing before the first pick", () => expect(thoughtFor({ brain: "", brainSource: "", scoresKind: "", guardian: g({ pick: "" }) })).toBeNull());
});
