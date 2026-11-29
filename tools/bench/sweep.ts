/**
 * Balance sweep (SPEC BAL-5, BAL-6). Tries combinations of the TUNING knobs with the Random and
 * Rules brains only (never Decision, so the published comparison isn't tuned for it), and ranks them by:
 *   - Rules' Guardian win rate as close to 50% as possible at N = 20, 100 and 300 (target 40-60%)
 *   - Random clearly worse than Rules (at least 20 points lower)
 *   - a degenerate "reboot whenever allowed" brain also clearly worse (no single-move exploit)
 *
 *   npm run sweep -- --seeds 12 --confirm 40
 *
 * Copy the winning values into TUNING in packages/shared/src/index.ts.
 */
import { TUNING, type Tuning } from "@bugswarm/shared";
import { availableActions, type World } from "../../apps/server/src/sim/world.ts";
import { cell } from "./run.ts";

/** Degenerate strategy the balance must not reward: stand still and reboot whenever allowed. */
export const rebootSpam = (w: World) => (availableActions(w).includes("reboot") ? "reboot" : "guard");

function arg(name: string, def: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
}

const NS = [20, 100, 300];
// Third pass. Earlier passes: carry 3.5 always won; reboot at n/25 tokens/s (min 1) was an exploit
// ("reboot whenever allowed" kept ~95%), so the reboot rate dropped and got a fractional floor.
const GRID: Partial<Record<keyof Tuning, number[]>> = {
  tokenBase: [15, 20, 30],
  tokenPerBug: [1.0, 1.3, 1.6, 2.0],
  rebootPerBugs: [100, 200],
  rebootMin: [0.25, 0.5],
};
const FIXED: Partial<Tuning> = { tokenMax: 800, carrySpeed: 3.5, channelSeconds: 1, zapBase: 2.2 };

export interface Score { tuning: Partial<Tuning>; rules: number[]; random: number[]; spam: number[]; loss: number }

/** `trimLargest` runs fewer seeds at N=300 to keep the grid fast; the confirm pass never trims. */
export function evaluate(t: Partial<Tuning>, seeds: number, trimLargest = false): Score {
  const k = (n: number): number => (trimLargest && n >= 300 ? Math.ceil(seeds * 0.7) : seeds);
  const saved = { ...TUNING };
  Object.assign(TUNING, FIXED, t);
  try {
    const rules = NS.map((n) => cell({ n, mix: "mixed", seconds: 90, brain: "rules" }, k(n)).winRate);
    const random = NS.map((n) => cell({ n, mix: "mixed", seconds: 90, brain: "random" }, k(n)).winRate);
    const spam = NS.map((n) => cell({ n, mix: "mixed", seconds: 90, brain: rebootSpam }, k(n)).winRate);
    const loss = rules.reduce((a, r) => a + Math.abs(r - 0.5), 0)
      + rules.reduce((a, r, i) => a + 2 * Math.max(0, random[i] - (r - 0.2)) + 2 * Math.max(0, spam[i] - (r - 0.2)), 0);
    return { tuning: t, rules, random, spam, loss };
  } finally {
    Object.assign(TUNING, saved);
  }
}

function* combos(grid: typeof GRID): Generator<Partial<Tuning>> {
  const keys = Object.keys(grid) as (keyof Tuning)[];
  const rec = function* (i: number, acc: Partial<Tuning>): Generator<Partial<Tuning>> {
    if (i === keys.length) { yield { ...acc }; return; }
    for (const v of grid[keys[i]]!) yield* rec(i + 1, { ...acc, [keys[i]]: v });
  };
  yield* rec(0, {});
}

const pct = (xs: number[]) => xs.map((x) => `${Math.round(x * 100)}%`.padStart(4)).join(" ");

if (import.meta.url === `file://${process.argv[1]}`) {
  const seeds = Number(arg("seeds", "12")), confirm = Number(arg("confirm", "40")), top = Number(arg("top", "3"));
  const all = [...combos(GRID)];
  console.log(`sweep: ${all.length} configs x ${NS.join("/")} bugs x rules+random, ${seeds} seeds each\n`);
  const t0 = Date.now();
  const scored = all.map((t, i) => {
    const s = evaluate(t, seeds, true);
    if ((i + 1) % 12 === 0) console.log(`  ${i + 1}/${all.length} (${Math.round((Date.now() - t0) / 1000)}s)`);
    return s;
  }).sort((a, b) => a.loss - b.loss);
  console.log("\nbest configs (rules win @20/100/300 | random win | reboot-spam win | loss):");
  for (const s of scored.slice(0, 8)) console.log(`  ${pct(s.rules)} | ${pct(s.random)} | ${pct(s.spam)} | ${s.loss.toFixed(2)}  ${JSON.stringify(s.tuning)}`);
  console.log(`\nconfirming the top ${top} with ${confirm} seeds:`);
  const confirmed = scored.slice(0, top).map((s) => evaluate(s.tuning, confirm)).sort((a, b) => a.loss - b.loss);
  for (const s of confirmed) console.log(`  ${pct(s.rules)} | ${pct(s.random)} | ${pct(s.spam)} | ${s.loss.toFixed(2)}  ${JSON.stringify(s.tuning)}`);
  const w = confirmed[0];
  const ok = w.rules.every((r) => r >= 0.4 && r <= 0.6) && w.rules.every((r, i) => w.random[i] <= r - 0.2 && w.spam[i] <= r - 0.2);
  console.log(`\nwinner ${ok ? "MEETS" : "DOES NOT MEET"} BAL-5: ${JSON.stringify({ ...FIXED, ...w.tuning })}`);
}
