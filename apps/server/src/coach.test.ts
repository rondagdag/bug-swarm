import { describe, expect, it } from "vitest";
import { OPTION_SET_V1, type GuardianView, type RoundResult } from "@bugswarm/shared";
import { MomentTracker, applyProposal, askCoach, checkProposal, offlineSummary, wakeCoach, withOptionSet } from "./coach.ts";
import type { DecisionClient } from "./brains/decision/client.ts";

const result = (o: Partial<RoundResult> = {}): RoundResult => ({
  round: 2, brain: "decision", optionSet: "v1", n: 50, seed: 1, tokensTotal: 300, tokensKept: 120, keptPct: 40, guardianWon: false,
  zaps: 30, actionCounts: { hunt: 5, guard: 10, shockwave: 2, firewall: 1, reboot: 40 }, decisionCalls: 180, decisionFailures: 0,
  decisionPending: 0, decisionP50Ms: 170, decisionP95Ms: 210, fallbackShare: 0, valid: true, bots: 40, topThieves: [], ...o,
});

const view = (kept: number, attackers = 0): GuardianView => ({
  round_seconds_left: 60, n_bugs: 50, tokens_kept_pct: kept,
  guardian: { zone: "center" as never, current_action: "guard", shockwave_cooldown_s: 0, firewall_cooldown_s: 0, bugs_within_zap: 1, bugs_within_shockwave: 2 },
  racks: [
    { id: "A", tokens_left: 50, tokens_left_pct: 50, attackers: 1, channeling: 0, firewalled: false, distance_from_guardian: 5 },
    { id: "B", tokens_left: 50, tokens_left_pct: 50, attackers, channeling: 0, firewalled: false, distance_from_guardian: 9 },
  ],
  carriers: { count: 3, nearest_to_exit_m: 4, nearest_to_guardian_m: 6 },
  bugs_by_zone: {} as GuardianView["bugs_by_zone"], firewall_target: "B", available_actions: ["hunt", "guard", "reboot"],
} as unknown as GuardianView);

describe("MomentTracker", () => {
  it("finds the biggest drops, one window apart", () => {
    const m = new MomentTracker();
    m.reset(1000);
    // 0-10 s: steady; 10 s: reboot while B is swarmed, then a 20-point drop; 30 s: a smaller drop.
    const kept = (t: number) => (t < 10_000 ? 100 : t < 15_000 ? 100 - (t - 10_000) / 250 : t < 30_000 ? 80 : t < 35_000 ? 80 - (t - 30_000) / 1000 : 75);
    for (let t = 0; t <= 40_000; t += 500) m.push(1000 + t, view(kept(t), t >= 10_000 && t < 15_000 ? 14 : 2), t === 10_000 ? "reboot" : "guard", "decision");
    const s = m.summary(0.01);
    expect(s.ticks).toBe(81);
    expect(s.pickCounts.reboot).toBe(1);
    expect(s.worstMoments[0]).toMatchObject({ at: 10, pick: "reboot", keptPctBefore: 100, keptPctAfter: 80, hottestRack: "B", attackers: 14 });
    expect(s.worstMoments[1]!.at).toBeGreaterThanOrEqual(25);
    expect(s.worstMoments.length).toBeLessThanOrEqual(5);
  });
});

describe("checkProposal (CO-6)", () => {
  it("keeps wording changes for known actions and fills 'before' from the real set", () => {
    const p = checkProposal({ kind: "criteria", action: "reboot", before: "fake", after: "Only when quiet.\nReally." }, OPTION_SET_V1);
    expect(p).toEqual({ kind: "criteria", action: "reboot", before: OPTION_SET_V1.criteria.reboot, after: "Only when quiet. Really.", why: "" });
  });
  it("drops unknown actions, kinds, empty and unchanged wording", () => {
    expect(checkProposal({ kind: "criteria", action: "teleport", after: "x" }, OPTION_SET_V1)).toBeNull();
    expect(checkProposal({ kind: "rules", after: "x" }, OPTION_SET_V1)).toBeNull();
    expect(checkProposal({ kind: "instructions", after: "  " }, OPTION_SET_V1)).toBeNull();
    expect(checkProposal({ kind: "instructions", after: OPTION_SET_V1.instructions }, OPTION_SET_V1)).toBeNull();
    expect(checkProposal(null, OPTION_SET_V1)).toBeNull();
  });
});

