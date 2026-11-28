/**
 * Simulation core (SPEC ARCH-3). Pure: no Colyseus, no network, no Date.now().
 * The live server, the headless bench and the tests all run this same code.
 *
 * Phase 2 scope: rounds, balance scaling, channelled pickup, carry, delivery, zap, respawn,
 * and the Guardian's five actions with their availability rules (§4). Brains arrive in Phase 3;
 * until then the caller picks the action (see guardian.ts `placeholderBrain`).
 */
import {
  ACTIONS, ARENA_HALF, ATTACK_RADIUS, BUG_CARRY_SPEED, BUG_DASH_SPEED, BUG_SPEED, DASH_COOLDOWN_SECONDS, DASH_SECONDS,
  DELIVERY_RANGE, EXIT, GUARDIAN_START, GUARDIAN_WIN_KEEP_PCT, PICKUP_CHANNEL_SECONDS, PICKUP_RANGE, RACKS,
  RESPAWN_SECONDS, ROUND_SECONDS, SPAWN_Z, balanceFor, type Action, type Balance,
} from "@bugswarm/shared";
import { applyActionEffects, moveGuardian, refreshAction } from "./guardian.ts";

export type Phase = "lobby" | "playing" | "ended";

export interface SimBug {
  id: string;
  x: number; z: number;
  dx: number; dz: number;          // last input, unit-length or less
  dashUntil: number;               // sim ms
  dashReadyAt: number;             // sim ms
  carrying: boolean;
  channelMs: number;               // time spent standing at a rack (G-7)
  channelRack: string | null;
  alive: boolean;
  entering: boolean;               // joined mid-round, waiting to enter (not zapped)
  respawnAt: number;               // sim ms
  score: number;                   // personal tokens delivered, all rounds
  roundScore: number;              // this round
}

export interface SimRack { id: string; x: number; z: number; tokens: number; tokensStart: number; firewalledUntil: number }

export interface SimGuardian {
  x: number; z: number;
  action: Action;
  shockwaveReadyAt: number;
  firewallReadyAt: number;
  lastShockwaveAt: number;         // -1 = never
  rebootCarry: number;             // fractional tokens accumulated while rebooting
}

export interface RoundStats { zaps: number; actionCounts: Record<Action, number>; seed: number }

export interface World {
  now: number;                     // sim ms since creation
  rng: () => number;
  phase: Phase;
  round: number;
  roundEndsAt: number;             // sim ms
  roundSeconds: number;
  balance: Balance;
  bugs: Map<string, SimBug>;
  racks: SimRack[];
  guardian: SimGuardian;
  tokensTotal: number;
  tokensStolen: number;
  stats: RoundStats;
}

export interface RoundSummary {
  round: number; n: number; seed: number;
  tokensTotal: number; tokensKept: number; keptPct: number; guardianWon: boolean;
  zaps: number; actionCounts: Record<Action, number>;
  thieves: { id: string; score: number }[];
}

const zeroCounts = () => Object.fromEntries(ACTIONS.map((a) => [a, 0])) as Record<Action, number>;

export function createWorld(seed = 1): World {
  return {
    now: 0, rng: seededRng(seed), phase: "lobby", round: 0, roundEndsAt: 0, roundSeconds: ROUND_SECONDS,
    balance: balanceFor(0), bugs: new Map(),
    racks: RACKS.map((r) => ({ id: r.id, x: r.x, z: r.z, tokens: 0, tokensStart: 0, firewalledUntil: 0 })),
    guardian: { ...GUARDIAN_START, action: "guard", shockwaveReadyAt: 0, firewallReadyAt: 0, lastShockwaveAt: -1, rebootCarry: 0 },
    tokensTotal: 0, tokensStolen: 0, stats: { zaps: 0, actionCounts: zeroCounts(), seed },
  };
}

/** Spawn point along the south edge (G-2). */
export function spawnPoint(rng: () => number) {
  return { x: (rng() * 2 - 1) * (ARENA_HALF - 2), z: SPAWN_Z + (rng() * 2 - 1) };
}

export function addBug(w: World, id: string): SimBug {
  const p = spawnPoint(w.rng);
  const bug: SimBug = {
    id, x: p.x, z: p.z, dx: 0, dz: 0, dashUntil: 0, dashReadyAt: 0, carrying: false,
    channelMs: 0, channelRack: null, alive: true, entering: false, respawnAt: 0, score: 0, roundScore: 0,
  };
  // Joining mid-round spawns after the respawn delay (G-21).
  if (w.phase === "playing") { bug.alive = false; bug.entering = true; bug.respawnAt = w.now + RESPAWN_SECONDS * 1000; }
  w.bugs.set(id, bug);
  return bug;
}

