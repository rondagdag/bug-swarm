/** Confirmation run for the committed TUNING (BAL-5): win rate with 95% CI and mean kept, per brain and crowd. */
import { cell } from "./run.ts";
import { rebootSpam } from "./sweep.ts";
const seeds = Number(process.argv[process.argv.indexOf("--seeds") + 1] || 40);
for (const [name, brain] of [["rules", "rules"], ["random", "random"], ["reboot-spam", rebootSpam]] as const)
  console.log(name.padEnd(12), [20, 100, 300].map((n) => {
    const c = cell({ n, mix: "mixed", seconds: 90, brain: brain as any }, seeds);
    return `N=${n}: ${Math.round(c.winRate * 100)}% (${Math.round(c.ciLow * 100)}–${Math.round(c.ciHigh * 100)}) kept ${c.meanKept.toFixed(1)}%`;
  }).join(" | "));
