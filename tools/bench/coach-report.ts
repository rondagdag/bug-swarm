/** Turns a Coach test folder into rounds.csv and summary.md. Works on a half-finished run too, and says so. */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACTIONS, type Action } from "@bugswarm/shared";
import { examKey, roundsLeft, wordingAt, V1 } from "./coach-engine.ts";
import { PRICE, type TestConfig } from "./coach-plan.ts";
import type { ReviewEvent, RoundEvent, SavedConfig, TestStore } from "./coach-store.ts";
import { wordingHash, type BenchOptionSet } from "./option-sets.ts";
import { meanCI, pairedDiff, wilson, type Interval } from "./stats.ts";

export type ArmName = "v1" | "coach" | "repair" | "rules";
export interface Arm { arm: ArmName; n: number; chain: number | null; step: number | null; set: BenchOptionSet | null; rows: RoundEvent[]; valid: RoundEvent[]; win: Interval; kept: Interval }
export interface Diff { win: Interval; kept: Interval }

const seedsOf = (c: TestConfig) => Array.from({ length: c.examSeeds }, (_, i) => c.examFirst + i);

function arm(store: TestStore, c: TestConfig, a: Pick<Arm, "arm" | "n" | "chain" | "step" | "set">, phase: "exam" | "noise" | "rules" = "exam"): Arm {
  const hash = phase === "rules" ? "rules" : a.set ? wordingHash(a.set) : "";
  const rows = seedsOf(c).flatMap((seed) => store.rounds.get(examKey(phase, a.n, hash, seed)) ?? []), valid = rows.filter((r) => r.valid);
  return { ...a, rows, valid, win: wilson(valid.filter((r) => r.guardianWon).length, valid.length), kept: meanCI(valid.map((r) => r.keptPct)) };
}

/** Paired A − B on shared, valid seeds. */
const diff = (a: Arm, b: Arm): Diff => { const d = pairedDiff(a.valid, b.valid); return { win: within1(d.winDiff), kept: d.keptDiff }; };
/** A win-rate gap can't pass 100 points, but the normal approximation doesn't know that with few rounds. */
const within1 = (i: Interval): Interval => ({ ...i, low: Math.max(-1, i.low), high: Math.min(1, i.high) });

/**
 * All chains together against one reference. The chains played the same seeds, so they aren't separate evidence:
 * average them per seed first, then put the interval on those per-seed averages.
 */
export function pooledDiff(chains: Arm[], ref: Arm): Diff {
  const byRef = new Map(ref.valid.map((r) => [r.seed, r])), win: number[] = [], kept: number[] = [];
  for (const [seed, r] of byRef) {
    const rs = chains.map((c) => c.valid.find((x) => x.seed === seed));
    if (!rs.length || rs.some((x) => !x)) continue;
    win.push(rs.reduce((s, x) => s + Number(x!.guardianWon), 0) / rs.length - Number(r.guardianWon));
    kept.push(rs.reduce((s, x) => s + x!.keptPct, 0) / rs.length - r.keptPct);
  }
  return { win: within1(meanCI(win)), kept: meanCI(kept) };
}

export type Verdict = "helped" | "hurt" | "no clear change" | "no data";
export const verdictOf = (d: Interval): Verdict => (d.n < 2 ? "no data" : d.low > 0 ? "helped" : d.high < 0 ? "hurt" : "no clear change");

export interface SizeResult {
  n: number; v1: Arm; repair: Arm; rules: Arm;
  /** Coached arms by chain, then by exam step. */
  chains: { chain: number; arms: Arm[] }[];
  finals: Arm[]; coachWin: Interval; coachKept: Interval; coachVsV1: Diff; coachVsRules: Diff; repairVsV1: Diff; repairVsRules: Diff; v1VsRules: Diff; verdict: Verdict;
}
export interface TestResult { saved: SavedConfig; sizes: SizeResult[]; noise: { n: number; again: Arm; d: Diff }[]; reviews: ReviewEvent[]; roundsLeft: number; invalid: number }

