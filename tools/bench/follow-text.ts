/**
 * A Guardian that follows the v1 option wording literally, with no model. It shows what the wording itself
 * asks for, so a bad result can be blamed on the text before anyone pays for model calls.
 *
 *   npx tsx tools/bench/follow-text.ts --n 20,100,300 --limit 10     # v1 text: guard at "10 or more" attackers
 *   npx tsx tools/bench/follow-text.ts --n 20,100,300 --limit 20%    # the same limit as a share of the crowd
 *   npx tsx tools/bench/follow-text.ts --n 20 --no-firewall
 *
 * Words without a number in the text ("heavily attacked") use the Rules brain's limits.
 * Never reboots, because Decision picked it on 0-2% of ticks in the Dec 13 benchmark.
 */
import type { Action, GuardianView } from "@bugswarm/shared";
import { firewallTarget, RULES } from "../../apps/server/src/brains/brain.ts";
import { buildGuardianView } from "../../apps/server/src/brains/view.ts";
import type { MixName } from "./policies.ts";
import { runRound } from "./run.ts";

export function followText(view: GuardianView, guardLimit: number, firewall = true): Action {
  const n = view.n_bugs, can = new Set(view.available_actions), fw = firewallTarget(view);
  if (can.has("shockwave") && view.guardian.bugs_within_shockwave >= Math.max(RULES.shockwaveMin, RULES.shockwavePerBug * n)) return "shockwave";
  if (firewall && can.has("firewall") && !fw.firewalled && fw.attackers >= Math.max(RULES.firewallMin, RULES.firewallPerBug * n)
    && fw.distance_from_guardian > RULES.firewallFarM) return "firewall";
  return view.racks.some((r) => r.attackers >= guardLimit) ? "guard" : "hunt";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name: string, def: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1]! : def;
  };
  const limit = arg("limit", "10"), seeds = Number(arg("seeds", "300")), first = Number(arg("first", "3000"));
  const mix = arg("mix", "mixed") as MixName, firewall = !process.argv.includes("--no-firewall");
  console.log(`follow-text · mix=${mix} · guard limit ${limit}${firewall ? "" : " · no firewall"} · seeds ${first}-${first + seeds - 1}`);
  for (const n of arg("n", "20,100,300").split(",").map(Number)) {
    const guardLimit = limit.endsWith("%") ? (parseFloat(limit) / 100) * n : Number(limit);
    const picks: Record<string, number> = {};
    let ticks = 0, wins = 0;
    for (let s = first; s < first + seeds; s++) {
      const r = runRound({
        n, seed: s, mix, seconds: 90,
        brain: (w) => {
          const a = followText(buildGuardianView(w), guardLimit, firewall);
          picks[a] = (picks[a] ?? 0) + 1; ticks++;
          return a;
        },
      });
      if (r.guardianWon) wins++;
    }
    const share = Object.entries(picks).map(([a, c]) => `${a} ${((100 * c) / ticks).toFixed(1)}%`).join(", ");
    console.log(`N=${n}: Guardian won ${wins}/${seeds} (${((100 * wins) / seeds).toFixed(1)}%) · ${share}`);
  }
}
