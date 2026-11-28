/**
 * Synchronized state for the projector (SPEC §7.3). Phones never receive it (NET-6).
 * Positions are int16 decimeters (NET-7): x = xd / 10.
 */
import { schema, t, type SchemaType } from "@colyseus/schema";

export const Bug = schema({
  name: t.string(),
  color: t.string(),
  shape: t.string(),
  xd: t.int16(),
  zd: t.int16(),
  carrying: t.boolean(),
  channelPct: t.uint8(),     // 0..100
  alive: t.boolean(),
  respawnAt: t.number(),     // sim ms
  score: t.uint16(),
  pingUntil: t.number(),     // sim ms; projector pulses the bug until then
}, "Bug");
export type Bug = SchemaType<typeof Bug>;

export const Rack = schema({
  id: t.string(),
  xd: t.int16(),
  zd: t.int16(),
  tokens: t.uint16(),
  tokensStart: t.uint16(),
  firewalledUntil: t.number(),
}, "Rack");
export type Rack = SchemaType<typeof Rack>;

export const Guardian = schema({
  xd: t.int16(),
  zd: t.int16(),
  action: t.string(),
  threat: t.string(),
  pHunt: t.float32(),
  pGuard: t.float32(),
  pShockwave: t.float32(),
  pFirewall: t.float32(),
  pReboot: t.float32(),
  shockwaveReadyAt: t.number(),
  firewallReadyAt: t.number(),
  lastShockwaveAt: t.number(),
  breaker: t.string(),       // closed | open | half-open | budget | forced
}, "Guardian");
export type Guardian = SchemaType<typeof Guardian>;

export const ArenaState = schema({
  phase: t.string(),         // lobby | playing | ended
  round: t.uint16(),
  brain: t.string(),
  brainSource: t.string(),
  scoresKind: t.string(),    // probs | pickOnly | uniform
  optionSet: t.string(),
  timeLeft: t.float32(),
  tokensTotal: t.uint16(),
  tokensStolen: t.uint16(),
  nBugs: t.uint16(),
  locked: t.boolean(),
  openJoin: t.boolean(),
  bugs: t.map(Bug),
  racks: t.array(Rack),
  guardian: Guardian,
  roomCode: t.string(),
}, "ArenaState");
export type ArenaState = SchemaType<typeof ArenaState>;
