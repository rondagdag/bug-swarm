/**
 * Shared contract between the server, sim core, projector, phones and tools.
 * Mirrors docs/SPEC.md v0.2. Values marked (tune) are set by the balance sweep (BAL-6).
 */

// ---------- arena (G-1..G-4) ----------
export const ARENA_HALF = 20;
export const EXIT = { x: 0, z: -19 } as const;
export const SPAWN_Z = -18;
export const RACKS = [
  { id: "rack_1", x: -10, z: 8 },
  { id: "rack_2", x: 0, z: 12 },
  { id: "rack_3", x: 10, z: 8 },
] as const;
export const RACK_ZONE_RADIUS = 6;
export const ATTACK_RADIUS = 4;

export const ZONES = ["rack_1", "rack_2", "rack_3", "exit_lane", "open"] as const;
export type Zone = (typeof ZONES)[number];

export function zoneOf(x: number, z: number): Zone {
  for (const r of RACKS) if (Math.hypot(x - r.x, z - r.z) <= RACK_ZONE_RADIUS) return r.id;
  if (z < -10) return "exit_lane";
  return "open";
}

// ---------- balance scaling (BAL-1..4) ----------
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/**
 * Every balance knob in one place (BAL-6). The values below are the output of the balance sweep
 * (`npm run sweep`); change them only from a new sweep, and only before a published benchmark run.
 */
export const TUNING = {
  tokenBase: 22, tokenPerBug: 1.25, tokenMin: 20, tokenMax: 800,  // BAL-1 tokens per rack
  zapBase: 2.2, zapMax: 4.0,                                      // BAL-2 zap radius (m), grows with sqrt(n/30)
  shockBase: 6, shockMax: 10,                                     // BAL-3 shockwave radius (m)
  rebootPerBugs: 100, rebootMin: 0.25,                            // BAL-4 tokens/s = max(rebootMin, n / rebootPerBugs)
  carrySpeed: 3.5,                                                // G-5 m/s while carrying
  channelSeconds: 1.0,                                            // G-7 pickup time
  guardianSpeed: 5,                                               // slower than a bug (6 m/s): walking away works
};
export type Tuning = typeof TUNING;

export interface Balance {
  tokensPerRack: number; zapRadius: number; shockwaveRadius: number; rebootPerSecond: number;
  carrySpeed: number; channelSeconds: number; guardianSpeed: number;
}
/** Fixed at round start from the crowd size; the sim reads only this during a round. */
export function balanceFor(nBugs: number, t: Tuning = TUNING): Balance {
  const n = Math.max(5, nBugs), grow = Math.sqrt(n / 30);
  return {
    tokensPerRack: clamp(Math.round(t.tokenBase + t.tokenPerBug * n), t.tokenMin, t.tokenMax),
    zapRadius: clamp(t.zapBase * grow, t.zapBase, t.zapMax),
    shockwaveRadius: clamp(t.shockBase * grow, t.shockBase, t.shockMax),
    rebootPerSecond: Math.max(t.rebootMin, n / t.rebootPerBugs),
    carrySpeed: t.carrySpeed,
    channelSeconds: t.channelSeconds,
    guardianSpeed: t.guardianSpeed,
  };
}

// ---------- rules (G-5..G-21) ----------
export const ROUND_SECONDS = 90;
export const GUARDIAN_WIN_KEEP_PCT = 60;
export const RESPAWN_SECONDS = 3;
export const BUG_SPEED = 6;
export const BUG_DASH_SPEED = 12;
export const DASH_SECONDS = 0.4;
export const DASH_COOLDOWN_SECONDS = 3;
export const PICKUP_RANGE = 1.5;
export const DELIVERY_RANGE = 1.5;
export const GUARDIAN_START = { x: 0, z: 4 } as const;
export const SHOCKWAVE_COOLDOWN = 8;
export const FIREWALL_SECONDS = 4;
export const FIREWALL_COOLDOWN = 10;
export const SIM_STEP_MS = 50;

// ---------- the Guardian's fixed options (what Decision scores) ----------
export const ACTIONS = ["hunt", "guard", "shockwave", "firewall", "reboot"] as const;
export type Action = (typeof ACTIONS)[number];

