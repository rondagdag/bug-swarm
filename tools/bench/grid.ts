/**
 * The benchmark grid (BENCH-3..BENCH-8): per-round CSV + summary.md in docs/results/.
 *
 *   npm run grid -w tools/bench                                  # Random + Rules, full grid, 1,000 rounds/cell
 *   npm run grid -w tools/bench -- --rounds 50 --out /tmp/x      # quick look
 *   npm run grid -w tools/bench -- --brains decision --decision-mix greedy --n 100,300 --decision-rounds 30 --realtime-rounds 0
 *   npm run grid -w tools/bench -- --brains rules,decision --fake --decision-rounds 5 --realtime-rounds 1 --seconds 10
 *
 * Decision needs AZURE_ENDPOINT + DEPLOYMENT_NAME (or --fake). The cost plan (BENCH-7) is checked against
 * BENCH_CALL_CAP before the first call. Numbers are only publishable from a commit tagged `bench-*`.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ACTIONS, type Action } from "@bugswarm/shared";
import type { RoundSummary } from "../../apps/server/src/sim/world.ts";
import { runRound, runRoundLockstep, runRoundRealtime } from "./run.ts";
import { assertUnderCap, callsPerRound } from "./cost.ts";
import { meanCI, pairedDiff, quantile, wilson, type Interval } from "./stats.ts";
import type { MixName } from "./policies.ts";

export type Mode = "sync" | "lockstep" | "realtime";
export interface Row {
  brain: string; mode: Mode; n: number; mix: MixName; seed: number; seconds: number;
  valid: boolean; guardianWon: boolean; keptPct: number; zaps: number; actions: Record<Action, number>;
  calls: number; failures: number; fallbackShare: number; p50Ms: number | null; p95Ms: number | null;
  /** Raw latencies, kept in memory for cell p50/p95; not written to the CSV. */
  latencies?: number[];
}

const FIRST_SEED = 1000;
/** Lockstep: a round that fell back on > 5% of ticks is invalid (BENCH-6, same rule as cellLockstep). */
const LOCKSTEP_MAX_FALLBACK = 0.05;
/**
 * Realtime: fallback IS the effect we measure, so it can't make a round invalid. GUESS: a round is invalid
 * when > 5% of its calls failed (an outage, not latency). Needs Ron's call before the article.
 */
const REALTIME_MAX_FAILURE = 0.05;

function fromSummary(r: RoundSummary, base: Omit<Row, "guardianWon" | "keptPct" | "zaps" | "actions" | "seed">): Row {
  return { ...base, seed: r.seed, guardianWon: r.guardianWon, keptPct: r.keptPct, zaps: r.zaps, actions: { ...r.actionCounts } };
}

export function syncRows(brain: "random" | "rules", n: number, mix: MixName, rounds: number, seconds: number, brainTickMs = 500): Row[] {
  return Array.from({ length: rounds }, (_, i) =>
    fromSummary(runRound({ n, mix, seconds, brain, brainTickMs, seed: FIRST_SEED + i }),
      { brain, mode: "sync", n, mix, seconds, valid: true, calls: 0, failures: 0, fallbackShare: 0, p50Ms: null, p95Ms: null }));
}

// ---------- summary ----------
export interface CellSummary {
  brain: string; mode: Mode; n: number; mix: MixName; rounds: number; invalid: number;
  win: Interval; kept: Interval; actionShare: Record<Action, number>; calls: number; p50Ms: number | null; p95Ms: number | null;
}