describe("applyProposal (CO-5)", () => {
  it("makes a new versioned set and leaves the old one alone", () => {
    const next = applyProposal(OPTION_SET_V1, { kind: "criteria", action: "hunt", before: "", after: "New hunt." }, 2);
    expect(next.id).toBe("v2-coached");
    expect(next.criteria.hunt).toBe("New hunt.");
    expect(next.criteria.guard).toBe(OPTION_SET_V1.criteria.guard);
    expect(OPTION_SET_V1.criteria.hunt).not.toBe("New hunt.");
    expect(applyProposal(next, { kind: "instructions", before: "", after: "Be bold." }, 3)).toMatchObject({ id: "v3-coached", instructions: "Be bold." });
  });
  it("pins the Decision client to the room's set", async () => {
    const seen: string[] = [];
    const base: DecisionClient = { optionSetId: "v1", call: async (_v, set) => { seen.push(set!.id); return { pick: "guard", scores: {}, ms: 1 } as never; } };
    const c = withOptionSet(base, { ...OPTION_SET_V1, id: "v2-coached" });
    await c.call(view(100));
    expect(c.optionSetId).toBe("v2-coached");
    expect(seen).toEqual(["v2-coached"]);
  });
});

describe("askCoach (CO-1..CO-4)", () => {
  const req = { result: result(), history: [], log: { ticks: 0, pickCounts: {}, fallbackShare: 0, worstMoments: [] }, optionSet: OPTION_SET_V1 };

  it("parses a review, cleans the text and validates the proposal", async () => {
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      expect((init.headers as Record<string, string>)["x-coach-key"]).toBe("k");
      return new Response(JSON.stringify({
        text: "x".repeat(400), model: "gpt-4.1-mini", ms: 2100.4,
        trace: [{ tool: "get_round_summary", note: "kept 40%" }],
        proposal: { kind: "criteria", action: "reboot", after: "Only when quiet." },
      }));
    }) as typeof fetch;
    const msg = await askCoach(req, { url: "http://coach", key: "k", timeoutMs: 1000, fetchImpl });
    expect(msg.source).toBe("coach");
    expect(msg.text.length).toBe(280);
    expect(msg.trace).toEqual([{ tool: "get_round_summary", note: "kept 40%" }]);
    expect(msg.proposal?.before).toBe(OPTION_SET_V1.criteria.reboot);
    expect(msg.ms).toBe(2100);
  });

  it("throws on HTTP errors and timeouts, so the room shows the offline summary", async () => {
    const bad = (async () => new Response("nope", { status: 502 })) as unknown as typeof fetch;
    await expect(askCoach(req, { url: "http://coach", timeoutMs: 1000, fetchImpl: bad })).rejects.toThrow("HTTP 502");
    const hang = ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))))) as typeof fetch;
    await expect(askCoach(req, { url: "http://coach", timeoutMs: 20, fetchImpl: hang })).rejects.toThrow("no answer within 20 ms");
  });

  it("offline summary is short and says why", () => {
    const t = offlineSummary(result());
    expect(t).toContain("Round 2 (Decision): the Guardian lost, keeping 40%");
    expect(t).toContain("Favourite move: reboot");
    expect(t.length).toBeLessThanOrEqual(280);
  });
});

describe("wakeCoach", () => {
  it("pings /health and swallows errors", async () => {
    const urls: string[] = [];
    wakeCoach("http://coach", (async (u: string) => { urls.push(u); throw new Error("down"); }) as unknown as typeof fetch);
    await new Promise((r) => setTimeout(r, 5));
    expect(urls).toEqual(["http://coach/health"]);
  });
});
