import { describe, expect, it, vi } from "vitest";
import { OPTION_SET_V1, type Action, type GuardianView } from "@bugswarm/shared";
import { readFileSync } from "node:fs";
import { parseDecision, ParseError } from "./parse.ts";
import { buildRequest, createDecisionClient, DecisionError, type DecisionClient } from "./client.ts";
import { Breaker, CallBudget, DailyBudget, shownState } from "./breaker.ts";
import { DecisionUnreachable, lockstepDecisionBrain, realtimeDecisionBrain } from "./brain.ts";

const AVAIL: Action[] = ["hunt", "guard", "shockwave", "firewall"];

function view(available: Action[] = AVAIL): GuardianView {
  return {
    round_seconds_left: 60, n_bugs: 20, tokens_kept_pct: 90,
    guardian: { zone: "open", current_action: "guard", shockwave_cooldown_s: 0, firewall_cooldown_s: 0, bugs_within_zap: 0, bugs_within_shockwave: 0 },
    racks: [
      { id: "rack_1", tokens_left: 40, tokens_left_pct: 90, attackers: 3, channeling: 0, firewalled: false, distance_from_guardian: 10 },
      { id: "rack_2", tokens_left: 40, tokens_left_pct: 90, attackers: 0, channeling: 0, firewalled: false, distance_from_guardian: 5 },
      { id: "rack_3", tokens_left: 40, tokens_left_pct: 90, attackers: 0, channeling: 0, firewalled: false, distance_from_guardian: 12 },
    ],
    carriers: { count: 0, nearest_to_exit_m: null, nearest_to_guardian_m: null },
    bugs_by_zone: { rack_1: 3, rack_2: 0, rack_3: 0, open: 17, exit_lane: 0 },
    firewall_target: "rack_1",
    available_actions: available,
  } as GuardianView;
}

