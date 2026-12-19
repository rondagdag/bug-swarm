/**
 * The arena room (SPEC §7). One room per talk.
 *
 * Roles:
 *  - presenter: creates the room with the presenter key; sends presenter commands.
 *  - spectator: read-only big-screen view (no key).
 *  - bug: a phone. Joins by room ID with a signed join token. Gets no world state, unless the player turns on
 *    the optional 3D view (#68): then only its own bug, the Guardian, the racks and the bugs near it (near.ts).
 */
import { Room, ServerError, type Client } from "colyseus";
import { appendFile, mkdir } from "node:fs/promises";
import { StateView } from "@colyseus/schema";
import { randomInt } from "node:crypto";
import {
  BOT_COLOR, BOT_TARGET_MAX, BUG_COLORS, BUG_SHAPES, OPTION_SET_V1, RACKS, SIM_STEP_MS, randomBugName, shockWarning, starsFor, zoneOf,
  type BrainName, type CoachDecisionMsg, type CoachMsg, type CoachProposal, type OptionSet, type PhoneStatus, type PresenterMsg, type RoundResult,
} from "@bugswarm/shared";
import { ArenaState, Bug, Guardian, Rack } from "./state.ts";
import { pickNear, viewDiff } from "./near.ts";
import { config } from "../config.ts";
import { joinToken, randomRoomCode, RateLimiter, safeEqual, sanitizeInput, verifyJoinToken } from "../security.ts";
import {
  addBug, createWorld, removeBug as simRemoveBug, seededRng, setGuardianAction, setInput, startRound, step, stopRound,
  type RoundSummary, type World,
} from "../sim/world.ts";
import { decisionStandIn, randomBrain, rulesBrain, guardBrain, type Brain, type BrainResult } from "../brains/brain.ts";
import { buildGuardianView } from "../brains/view.ts";
import { realtimeDecisionBrain, type RealtimeDecisionBrain } from "../brains/decision/brain.ts";
import { Breaker, CallBudget, shownState } from "../brains/decision/breaker.ts";
import { dailyBudget, decisionClient } from "../brains/decision/runtime.ts";
import { TickLog, Window } from "../log.ts";
import { MomentTracker, applyProposal, askCoach, offlineSummary, wakeCoach, withOptionSet } from "../coach.ts";
import { botContext, botStreams, greedy, type Policy } from "../sim/bots.ts";
import { aimFor } from "./aim.ts";
import { CloseCalls, RALLY_COOLDOWN_MS, RALLY_MS, botsWanted, followerInput, pickFollowers, policiesByRank, type CloseCallKind, type Rally } from "./solo.ts";

const BOT_TICK_MS = 100; // bots steer 10 times a second, like the bench (§10.2)

type Role = "presenter" | "spectator" | "bug";
interface Auth { role: Role }
interface BugMeta { limiter: RateLimiter; rerolls: number; pingReadyAt: number; identity: number; rallyReadyAt: number }

const INPUT_PER_SECOND = 20;
const STATUS_HZ = 5;
const NEAR_HZ = 4; // phone 3D view (#68): how often each 3D phone's nearby set is re-picked
const PING_MS = 1500;
const PING_COOLDOWN_MS = 5000;
const MAX_REROLLS = 5;
const MAX_HISTORY = 20; // rounds kept for the results card / coach history
const MAX_SPECTATORS = 8; // of the 10 extra seats; the rest stay free for the presenter
const BUDGET_STEP = 1000; // presenter "B": raise the event budget (PJ-4)
const MAX_FALLBACK_SHARE = 0.05; // a Decision round with more fallback ticks is invalid for the benchmark (§8)

/** Room code -> room ID, for "open join" by typed code (NET-2). */
export const roomCodes = new Map<string, { roomId: string; room: ArenaRoom }>();

export class ArenaRoom extends Room {
  maxClients = config.maxClients + 10; // + presenter/spectators
  state = new ArenaState();
  private world: World = createWorld(randomInt(2 ** 31));
  private results: RoundResult[] = [];
  private brain: Brain = rulesBrain();
  private lastThreat: "low" | "medium" | "high" = "low";
  // Decision (AI-9..AI-13): breaker and event budget live for the whole talk, not one round.
  private breaker = new Breaker();
  private eventBudget = new CallBudget(config.eventCallCap);
  private decision: RealtimeDecisionBrain | null = null;
  /** One Decision call in flight per room, across rounds (AI-9). */
  private decisionGate = { busy: false };
  private ticks = 0;
  private fallbackTicks = 0;
  private log!: TickLog;
  /** Sim step cost, for /metrics (NFR-2). */
  readonly stepMs = new Window();
  private meta = new Map<string, BugMeta>(); // humans only
  // Bot teammates (SOLO-1..4): driven by the bench's policies, each with its own random stream.
  private bots = new Map<string, Policy>();
  /** Rally squads by leader (a human). Live room only: the bench never sees these. */
  private rallies = new Map<string, Rally>();
  private botSeq = 0;
  private botMemory = new Map<string, number>();
  private botRng = botStreams(randomInt(2 ** 31), seededRng);
  private botClock = 0;
  // Close calls (SOLO-6), humans only.
  private closeCalls = new CloseCalls();
  private nextIdentity = 0;
  /** Bumped when open join turns off, so tokens handed out by /api/join stop working. */
  private openJoinEpoch = 0;
  // Coach (SPEC §6). The option set is what Decision scores with; approved proposals replace it (CO-5).
  private optionSet: OptionSet = OPTION_SET_V1;
  private optionVersion = 1;
  private pendingProposal: { round: number; proposal: CoachProposal } | null = null;
  private lastCoach: CoachMsg | null = null;
  private coachSeq = 0;
  /** Wall-clock deadline for A/X; past it the current wording is kept (no frozen card on stage). */
  private proposalDeadline = 0;
  private proposalTimer: { clear(): void } | null = null;
  private moments = new MomentTracker();
  /** Phones with the 3D view on (#68): the bug ids each one sees now. */
  private near3d = new Map<string, Set<string>>();
  /** Latest 3D on/off each phone asked for, applied on the next near tick, so a message flood costs O(1) each. */
  private want3d = new Map<string, boolean>();

