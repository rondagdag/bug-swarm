/**
 * Brains (SPEC §5). Every brain sees the same GuardianView and may only pick an available action.
 * Future brains (Decision in Phase 4, an LLM, a local model, a router) implement the same interface.
 */
import {
  ACTIONS, ATTACK_RADIUS, GUARDIAN_WIN_KEEP_PCT, type Action, type ActionScores, type BrainName, type BrainSource, type GuardianView,
  type ScoresKind, type Threat,
} from "@bugswarm/shared";

export interface BrainResult {
  scores: ActionScores;
  scoresKind: ScoresKind;
  pick: Action;        // always one of view.available_actions (AI-2)
  threat: Threat;
  source: BrainSource;
  latencyMs?: number;
}

export interface Brain {
  name: BrainName;
  decide(view: GuardianView): BrainResult | Promise<BrainResult>;
}

const zeroScores = () => Object.fromEntries(ACTIONS.map((a) => [a, 0])) as ActionScores;

/**
 * Threat for display (AI-5c), shared by all brains until Decision answers it.
 * "High" means close to losing: within 5 points of the 60% win line, or a rack nearly empty.
 */
export function threatFrom(view: GuardianView): Threat {
  const n = view.n_bugs;
  if (view.tokens_kept_pct < GUARDIAN_WIN_KEEP_PCT + 5 || view.racks.some((r) => r.tokens_left_pct < 25)) return "high";
  if (view.racks.some((r) => r.attackers >= Math.max(3, 0.03 * n))) return "medium";
  return "low";
}

// ---------- Random (AI-4) ----------
export function randomBrain(rng: () => number): Brain {
  return {
    name: "random",
    decide(view) {
      const avail = view.available_actions;
      const pick = avail[Math.floor(rng() * avail.length)] ?? "guard";
      const scores = zeroScores();
      for (const a of avail) scores[a] = 1 / avail.length;
      return { scores, scoresKind: "uniform", pick, threat: threatFrom(view), source: "random" };
    },
  };
}

// ---------- Rules (AI-5) ----------
/** Tunables for the Rules brain; the balance sweep may adjust them (BAL-6). */
export const RULES = {
  shockwaveMin: 5, shockwavePerBug: 0.08,     // row 1: bugs within shockwave range
  firewallMin: 4, firewallPerBug: 0.05,       // row 2: attackers on a rack the Guardian isn't at
  firewallFarM: ATTACK_RADIUS + 2,            //        "not at" = farther than this
  rebootBelowPct: 60,                         // row 3: emptiest rack below this (30 left too many tokens unrecovered)
  guardCarriers: 3,                           // row 4: carriers on the field
};

/** The rack the sim's firewall will lock (G-14), as the view reports it. */
export function firewallTarget(view: GuardianView) {
  return view.racks.find((r) => r.id === view.firewall_target) ?? view.racks[0];
}

/** Strict precedence (AI-5a). Returns the first row whose action is available, with the reason. */
export function rulesPick(view: GuardianView): { pick: Action; row: number } {
  const n = view.n_bugs, avail = new Set(view.available_actions);
  // Row 2 must judge the rack the firewall will actually lock, not just any far rack.
  const fw = firewallTarget(view);
  const rows: [number, Action, boolean][] = [
    [1, "shockwave", view.guardian.bugs_within_shockwave >= Math.max(RULES.shockwaveMin, RULES.shockwavePerBug * n)],
    [2, "firewall", !fw.firewalled && fw.attackers >= Math.max(RULES.firewallMin, RULES.firewallPerBug * n) && fw.distance_from_guardian > RULES.firewallFarM],
    // "Something was stolen" is already part of reboot's availability (§4.4).
    [3, "reboot", Math.min(...view.racks.map((r) => r.tokens_left_pct)) < RULES.rebootBelowPct],
    [4, "guard", view.carriers.count >= RULES.guardCarriers],
    [5, "hunt", true],
  ];
  for (const [row, action, cond] of rows) if (cond && avail.has(action)) return { pick: action, row };
  return { pick: "guard", row: 0 };
}

/** Display scores for a non-probabilistic brain (AI-5b): the pick 0.6, the rest of the available split 0.4. */
export function rulesScores(pick: Action, available: Action[]): ActionScores {
  const scores = zeroScores();
  const others = available.filter((a) => a !== pick);
  scores[pick] = others.length ? 0.6 : 1;
  for (const a of others) scores[a] = 0.4 / others.length;
  return scores;
}

export function rulesBrain(): Brain {
  return {
    name: "rules",
    decide(view) {
      const { pick } = rulesPick(view);
      return { scores: rulesScores(pick, view.available_actions), scoresKind: "pickOnly", pick, threat: threatFrom(view), source: "rules" };
    },
  };
}

/** Baseline that always guards: a floor for the bench, and a brain that never chases, for mechanics tests. */
export function guardBrain(): Brain {
  return {
    name: "guard",
    decide: (view) => ({ scores: rulesScores("guard", view.available_actions), scoresKind: "pickOnly", pick: "guard", threat: threatFrom(view), source: "guard" }),
  };
}

/**
 * Phase 3 stand-in for Decision (Phase 4): plays Rules and says so (`fallback`),
 * exactly what the Decision brain does when it has no Azure config (SPEC §12).
 */
export function decisionStandIn(): Brain {
  const rules = rulesBrain();
  return { name: "decision", decide: (view) => ({ ...(rules.decide(view) as BrainResult), source: "fallback" }) };
}
