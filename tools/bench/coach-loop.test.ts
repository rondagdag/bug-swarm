import { mkdtempSync, readFileSync, writeFileSync, appendFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { afterAll, describe, expect, it } from "vitest";
import { ACTIONS, type GuardianView } from "@bugswarm/shared";
import { askCoach, type CoachRequest } from "../../apps/server/src/coach.ts";
import { createDecisionClient, DecisionError, type DecisionClient } from "../../apps/server/src/brains/decision/client.ts";
import { startFakeDecision } from "../fake-decision/server.ts";
import { examJobs, roundsLeft, runCoachTest, V1, wordingAt, type EngineDeps } from "./coach-engine.ts";
import { planFor, PRICE, REVIEW_CAP, SIZES, trainSeed, usdFor, workersFor, type TestConfig } from "./coach-plan.ts";
import { analyse, pooledDiff, roundsCsv, summaryMd, verdictOf, type Arm } from "./coach-report.ts";
import { chartSvgs, wrap } from "./coach-charts.ts";
import { chooseByText, startFakeCoach } from "./coach-service.ts";
import { takeLock, TestStore } from "./coach-store.ts";
import { addFacts, checkOptionSet, loadOptionSet, wordingHash, withWording } from "./option-sets.ts";
import { runRound, runRoundLockstep } from "./run.ts";
import { meteredFetch, SpendMeter, sturdyClient, type StopSignal } from "./spend.ts";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "coach-test-")); dirs.push(d); return d; };
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const repair = loadOptionSet(new URL("./option-sets/repair.json", import.meta.url).pathname);

function view(n: number, attackers: number, inShock = 0): GuardianView {
  const rack = (id: string, a: number) => ({ id, tokens_left: 40, tokens_left_pct: 90, attackers: a, channeling: 0, firewalled: false, distance_from_guardian: 10 });
  return {
    round_seconds_left: 60, n_bugs: n, tokens_kept_pct: 90,
    guardian: { zone: "open", current_action: "guard", shockwave_cooldown_s: 0, firewall_cooldown_s: 0, bugs_within_zap: 0, bugs_within_shockwave: inShock },
    racks: [rack("rack_1", attackers), rack("rack_2", 0), rack("rack_3", 0)], carriers: { count: 0, nearest_to_exit_m: null, nearest_to_guardian_m: null },
    bugs_by_zone: { rack_1: attackers, rack_2: 0, rack_3: 0, exit_lane: 0, open: n - attackers }, firewall_target: "rack_1", available_actions: ["hunt", "guard", "shockwave", "firewall"],
  };
}

describe("plan and worst-case cost", () => {
  it("the pilot and the four-version lean run fit the plan's 250,000-call cap", () => {
    const pilot = planFor(SIZES.pilot.config), lean = planFor(SIZES.lean.config), full = planFor(SIZES.full.config);
    expect(pilot).toMatchObject({ rounds: 85, calls: 15_300, reviews: 5 });
    expect(lean).toMatchObject({ practiceRounds: 45, examRounds: 1200, noiseRounds: 50, rounds: 1295, reviews: 45 });
    expect(pilot.calls + lean.calls).toBe(248_400);
    expect(pilot.calls).toBeLessThan(SIZES.pilot.callCap);
    expect(pilot.calls + lean.calls).toBeLessThan(SIZES.lean.callCap);
    expect(pilot.calls + full.calls).toBeLessThan(SIZES.full.callCap);
    expect(pilot.reviews + lean.reviews).toBeLessThan(REVIEW_CAP);
    expect(usdFor(pilot.calls, pilot.reviews)).toBeLessThan(SIZES.pilot.usdCap);
  });
  it("the Coach never practises on an exam round, and no practice seed is used twice", () => {
    const practice: number[] = [], exam = new Set<number>();
    for (const { config: c } of [SIZES.pilot, SIZES.lean]) {
      for (const n of c.ns) for (let ch = 1; ch <= c.chains; ch++) for (let s = 1; s <= c.steps; s++) practice.push(trainSeed(c, n, ch, s));
      for (let i = 0; i < c.examSeeds; i++) exam.add(c.examFirst + i);
    }
    expect(new Set(practice).size).toBe(practice.length);
    expect(practice.filter((s) => exam.has(s))).toEqual([]);
    expect(exam.size).toBe(70); // the pilot's exam rounds aren't the real exam's
  });
  it("suggests workers that fit a rate limit", () => {
    expect(workersFor(500_000)).toBe(3);
    expect(workersFor(510_000)).toBe(4);
    expect(workersFor(1000)).toBe(1);
  });
});