  onCreate(options: { role?: string; key?: string }) {
    // Only the presenter can create a room (NET-1).
    if (options?.role !== "presenter" || !safeEqual(String(options.key ?? ""), config.presenterKey))
      throw new ServerError(403, "Only the presenter can create a room.");

    let code = randomRoomCode();
    while (roomCodes.has(code)) code = randomRoomCode();
    roomCodes.set(code, { roomId: this.roomId, room: this });

    this.state.assign({
      phase: "lobby", round: 0, brain: "", brainSource: "", scoresKind: "", optionSet: "v1",
      timeLeft: 0, tokensTotal: 0, tokensStolen: 0, nBugs: 0, locked: false, openJoin: false, roomCode: code,
      botTarget: config.botTarget,
    });
    this.state.guardian = new Guardian({ xd: 0, zd: 40, action: "guard", threat: "low", breaker: "closed" });
    for (const r of RACKS) this.state.racks.push(new Rack({ id: r.id, xd: r.x * 10, zd: r.z * 10, tokens: 0, tokensStart: 0, firewalledUntil: 0 }));

    this.log = new TickLog(config.logDir, this.roomId);
    this.syncDecisionState();
    this.rebalanceBots();
    this.setSimulationInterval((dt) => this.tick(dt), SIM_STEP_MS);
    this.clock.setInterval(() => this.sendStatus(), 1000 / STATUS_HZ);
    this.clock.setInterval(() => { this.applyView3d(); this.updateNear(); }, 1000 / NEAR_HZ);
    this.clock.setInterval(() => this.brainTick(), config.brainTickMs);
    // Keep the Decision token and connection warm while the room is open (lobby included), so a key-3
    // round doesn't open with ~12 s of FALLBACK while a cold managed-identity token trips the breaker.
    const warmDecision = () => { decisionClient()?.warm?.().catch(() => {}); };
    warmDecision();
    this.clock.setInterval(warmDecision, 4 * 60_000);

    this.onMessage("input", (client, msg) => this.onInput(client, msg));
    this.onMessage("reroll", (client) => this.onReroll(client));
    this.onMessage("ping", (client) => this.onPing(client));
    this.onMessage("rally", (client) => this.onRally(client));
    // Coalesced, not applied here: each toggle walks the state tree, so a flood used to stall the room (security review).
    this.onMessage("view3d", (client, msg) => { if (this.meta.has(client.sessionId)) this.want3d.set(client.sessionId, !!(msg as { on?: unknown } | null)?.on); });
    this.onMessage("presenter", (client, msg) => this.onPresenter(client, msg as PresenterMsg));
    this.onMessage("*", () => { /* ignore unknown messages */ });
  }

  onAuth(_client: Client, options: { role?: string; key?: string; token?: string }): Auth {
    const role = options?.role;
    if (role === "presenter") {
      if (!safeEqual(String(options.key ?? ""), config.presenterKey)) throw new ServerError(403, "Wrong presenter key.");
      return { role };
    }
    if (role === "spectator") {
      // The room ID is in every phone's QR link, so it alone must not open the full-world view (security review).
      if (!verifyJoinToken(this.spectateId(), options.token, config.joinSecret)) throw new ServerError(403, "Invalid spectator link.");
      if (this.clients.filter((c) => (c.auth as Auth | undefined)?.role === "spectator").length >= MAX_SPECTATORS)
        throw new ServerError(429, "Too many spectators.");
      return { role };
    }
    if (role === "bug") {
      if (this.state.locked) throw new ServerError(423, "The room is locked.");
      const qrLink = verifyJoinToken(this.roomId, options.token, config.joinSecret);
      const codeJoin = this.state.openJoin && verifyJoinToken(this.openJoinId(), options.token, config.joinSecret);
      if (!qrLink && !codeJoin) throw new ServerError(403, "Invalid join link.");
      if (this.meta.size >= config.maxClients) throw new ServerError(429, "The room is full.");
      return { role };
    }
    throw new ServerError(400, "Unknown role.");
  }

  onJoin(client: Client, _options: unknown, auth: Auth) {
    if (auth.role === "bug") return this.joinBug(client);
    // Projector and spectators see the full world state (NET-7). Items already in
    // filtered collections must be added to the view explicitly, as must new ones (see joinBug).
    client.view = new StateView();
    client.view.add(this.state);
    this.addAllBugs(client);
    if (auth.role === "presenter") client.send("lobby", this.lobbyInfo());
    if (this.lastCoach) client.send("coach", this.coachForNow()); // a projector reload keeps the coach card
  }