export function summarise(rows: Row[]): CellSummary[] {
  const cells = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.brain}|${r.mode}|${r.n}|${r.mix}`;
    (cells.get(k) ?? cells.set(k, []).get(k)!).push(r);
  }
  return [...cells.values()].map((rs) => {
    const ok = rs.filter((r) => r.valid), lat = ok.flatMap((r) => r.latencies ?? []);
    const totals = Object.fromEntries(ACTIONS.map((a) => [a, ok.reduce((s, r) => s + r.actions[a], 0)])) as Record<Action, number>;
    const all = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
    const { brain, mode, n, mix } = rs[0];
    return {
      brain, mode, n, mix, rounds: ok.length, invalid: rs.length - ok.length,
      win: wilson(ok.filter((r) => r.guardianWon).length, ok.length), kept: meanCI(ok.map((r) => r.keptPct)),
      actionShare: Object.fromEntries(ACTIONS.map((a) => [a, totals[a] / all])) as Record<Action, number>,
      calls: rs.reduce((a, r) => a + r.calls, 0), p50Ms: quantile(lat, 0.5), p95Ms: quantile(lat, 0.95),
    };
  });
}

const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const pp = (i: Interval, scale = 100) => `${(i.value * scale >= 0 ? "+" : "")}${(i.value * scale).toFixed(1)} (${(i.low * scale).toFixed(1)} to ${(i.high * scale).toFixed(1)})`;
const bar = (share: number, width = 20) => "█".repeat(Math.round(share * width)).padEnd(width, "·");

export function csv(rows: Row[]): string {
  const head = ["brain", "mode", "n", "mix", "seed", "seconds", "valid", "guardian_won", "kept_pct", "zaps", ...ACTIONS.map((a) => `ticks_${a}`), "calls", "failures", "fallback_share", "p50_ms", "p95_ms"];
  const lines = rows.map((r) => [r.brain, r.mode, r.n, r.mix, r.seed, r.seconds, r.valid, r.guardianWon, r.keptPct.toFixed(2), r.zaps,
    ...ACTIONS.map((a) => r.actions[a]), r.calls, r.failures, r.fallbackShare.toFixed(4), r.p50Ms ?? "", r.p95Ms ?? ""].join(","));
  return [head.join(","), ...lines].join("\n") + "\n";
}

export function markdown(rows: Row[], meta: { date: string; commit: string; csvName: string; fake: boolean; tickMs: number }): string {
  const cells = summarise(rows).sort((a, b) => a.mix.localeCompare(b.mix) || a.n - b.n || a.brain.localeCompare(b.brain) || a.mode.localeCompare(b.mode));
  const out: string[] = [];
  out.push(`# Benchmark results, ${meta.date} (bots only)`, "");
  out.push(`Commit \`${meta.commit}\` · ${rows[0]?.seconds ?? 90} s rounds · BRAIN_TICK_MS ${meta.tickMs} · paired seeds from ${FIRST_SEED} · raw rows: [\`${meta.csvName}\`](${meta.csvName})`, "");
  if (meta.fake) out.push("> **Decision rows come from the local FAKE (it plays Rules). Plumbing check only, not a result.**", "");
  out.push("> Bots only (BENCH-8). Publish numbers only from a commit tagged `bench-*` with balance frozen.", "");

  out.push("## Win rate and tokens kept (95% CI)", "");
  out.push("| Mix | N | Brain | Mode | Rounds (invalid) | Guardian wins | Mean kept % | Decision p50 / p95 |", "|---|---|---|---|---|---|---|---|");
  for (const c of cells)
    out.push(`| ${c.mix} | ${c.n} | ${c.brain} | ${c.mode} | ${c.rounds}${c.invalid ? ` (${c.invalid})` : ""} | ${pct(c.win.value)} (${pct(c.win.low)}–${pct(c.win.high)}) | ${c.kept.value.toFixed(1)} (${c.kept.low.toFixed(1)}–${c.kept.high.toFixed(1)}) | ${c.p50Ms == null ? "–" : `${Math.round(c.p50Ms)} / ${Math.round(c.p95Ms!)} ms`} |`);
  out.push("");

  // Paired differences on shared seeds, valid rounds only.
  const pick = (brain: string, mode: Mode, n: number, mix: MixName) => rows.filter((r) => r.valid && r.brain === brain && r.mode === mode && r.n === n && r.mix === mix);
  const pairs: [string, string, Mode][] = [["rules", "random", "sync"], ["decision", "rules", "lockstep"], ["decision", "rules", "realtime"]];
  const diffLines: string[] = [];
  for (const [a, b, modeA] of pairs)
    for (const c of cells.filter((c) => c.brain === a && c.mode === modeA)) {
      const d = pairedDiff(pick(a, modeA, c.n, c.mix), pick(b, "sync", c.n, c.mix));
      if (d.pairs) diffLines.push(`| ${a} (${modeA}) − ${b} | ${c.mix} | ${c.n} | ${d.pairs} | ${pp(d.winDiff)} | ${pp(d.keptDiff, 1)} |`);
    }
  if (diffLines.length) {
    out.push("## Paired differences (same seeds)", "", "Win diff in percentage points of win rate; kept diff in percentage points of tokens kept. An interval that doesn't cross 0 is a real gap at 95%.", "");
    out.push("| Comparison | Mix | N | Pairs | Win diff (95% CI) | Kept diff (95% CI) |", "|---|---|---|---|---|---|", ...diffLines, "");
  }

  out.push("## Action mix (share of brain ticks)", "", "```");
  for (const c of cells) {
    out.push(`${c.brain} ${c.mode} · ${c.mix} · N=${c.n}`);
    for (const a of ACTIONS) out.push(`  ${a.padEnd(10)} ${bar(c.actionShare[a])} ${pct(c.actionShare[a]).padStart(4)}`);
  }
  out.push("```", "");
  const invalid = rows.filter((r) => !r.valid).length;
  out.push(`Invalid rounds excluded: ${invalid} of ${rows.length} (lockstep: fallback on > ${LOCKSTEP_MAX_FALLBACK * 100}% of ticks; realtime: > ${REALTIME_MAX_FAILURE * 100}% of calls failed).`, "");
  return out.join("\n");
}