// ---------- parser (AI-8) ----------
describe("parseDecision", () => {
  it("parses the real Decision response saved in Phase 0 (OQ-1: scores are next_move.probabilities)", () => {
    const sample = JSON.parse(readFileSync(new URL("../../../../../docs/decision-response-sample.json", import.meta.url), "utf8"));
    const r = parseDecision(sample, ["hunt", "guard", "shockwave", "firewall"]);
    expect(r.pick).toBe("shockwave");
    expect(r.scoresKind).toBe("probs");
    expect(r.scores.shockwave).toBeGreaterThan(0.98);
    expect(r.scores.reboot).toBe(0);
  });

  it("reads the pick and a probability map, renormalised over available actions", () => {
    const r = parseDecision({ answers: { next_move: { choice: "guard", probabilities: { hunt: 0.2, guard: 0.6, shockwave: 0.1, firewall: 0.1, reboot: 0.5 } } } }, AVAIL);
    expect(r.pick).toBe("guard");
    expect(r.scoresKind).toBe("probs");
    expect(r.scores.reboot).toBe(0); // not available: dropped
    expect(r.scores.guard).toBeCloseTo(0.6);
    expect(Object.values(r.scores).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
  it("reads a list of { option, probability }", () => {
    const r = parseDecision({ answers: { next_move: { choice: "hunt", scores: [{ option: "hunt", probability: 3 }, { option: "guard", probability: 1 }] } } }, AVAIL);
    expect(r.scoresKind).toBe("probs");
    expect(r.scores.hunt).toBeCloseTo(0.75);
  });
  it("falls back to one-hot 'pick only' when there are no scores", () => {
    const r = parseDecision({ answers: { next_move: { choice: "firewall", reasoning: "busy rack" } } }, AVAIL);
    expect(r.scoresKind).toBe("pickOnly");
    expect(r.scores).toMatchObject({ firewall: 1, hunt: 0, guard: 0 });
  });
  it("treats scores that are all zero or junk as pick only", () => {
    const r = parseDecision({ answers: { next_move: { choice: "hunt", probabilities: { hunt: 0, guard: -1 } } } }, AVAIL);
    expect(r.scoresKind).toBe("pickOnly");
  });
  it("rejects a pick that isn't available, isn't an action, or is missing", () => {
    expect(() => parseDecision({ answers: { next_move: { choice: "reboot" } } }, AVAIL)).toThrow(ParseError);
    expect(() => parseDecision({ answers: { next_move: { choice: "dance" } } }, AVAIL)).toThrow(ParseError);
    expect(() => parseDecision({ answers: {} }, AVAIL)).toThrow(ParseError);
    expect(() => parseDecision(null, AVAIL)).toThrow(ParseError);
  });
  it("reads an optional threat answer and ignores unknown ones", () => {
    expect(parseDecision({ answers: { next_move: { choice: "hunt" }, threat_level: { choice: "high" } } }, AVAIL).threat).toBe("high");
    expect(parseDecision({ answers: { next_move: { choice: "hunt" }, threat_level: { choice: "doom" } } }, AVAIL).threat).toBeUndefined();
  });
});

// ---------- client (AI-6, AI-7, AI-10) ----------
const okJson = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("DecisionClient", () => {
  it("sends only available actions as criteria, from the option set", () => {
    const body = buildRequest(view(["hunt", "guard"]), "dep-1");
    const crit = (body.questions.next_move as { criteria: Record<string, string> }).criteria;
    expect(Object.keys(crit)).toEqual(["hunt", "guard"]);
    expect(crit.guard).toBe(OPTION_SET_V1.criteria.guard);
    expect(body.model).toBe("dep-1");
    expect(body.questions).not.toHaveProperty("threat_level");
    expect(buildRequest(view(), "d", OPTION_SET_V1, true).questions).toHaveProperty("threat_level");
  });
  it("posts to the systemone path with the api-key header", async () => {
    const fetchImpl = vi.fn(async () => okJson({ answers: { next_move: { choice: "guard" } } }));
    const c = createDecisionClient({ endpoint: "https://x.example/", deployment: "d", apiKey: "k", timeoutMs: 450, fetchImpl: fetchImpl as typeof fetch });
    const r = await c.call(view());
    expect(r.pick).toBe("guard");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://x.example/providers/microsoft/v1/systemone");
    expect((init.headers as Record<string, string>)["api-key"]).toBe("k");
  });
  it("uses a cached Entra ID bearer token when there's no api key", async () => {
    const tokenProvider = vi.fn(async () => ({ token: "tok", expiresOnTimestamp: Date.now() + 3600_000 }));
    const fetchImpl = vi.fn(async () => okJson({ answers: { next_move: { choice: "hunt" } } }));
    const c = createDecisionClient({ endpoint: "https://x", deployment: "d", timeoutMs: 450, fetchImpl: fetchImpl as typeof fetch, tokenProvider });
    await c.call(view()); await c.call(view());
    expect(tokenProvider).toHaveBeenCalledTimes(1);
    expect(((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });
  it("the timeout covers getting the Entra ID token, and a slow token fetch is shared, not repeated (AI-10)", async () => {
    let resolveToken!: (t: { token: string; expiresOnTimestamp: number }) => void;
    const tokenProvider = vi.fn(() => new Promise<{ token: string; expiresOnTimestamp: number }>((r) => { resolveToken = r; }));
    const fetchImpl = vi.fn(async () => okJson({ answers: { next_move: { choice: "hunt" } } }));
    const c = createDecisionClient({ endpoint: "https://x", deployment: "d", timeoutMs: 30, fetchImpl: fetchImpl as typeof fetch, tokenProvider });
    // A hung credential used to hang the call (and the room's one-call gate) forever.
    await expect(c.call(view())).rejects.toMatchObject({ kind: "timeout" });
    await expect(c.call(view())).rejects.toMatchObject({ kind: "timeout" });
    expect(tokenProvider).toHaveBeenCalledTimes(1);
    resolveToken({ token: "late", expiresOnTimestamp: Date.now() + 3600_000 });
    await expect(c.call(view())).resolves.toMatchObject({ pick: "hunt" });
    expect(tokenProvider).toHaveBeenCalledTimes(1);
  });
  it("warm() fetches a slow first token ahead of the round, so the first call doesn't time out (AI-10/11)", async () => {
    // A cold managed-identity token can take seconds; with a 450 ms call budget that used to open the breaker.
    const tokenProvider = vi.fn(() => new Promise<{ token: string; expiresOnTimestamp: number }>((r) =>
      setTimeout(() => r({ token: "tok", expiresOnTimestamp: Date.now() + 3600_000 }), 60)));
    const fetchImpl = vi.fn(async (_u: string, init?: RequestInit) =>
      init?.method === "HEAD" ? new Response(null, { status: 404 }) : okJson({ answers: { next_move: { choice: "hunt" } } }));
    const c = createDecisionClient({ endpoint: "https://x", deployment: "d", timeoutMs: 30, fetchImpl: fetchImpl as typeof fetch, tokenProvider });
    await c.warm!();
    expect(fetchImpl.mock.calls.some(([u, i]) => u === "https://x" && (i as RequestInit).method === "HEAD")).toBe(true);
    await expect(c.call(view())).resolves.toMatchObject({ pick: "hunt" });
    expect(tokenProvider).toHaveBeenCalledTimes(1);
  });
  it("warm() never throws, even when the token and the endpoint both fail", async () => {
    const c = createDecisionClient({ endpoint: "https://x", deployment: "d", timeoutMs: 30,
      fetchImpl: (async () => { throw new Error("offline"); }) as typeof fetch, tokenProvider: async () => { throw new Error("no identity"); } });
    await expect(c.warm!()).resolves.toBeUndefined();
  });
  it("renews a token in the background before it expires, without blocking the call", async () => {
    let n = 0;
    const tokenProvider = vi.fn(async () => ({ token: `tok${++n}`, expiresOnTimestamp: Date.now() + (n === 1 ? 2 * 60_000 : 3600_000) }));
    const fetchImpl = vi.fn(async () => okJson({ answers: { next_move: { choice: "hunt" } } }));
    const c = createDecisionClient({ endpoint: "https://x", deployment: "d", timeoutMs: 450, fetchImpl: fetchImpl as typeof fetch, tokenProvider });
    await c.call(view()); // tok1, 2 min left -> next call starts a background renewal
    await c.call(view());
    await new Promise((r) => setTimeout(r, 0));
    await c.call(view());
    const auth = (i: number) => ((fetchImpl.mock.calls[i] as unknown as [string, RequestInit])[1].headers as Record<string, string>).Authorization;
    expect([auth(0), auth(1), auth(2)]).toEqual(["Bearer tok1", "Bearer tok1", "Bearer tok2"]);
    expect(tokenProvider).toHaveBeenCalledTimes(2);
  });
  it("cancels the body of an HTTP error so the socket is freed", async () => {
    const cancel = vi.fn();
    const res = new Response(new ReadableStream({ cancel }), { status: 503 });
    const c = createDecisionClient({ endpoint: "https://x", deployment: "d", apiKey: "k", timeoutMs: 450, fetchImpl: (async () => res) as typeof fetch });
    await expect(c.call(view())).rejects.toMatchObject({ kind: "http", status: 503 });
    expect(cancel).toHaveBeenCalled();
  });
  it("times out, and classifies HTTP, network and parse failures", async () => {
    const slow = (async (_u: string, init: RequestInit) => new Promise((_, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
    const mk = (fetchImpl: typeof fetch) => createDecisionClient({ endpoint: "https://x", deployment: "d", apiKey: "k", timeoutMs: 30, fetchImpl });
    await expect(mk(slow).call(view())).rejects.toMatchObject({ kind: "timeout" });
    await expect(mk((async () => okJson({ error: "secret detail" }, 429)) as typeof fetch).call(view())).rejects.toMatchObject({ kind: "http", status: 429, message: "HTTP 429" });
    await expect(mk((async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch).call(view())).rejects.toMatchObject({ kind: "network" });
    await expect(mk((async () => okJson({ answers: { next_move: { choice: "reboot" } } })) as typeof fetch).call(view())).rejects.toBeInstanceOf(DecisionError);
  });
});

// ---------- breaker and budgets (AI-11..AI-13) ----------
describe("Breaker", () => {
  it("opens after 5 consecutive failures, half-opens after 10 s, and one trial decides", () => {
    let t = 0;
    const b = new Breaker({ now: () => t });
    for (let i = 0; i < 4; i++) { expect(b.allow()).toBe(true); b.failure(); }
    expect(b.status).toBe("closed");
    b.allow(); b.failure();
    expect(b.status).toBe("open");
    expect(b.allow()).toBe(false);
    t = 10_000;
    expect(b.status).toBe("half-open");
    expect(b.allow()).toBe(true);   // the one trial
    expect(b.allow()).toBe(false);  // no second call while it's out
    b.failure();
    expect(b.status).toBe("open");  // trial failed: open again
    t = 20_000;
    expect(b.allow()).toBe(true);
    b.success();
    expect(b.status).toBe("closed");
  });
  it("a success resets the failure count", () => {
    const b = new Breaker();
    for (let i = 0; i < 4; i++) b.failure();
    b.success();
    for (let i = 0; i < 4; i++) b.failure();
    expect(b.status).toBe("closed");
  });
  it("force offline blocks calls until toggled off", () => {
    const b = new Breaker();
    b.forced = true;
    expect(b.allow()).toBe(false);
    expect(b.status).toBe("forced");
    b.forced = false;
    expect(b.allow()).toBe(true);
  });
});

describe("budgets", () => {
  it("cap, raise, and the HUD shows 'budget' when one runs out (forced still wins)", () => {
    const ev = new CallBudget(2), b = new Breaker();
    ev.use(); ev.use();
    expect(ev.exhausted).toBe(true);
    expect(shownState(b, [ev])).toBe("budget");
    b.forced = true;
    expect(shownState(b, [ev])).toBe("forced");
    b.forced = false;
    ev.raise(1000);
    expect(ev.left).toBe(1000);
    expect(shownState(b, [ev])).toBe("closed");
  });
  it("rejects caps that could not be enforced", () => {
    for (const cap of [NaN, Infinity, -1, 1.5]) {
      expect(() => new CallBudget(cap)).toThrow(/call cap/);
      expect(() => new DailyBudget(cap)).toThrow(/call cap/);
    }
    expect(new CallBudget(0).exhausted).toBe(true);
  });
  it("the daily cap resets at UTC midnight", () => {
    let t = Date.parse("2026-12-01T23:59:00Z");
    const d = new DailyBudget(1, () => t);
    d.use();
    expect(d.exhausted).toBe(true);
    t = Date.parse("2026-12-02T00:00:01Z");
    expect(d.exhausted).toBe(false);
  });
  it("the daily count shown by /metrics rolls over at midnight too, even with no calls", () => {
    let t = Date.parse("2026-12-01T23:59:00Z");
    const d = new DailyBudget(5, () => t);
    d.use(); d.use();
    t = Date.parse("2026-12-02T00:00:01Z");
    expect(d.left).toBe(5);
    d.roll();
    expect(d.used).toBe(0);
  });
});

// ---------- realtime brain (AI-9) ----------
/** A client whose calls we settle by hand. */
function manualClient() {
  const pending: { view: GuardianView; resolve: (pick: Action) => void; reject: (e: Error) => void }[] = [];
  const client: DecisionClient = {
    optionSetId: "v1",
    call: (v) => new Promise((res, rej) => pending.push({
      view: v,
      resolve: (pick) => res({ pick, scores: { hunt: 0, guard: 0, shockwave: 0, firewall: 0, reboot: 0, [pick]: 1 }, scoresKind: "pickOnly", ms: 120 }),
      reject: rej,
    })),
  };
  return { client, pending };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("realtime Decision brain", () => {
  function setup(budgetCap = 100) {
    let t = 0;
    const { client, pending } = manualClient();
    const breaker = new Breaker({ now: () => t });
    const budget = new CallBudget(budgetCap);
    const brain = realtimeDecisionBrain({ client, breaker, budgets: [budget], brainTickMs: 500, now: () => t });
    return { brain, pending, breaker, budget, advance: (ms: number) => { t += ms; } };
  }

  it("never blocks: the first tick plays fallback while the call is out", () => {
    const { brain, pending } = setup();
    const r = brain.decide(view());
    expect(r.source).toBe("fallback");
    expect(pending).toHaveLength(1);
  });
  it("keeps at most one call in flight", () => {
    const { brain, pending, advance } = setup();
    brain.decide(view()); advance(500); brain.decide(view()); advance(500); brain.decide(view());
    expect(pending).toHaveLength(1);
    expect(brain.stats.calls).toBe(1);
  });
  it("uses the latest answer on the next tick, labelled decision", async () => {
    const { brain, pending, advance } = setup();
    brain.decide(view());
    pending[0].resolve("firewall"); await flush();
    advance(500);
    const r = brain.decide(view());
    expect(r).toMatchObject({ pick: "firewall", source: "decision", scoresKind: "pickOnly", latencyMs: 120 });
    expect(pending).toHaveLength(2); // and a new call went out
  });
  it("judges staleness by the snapshot's age, not the arrival time", async () => {
    const { brain, pending, advance } = setup();
    brain.decide(view());          // snapshot at t=0
    advance(900);
    pending[0].resolve("hunt"); await flush(); // arrives late, at t=900
    advance(200);                  // t=1100: answer is fresh by arrival (200 ms), stale by snapshot (1100 > 1000)
    expect(brain.decide(view()).source).toBe("fallback");
  });
  it("falls back when the answer's pick is no longer available", async () => {
    const { brain, pending, advance } = setup();
    brain.decide(view());
    pending[0].resolve("shockwave"); await flush();
    advance(500);
    const r = brain.decide(view(["hunt", "guard"])); // shockwave went on cooldown
    expect(r.source).toBe("fallback");
    expect(["hunt", "guard"]).toContain(r.pick);
  });
  it("renormalises a cached answer over the actions available now (AI-8)", async () => {
    const scores = { hunt: 0.2, guard: 0.2, shockwave: 0.6, firewall: 0, reboot: 0 };
    const ask = async (answer: typeof scores) => {
      const client: DecisionClient = { optionSetId: "v1", call: async () => ({ pick: "hunt", scores: answer, scoresKind: "probs", ms: 1 }) };
      const brain = realtimeDecisionBrain({ client, breaker: new Breaker(), budgets: [new CallBudget(10)], brainTickMs: 500 });
      brain.decide(view()); await flush();
      return brain.decide(view(["hunt", "guard"])); // shockwave went on cooldown
    };
    expect(await ask(scores)).toMatchObject({ scoresKind: "probs", scores: { hunt: 0.5, guard: 0.5, shockwave: 0 } });
    expect(scores.shockwave).toBe(0.6); // the cached answer itself is untouched
    expect(await ask({ ...scores, hunt: 0, guard: 0 })).toMatchObject({ scoresKind: "pickOnly", scores: { hunt: 1, shockwave: 0 } });
  });
  it("counts calls that have not answered yet as pending", async () => {
    const { brain, pending } = setup();
    brain.decide(view());
    expect(brain.stats.pending).toBe(1);
    pending[0].resolve("hunt"); await flush();
    expect(brain.stats.pending).toBe(0);
  });
  it("force offline flips to fallback on the very next tick, even with a fresh answer", async () => {
    const { brain, pending, breaker, advance } = setup();
    brain.decide(view());
    pending[0].resolve("hunt"); await flush();
    breaker.forced = true;
    advance(500);
    expect(brain.decide(view()).source).toBe("fallback");
    expect(pending).toHaveLength(1); // no new call while forced
  });
  it("falls back when the breaker opens or the budget is spent, even with a fresh answer", async () => {
    const { brain, pending, breaker, budget, advance } = setup();
    brain.decide(view());
    pending[0].resolve("hunt"); await flush();

    for (let i = 0; i < breaker.threshold; i++) breaker.failure();
    advance(500);
    expect(brain.decide(view()).source).toBe("fallback");

    breaker.success();
    budget.used = budget.cap;
    advance(500);
    expect(brain.decide(view()).source).toBe("fallback");
  });
  it("five failures open the breaker; no calls while open", async () => {
    const { brain, pending, breaker, advance } = setup();
    for (let i = 0; i < 5; i++) { brain.decide(view()); pending[i].reject(new Error("HTTP 500")); await flush(); advance(500); }
    expect(breaker.status).toBe("open");
    brain.decide(view());
    expect(pending).toHaveLength(5);
    expect(brain.stats).toMatchObject({ calls: 5, failures: 5 });
  });
  it("stops calling when the budget is spent", async () => {
    const { brain, pending, budget, advance } = setup(1);
    brain.decide(view()); pending[0].resolve("hunt"); await flush(); advance(500);
    brain.decide(view()); advance(500);
    expect(pending).toHaveLength(1);
    expect(budget.left).toBe(0);
  });
  it("one call in flight per room, even across a quick stop/start (review #2)", () => {
    const { client, pending } = manualClient();
    const breaker = new Breaker(), budget = new CallBudget(100), gate = { busy: false };
    const mk = () => realtimeDecisionBrain({ client, breaker, budgets: [budget], brainTickMs: 500, gate });
    mk().decide(view());      // round 1's call goes out...
    mk().decide(view());      // ...round 2 starts before it returns
    expect(pending).toHaveLength(1);
    expect(budget.used).toBe(1);
  });
  it("counts fallback share and latency percentiles", async () => {
    const { brain, pending, advance } = setup();
    brain.decide(view()); pending[0].resolve("hunt"); await flush(); advance(500);
    brain.decide(view());
    expect(brain.stats.ticks).toBe(2);
    expect(brain.stats.fallbackShare).toBe(0.5);
    expect(brain.stats.pct(50)).toBe(120);
  });
});

describe("lockstep Decision brain (bench)", () => {
  it("waits for each answer; a failure plays Rules as fallback for that tick", async () => {
    let n = 0;
    const client: DecisionClient = {
      optionSetId: "v1",
      call: async (v) => {
        if (n++ === 1) throw new Error("timeout");
        return { pick: v.available_actions[0], scores: { hunt: 1, guard: 0, shockwave: 0, firewall: 0, reboot: 0 }, scoresKind: "probs", ms: 300 };
      },
    };
    const brain = lockstepDecisionBrain(client, new CallBudget(10));
    expect((await brain.decide(view())).source).toBe("decision");
    expect((await brain.decide(view())).source).toBe("fallback");
    expect(brain.stats).toMatchObject({ calls: 2, failures: 1, fallbackTicks: 1 });
  });
  it("stops the bench after 5 failures in a row, across rounds, instead of burning the budget (review #1)", async () => {
    const down: DecisionClient = { optionSetId: "v1", call: async () => { throw new Error("timeout"); } };
    const budget = new CallBudget(1000), streak = { n: 0 };
    const r1 = lockstepDecisionBrain(down, budget, streak);
    for (let i = 0; i < 3; i++) expect((await r1.decide(view())).source).toBe("fallback");
    const r2 = lockstepDecisionBrain(down, budget, streak); // next round: the streak carries on
    await r2.decide(view());
    await expect(r2.decide(view())).rejects.toBeInstanceOf(DecisionUnreachable);
    expect(budget.used).toBe(5);
  });
  it("stops calling at the bench cap", async () => {
    const client: DecisionClient = { optionSetId: "v1", call: vi.fn() };
    const brain = lockstepDecisionBrain(client, new CallBudget(0));
    expect((await brain.decide(view())).source).toBe("fallback");
    expect(client.call).not.toHaveBeenCalled();
  });
});