describe("option set files", () => {
  it("the repair has every action, no fixed numbers of bugs, and stays within the Coach's own 300 characters", () => {
    for (const a of ACTIONS) {
      expect(repair.criteria[a].length).toBeLessThanOrEqual(300);
      expect(repair.criteria[a]).not.toMatch(/\d+ or more|\bmany attackers|heavily/);
    }
    expect(repair.instructions).toBe(V1.instructions);
  });
  it("the facts grow with the crowd", () => {
    const facts = (n: number, a: number) => { const r = addFacts(view(n, a)).racks[0]!; return [r.under_attack, r.under_heavy_attack]; };
    expect(facts(20, 3)).toEqual([false, false]);
    expect(facts(20, 4)).toEqual([true, true]);
    expect(facts(100, 19)).toEqual([true, false]);
    expect(facts(300, 14)).toEqual([false, false]);
    expect(facts(300, 60)).toEqual([true, true]);
    expect(addFacts(view(300, 0, 23)).guardian.many_bugs_in_shockwave_range).toBe(false);
    expect(addFacts(view(300, 0, 24)).guardian.many_bugs_in_shockwave_range).toBe(true);
  });
  it("only a wording with facts changes the state that Decision sees", async () => {
    const seen: GuardianView[] = [];
    const base: DecisionClient = { optionSetId: "x", call: async (v) => { seen.push(v); return { pick: "hunt", scores: { hunt: 1, guard: 0, shockwave: 0, firewall: 0, reboot: 0 }, scoresKind: "pickOnly", ms: 1 }; } };
    const v = view(20, 5);
    await withWording(base, V1).call(v);
    await withWording(base, repair).call(v);
    expect(seen[0]).toBe(v);
    expect(seen[1]!.racks[0]).toMatchObject({ under_heavy_attack: true });
    expect(v.racks[0]).not.toHaveProperty("under_attack");
  });
  it("the hash follows the words, not the name; broken files are refused", () => {
    expect(wordingHash({ ...V1, id: "other" })).toBe(wordingHash(V1));
    expect(wordingHash({ ...V1, facts: "crowd-limits" })).not.toBe(wordingHash(V1));
    expect(() => checkOptionSet({ ...V1, criteria: { ...V1.criteria, guard: "" } })).toThrow(/guard/);
    expect(() => checkOptionSet({ ...V1, criteria: { ...V1.criteria, dance: "x" } })).toThrow(/dance/);
  });
});

describe("spending limits", () => {
  it("stops at the call cap or the dollar cap, whichever comes first", () => {
    const calls = new SpendMeter(2, 10);
    calls.use(); expect(calls.exhausted).toBe(false);
    calls.use(); expect(calls.exhausted).toBe(true); expect(calls.why).toMatch(/2 Decision calls/);
    const usd = new SpendMeter(1e9, 0.03);
    for (let i = 0; i < 793; i++) usd.use();
    expect(usd.exhausted).toBe(false);
    usd.use(); // 794 unreported calls x 900 tokens x $0.042 per 1M = $0.03
    expect(usd.exhausted).toBe(true); expect(usd.why).toMatch(/\$0\.03/);
    expect(() => new SpendMeter(Number.NaN, 1)).toThrow();
    expect(() => new SpendMeter(5, Number.NaN)).toThrow();
  });
  it("survives a restart, and a killed process is charged for what it may have missed", () => {
    const f = join(tmp(), "spend.json"), a = new SpendMeter(100, 10, f);
    for (let i = 0; i < 30; i++) a.use();
    a.addTokens(700); a.useReview();
    a.save(true);
    const b = new SpendMeter(100, 10, f);
    expect([b.used, b.tokens, b.reviews]).toEqual([30, 700, 1]);
    for (let i = 0; i < 20; i++) b.use(); // saved at call 50, then killed
    expect(new SpendMeter(100, 10, f).used).toBe(75);
  });
  it("caps the Coach's reviews", () => {
    const m = new SpendMeter(100, 1000);
    for (let i = 0; i < REVIEW_CAP; i++) expect(m.useReview()).toBe(true);
    expect(m.useReview()).toBe(false);
    expect(m.usd).toBeCloseTo(REVIEW_CAP * PRICE.reviewMax);
  });
  it("reads real token counts from the answers", async () => {
    const m = new SpendMeter(100, 10);
    const f = meteredFetch(m, async () => new Response(JSON.stringify({ usage: { input_tokens: 677 } })));
    m.use(); expect(await (await f("http://x")).json()).toMatchObject({ usage: { input_tokens: 677 } });
    expect([m.measured, m.tokens]).toEqual([1, 677]);
  });
});