  async onDrop(client: Client) {
    const role = (client.auth as Auth | undefined)?.role;
    // Phones survive an app switch or network blip (PH-7); so does the projector mid-talk.
    // Spectators just reload, so they don't hold a seat.
    if (role === "spectator") return;
    setInput(this.world, client.sessionId, 0, 0, false); // don't keep running while the phone is away
    try { await this.allowReconnection(client, 30); } catch { this.removeBug(client.sessionId); }
  }

  onReconnect(client: Client) {
    const bug = this.state.bugs.get(client.sessionId);
    if (bug) client.send("you", { name: bug.name, color: bug.color, shape: bug.shape });
    // The restored view misses bugs that joined while this viewer was away (joinBug only walks this.clients).
    else this.addAllBugs(client);
  }

  onLeave(client: Client) {
    this.removeBug(client.sessionId);
  }

  onDispose() {
    roomCodes.delete(this.state.roomCode);
    if (this.world.phase === "playing") this.log?.end({ stopped: true, disposed: true, round: this.world.round });
    else this.log?.close();
  }

  /** Join link details, sent only to the presenter (the token never goes into synced state). */
  lobbyInfo() {
    const token = config.joinSecret ? joinToken(this.roomId, config.joinSecret) : "";
    const base = config.phoneUrl || "";
    const spectate = config.joinSecret ? joinToken(this.spectateId(), config.joinSecret) : "";
    return {
      roomCode: this.state.roomCode, joinPath: `${base}/?r=${encodeURIComponent(this.roomId)}&j=${token}`, hasPhoneUrl: !!config.phoneUrl,
      spectateQuery: `?room=${encodeURIComponent(this.roomId)}&s=${spectate}`,
    };
  }

  /** Used by GET /api/join?code=ABCD while open join is on. Differs from the QR token and rotates (see openJoinEpoch). */
  tokenForOpenJoin(): string | null {
    return this.state.openJoin && !this.state.locked && config.joinSecret ? joinToken(this.openJoinId(), config.joinSecret) : null;
  }

  private spectateId() { return `${this.roomId}:spectate`; }
  private openJoinId() { return `${this.roomId}:open:${this.openJoinEpoch}`; }

  private addAllBugs(viewer: Client) {
    for (const bug of this.state.bugs.values()) viewer.view?.add(bug);
  }

  // ---------- bugs ----------
  private joinBug(client: Client) {
    const sim = addBug(this.world, client.sessionId);
    const identity = this.nextIdentity++;
    const bug = new Bug({ name: this.freshName(), xd: Math.round(sim.x * 10), zd: Math.round(sim.z * 10), alive: sim.alive, carrying: false, channelPct: 0, respawnAt: sim.respawnAt, score: 0, pingUntil: 0 });
    this.applyIdentity(bug, identity);
    this.state.bugs.set(client.sessionId, bug);
    for (const viewer of this.clients) if (viewer.view && viewer !== client && !this.meta.has(viewer.sessionId)) viewer.view.add(bug); // phones: 3D picks its own (updateNear)
    this.state.nBugs = this.state.bugs.size;
    this.meta.set(client.sessionId, { limiter: new RateLimiter(INPUT_PER_SECOND, this.world.now), rerolls: 0, pingReadyAt: 0, identity, rallyReadyAt: 0 });
    this.closeCalls.add(client.sessionId);
    client.send("you", { name: bug.name, color: bug.color, shape: bug.shape });
    this.rebalanceBots(); // a human replaces a bot (SOLO-1)
  }

  // ---------- bot teammates (SOLO-1..4) ----------
  /** Fill up to the target; each human replaces one bot. Bots leave first if they aren't carrying. */
  private rebalanceBots() {
    const want = botsWanted(this.state.botTarget, this.meta.size);
    if (this.bots.size === want) return;
    while (this.bots.size < want) this.addBot();
    while (this.bots.size > want) {
      const ids = [...this.bots.keys()];
      const idle = ids.find((id) => !this.world.bugs.get(id)?.carrying) ?? ids[ids.length - 1];
      this.removeBug(idle);
    }
    // The bench's mix for this many bots, whichever seats humans took (SOLO-3).
    this.bots = policiesByRank(this.bots.keys());
    this.state.nBots = this.bots.size;
  }

  private addBot() {
    const index = this.botSeq++, id = `bot-${index}`;
    const sim = addBug(this.world, id);
    const bug = new Bug({
      name: "bot", bot: true, color: BOT_COLOR, shape: BUG_SHAPES[index % BUG_SHAPES.length],
      xd: Math.round(sim.x * 10), zd: Math.round(sim.z * 10), alive: sim.alive, carrying: false, channelPct: 0, respawnAt: sim.respawnAt, score: 0, pingUntil: 0,
    });
    this.state.bugs.set(id, bug);
    for (const viewer of this.clients) if (!this.meta.has(viewer.sessionId)) viewer.view?.add(bug); // phones: 3D picks its own (updateNear)
    this.bots.set(id, greedy); // rebalanceBots hands out the mix
    this.state.nBugs = this.state.bugs.size;
  }

