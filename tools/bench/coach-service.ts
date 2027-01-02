/** Starts the Coach for the test, and the free stand-ins used by --fake. */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { ACTIONS, type Action, type GuardianView } from "@bugswarm/shared";
import { firewallTarget, RULES } from "../../apps/server/src/brains/brain.ts";
import type { CoachRequest } from "../../apps/server/src/coach.ts";
import { COACH_MAX_OUTPUT_TOKENS, REVIEW_CAP } from "./coach-plan.ts";
import type { FactsView } from "./option-sets.ts";

export interface CoachHandle { url: string; key?: string; model: string; close: () => void }

/** Nobody is waiting on stage, so a review may take a minute (the live game allows 8 s). */
export const COACH_TIMEOUT_MS = 60_000;

/** The same service the game uses (apps/coach), on its own port, with its own settings on top of the repo's .env. */
export async function startCoachService(o: { root: string; mode: "azure" | "scripted"; logFile: string; port?: number; waitMs?: number; reviewCap?: number }): Promise<CoachHandle> {
  const port = o.port ?? 5081, url = `http://127.0.0.1:${port}`, key = randomBytes(16).toString("hex");
  const deployment = process.env.COACH_DEPLOYMENT ?? "";
  if (o.mode === "azure" && !deployment) throw new Error("the Coach needs COACH_DEPLOYMENT, the name of your gpt-5-mini deployment. Put it in .env or in front of the command");
  if (await fetch(`${url}/health`).then(() => true, () => false)) throw new Error(`something is already running on port ${port}. Stop it, or pass --coach-port <another port>`);
  const log = openSync(o.logFile, "a");
  const child = spawn("uv", ["run", "--frozen", "python", "-m", "coach"], {
    cwd: join(o.root, "apps/coach"), detached: true, stdio: ["ignore", log, log],
    env: {
      ...process.env, COACH_MODE: o.mode, COACH_PORT: String(port), COACH_HOST: "127.0.0.1", COACH_KEY: key,
      COACH_TIMEOUT_MS: String(COACH_TIMEOUT_MS), COACH_CALL_CAP: String(o.reviewCap ?? REVIEW_CAP),
      COACH_MAX_OUTPUT_TOKENS: String(COACH_MAX_OUTPUT_TOKENS), COACH_MAX_ITERATIONS: "4",
      // Reasoning models only: gpt-4.1-mini rejects this setting.
      COACH_REASONING_EFFORT: process.env.COACH_REASONING_EFFORT ?? (/gpt-5|^o\d/i.test(deployment) ? "low" : ""),
    },
  });
  closeSync(log);
  let died: string | null = null;
  child.on("error", (e) => { died = (e as NodeJS.ErrnoException).code === "ENOENT" ? "uv isn't installed (brew install uv)" : e.message; });
  child.on("exit", (code) => { died ??= `it exited with code ${code}`; });
  const close = () => { if (child.pid && !died) try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ } };
  process.once("exit", close);
  // The first start may download the Coach's pinned Python packages.
  for (const end = Date.now() + (o.waitMs ?? 180_000); Date.now() < end && !died;) {
    const h = await fetch(`${url}/health`).then((r) => r.json() as Promise<{ mode: string; model: string; ready: boolean }>, () => null);
    if (h) {
      if (h.mode !== o.mode || !h.ready) { close(); throw new Error(`the Coach started in "${h.mode}" mode but isn't ready. Check COACH_DEPLOYMENT and AZURE_ENDPOINT`); }
      return { url, key, model: h.model, close };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  close();
  throw new Error(`the Coach didn't start: ${died ?? "no answer"}. Its log is ${o.logFile}`);
}

// ---------- --fake: no Azure, no cost, no model ----------
const limitIn = (text: string, n: number): number | null => {
  const share = text.match(/(\d+)% of the crowd/), count = text.match(/(\d+) or more/);
  return share ? (Number(share[1]) / 100) * n : count ? Number(count[1]) : null;
};

/**
 * A stand-in for Decision that reads the wording literally, so better wording wins more rounds and the whole test has
 * something to measure. Its results say nothing about the real model.
 */
export function chooseByText(view: GuardianView, criteria: Record<string, string>): Action {
  const n = view.n_bugs, can = (a: Action) => a in criteria, fw = firewallTarget(view) as FactsView["racks"][number];
  // Only the repair adds these facts; without them, read the numbers in the text.
  const { guardian: g, racks } = view as FactsView;
  const facts = g.many_bugs_in_shockwave_range !== undefined;
  if (can("shockwave") && (facts ? g.many_bugs_in_shockwave_range : g.bugs_within_shockwave >= Math.max(RULES.shockwaveMin, RULES.shockwavePerBug * n))) return "shockwave";
  const heavy = facts ? fw.under_attack : fw.attackers >= (limitIn(criteria.firewall ?? "", n) ?? 15);
  if (can("firewall") && heavy && !fw.firewalled && fw.distance_from_guardian > RULES.firewallFarM) return "firewall";
  const swarmed = racks.some((r) => (facts ? r.under_heavy_attack : r.attackers >= (limitIn(criteria.guard ?? "", n) ?? 10)));
  return swarmed && can("guard") ? "guard" : can("hunt") ? "hunt" : (ACTIONS.find(can) ?? "guard");
}

/** A scripted Coach with the same HTTP contract as apps/coach. It skips some rounds, as the real one may. */
export async function startFakeCoach(): Promise<CoachHandle & { calls: () => number; failNext: (n: number) => void }> {
  let calls = 0, failures = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      calls++;
      if (failures > 0) { failures--; res.writeHead(502).end(); return; }
      const r = JSON.parse(body) as CoachRequest, c = r.optionSet.criteria;
      const change: Partial<Record<number, [Action, string]>> = {
        1: ["hunt", `${c.hunt}. Carriers near the exit come first`],
        2: ["guard", c.guard.replace("10 or more", "20% of the crowd or more")],
        4: r.result.seed % 20 < 10 ? ["firewall", c.firewall.replace("heavily attacked", "heavily attacked (5% of the crowd or more)")] : undefined,
      };
      const p = change[r.result.round];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        text: `Round ${r.result.round}: the Guardian kept ${Math.round(r.result.keptPct)}% of the tokens.`,
        proposal: p ? { kind: "criteria", action: p[0], before: c[p[0]], after: p[1], why: "Scripted change for the fake run." } : null,
        trace: [{ tool: "get_round_summary", note: "scripted" }], model: "fake coach", ms: 1,
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: "fake coach",
    close: () => { server.close(); server.closeAllConnections(); }, calls: () => calls, failNext: (n) => { failures = n; },
  };
}