export function analyse(store: TestStore): TestResult {
  const saved = store.config;
  if (!saved) throw new Error(`no Coach test found in ${store.dir}`);
  const c = saved.config, last = Math.max(...c.examSteps);
  const sizes = c.ns.map((n): SizeResult => {
    const v1 = arm(store, c, { arm: "v1", n, chain: null, step: 0, set: V1 });
    const repair = arm(store, c, { arm: "repair", n, chain: null, step: null, set: saved.repair });
    const rules = arm(store, c, { arm: "rules", n, chain: null, step: null, set: null }, "rules");
    const chains = Array.from({ length: c.chains }, (_, i) => ({
      chain: i + 1, arms: c.examSteps.map((step) => arm(store, c, { arm: "coach", n, chain: i + 1, step, set: wordingAt(store, n, i + 1, step) })),
    }));
    const finals = chains.map((x) => x.arms.find((a) => a.step === last)!).filter((a) => a.valid.length);
    const all = finals.flatMap((a) => a.valid), coachVsV1 = pooledDiff(finals, v1);
    return {
      n, v1, repair, rules, chains, finals, coachWin: wilson(all.filter((r) => r.guardianWon).length, all.length), coachKept: meanCI(all.map((r) => r.keptPct)),
      coachVsV1, coachVsRules: pooledDiff(finals, rules), repairVsV1: diff(repair, v1), repairVsRules: diff(repair, rules), v1VsRules: diff(v1, rules), verdict: verdictOf(coachVsV1.win),
    };
  });
  const noise = c.noiseNs.map((n) => {
    const again = arm(store, c, { arm: "v1", n, chain: null, step: 0, set: V1 }, "noise");
    return { n, again, d: diff(again, sizes.find((s) => s.n === n)!.v1) };
  });
  const reviews = [...store.reviews.values()].sort((a, b) => a.n - b.n || a.chain - b.chain || a.step - b.step);
  return { saved, sizes, noise, reviews, roundsLeft: roundsLeft({ config: c, repair: saved.repair, store }).rounds, invalid: [...store.rounds.values()].filter((r) => !r.valid).length };
}

/** Share of ticks each action got, over valid rounds. */
export function actionShare(rows: RoundEvent[]): Record<Action, number> {
  const totals = ACTIONS.map((a) => rows.reduce((s, r) => s + r.actions[a], 0)), all = totals.reduce((a, b) => a + b, 0) || 1;
  return Object.fromEntries(ACTIONS.map((a, i) => [a, totals[i]! / all])) as Record<Action, number>;
}
const meanTokens = (rows: RoundEvent[]) => { const t = rows.flatMap((r) => r.tokensPerCall ?? []); return t.length ? t.reduce((a, b) => a + b, 0) / t.length : null; };

export interface CoachCost { practiceUsd: number; reviewUsd: number }
/** What one chain cost to coach: its practice rounds at real token counts, and its reviews at the plan's estimate (the Coach doesn't report its tokens). */
export function coachingCost(store: TestStore, c: TestConfig, n: number): CoachCost {
  const practice = [...store.rounds.values()].filter((r) => r.phase === "practice" && r.n === n);
  const usd = practice.reduce((s, r) => s + (r.calls * (r.tokensPerCall ?? PRICE.worstTokens) * PRICE.decisionPer1M) / 1e6, 0);
  const reviews = [...store.reviews.values()].filter((r) => r.n === n).length;
  return { practiceUsd: usd / c.chains, reviewUsd: (reviews * PRICE.reviewTypical) / c.chains };
}

