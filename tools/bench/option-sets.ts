/**
 * Option set files for the bench: frozen wording that can be replayed on any seeds.
 *
 * A file is an OptionSet (id, instructions, criteria) plus an optional `facts`. With "crowd-limits", code does the
 * math before each call and adds plain true/false facts to the state, so the wording never needs a fixed number.
 * Bench only: the live game and its GuardianView are unchanged.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ACTIONS, type GuardianView, type OptionSet } from "@bugswarm/shared";
import { RULES } from "../../apps/server/src/brains/brain.ts";
import type { DecisionClient } from "../../apps/server/src/brains/decision/client.ts";

export interface BenchOptionSet extends OptionSet { facts?: "crowd-limits"; note?: string }

/** The limits behind the facts. Same numbers as follow-text.ts with `--limit 20%`, which the Part 2 article tested. */
export const CROWD_LIMITS = {
  heavyShare: 0.2,                                                     // under_heavy_attack: this share of the crowd at one rack
  attackMin: RULES.firewallMin, attackPerBug: RULES.firewallPerBug,    // under_attack: the Rules brain's firewall limit
  shockMin: RULES.shockwaveMin, shockPerBug: RULES.shockwavePerBug,    // many_bugs_in_shockwave_range: its shockwave limit
};

export type FactsView = Omit<GuardianView, "guardian" | "racks"> & {
  guardian: GuardianView["guardian"] & { many_bugs_in_shockwave_range: boolean };
  racks: (GuardianView["racks"][number] & { under_attack: boolean; under_heavy_attack: boolean })[];
};

export function addFacts(v: GuardianView): FactsView {
  const n = v.n_bugs, L = CROWD_LIMITS;
  return {
    ...v,
    guardian: { ...v.guardian, many_bugs_in_shockwave_range: v.guardian.bugs_within_shockwave >= Math.max(L.shockMin, L.shockPerBug * n) },
    racks: v.racks.map((r) => ({
      ...r, under_attack: r.attackers >= Math.max(L.attackMin, L.attackPerBug * n), under_heavy_attack: r.attackers >= L.heavyShare * n,
    })),
  };
}

/** Same words and facts = same hash, whatever the version is called. Two identical versions are played once. */
export function wordingHash(s: BenchOptionSet): string {
  const body = JSON.stringify([s.instructions, ACTIONS.map((a) => s.criteria[a]), s.facts ?? ""]);
  return createHash("sha256").update(body).digest("hex").slice(0, 10);
}

export function checkOptionSet(x: unknown, where = "option set"): BenchOptionSet {
  const o = x as Partial<BenchOptionSet> | null;
  const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  if (!o || typeof o !== "object" || !text(o.id) || !text(o.instructions)) throw new Error(`${where}: needs an id and instructions`);
  for (const a of ACTIONS) if (!text(o.criteria?.[a])) throw new Error(`${where}: no wording for "${a}"`);
  const extra = Object.keys(o.criteria!).filter((a) => !(ACTIONS as readonly string[]).includes(a));
  if (extra.length) throw new Error(`${where}: unknown action "${extra[0]}"`);
  if (o.facts !== undefined && o.facts !== "crowd-limits") throw new Error(`${where}: facts must be "crowd-limits" or left out`);
  return o as BenchOptionSet;
}

export function loadOptionSet(file: string): BenchOptionSet {
  const path = resolve(file);
  return checkOptionSet(JSON.parse(readFileSync(path, "utf8")), path);
}

/** The Decision client, pinned to one wording (and its facts). */
export function withWording(base: DecisionClient, set: BenchOptionSet): DecisionClient {
  return { optionSetId: set.id, call: (view) => base.call(set.facts ? (addFacts(view) as GuardianView) : view, set) };
}