/** A bug that leaves while carrying gives its token back (it was never delivered). */
export function removeBug(w: World, id: string) {
  const b = w.bugs.get(id);
  if (b?.carrying) nearestRack(w, b.x, b.z).tokens++;
  w.bugs.delete(id);
}

export function setInput(w: World, id: string, dx: number, dz: number, dash: boolean) {
  const b = w.bugs.get(id);
  if (!b) return;
  b.dx = dx;
  b.dz = dz;
  if (dash && b.alive && !b.carrying && w.now >= b.dashReadyAt) {   // G-6: no dash while carrying
    b.dashUntil = w.now + DASH_SECONDS * 1000;
    b.dashReadyAt = w.now + DASH_COOLDOWN_SECONDS * 1000;
  }
}

// ---------- rounds (G-16..G-19) ----------

export function startRound(w: World, opts: { seconds?: number; seed?: number } = {}) {
  const n = w.bugs.size;
  if (opts.seed !== undefined) { w.rng = seededRng(opts.seed); w.stats.seed = opts.seed; }
  w.balance = balanceFor(n);
  w.round++;
  w.phase = "playing";
  w.roundSeconds = opts.seconds ?? ROUND_SECONDS;
  w.roundEndsAt = w.now + w.roundSeconds * 1000;
  for (const r of w.racks) { r.tokens = w.balance.tokensPerRack; r.tokensStart = r.tokens; r.firewalledUntil = 0; }
  w.tokensTotal = w.balance.tokensPerRack * w.racks.length;
  w.tokensStolen = 0;
  w.guardian = { ...GUARDIAN_START, action: "guard", shockwaveReadyAt: w.now, firewallReadyAt: w.now, lastShockwaveAt: -1, rebootCarry: 0 };
  w.stats = { zaps: 0, actionCounts: zeroCounts(), seed: w.stats.seed };
  for (const b of w.bugs.values()) respawn(w, b);
  for (const b of w.bugs.values()) b.roundScore = 0;
}

/** Ends the round now and returns its summary. Carried tokens count as kept: they never left. */
export function endRound(w: World): RoundSummary {
  w.phase = "ended";
  for (const b of w.bugs.values()) { if (b.carrying) { nearestRack(w, b.x, b.z).tokens++; b.carrying = false; } b.channelMs = 0; b.channelRack = null; }
  return summarize(w);
}

/** Back to the lobby without a result (presenter stop). Racks empty, everyone alive. */
export function stopRound(w: World) {
  w.phase = "lobby";
  for (const r of w.racks) { r.tokens = 0; r.firewalledUntil = 0; }
  for (const b of w.bugs.values()) { b.carrying = false; b.channelMs = 0; b.channelRack = null; b.alive = true; b.entering = false; b.respawnAt = 0; }
}

export function summarize(w: World): RoundSummary {
  const tokensKept = w.tokensTotal - w.tokensStolen;
  const keptPct = w.tokensTotal ? Math.round((tokensKept / w.tokensTotal) * 1000) / 10 : 100;
  const thieves = [...w.bugs.values()].filter((b) => b.roundScore > 0)
    .sort((a, b) => b.roundScore - a.roundScore).slice(0, 5).map((b) => ({ id: b.id, score: b.roundScore }));
  return {
    round: w.round, n: w.bugs.size, seed: w.stats.seed, tokensTotal: w.tokensTotal, tokensKept, keptPct,
    guardianWon: keptPct >= GUARDIAN_WIN_KEEP_PCT, zaps: w.stats.zaps, actionCounts: { ...w.stats.actionCounts }, thieves,
  };
}

/**
 * Sets the Guardian's action for the coming brain tick (AI-3). Unavailable actions fall back to `guard`.
 * Instant effects (shockwave blast, firewall lock) happen here, once.
 */
export function setGuardianAction(w: World, action: Action) {
  if (w.phase !== "playing") return;
  const chosen = availableActions(w).includes(action) ? action : "guard";
  w.guardian.action = chosen;
  w.stats.actionCounts[chosen]++;
  applyActionEffects(w, chosen);
}

/** Actions the Guardian may take right now (§4.4). */
export function availableActions(w: World): Action[] {
  const g = w.guardian;
  const out: Action[] = ["hunt", "guard"];
  if (w.now >= g.shockwaveReadyAt) out.push("shockwave");
  if (w.now >= g.firewallReadyAt) out.push("firewall");
  if (w.tokensStolen > 0 && countWithin(w, g.x, g.z, ATTACK_RADIUS) === 0) out.push("reboot");
  return out;
}