  /** Steer every bot, 10 times a second while a round is on; they stand still otherwise. */
  private driveBots(dtMs: number) {
    if (!this.bots.size) return;
    if (this.world.phase !== "playing") {
      for (const id of this.bots.keys()) setInput(this.world, id, 0, 0, false);
      if (this.rallies.size) this.squads(); // drops every squad (not playing) and clears the bots' leader tags
      return;
    }
    this.botClock += dtMs;
    if (this.botClock < BOT_TICK_MS) return;
    this.botClock = 0;
    const ctx = botContext(this.world, this.botRng, this.botMemory);
    const following = this.squads();
    for (const [id, policy] of this.bots) {
      const b = this.world.bugs.get(id);
      if (!b) continue;
      const f = following.get(id);
      const i = f ? followerInput(this.world, id, f.leader, f.slot) : policy(this.world, b, ctx);
      setInput(this.world, id, i.dx, i.dz, i.dash);
    }
  }

  /** Active rallies as bot → leader + slot. Expired squads are dropped here, and each bot's `leader` tag is kept in sync. */
  private squads() {
    const out = new Map<string, { leader: string; slot: number }>();
    for (const [leader, r] of this.rallies) {
      if (this.world.now >= r.until || this.world.phase !== "playing" || !this.world.bugs.has(leader)) { this.rallies.delete(leader); continue; }
      r.followers = r.followers.filter((id) => this.bots.has(id));
      r.followers.forEach((id, slot) => out.set(id, { leader, slot }));
    }
    for (const id of this.bots.keys()) {
      const bug = this.state.bugs.get(id), lead = out.get(id)?.leader ?? "";
      if (bug && bug.leader !== lead) bug.leader = lead;
    }
    return out;
  }

  /** RALLY (solo play): the nearest free bots follow this human for RALLY_MS, then go back to their bench policy. */
  private onRally(client: Client) {
    const m = this.meta.get(client.sessionId), bug = this.state.bugs.get(client.sessionId);
    if (!m || !bug || this.world.phase !== "playing" || this.world.now < m.rallyReadyAt) return;
    const taken = new Set<string>();
    for (const [leader, r] of this.rallies) if (leader !== client.sessionId) r.followers.forEach((id) => taken.add(id));
    const followers = pickFollowers(this.world, client.sessionId, this.bots.keys(), taken);
    if (!followers.length) return; // nobody near: no cooldown spent
    m.rallyReadyAt = this.world.now + RALLY_COOLDOWN_MS;
    this.rallies.set(client.sessionId, { until: this.world.now + RALLY_MS, followers });
    bug.rallyUntil = this.world.now + RALLY_MS;
  }

  /** Close calls (SOLO-6): +1 personal point and a flash on the phone, never team tokens. */
  private awardCloseCalls(ids: string[], kind: CloseCallKind) {
    for (const id of ids) {
      const b = this.world.bugs.get(id);
      if (!b) continue;
      b.score += 1;
      this.clients.find((c) => c.sessionId === id)?.send("closeCall", { kind });
    }
  }

  /** 8 colors x 4 shapes = 32 identities, assigned round-robin so neighbours differ (NFR-7). */
  /**
   * A name nobody in the room has (400 combinations: with 20 phones, ~4 in 10 rooms got a duplicate).
   * Gives up after a few tries rather than loop; `avoid` also skips the caller's current name on a reroll.
   */
  private freshName(avoid = ""): string {
    const taken = new Set<string>([avoid]);
    this.state.bugs.forEach((b) => taken.add(b.name));
    let name = randomBugName(this.world.rng);
    for (let i = 0; i < 30 && taken.has(name); i++) name = randomBugName(this.world.rng);
    return name;
  }

  private applyIdentity(bug: Bug, identity: number) {
    bug.color = BUG_COLORS[identity % BUG_COLORS.length];
    bug.shape = BUG_SHAPES[Math.floor(identity / BUG_COLORS.length) % BUG_SHAPES.length];
  }

  private removeBug(id: string) {
    if (!this.state.bugs.has(id)) return;
    this.state.bugs.delete(id);
    simRemoveBug(this.world, id); // a carrier's token goes back to a rack
    const wasHuman = this.meta.delete(id);
    this.closeCalls.remove(id);
    this.bots.delete(id);
    this.botMemory.delete(id);
    this.rallies.delete(id);
    this.near3d.delete(id);
    this.want3d.delete(id);
    for (const seen of this.near3d.values()) seen.delete(id); // the schema drops it from every view itself
    this.state.nBugs = this.state.bugs.size;
    this.state.nBots = this.bots.size;
    if (wasHuman) this.rebalanceBots(); // a bot takes the seat back
  }

  // ---------- phone 3D view (#68) ----------
  /** Applies the latest 3D on/off request from each phone (at most one per phone per near tick). */
  private applyView3d() {
    if (!this.want3d.size) return;
    for (const [id, on] of this.want3d) {
      const client = this.clients.getById(id);
      if (client) this.onView3d(client, on);
    }
    this.want3d.clear();
  }

  /** A phone turns its 3D view on or off. Off (the default) means no world state at all, as before. */
  private onView3d(client: Client, on: boolean) {
    if (!this.meta.has(client.sessionId)) return; // humans' phones only
    const seen = this.near3d.get(client.sessionId);
    if (on === !!seen) return;
    if (on) {
      // add(this.state) walks the whole tree, so a new view starts with every bug visible;
      // updateNear then trims it to the nearby ones. A view kept from an earlier "on" has no bugs (see below).
      const fresh = !client.view;
      if (fresh) { client.view = new StateView(); client.view.add(this.state); }
      this.near3d.set(client.sessionId, fresh ? new Set(this.state.bugs.keys()) : new Set());
      this.updateNear(client);
    } else {
      // Remove every bug, not just the tracked ones, so a 2D phone is back to no bugs at all (NET-6).
      for (const b of this.state.bugs.values()) client.view?.remove(b);
      this.near3d.delete(client.sessionId);
    }
  }