/** Option set v1. Coach-approved changes create new versions (CO-5). */
export interface OptionSet { id: string; instructions: string; criteria: Record<Action, string> }
export const OPTION_SET_V1: OptionSet = {
  id: "v1",
  instructions: "You are the Guardian defending three server racks from a swarm of bugs. Pick the best action right now.",
  criteria: {
    hunt: "Only when every rack has few attackers and bugs or carriers are gathered in the open field or exit lane: go there and zap them. Never while a rack is under heavy attack",
    guard: "Best when any rack has many attackers (10 or more) and shockwave or firewall is cooling down or out of range: walk to that rack and zap the attackers",
    shockwave: "Best when many bugs are within shockwave range of the Guardian right now: zap them all at once",
    firewall: "Best when a rack far from the Guardian is heavily attacked: lock it for 4 seconds so no tokens can be taken",
    reboot: "Best when no rack has many attackers, no bugs are near the Guardian, and a rack is low on tokens: stand still and restore stolen tokens to the emptiest rack. Prefer this over hunt in quiet moments when tokens are low",
  },
};

/**
 * Shockwave warning, display only (projector banner, phone buzz). The sim fires a shockwave the moment it is
 * picked, with no wind-up, so this is the earliest honest signal: it is charged, and either the crowd inside its
 * reach is building toward the Rules trigger (row 1 fires at max(5, 8% of bugs)), or Decision rates it its top move.
 */
export const SHOCK_WARN = { min: 3, perBug: 0.05 } as const;
export function shockWarning(inRange: number, nBugs: number, ready: boolean, leading = false): boolean {
  return ready && (leading || inRange >= Math.max(SHOCK_WARN.min, SHOCK_WARN.perBug * nBugs));
}

export const THREATS = ["low", "medium", "high"] as const;
export type Threat = (typeof THREATS)[number];

export type ActionScores = Record<Action, number>;
export type ScoresKind = "probs" | "pickOnly" | "uniform";
/** "guard" is a baseline that always guards: bench and tests only, no presenter key. */
export type BrainName = "random" | "rules" | "decision" | "guard";
export type BrainSource = BrainName | "fallback";
/** "off" = Decision isn't configured on this server. */
export type BreakerState = "closed" | "open" | "half-open" | "budget" | "forced" | "off";

/** Brain input (AI-15). */
export interface GuardianView {
  round_seconds_left: number;
  n_bugs: number;
  tokens_kept_pct: number;
  guardian: {
    zone: Zone;
    current_action: Action;
    shockwave_cooldown_s: number;
    firewall_cooldown_s: number;
    bugs_within_zap: number;
    bugs_within_shockwave: number;
  };
  racks: {
    id: string;
    tokens_left: number;
    tokens_left_pct: number;
    attackers: number;
    channeling: number;
    firewalled: boolean;
    distance_from_guardian: number;
  }[];
  carriers: { count: number; nearest_to_exit_m: number | null; nearest_to_guardian_m: number | null };
  bugs_by_zone: Record<Zone, number>;
  /** The rack a firewall would lock right now: the sim's own choice (G-14), so brains can't disagree with it. */
  firewall_target: string;
  available_actions: Action[];
}

// ---------- messages (§7.4) ----------
export interface InputMsg { dx: number; dz: number; dash?: boolean }

export type PresenterMsg =
  | { cmd: "start"; brain: BrainName }
  | { cmd: "botTarget"; n: number }
  | { cmd: "stop" | "forceOffline" | "lock" | "openJoin" | "approve" | "reject" | "raiseBudget" | "reset" };

export interface PhoneStatus {
  alive: boolean; entering?: boolean; respawnAt: number; carrying: boolean; channelPct: number;
  dashReadyAt: number; score: number; phase: string; timeLeft: number; nearRack: string | null;
  /** Danger sense (SOLO-5): the Guardian's move and distance; vibrate inside `dangerM`. */
  gAction?: Action; gDist?: number; dangerM?: number;
  /** You're inside a charged shockwave's reach while it's likely to fire (shockWarning): scatter! */
  shockWarn?: boolean;
  /** Tokens you stole this round, for the personal goal (SOLO-7). */
  roundTokens?: number;
  /** Rally squad: when RALLY is ready again (sim ms), and how many bots follow you now. */
  rallyReadyAt?: number; squad?: number;
  /** Guide arrow (big-room play): unit direction and distance (m) to the next goal, a rack or the exit. */
  aim?: PhoneAim | null;
}

export interface PhoneAim { x: number; z: number; d: number; to: "rack" | "exit" }

/**
 * Auto-grab assist (big-room play). Let go of the stick within this many metres of a rack and the
 * phone walks your bug in and holds it there until the grab lands. Phone input only: the sim's
 * pickup rule (G-7: 1 s within PICKUP_RANGE) is unchanged.
 */