// ---------- step ----------

/** Advances the world by dtMs. Returns a summary when this step ended the round. */
export function step(w: World, dtMs: number): RoundSummary | null {
  const t = w.now;
  w.now += dtMs;
  const playing = w.phase === "playing";

  for (const b of w.bugs.values()) {
    if (!b.alive) {
      if (w.now >= b.respawnAt) respawn(w, b);
      continue;
    }
    let dist: number;
    if (b.carrying) dist = (dtMs * BUG_CARRY_SPEED) / 1000;
    else {
      // A step that crosses dashUntil moves at dash speed only for the dash's remaining time.
      const dashMs = Math.max(0, Math.min(dtMs, b.dashUntil - t));
      dist = (dashMs * BUG_DASH_SPEED + (dtMs - dashMs) * BUG_SPEED) / 1000;
    }
    b.x = clamp(b.x + b.dx * dist);
    b.z = clamp(b.z + b.dz * dist);
  }
  if (!playing) return null;

  refreshAction(w);        // e.g. a bug walked into reboot range: switch to guard (AI-3)
  moveGuardian(w, dtMs);
  zapAround(w);
  pickupsAndDeliveries(w, dtMs);

  if (w.now >= w.roundEndsAt) return endRound(w);
  return null;
}

/** Zap every live bug within the zap radius, unless the Guardian is standing still in reboot (G-9). */
function zapAround(w: World) {
  if (w.guardian.action === "reboot") return;
  zapWithin(w, w.guardian.x, w.guardian.z, w.balance.zapRadius);
}

export function zapWithin(w: World, x: number, z: number, radius: number): number {
  let n = 0;
  for (const b of w.bugs.values()) {
    if (!b.alive || Math.hypot(b.x - x, b.z - z) > radius) continue;
    if (b.carrying) { nearestRack(w, b.x, b.z).tokens++; b.carrying = false; } // even if firewalled (G-9)
    b.alive = false;
    b.respawnAt = w.now + RESPAWN_SECONDS * 1000;
    b.channelMs = 0; b.channelRack = null;
    n++;
  }
  w.stats.zaps += n;
  return n;
}

function pickupsAndDeliveries(w: World, dtMs: number) {
  for (const b of w.bugs.values()) {
    if (!b.alive) continue;
    if (b.carrying) {
      if (Math.hypot(b.x - EXIT.x, b.z - EXIT.z) <= DELIVERY_RANGE) {       // G-8
        b.carrying = false; b.score++; b.roundScore++; w.tokensStolen++;
      }
      continue;
    }
    // G-7: stand within range of a rack with tokens that isn't firewalled, for the channel time.
    const r = nearestRack(w, b.x, b.z);
    const inRange = Math.hypot(b.x - r.x, b.z - r.z) <= PICKUP_RANGE && r.tokens > 0 && w.now >= r.firewalledUntil;
    if (!inRange || (b.channelRack && b.channelRack !== r.id)) { b.channelMs = 0; b.channelRack = null; }
    if (!inRange) continue;
    b.channelRack = r.id;
    b.channelMs += dtMs;
    if (b.channelMs >= PICKUP_CHANNEL_SECONDS * 1000) {
      r.tokens--; b.carrying = true; b.channelMs = 0; b.channelRack = null;
    }
  }
}

function respawn(w: World, b: SimBug) {
  const p = spawnPoint(w.rng);
  b.x = p.x; b.z = p.z; b.alive = true; b.entering = false; b.respawnAt = 0; b.carrying = false; b.channelMs = 0; b.channelRack = null;
}

// ---------- geometry helpers ----------

const clamp = (v: number) => Math.max(-ARENA_HALF, Math.min(ARENA_HALF, v));

export function nearestRack(w: World, x: number, z: number): SimRack {
  let best = w.racks[0], d = Infinity;
  for (const r of w.racks) { const dd = Math.hypot(r.x - x, r.z - z); if (dd < d) { d = dd; best = r; } }
  return best;
}

export function countWithin(w: World, x: number, z: number, radius: number): number {
  let n = 0;
  for (const b of w.bugs.values()) if (b.alive && Math.hypot(b.x - x, b.z - z) <= radius) n++;
  return n;
}

/** Live bugs within ATTACK_RADIUS of a rack (G-4). */
export function attackers(w: World, r: SimRack): number {
  return countWithin(w, r.x, r.z, ATTACK_RADIUS);
}

/** Small seeded RNG (mulberry32) so tests and the bench are reproducible. */
export function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