describe("retries", () => {
  const ok = { pick: "hunt" as const, scores: { hunt: 1, guard: 0, shockwave: 0, firewall: 0, reboot: 0 }, scoresKind: "pickOnly" as const, ms: 1 };
  const failing = (errors: DecisionError[]) => { let n = 0; const c: DecisionClient = { optionSetId: "t", call: async () => { const e = errors[n++]; if (e) throw e; return ok; } }; return { c, n: () => n }; };
  const http = (s: number) => new DecisionError("http", `HTTP ${s}`, s);
  const go = (errors: DecisionError[], delays = [1, 1, 1]) => {
    const meter = new SpendMeter(100, 10), stop: StopSignal = { reason: null }, f = failing(errors);
    return { meter, stop, f, call: () => sturdyClient(f.c, { meter, stop, delaysMs: delays, sleep: async () => {} }).call(view(20, 0)) };
  };
  it("waits out a rate limit or a dropped connection, and counts every extra call", async () => {
    const t = go([http(429), new DecisionError("network", "offline")]);
    await expect(t.call()).resolves.toMatchObject({ pick: "hunt" });
    expect(t.meter.used).toBe(2); // the brain counts the first one
    expect(t.stop.reason).toBeNull();
  });
  it("gives up after the last wait and stops the whole run with a reason", async () => {
    const t = go([http(503), http(503), http(503), http(503)]);
    await expect(t.call()).rejects.toThrow("503");
    expect(t.stop.reason).toMatch(/kept failing \(HTTP 503\)/);
  });
  it("says how to fix a sign-in problem", async () => {
    const t = go([http(401), http(401), http(401)], [1, 1, 1, 1, 1]);
    await expect(t.call()).rejects.toThrow("401");
    expect(t.f.n()).toBe(3);
    expect(t.stop.reason).toMatch(/az login/);
  });
  it("doesn't pay again for a request that will never work", async () => {
    const t = go([http(400)]);
    await expect(t.call()).rejects.toThrow("400");
    expect(t.f.n()).toBe(1);
    expect(t.stop.reason).toBeNull();
  });
});

// ---------- the whole test, small ----------
const SMALL: TestConfig = { size: "lean", ns: [20, 100], chains: 2, steps: 4, examSteps: [2, 4], examSeeds: 3, examFirst: 1000, trainFirst: 5000, noiseNs: [100], seconds: 10, tickMs: 500 };
const PER = 20; // calls per 10 s round

