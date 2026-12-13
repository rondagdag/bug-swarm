/**
 * Synchronized state for the projector (SPEC §7.3). Phones never receive it (NET-6).
 * Positions are int16 decimeters (NET-7): x = xd / 10.
 */
import { schema, t, type SchemaType } from "@colyseus/schema";

export const Bug = schema({
  name: t.string().default(""),
  color: t.string().default(""),
  shape: t.string().default(""),
  xd: t.int16().default(0),
  zd: t.int16().default(0),
  carrying: t.boolean().default(false),
  channelPct: t.uint8().default(0),     // 0..100
  alive: t.boolean().default(false),
  respawnAt: t.number().default(0),     // sim ms
  score: t.uint16().default(0),
  pingUntil: t.number().default(0),     // sim ms; projector pulses the bug until then
  bot: t.boolean().default(false),      // bot teammate (SOLO-2): grey, no name, off the leaderboard
  leader: t.string().default(""),       // rally: the human this bot follows right now ("" = its own policy)
  rallyUntil: t.number().default(0),    // rally: sim ms this human's squad lasts until
}, "Bug");
export type Bug = SchemaType<typeof Bug>;

export const Rack = schema({
  id: t.string().default(""),
  xd: t.int16().default(0),
  zd: t.int16().default(0),
  tokens: t.uint16().default(0),
  tokensStart: t.uint16().default(0),
  firewalledUntil: t.number().default(0),
}, "Rack");
export type Rack = SchemaType<typeof Rack>;

export const Guardian = schema({
  xd: t.int16().default(0),
  zd: t.int16().default(0),
  action: t.string().default(""),
  threat: t.string().default(""),
  pHunt: t.float32().default(0),
  pGuard: t.float32().default(0),
  pShockwave: t.float32().default(0),
  pFirewall: t.float32().default(0),
  pReboot: t.float32().default(0),
  shockwaveReadyAt: t.number().default(0),
  firewallReadyAt: t.number().default(0),
  lastShockwaveAt: t.number().default(0),
  shockwaveRadius: t.float32().default(6),  // fixed at round start (BAL-3); drawn as the blast ring
  zapRadius: t.float32().default(0),        // fixed at round start (BAL-2); drawn as the danger disc
  breaker: t.string().default(""),       // closed | open | half-open | budget | forced | off
  available: t.string().default(""),     // comma-separated actions the brain could pick this tick (blocked ones show "n/a")
  /** The brain's last pick. `action` can differ when the sim overrides it (e.g. reboot interrupted → guard). */
  pick: t.string().default("guard"),
  decisionMs: t.uint16().default(0),     // latency of the answer in use (0 = none)
}, "Guardian");
export type Guardian = SchemaType<typeof Guardian>;

export const ArenaState = schema({
  phase: t.string().default(""),         // lobby | playing | ended
  round: t.uint16().default(0),
  brain: t.string().default(""),
  brainSource: t.string().default(""),
  scoresKind: t.string().default(""),    // probs | pickOnly | uniform
  optionSet: t.string().default(""),
  timeLeft: t.float32().default(0),
  tokensTotal: t.uint16().default(0),
  tokensStolen: t.uint16().default(0),
  nBugs: t.uint16().default(0),         // bots included
  nBots: t.uint16().default(0),
  botTarget: t.uint8().default(0),      // SOLO-1: fill up to this many bugs
  locked: t.boolean().default(false),
  openJoin: t.boolean().default(false),
  budgetUsed: t.uint32().default(0),     // Decision calls this event (AI-12)
  budgetCap: t.uint32().default(0),
  // World state: tagged .view(), so only clients whose StateView includes the
  // ArenaState (projector, spectators) receive it. Phones get none of it (NET-6).
  bugs: t.map(Bug).view(),
  racks: t.array(Rack).view(),
  guardian: t.ref(Guardian).view(),
  roomCode: t.string().default(""),
  simNow: t.number().default(0).view(), // sim ms, so the projector can compare respawnAt / firewalledUntil / readyAt
}, "ArenaState");
export type ArenaState = SchemaType<typeof ArenaState>;