  /** Re-picks the bugs each 3D phone sees: its own, plus the nearest ones (near.ts). */
  private updateNear(only?: Client) {
    if (!this.near3d.size) return;
    const spots = [...this.world.bugs].map(([id, b]) => ({ id, x: b.x, z: b.z }));
    for (const client of only ? [only] : this.clients) {
      const seen = this.near3d.get(client.sessionId);
      const me = this.world.bugs.get(client.sessionId);
      if (!seen || !me || !client.view) continue;
      const next = pickNear({ id: client.sessionId, x: me.x, z: me.z }, spots, seen);
      const { add, remove } = viewDiff(seen, next);
      for (const id of add) { const b = this.state.bugs.get(id); if (b) client.view.add(b); }
      for (const id of remove) { const b = this.state.bugs.get(id); if (b) client.view.remove(b); }
      this.near3d.set(client.sessionId, next);
    }
  }

  private onInput(client: Client, msg: unknown) {
    const m = this.meta.get(client.sessionId);
    if (!m || !m.limiter.allow(this.world.now)) return; // not a bug, or over budget (NET-8)
    const input = sanitizeInput(msg);
    if (!input) return;
    setInput(this.world, client.sessionId, input.dx, input.dz, input.dash);
  }

  private onReroll(client: Client) {
    const m = this.meta.get(client.sessionId);
    const bug = this.state.bugs.get(client.sessionId);
    if (!m || !bug || this.state.phase !== "lobby" || m.rerolls >= MAX_REROLLS) return;
    m.rerolls++;
    m.identity = this.nextIdentity++;
    bug.name = this.freshName(bug.name);
    this.applyIdentity(bug, m.identity);
    client.send("you", { name: bug.name, color: bug.color, shape: bug.shape, rerollsLeft: MAX_REROLLS - m.rerolls });
  }

  private onPing(client: Client) {
    const m = this.meta.get(client.sessionId);
    const bug = this.state.bugs.get(client.sessionId);
    if (!m || !bug || this.world.now < m.pingReadyAt) return;
    m.pingReadyAt = this.world.now + PING_COOLDOWN_MS;
    bug.pingUntil = this.world.now + PING_MS;
  }

  private onPresenter(client: Client, msg: PresenterMsg) {
    if ((client.auth as Auth | undefined)?.role !== "presenter" || !msg || typeof msg !== "object") return;
    switch (msg.cmd) {
      case "lock": this.state.locked = !this.state.locked; break;
      case "openJoin":
        this.state.openJoin = !this.state.openJoin;
        if (!this.state.openJoin) this.openJoinEpoch++;
        break;
      case "start": this.startRound(msg.brain); break;
      case "stop": this.stopRound(); break;
      case "reset": this.resetSession(); break;
      // AI-13: demo the fallback on stage. Takes effect on the next brain tick.
      case "forceOffline": this.breaker.forced = !this.breaker.forced; this.syncDecisionState(); break;
      case "raiseBudget": this.eventBudget.raise(BUDGET_STEP); this.syncDecisionState(); break;
      case "botTarget": {
        const n = Number((msg as { n?: unknown }).n);
        if (!Number.isInteger(n)) break;
        this.state.botTarget = Math.min(BOT_TARGET_MAX, Math.max(0, n));
        this.rebalanceBots();
        break;
      }
      case "approve": this.decideProposal(true); break;
      case "reject": this.decideProposal(false); break;
      default: break;
    }
    client.send("lobby", this.lobbyInfo());
  }

  // ---------- rounds (G-16..G-20) ----------
  private startRound(brain: unknown) {
    if (this.state.phase === "playing") return;
    // Starting a round answers an open proposal: the current wording stays (the card says so).
    if (this.pendingProposal) this.decideProposal(false, true);
    const name: BrainName = brain === "random" || brain === "rules" || brain === "decision" || brain === "guard" ? brain : "rules";
    const seed = randomInt(2 ** 31);
    startRound(this.world, { seconds: config.roundSeconds, seed });
    this.closeCalls.newRound(); // everyone respawned far from the Guardian: no free escape on tick 1 (SOLO-6)
    // Random gets its own stream so its choices don't disturb spawn positions (paired seeds, BENCH-2).
    this.decision = null;
    if (name === "random") this.brain = randomBrain(seededRng((seed ^ 0x85ebca6b) >>> 0));
    else if (name === "rules") this.brain = rulesBrain();
    else if (name === "guard") this.brain = guardBrain();
    else {
      const base = decisionClient();
      // Not configured: Rules labelled FALLBACK, same as an open breaker.
      const client = base ? withOptionSet(base, this.optionSet) : null;
      this.brain = client
        ? (this.decision = realtimeDecisionBrain({ client, breaker: this.breaker, budgets: [this.eventBudget, dailyBudget], brainTickMs: config.brainTickMs, gate: this.decisionGate }))
        : decisionStandIn();
    }
    this.state.brain = name;
    this.state.optionSet = this.decision ? this.optionSet.id : "v1";
    this.moments.reset(this.world.now);
    if (config.coachUrl) wakeCoach(config.coachUrl); // a scaled-to-zero Coach warms up during the round
    if (name === "decision") decisionClient()?.warm?.().catch(() => {}); // fresh socket; token is normally cached by now
    this.ticks = 0; this.fallbackTicks = 0;
    this.log.start(this.world.round, { brain: name, optionSet: this.state.optionSet, n: this.world.bugs.size, bots: this.bots.size, seed, brainTickMs: config.brainTickMs, breaker: this.state.guardian.breaker });
    this.brainTick();
    this.syncState();
  }