// ---------- CLI ----------
function arg(name: string, def: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  const ns = list(arg("n", "20,100,300")).map(Number);
  const mixes = list(arg("mix", "greedy,evasive,mixed")) as MixName[];
  const brains = list(arg("brains", "random,rules"));
  const rounds = Number(arg("rounds", "1000"));
  const decisionRounds = Number(arg("decision-rounds", "100"));
  const realtimeRounds = Number(arg("realtime-rounds", "20"));
  const seconds = Number(arg("seconds", "90"));
  const tickMs = Number(process.env.BRAIN_TICK_MS ?? 500);
  const date = arg("date", new Date().toISOString().slice(0, 10));
  const here = dirname(fileURLToPath(import.meta.url));
  const outDir = resolve(arg("out", join(here, "../../docs/results")));
  const fake = process.argv.includes("--fake");
  const rows: Row[] = [];
  const t0 = performance.now();

  for (const brain of brains.filter((b) => b === "random" || b === "rules") as ("random" | "rules")[])
    for (const mix of mixes) for (const n of ns) {
      const t = performance.now();
      rows.push(...syncRows(brain, n, mix, rounds, seconds, tickMs));
      console.log(`${brain.padEnd(7)} ${mix.padEnd(8)} N=${String(n).padEnd(4)} ${rounds} rounds in ${((performance.now() - t) / 1000).toFixed(1)} s`);
    }

  mkdirSync(outDir, { recursive: true });
  const csvName = `bench-${date}.csv`;
  // Long Decision runs take hours: keep a partial CSV after every round so a crash or a dead battery loses one round, not the run.
  const partial = join(outDir, `${csvName}.partial`);
  const savePartial = () => writeFileSync(partial, csv(rows));
  let closeFake = () => {};
  if (brains.includes("decision")) {
    savePartial();
    // BENCH-4/5: Decision plays the mixed mix only. Lockstep and realtime both default to the "rules" pairing.
    const per = callsPerRound(seconds, tickMs);
    const planned = ns.length * (decisionRounds + realtimeRounds) * per;
    const cap = Number(process.env.BENCH_CALL_CAP ?? 75_000);
    assertUnderCap(planned, cap);
    console.log(`\ndecision: planned ≤ ${planned.toLocaleString()} calls (cap ${cap.toLocaleString()})`);
    const { createDecisionClient } = await import("../../apps/server/src/brains/decision/client.ts");
    const { lockstepDecisionBrain, realtimeDecisionBrain } = await import("../../apps/server/src/brains/decision/brain.ts");
    const { Breaker, CallBudget } = await import("../../apps/server/src/brains/decision/breaker.ts");
    let endpoint = process.env.AZURE_ENDPOINT ?? "", deployment = process.env.DEPLOYMENT_NAME ?? "", apiKey = process.env.AZURE_API_KEY || undefined;
    if (fake) {
      const { startFakeDecision } = await import("../fake-decision/server.ts");
      const f = await startFakeDecision(7098, { latencyMs: Number(process.env.FAKE_LATENCY_MS ?? 0) });
      closeFake = () => f.server.close();
      endpoint = "http://localhost:7098"; deployment = "fake"; apiKey = undefined;
      console.log("decision: LOCAL FAKE (plumbing check only)");
    }
    if (!endpoint || !deployment) { console.error("decision needs AZURE_ENDPOINT and DEPLOYMENT_NAME (or --fake)"); process.exit(1); }
    const tokenProvider = fake ? async () => ({ token: "fake", expiresOnTimestamp: Date.now() + 3600_000 }) : undefined;
    const budget = new CallBudget(cap), streak = { n: 0 };
    const lockClient = createDecisionClient({ endpoint, deployment, apiKey, timeoutMs: 10_000, tokenProvider });
    // Realtime uses the live timeout rule (AI-10: 0.9 × tick).
    const rtClient = createDecisionClient({ endpoint, deployment, apiKey, timeoutMs: Math.round(0.9 * tickMs), tokenProvider });
    // BENCH-4 plays Decision on `mixed`; --decision-mix greedy is an add-on run (not part of the plan).
    const mix = arg("decision-mix", "mixed") as MixName;
    const base = { mix, seconds };
    const statsRow = (s: { calls: number; failures: number; fallbackShare: number; latencies: number[] }) =>
      ({ calls: s.calls, failures: s.failures, fallbackShare: s.fallbackShare, p50Ms: quantile(s.latencies, 0.5), p95Ms: quantile(s.latencies, 0.95), latencies: [...s.latencies] });
    try {
      for (const n of ns) {
        // Rules pairing for Decision must exist on the same seeds even if the sync grid skipped it.
        if (!rows.some((r) => r.brain === "rules" && r.mix === mix && r.n === n)) rows.push(...syncRows("rules", n, mix, Math.max(decisionRounds, realtimeRounds), seconds, tickMs));
        for (let i = 0; i < decisionRounds; i++) {
          const brain = lockstepDecisionBrain(lockClient, budget, streak);
          const r = await runRoundLockstep({ ...base, n, seed: FIRST_SEED + i, brainTickMs: tickMs }, brain);
          rows.push(fromSummary(r, { brain: "decision", mode: "lockstep", n, ...base, valid: brain.stats.fallbackShare <= LOCKSTEP_MAX_FALLBACK, ...statsRow(brain.stats) }));
          savePartial();
        }
        console.log(`decision lockstep N=${n}: ${decisionRounds} rounds · ${budget.used.toLocaleString()} calls used so far`);
        const breaker = new Breaker(), gate = { busy: false };
        for (let i = 0; i < realtimeRounds; i++) {
          const clock = { t: 0 };
          const brain = realtimeDecisionBrain({ client: rtClient, breaker, budgets: [budget], brainTickMs: tickMs, now: () => clock.t, gate });
          const r = await runRoundRealtime({ ...base, n, seed: FIRST_SEED + i, brainTickMs: tickMs }, brain, clock);
          const s = brain.stats;
          rows.push(fromSummary(r, { brain: "decision", mode: "realtime", n, ...base, valid: s.calls === 0 ? false : s.failures / s.calls <= REALTIME_MAX_FAILURE, ...statsRow(s) }));
          savePartial();
        }
        console.log(`decision realtime N=${n}: ${realtimeRounds} rounds · ${budget.used.toLocaleString()} calls used so far`);
      }
    } catch (e) {
      if ((e as Error).name !== "DecisionUnreachable") throw e;
      console.error(`\n${(e as Error).message}. Writing what we have.`);
    }
    closeFake();
  }

  const { execSync } = await import("node:child_process");
  let commit = "unknown";
  try { commit = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim() + (execSync("git status --porcelain", { encoding: "utf8" }).trim() ? "-dirty" : ""); } catch { /* not a git checkout */ }
  writeFileSync(join(outDir, csvName), csv(rows));
  writeFileSync(join(outDir, "summary.md"), markdown(rows, { date, commit, csvName, fake, tickMs }));
  rmSync(partial, { force: true });
  console.log(`\n${rows.length} rows in ${((performance.now() - t0) / 1000).toFixed(0)} s → ${join(outDir, csvName)} + summary.md`);
}