async function rig(o: { dir?: string; cap?: number; usdCap?: number; failRate?: number; config?: TestConfig; wrap?: (c: DecisionClient, stop: StopSignal) => DecisionClient } = {}) {
  const dir = o.dir ?? tmp(), decision = await startFakeDecision(0, { latencyMs: 0, failRate: o.failRate ?? 0, choose: chooseByText }), coach = await startFakeCoach();
  const store = new TestStore(join(dir, "lean")), meter = new SpendMeter(o.cap ?? 100_000, o.usdCap ?? 100, join(dir, "spend.json")), stop: StopSignal = { reason: null }, asked: CoachRequest[] = [];
  const plain = createDecisionClient({ endpoint: `http://127.0.0.1:${(decision.server.address() as AddressInfo).port}`, deployment: "fake", timeoutMs: 5000, fetchImpl: meteredFetch(meter), tokenProvider: async () => ({ token: "t", expiresOnTimestamp: Date.now() + 1e7 }) });
  const sturdy = sturdyClient(plain, { meter, stop, delaysMs: Array(12).fill(1) });
  const deps: EngineDeps = {
    config: o.config ?? SMALL, repair, store, meter, stop, workers: 4, coachRetryMs: [1, 1], client: o.wrap ? o.wrap(sturdy, stop) : sturdy,
    askCoach: (r) => { asked.push(r); return askCoach(r, { url: coach.url, timeoutMs: 5000 }); },
  };
  store.lockConfig({ config: deps.config, fake: true, v1: V1, repair, codeHash: "x", commit: "test", startedOn: "2027-01-01" });
  return { dir, deps, store, meter, stop, asked, coach, decision, close: () => { decision.server.close(); decision.server.closeAllConnections(); coach.close(); } };
}
const outcome = (s: TestStore) => [...s.rounds.values()].map((r) => [r.key, r.guardianWon, r.keptPct, r.zaps, r.actions]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

describe("the Coach test end to end (fake models)", () => {
  it("coaches, examines and reports all four versions, and plays identical wordings once", async () => {
    const t = await rig(), r = await runCoachTest(t.deps);
    expect(r).toEqual({ status: "done", parked: [] });
    expect(roundsLeft(t.deps)).toEqual({ rounds: 0, reviews: 0 });
    // Every review saw a practice round, the wording it was played with, and the rounds before it.
    expect(t.asked).toHaveLength(16);
    for (const q of t.asked) {
      expect(q.result.seed).toBeGreaterThanOrEqual(5000);
      expect(q.result.optionSet).toBe(q.optionSet.id);
      expect(q.history.map((h) => h.round)).toEqual(Array.from({ length: q.result.round - 1 }, (_, i) => i + 1));
      expect(q.log.ticks).toBe(PER);
      expect(q.result).toMatchObject({ brain: "decision", valid: true, bots: q.result.n });
    }
    const last = wordingAt(t.store, 20, 1, 4)!;
    expect(last.id).toBe("v4-coached"); // three approved changes, named like the live game does
    expect(last.criteria.guard).toMatch(/20% of the crowd/);
    expect(V1.criteria.guard).toMatch(/10 or more/);
    // Same words = same rounds, so fewer than the plan's worst case were played and paid for.
    expect(t.meter.used).toBe([...t.store.rounds.values()].reduce((s, x) => s + x.calls, 0));
    expect(t.meter.used).toBeLessThan(planFor(SMALL).calls);
    expect(t.meter.measured).toBe(t.meter.used);

    const a = analyse(t.store);
    expect(a.sizes.map((s) => [s.n, s.v1.valid.length, s.repair.valid.length, s.rules.valid.length, s.finals.length])).toEqual([[20, 3, 3, 3, 2], [100, 3, 3, 3, 2]]);
    expect(a.noise[0]!.d.win.value).toBe(0); // the fake has no noise
    const md = summaryMd(t.store, a, null);
    expect(md).toMatch(/Fake run/);
    expect(md).not.toMatch(/NaN|undefined|null|Not finished/);
    expect(roundsCsv(t.store).trim().split("\n")).toHaveLength(t.store.rounds.size + 1);
    for (const svg of Object.values(chartSvgs(t.store, a))) { expect(svg).toMatch(/FAKE RUN/); expect(svg).not.toMatch(/NaN|undefined|Infinity/); }
    t.close();
  }, 30_000);

  it("plays the same rounds as the sync bench: Rules on the exam seeds", async () => {
    const t = await rig();
    await runCoachTest(t.deps);
    const r = t.store.rounds.get("rules|20|rules|1001")!, direct = runRound({ n: 20, seed: 1001, mix: "mixed", seconds: 10, brain: "rules" });
    expect([r.guardianWon, r.keptPct, r.zaps]).toEqual([direct.guardianWon, direct.keptPct, direct.zaps]);
    t.close();
  }, 30_000);

  it("stopped halfway and restarted, it ends with exactly the same results and never replays a finished round", async () => {
    const whole = await rig();
    await runCoachTest(whole.deps);
    let calls = 0;
    // Stops in the practice phase first, then in the exam.
    const first = await rig({ wrap: (c, stop) => ({ ...c, call: (v, s) => { if (++calls === 130) stop.reason = "you stopped it"; return c.call(v, s); } }) });
    expect(await runCoachTest(first.deps)).toMatchObject({ status: "stopped", reason: "you stopped it" });
    first.close();
    expect(roundsLeft(first.deps).reviews).toBeGreaterThan(0);
    const before = first.meter.used;
    calls = 0;
    const second = await rig({ dir: first.dir, wrap: (c, stop) => ({ ...c, call: (v, s) => { if (++calls === 400) stop.reason = "you stopped it"; return c.call(v, s); } }) });
    expect(second.meter.used).toBe(before); // the spending carries over
    const kept = new Set(second.store.rounds.keys());
    expect((await runCoachTest(second.deps)).status).toBe("stopped");
    second.close();
    const third = await rig({ dir: first.dir });
    expect((await runCoachTest(third.deps)).status).toBe("done");
    expect(outcome(third.store)).toEqual(outcome(whole.store));
    for (const k of kept) expect(third.store.rounds.has(k)).toBe(true);
    const lines = readFileSync(join(first.dir, "lean/events.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).key);
    expect(new Set(lines).size).toBe(lines.length);
    third.close(); whole.close();
  }, 60_000);

  it("at the cap it stops, and no round is finished by the Rules stand-in", async () => {
    const t = await rig({ cap: 333 }), r = await runCoachTest(t.deps);
    expect(r).toMatchObject({ status: "stopped", reason: "reached the cap of 333 Decision calls" });
    expect(t.meter.used).toBeLessThanOrEqual(333);
    for (const x of t.store.rounds.values()) expect([x.valid, x.fallbackShare]).toEqual([true, 0]);
    // A half-finished folder still reports, and says that it isn't finished.
    const a = analyse(t.store);
    expect(a.roundsLeft).toBeGreaterThan(0);
    expect(summaryMd(t.store, a, null)).toMatch(/Not finished/);
    for (const svg of Object.values(chartSvgs(t.store, a))) expect(svg).not.toMatch(/NaN|undefined|Infinity/);
    t.close();
  }, 30_000);

  it("the dollar cap stops it too", async () => {
    const t = await rig({ usdCap: 0.1 }), r = await runCoachTest(t.deps);
    expect(r.reason).toBe("reached the $0.10 cap");
    expect(t.meter.usd).toBeLessThan(0.14); // at most one more round trip per worker
    t.close();
  }, 30_000);

  it("rides out a flaky Decision without spoiling rounds", async () => {
    const steady = await rig(), flaky = await rig({ failRate: 0.1 });
    await runCoachTest(steady.deps);
    expect((await runCoachTest(flaky.deps)).status).toBe("done");
    expect(outcome(flaky.store)).toEqual(outcome(steady.store));
    expect(flaky.meter.used).toBeGreaterThan(steady.meter.used);
    steady.close(); flaky.close();
  }, 60_000);

  it("a Coach that stays down holds up only its own practice run; a restart finishes it", async () => {
    const t = await rig();
    t.coach.failNext(2); // brief hiccups are retried and leave no trace
    const ask = t.deps.askCoach;
    t.deps.askCoach = (r) => (r.result.n === 20 && r.result.seed < 5010 && r.result.round === 2 ? Promise.reject(new Error("HTTP 502")) : ask(r));
    const r = await runCoachTest(t.deps);
    expect(r.status).toBe("incomplete");
    expect(r.parked).toEqual(["20 bugs, chain 1: HTTP 502"]);
    expect(analyse(t.store).sizes[1]!.finals).toHaveLength(2);
    t.deps.askCoach = ask;
    expect((await runCoachTest(t.deps)).status).toBe("done");
    t.close();
  }, 30_000);

  it("a wording that Decision rejects gives invalid rounds, not a dead run", async () => {
    const t = await rig({ wrap: (c) => ({ ...c, call: (v, s) => (s?.id === "repair" ? Promise.reject(new DecisionError("http", "HTTP 400", 400)) : c.call(v, s)) }) });
    expect((await runCoachTest(t.deps)).status).toBe("done");
    const a = analyse(t.store);
    expect(a.invalid).toBe(6);
    expect(a.sizes[0]!.repair.valid).toHaveLength(0);
    expect(summaryMd(t.store, a, null)).toMatch(/\| 20 \| My own repair \| 0 \(3\) \| – \|/);
    t.close();
  }, 30_000);
});

describe("the results folder", () => {
  it("drops a line that was cut off mid-write", async () => {
    const t = await rig(); await runCoachTest(t.deps); t.close();
    const f = join(t.dir, "lean/events.jsonl"), n = t.store.rounds.size;
    appendFileSync(f, '{"type":"round","key":"exam|20');
    expect(new TestStore(join(t.dir, "lean")).rounds.size).toBe(n);
    expect(readFileSync(f, "utf8").endsWith("\n")).toBe(true);
  }, 30_000);
  it("refuses to mix results from different settings", () => {
    const s = new TestStore(tmp()), c = { config: SMALL, fake: false, v1: V1, repair, codeHash: "a", commit: "1", startedOn: "2027-01-01" };
    s.lockConfig(c);
    expect(() => s.lockConfig({ ...c, commit: "2" })).not.toThrow(); // a docs-only commit is fine
    expect(() => s.lockConfig({ ...c, codeHash: "b" })).toThrow(/game code/);
    expect(() => s.lockConfig({ ...c, repair: { ...repair, instructions: "x" }, fake: true })).toThrow(/fake or real models, the repair wording/);
  });
  it("one run at a time; a crashed run's lock is ignored", () => {
    const f = join(tmp(), ".lock");
    writeFileSync(f, String(process.ppid));
    expect(() => takeLock(f)).toThrow(/already running/);
    writeFileSync(f, "99999999");
    takeLock(f)();
    expect(existsSync(f)).toBe(false);
  });
});

describe("numbers", () => {
  const arm = (wins: Record<number, boolean>): Arm => ({ valid: Object.entries(wins).map(([seed, w]) => ({ seed: Number(seed), guardianWon: w, keptPct: w ? 70 : 50 })) }) as unknown as Arm;
  it("averages the chains per seed, so three chains don't count as three times the evidence", () => {
    const ref = arm({ 1: false, 2: false, 3: true }), a = arm({ 1: true, 2: false, 3: true }), b = arm({ 1: true, 2: false, 3: true });
    expect(pooledDiff([a, b], ref).win).toEqual(pooledDiff([a], ref).win);
    expect(pooledDiff([a, b], ref).win.n).toBe(3);
    expect(pooledDiff([a, arm({ 1: true })], ref).win.n).toBe(1); // only seeds that every chain finished
  });
  it("calls it only when the interval stays on one side of 0", () => {
    expect(verdictOf({ value: 0.2, low: 0.05, high: 0.35, n: 50 })).toBe("helped");
    expect(verdictOf({ value: -0.2, low: -0.35, high: -0.05, n: 50 })).toBe("hurt");
    expect(verdictOf({ value: 0.1, low: -0.05, high: 0.25, n: 50 })).toBe("no clear change");
    expect(verdictOf({ value: 0, low: 0, high: 0, n: 0 })).toBe("no data");
  });
  it("chart helpers", () => {
    expect(wrap("one two three", 7)).toEqual(["one two", "three"]);
  });
});

describe("lockstep watcher", () => {
  it("sees every tick and can abandon the round", async () => {
    const { lockstepDecisionBrain } = await import("../../apps/server/src/brains/decision/brain.ts");
    const { CallBudget } = await import("../../apps/server/src/brains/decision/breaker.ts");
    const hunt: DecisionClient = { optionSetId: "t", call: async () => ({ pick: "hunt", scores: { hunt: 1, guard: 0, shockwave: 0, firewall: 0, reboot: 0 }, scoresKind: "pickOnly", ms: 1 }) };
    const at: number[] = [], o = { n: 20, seed: 1, mix: "mixed" as const, seconds: 5 };
    await runRoundLockstep(o, lockstepDecisionBrain(hunt, new CallBudget(100)), (now) => { at.push(now); });
    expect(at).toHaveLength(10);
    expect(at[1]! - at[0]!).toBe(500);
    await expect(runRoundLockstep(o, lockstepDecisionBrain(hunt, new CallBudget(100)), () => { throw new Error("enough"); })).rejects.toThrow("enough");
  });
  it("exam jobs go seed by seed, so an early stop still leaves complete pairs", async () => {
    const jobs = examJobs({ config: { ...SMALL, noiseNs: [] }, repair, store: new TestStore(tmp()) });
    expect(jobs.map((j) => `${j.seed} ${j.n} ${j.set.id}`).slice(0, 5)).toEqual(["1000 20 v1", "1000 20 repair", "1000 100 v1", "1000 100 repair", "1001 20 v1"]);
  });
});