  private stopRound() {
    if (this.state.phase === "lobby") return;
    stopRound(this.world);
    this.log.end({ stopped: true, round: this.world.round });
    this.syncState();
  }

  private resetSession() {
    if (this.world.phase === "playing") this.log.end({ stopped: true, reset: true, round: this.world.round });
    stopRound(this.world);
    this.world.round = 0;
    for (const b of this.world.bugs.values()) { b.score = 0; b.roundScore = 0; }
    this.results = [];
    // A new session starts from the original wording.
    this.optionSet = OPTION_SET_V1; this.optionVersion = 1; this.clearProposal(); this.lastCoach = null; this.coachSeq++;
    this.syncState();
  }

  /** Asks the round's brain for the next action (AI-3). Every brain gets the same view on the same tick. */
  private brainTick() {
    this.syncDecisionState();
    if (this.world.phase !== "playing") return;
    const view = buildGuardianView(this.world);
    const result = this.brain.decide(view);
    if (result instanceof Promise) return; // only the bench uses waiting (lockstep) brains
    this.state.guardian.available = view.available_actions.join(",");
    this.applyBrainResult(result);
    this.awardCloseCalls(this.closeCalls.dodges(this.world), "shockwave"); // judged where everyone stood at the blast
    this.ticks++;
    if (result.source === "fallback") this.fallbackTicks++;
    this.moments.push(this.world.now, view, result.pick, result.source);
    // AI-14: every tick, with what the brain saw and what it did.
    this.log.tick({
      t: this.world.now, view, available: view.available_actions, scores: result.scores, scoresKind: result.scoresKind,
      pick: result.pick, source: result.source, latencyMs: result.latencyMs ?? null, breaker: this.state.guardian.breaker,
    });
  }

  /** Breaker and budget for the HUD and presenter panel. "off" when Decision isn't configured. */
  private syncDecisionState() {
    const st = this.state, g = st.guardian;
    const shown = decisionClient() ? shownState(this.breaker, [this.eventBudget, dailyBudget]) : "off";
    if (g.breaker !== shown) g.breaker = shown;
    if (st.budgetUsed !== this.eventBudget.used) st.budgetUsed = this.eventBudget.used;
    if (st.budgetCap !== this.eventBudget.cap) st.budgetCap = this.eventBudget.cap;
  }

  /** Numbers for GET /metrics (NFR-2). */
  metrics() {
    const d = this.decision?.stats;
    return {
      roomId: this.roomId, clients: this.clients.length, bugs: this.world.bugs.size, phase: this.world.phase, brain: this.state.brain,
      simStepMs: { p50: this.stepMs.pct(50), p95: this.stepMs.pct(95) },
      decision: {
        configured: !!decisionClient(), breaker: this.state.guardian.breaker,
        // Calls, failures, latency and fallback are for the current (or last) round; budget is for the whole event.
        scope: "round",
        calls: d?.calls ?? 0, failures: d?.failures ?? 0, p50Ms: d?.pct(50) ?? null, p95Ms: d?.pct(95) ?? null,
        fallbackShare: this.ticks ? this.fallbackTicks / this.ticks : 0,
        budget: { used: this.eventBudget.used, cap: this.eventBudget.cap, dailyLeft: dailyBudget.left },
      },
    };
  }

  private applyBrainResult(r: BrainResult) {
    setGuardianAction(this.world, r.pick);
    const g = this.state.guardian;
    g.pHunt = r.scores.hunt; g.pGuard = r.scores.guard; g.pShockwave = r.scores.shockwave;
    g.pFirewall = r.scores.firewall; g.pReboot = r.scores.reboot;
    g.pick = r.pick;
    g.decisionMs = r.source === "decision" ? Math.min(65535, r.latencyMs ?? 0) : 0;
    this.state.scoresKind = r.scoresKind;
    this.state.brainSource = r.source;
    this.lastThreat = r.threat;
  }

  private onRoundEnd(sum: RoundSummary) {
    const name = (id: string) => this.state.bugs.get(id)?.name ?? "?";
    const result: RoundResult = {
      round: sum.round, brain: this.state.brain as BrainName, optionSet: this.state.optionSet, n: sum.n, seed: sum.seed,
      tokensTotal: sum.tokensTotal, tokensKept: sum.tokensKept, keptPct: sum.keptPct, guardianWon: sum.guardianWon,
      zaps: sum.zaps, actionCounts: sum.actionCounts,
      ...this.decisionSummary(),
      // Humans only (SOLO-2): bots' steals count for the team, but never on the leaderboard.
      // The sim's top 5 can be all bots, so rank the humans here.
      topThieves: [...this.meta.keys()].map((id) => ({ id, score: this.world.bugs.get(id)?.roundScore ?? 0 }))
        .filter((t) => t.score > 0).sort((a, b) => b.score - a.score).slice(0, 5)
        .map((t) => ({ name: name(t.id), score: t.score, stars: starsFor(t.score) })),
      bots: this.bots.size,
    };
    this.results.push(result);
    this.log.end({ result });
    if (this.results.length > MAX_HISTORY) this.results.shift();
    for (const c of this.clients) {
      const sim = this.world.bugs.get(c.sessionId);
      // `at` (sim ms) lets the phone tell this apart from a stale "playing" status still in flight.
      if (sim) c.send("roundEnd", { guardianWon: result.guardianWon, keptPct: result.keptPct, yourTokens: sim.roundScore, stars: starsFor(sim.roundScore), at: this.world.now });
      else c.send("roundResult", { ...result, history: this.results.slice(0, -1) });
    }
    void this.reviewRound(result);
  }