// ---------- files ----------
export function roundsCsv(store: TestStore): string {
  const head = ["phase", "n", "seed", "option_set", "wording_hash", "chain", "step", "valid", "guardian_won", "kept_pct", "zaps", ...ACTIONS.map((a) => `ticks_${a}`), "calls", "failures", "fallback_share", "tokens_per_call", "p50_ms", "p95_ms"];
  const lines = [...store.rounds.values()].map((r) => {
    const [, , chain, step] = r.phase === "practice" ? r.key.split("|") : [];
    return [r.phase, r.n, r.seed, r.setId, r.hash, chain ?? "", step ?? "", r.valid, r.guardianWon, r.keptPct.toFixed(2), r.zaps, ...ACTIONS.map((a) => r.actions[a]), r.calls, r.failures, r.fallbackShare, r.tokensPerCall ?? "", r.p50Ms ?? "", r.p95Ms ?? ""].join(",");
  });
  return [head.join(","), ...lines].join("\n") + "\n";
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const rate = (i: Interval) => (i.n ? `${pct(i.value)} (${pct(i.low)}–${pct(i.high)})` : "–");
const kept = (i: Interval) => (i.n ? i.value.toFixed(1) : "–");
export const points = (i: Interval) => (i.n ? `${i.value >= 0 ? "+" : ""}${(i.value * 100).toFixed(0)} (${(i.low * 100).toFixed(0)} to ${(i.high * 100).toFixed(0)})` : "–");
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ");

export function summaryMd(store: TestStore, r: TestResult, spend: { calls: number; tokensPerCall: number | null; decisionUsd: number; reviews: number; usd: number } | null): string {
  const c = r.saved.config, out: string[] = [], p = (...s: string[]) => out.push(...s);
  p(`# Coach test, ${c.size} run${r.saved.fake ? " (FAKE)" : ""}`, "");
  if (r.saved.fake) p("> **Fake run.** A scripted Coach and a stand-in for Decision. It proves that the pipeline works. The numbers mean nothing.", "");
  if (r.roundsLeft) p(`> **Not finished:** ${r.roundsLeft} Decision rounds are still to play.`, "");
  p(`Bots only · mixed crowd · ${c.seconds} s rounds · one move every ${c.tickMs} ms · commit \`${r.saved.commit}\` · started ${r.saved.startedOn}`, "");
  p(`Each version played the same ${c.examSeeds} exam rounds (seeds ${c.examFirst}–${c.examFirst + c.examSeeds - 1}). The Coach never saw them.`, "");

  p("## Did the Coach help?", "");
  for (const s of r.sizes)
    p(`- **${s.n} bugs: ${s.verdict}.** ${s.coachVsV1.win.n ? `Win rate ${pct(s.v1.win.value)} with v1, ${pct(s.coachWin.value)} after coaching: ${points(s.coachVsV1.win)} points.` : "No finished exam yet."}`);
  p("", `"Helped" and "hurt" mean that the 95% interval of the paired difference stays on one side of 0. The interval covers luck in the rounds. It does not cover luck in the coaching, so read the ${c.chains === 1 ? "single chain" : `${c.chains} chains`} below too.`, "");

  p("## The four versions", "", "| Bugs | Version | Rounds (invalid) | Guardian wins (95% CI) | Mean kept % | Points vs v1 (95% CI) | Points vs Rules (95% CI) |", "|---|---|---|---|---|---|---|");
  for (const s of r.sizes) {
    const n = (a: Arm[]) => { const v = a.reduce((x, y) => x + y.valid.length, 0), bad = a.reduce((x, y) => x + y.rows.length, 0) - v; return `${v}${bad ? ` (${bad})` : ""}`; };
    p(`| ${s.n} | First wording (v1) | ${n([s.v1])} | ${rate(s.v1.win)} | ${kept(s.v1.kept)} | – | ${points(s.v1VsRules.win)} |`);
    p(`| ${s.n} | After the Coach, ${s.finals.length} chain${s.finals.length === 1 ? "" : "s"} | ${n(s.finals)} | ${s.finals.length ? pct(s.coachWin.value) : "–"} | ${kept(s.coachKept)} | ${points(s.coachVsV1.win)} | ${points(s.coachVsRules.win)} |`);
    p(`| ${s.n} | My own repair | ${n([s.repair])} | ${rate(s.repair.win)} | ${kept(s.repair.kept)} | ${points(s.repairVsV1.win)} | ${points(s.repairVsRules.win)} |`);
    p(`| ${s.n} | Hand-written rules | ${n([s.rules])} | ${rate(s.rules.win)} | ${kept(s.rules.kept)} | – | – |`);
  }
  p("", "## Chain by chain", "", "| Bugs | Chain | After step | Wording | Guardian wins (95% CI) | Points vs v1 (95% CI) | Tokens per call |", "|---|---|---|---|---|---|---|");
  for (const s of r.sizes) for (const ch of s.chains) for (const a of ch.arms) {
    const t = meanTokens(a.valid), same = a.set && wordingHash(a.set) === wordingHash(V1);
    p(`| ${s.n} | ${ch.chain} | ${a.step} | ${a.set?.id ?? "not reached"}${same ? ", same as v1" : ""} | ${rate(a.win)} | ${same ? "–" : points(diff(a, s.v1).win)} | ${t ? Math.round(t) : "–"} |`);
  }
  p("", "Two versions with the same words share the same rounds: they are played and paid for once.", "");

  for (const x of r.noise) p("## Decision's own noise", "", `v1 played the same exam twice at ${x.n} bugs: ${rate(x.again.win)} the second time, ${points(x.d.win)} points apart. A gap about this big means nothing.`, "");

  p("## Action mix in the exam (share of moves)", "", `| Bugs | Version | ${ACTIONS.join(" | ")} |`, `|---|---|${ACTIONS.map(() => "---").join("|")}|`);
  for (const s of r.sizes) for (const [name, rows] of [["v1", s.v1.valid], ["After the Coach", s.finals.flatMap((a) => a.valid)], ["My own repair", s.repair.valid], ["Rules", s.rules.valid]] as const) {
    const m = actionShare(rows);
    if (rows.length) p(`| ${s.n} | ${name} | ${ACTIONS.map((a) => `${(m[a] * 100).toFixed(1)}%`).join(" | ")} |`);
  }

  const made = r.reviews.filter((x) => x.outcome === "approved"), ms = r.reviews.flatMap((x) => x.ms ?? []).sort((a, b) => a - b);
  p("", "## What the Coach did", "", `${r.reviews.length} reviews: ${made.length} changed the wording, ${r.reviews.length - made.length} didn't.${ms.length ? ` A typical review took ${(ms[Math.floor(ms.length / 2)]! / 1000).toFixed(1)} s.` : ""} Every valid change was approved.`, "");
  p("| Bugs | Chain | Step | Changed | New wording | Why |", "|---|---|---|---|---|---|");
  for (const x of r.reviews) p(`| ${x.n} | ${x.chain} | ${x.step} | ${x.proposal ? (x.proposal.action ?? "instructions") : "nothing"} | ${cell(x.proposal?.after ?? "–")} | ${cell(x.proposal?.why ?? x.text)} |`);

  p("", "## The repair's wording", "", ...ACTIONS.map((a) => `- **${a}:** ${r.saved.repair.criteria[a]}`), "");
  if (spend) p("## Cost of everything in this results folder", "", `${spend.calls.toLocaleString("en-US")} Decision calls${spend.tokensPerCall ? ` at ${Math.round(spend.tokensPerCall)} tokens each` : ""}: $${spend.decisionUsd.toFixed(2)}. ${spend.reviews} Coach reviews: at most $${(spend.reviews * PRICE.reviewMax).toFixed(2)}. Together at most $${spend.usd.toFixed(2)}. Azure's bill is the real number.${r.saved.fake ? " This fake run cost nothing." : ""}`, "");
  p(`Invalid rounds left out: ${r.invalid} (Decision fell back to Rules on more than 5% of moves).`, "");
  return out.join("\n");
}

export function writeReport(store: TestStore, r: TestResult, spend: Parameters<typeof summaryMd>[2]): string[] {
  const files: [string, string][] = [["rounds.csv", roundsCsv(store)], ["summary.md", summaryMd(store, r, spend)]];
  return files.map(([name, text]) => { const f = join(store.dir, name); writeFileSync(f, text); return f; });
}