export const ASSIST_RADIUS_M = 6;
/** Input the phone sends while the assist is on, or null when it shouldn't steer. Slows down near the rack so it parks inside pickup range. */
export function assistInput(aim: PhoneAim | null | undefined): { dx: number; dz: number } | null {
  if (!aim || aim.to !== "rack" || aim.d > ASSIST_RADIUS_M) return null;
  if (aim.d <= 0.6) return { dx: 0, dz: 0 };
  const speed = Math.min(1, (aim.d - 0.3) / 2.5);
  return { dx: +(aim.x * speed).toFixed(2), dz: +(aim.z * speed).toFixed(2) };
}

/** Bot teammates (SOLO-1): fill the room up to this many bugs; each human replaces a bot. */
export const BOT_TARGET_DEFAULT = 20;
export const BOT_TARGET_MAX = 100;
export const BOT_COLOR = "#8a8f98";
/** Personal goal (SOLO-7): tokens stolen in a round for 1, 2 and 3 stars. */
export const STAR_GOALS = [2, 4, 6] as const;
export const starsFor = (tokens: number) => STAR_GOALS.filter((g) => tokens >= g).length;
/** Spotlight (SOLO-8): outline and name-tag humans when this few are playing. */
export const SPOTLIGHT_MAX_HUMANS = 3;

export interface RoundResult {
  round: number; brain: BrainName; optionSet: string; n: number; seed: number;
  tokensTotal: number; tokensKept: number; keptPct: number; guardianWon: boolean;
  zaps: number; actionCounts: Record<Action, number>;
  decisionCalls: number; decisionFailures: number;
  decisionPending: number; // calls unanswered at round end; not in failures or latency
  decisionP50Ms: number | null; decisionP95Ms: number | null;
  fallbackShare: number; valid: boolean;
  /** Bot teammates in this round (SOLO-1). `n` counts bots and humans. */
  bots: number;
  topThieves: { name: string; score: number; stars: number }[];
}

export interface CoachProposal { kind: "criteria" | "instructions"; action?: Action; before: string; after: string; why?: string }
/** One tool call the Coach agent made (Agent Framework harness), for the projector's trace strip. */
export interface CoachTraceStep { tool: string; note: string }
/**
 * `thinking`: sent at round end while the Coach works. `coach`: the agent's review.
 * `offline`: the server's own summary (Coach down, slow or not configured, CO-4).
 */
export interface CoachMsg {
  round: number; text: string; source: "thinking" | "coach" | "offline"; proposal: CoachProposal | null;
  trace?: CoachTraceStep[]; model?: string; ms?: number;
  /** With a proposal: ms left before the server keeps the current wording on its own (CO-5). Absent = no time limit. */
  decideInMs?: number;
}
/** Default time the presenter has to press A or X (server: COACH_DECIDE_SECONDS, 0 = wait for an answer). */
export const COACH_DECIDE_MS = 30_000; // the highlight replay plays first, so leave room
/** Sent after the presenter approves (A) or rejects (X) a proposal (CO-5). */
export interface CoachDecisionMsg { approved: boolean; optionSet: string; round: number; /** true when time ran out */ auto?: boolean }

// ---------- identity (no free text; no real first names) ----------
const ADJ = [
  "Null", "Racy", "Leaky", "Flaky", "Async", "Legacy", "Zombie", "Dangling", "Recursive", "Stale",
  "Greedy", "Lazy", "Spooky", "Hotfix", "Undefined", "Orphan", "Rogue", "Sneaky", "Turbo", "Glitchy",
];
const NOUN = [
  "Pointer", "Gremlin", "Goblin", "Raccoon", "Ferret", "Gecko", "Pixie", "Phantom", "Bandit", "Sprite",
  "Mantis", "Beetle", "Moth", "Hamster", "Otter", "Wombat", "Weasel", "Imp", "Packet", "Thread",
];
export function randomBugName(rng: () => number = Math.random): string {
  return `${ADJ[Math.floor(rng() * ADJ.length)]} ${NOUN[Math.floor(rng() * NOUN.length)]}`;
}
/** 8 colors × 4 shapes = 32 identities (NFR-7). Okabe-Ito palette + extras. */
export const BUG_COLORS = ["#E69F00", "#56B4E9", "#009E73", "#F0E442", "#0072B2", "#D55E00", "#CC79A7", "#FFFFFF"];
/** Text equivalent of each color, for screen readers (NFR-7). */
export const BUG_COLOR_NAMES: Record<string, string> = {
  "#E69F00": "orange", "#56B4E9": "sky blue", "#009E73": "green", "#F0E442": "yellow",
  "#0072B2": "blue", "#D55E00": "red-orange", "#CC79A7": "pink", "#FFFFFF": "white",
};
export const BUG_SHAPES = ["sphere", "cube", "cone", "ring"] as const;
export type BugShape = (typeof BUG_SHAPES)[number];