  // ---------- Coach (SPEC §6) ----------
  /** Projector and spectators. Phones never get coach messages. */
  private sendToScreens(type: string, msg: unknown) {
    for (const c of this.clients) if ((c.auth as Auth | undefined)?.role !== "bug") c.send(type, msg);
  }

  private showCoach(msg: CoachMsg) {
    this.lastCoach = msg;
    this.sendToScreens("coach", this.coachForNow());
  }

  /** The last coach message with the time left to decide, as of now. */
  private coachForNow(): CoachMsg {
    const m = this.lastCoach!;
    return m.proposal && this.proposalDeadline ? { ...m, decideInMs: Math.max(0, this.proposalDeadline - Date.now()) } : m;
  }

  private clearProposal() {
    this.pendingProposal = null;
    this.proposalTimer?.clear();
    this.proposalTimer = null;
  }

  /** CO-1: once per round end, never blocking the loop. A late answer for an older round is dropped. */
  private async reviewRound(result: RoundResult) {
    const seq = ++this.coachSeq;
    this.clearProposal();
    if (!config.coachUrl) return this.showCoach({ round: result.round, text: offlineSummary(result, "Coach not configured"), source: "offline", proposal: null });
    this.showCoach({ round: result.round, text: "The Coach agent is reviewing the round...", source: "thinking", proposal: null });
    let msg: CoachMsg;
    try {
      msg = await askCoach(
        { result, history: this.results.slice(0, -1), log: this.moments.summary(result.fallbackShare), optionSet: this.optionSet },
        { url: config.coachUrl, key: config.coachKey || undefined, timeoutMs: config.coachTimeoutMs },
      );
    } catch (e) {
      console.warn(`coach: round ${result.round} offline (${(e as Error).message})`);
      msg = { round: result.round, text: offlineSummary(result), source: "offline", proposal: null };
    }
    if (seq !== this.coachSeq) return;
    if (msg.proposal) {
      this.pendingProposal = { round: result.round, proposal: msg.proposal };
      const ms = config.coachDecideMs;
      this.proposalDeadline = ms ? Date.now() + ms : 0; // 0 = no time limit (A, X or the next round)
      if (ms) this.proposalTimer = this.clock.setTimeout(() => this.decideProposal(false, true), ms);
    }
    this.showCoach(msg);
  }

  /** CO-5: A approves (new option set from the next round on), X rejects. Both are logged. */
  private decideProposal(approved: boolean, auto = false) {
    const p = this.pendingProposal;
    if (!p) return;
    this.clearProposal();
    if (approved) {
      this.optionVersion++;
      this.optionSet = applyProposal(this.optionSet, p.proposal, this.optionVersion);
    }
    if (this.lastCoach) this.lastCoach = { ...this.lastCoach, proposal: null };
    const msg: CoachDecisionMsg = { approved, optionSet: this.optionSet.id, round: p.round, ...(auto ? { auto } : {}) };
    this.sendToScreens("coachDecision", msg);
    console.info(`coach: proposal from round ${p.round} ${approved ? `approved -> ${this.optionSet.id}` : auto ? "timed out, kept" : "rejected"}`);
    void this.logDecision({ at: new Date().toISOString(), room: this.roomId, ...msg, proposal: p.proposal });
  }

  private async logDecision(entry: Record<string, unknown>) {
    if (!config.logDir) return;
    try {
      await mkdir(config.logDir, { recursive: true });
      await appendFile(`${config.logDir}/coach-decisions.jsonl`, JSON.stringify(entry) + "\n");
    } catch (e) {
      console.warn(`coach: could not log the decision: ${(e as Error).message}`);
    }
  }

  /** RoundResult's Decision fields. A Decision round is invalid when it fell back on > 5% of ticks (§8). */
  private decisionSummary() {
    const d = this.decision?.stats, fallbackShare = this.ticks ? this.fallbackTicks / this.ticks : 0;
    return {
      decisionCalls: d?.calls ?? 0, decisionFailures: d?.failures ?? 0, decisionPending: d?.pending ?? 0, decisionP50Ms: d?.pct(50) ?? null, decisionP95Ms: d?.pct(95) ?? null,
      fallbackShare: Math.round(fallbackShare * 1000) / 1000,
      valid: this.state.brain !== "decision" || fallbackShare <= MAX_FALLBACK_SHARE,
    };
  }

  // ---------- loop ----------
  private tick(dtMs: number) {
    const t0 = performance.now();
    this.driveBots(dtMs);
    const summary = step(this.world, dtMs);
    this.stepMs.push(performance.now() - t0);
    if (this.world.phase === "playing") this.awardCloseCalls(this.closeCalls.escapes(this.world), "zap");
    this.syncState();
    if (summary) this.onRoundEnd(summary);
  }

  /** Sim -> schema: quantized positions, only changed values are written (NET-7). */
  private syncState() {
    const w = this.world, st = this.state;
    st.simNow = w.now;
    if (st.phase !== w.phase) st.phase = w.phase;
    if (st.round !== w.round) st.round = w.round;
    const left = w.phase === "playing" ? Math.max(0, Math.ceil((w.roundEndsAt - w.now) / 1000)) : 0;
    if (st.timeLeft !== left) st.timeLeft = left;  // whole seconds: phones get this field too
    if (st.tokensTotal !== w.tokensTotal) st.tokensTotal = w.tokensTotal;
    if (st.tokensStolen !== w.tokensStolen) st.tokensStolen = w.tokensStolen;
    w.racks.forEach((r, i) => {
      const sr = st.racks[i];
      if (sr.tokens !== r.tokens) sr.tokens = r.tokens;
      if (sr.tokensStart !== r.tokensStart) sr.tokensStart = r.tokensStart;
      if (sr.firewalledUntil !== r.firewalledUntil) sr.firewalledUntil = r.firewalledUntil;
    });
    const g = w.guardian, sg = st.guardian;
    const gx = Math.round(g.x * 10), gz = Math.round(g.z * 10);
    if (sg.xd !== gx) sg.xd = gx;
    if (sg.zd !== gz) sg.zd = gz;
    if (sg.action !== g.action) sg.action = g.action;
    const threat = w.phase === "playing" ? this.lastThreat : "low";
    if (sg.threat !== threat) sg.threat = threat;
    if (sg.shockwaveReadyAt !== g.shockwaveReadyAt) sg.shockwaveReadyAt = g.shockwaveReadyAt;
    if (sg.firewallReadyAt !== g.firewallReadyAt) sg.firewallReadyAt = g.firewallReadyAt;
    if (sg.lastShockwaveAt !== g.lastShockwaveAt) sg.lastShockwaveAt = g.lastShockwaveAt;
    if (sg.shockwaveRadius !== w.balance.shockwaveRadius) sg.shockwaveRadius = w.balance.shockwaveRadius;
    if (sg.zapRadius !== w.balance.zapRadius) sg.zapRadius = w.balance.zapRadius;
    for (const [id, sim] of w.bugs) {
      const bug = st.bugs.get(id);
      if (!bug) continue;
      const xd = Math.round(sim.x * 10), zd = Math.round(sim.z * 10);
      if (bug.xd !== xd) bug.xd = xd;
      if (bug.zd !== zd) bug.zd = zd;
      if (bug.alive !== sim.alive) bug.alive = sim.alive;
      if (bug.respawnAt !== sim.respawnAt) bug.respawnAt = sim.respawnAt;
      if (bug.carrying !== sim.carrying) bug.carrying = sim.carrying;
      const ch = Math.min(100, Math.round((sim.channelMs / (w.balance.channelSeconds * 1000)) * 100));
      if (bug.channelPct !== ch) bug.channelPct = ch;
      if (bug.score !== sim.score) bug.score = sim.score;
    }
  }

  /** Each phone gets only its own status, 5 times a second (NET-6). */
  private sendStatus() {
    // Shockwave warning (display only): read the world, never change it.
    const g = this.world.guardian, gs = this.state.guardian, shockR = this.world.balance.shockwaveRadius;
    let near = 0, n = 0;
    for (const b of this.world.bugs.values()) { n++; if (b.alive && Math.hypot(b.x - g.x, b.z - g.z) <= shockR) near++; }
    const leading = this.state.scoresKind === "probs" && gs.pShockwave > 0 && gs.pShockwave >= Math.max(gs.pHunt, gs.pGuard, gs.pFirewall, gs.pReboot);
    const warn = this.state.phase === "playing" && shockWarning(near, n, this.world.now >= g.shockwaveReadyAt, leading);
    for (const client of this.clients) {
      const sim = this.world.bugs.get(client.sessionId);
      const bug = this.state.bugs.get(client.sessionId);
      if (!sim || !bug) continue;
      const zone = zoneOf(sim.x, sim.z);
      const status: PhoneStatus = {
        alive: bug.alive, entering: sim.entering, respawnAt: bug.respawnAt, carrying: bug.carrying, channelPct: bug.channelPct,
        dashReadyAt: sim.dashReadyAt, score: bug.score, phase: this.state.phase, timeLeft: this.state.timeLeft,
        nearRack: zone.startsWith("rack_") ? zone : null,
        // Danger sense and personal goal (SOLO-5, SOLO-7).
        gAction: this.world.guardian.action,
        gDist: Math.round(Math.hypot(sim.x - this.world.guardian.x, sim.z - this.world.guardian.z) * 10) / 10,
        dangerM: Math.round((this.world.balance.zapRadius + 2) * 10) / 10,
        shockWarn: warn && sim.alive && Math.hypot(sim.x - g.x, sim.z - g.z) <= shockR + 1,
        roundTokens: sim.roundScore,
        rallyReadyAt: this.meta.get(client.sessionId)?.rallyReadyAt ?? 0,
        squad: this.rallies.get(client.sessionId)?.followers.length ?? 0,
        aim: aimFor(this.world, client.sessionId),
      };
      client.send("status", { ...status, now: this.world.now });
    }
  }
}
