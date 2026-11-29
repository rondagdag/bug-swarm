/**
 * The arena room (SPEC §7). One room per talk.
 *
 * Roles:
 *  - presenter: creates the room with the presenter key; sends presenter commands.
 *  - spectator: read-only big-screen view (no key).
 *  - bug: a phone. Joins by room ID with a signed join token; never receives world state.
 */
import { Room, ServerError, type Client } from "colyseus";
import { StateView } from "@colyseus/schema";
import { randomInt } from "node:crypto";
import {
  BUG_COLORS, BUG_SHAPES, RACKS, SIM_STEP_MS, randomBugName, zoneOf,
  type BrainName, type PhoneStatus, type PresenterMsg, type RoundResult,
} from "@bugswarm/shared";
import { ArenaState, Bug, Guardian, Rack } from "./state.ts";
import { config } from "../config.ts";
import { joinToken, randomRoomCode, RateLimiter, safeEqual, sanitizeInput, verifyJoinToken } from "../security.ts";
import {
  addBug, createWorld, removeBug as simRemoveBug, seededRng, setGuardianAction, setInput, startRound, step, stopRound,
  type RoundSummary, type World,
} from "../sim/world.ts";
import { decisionStandIn, randomBrain, rulesBrain, guardBrain, type Brain, type BrainResult } from "../brains/brain.ts";
import { buildGuardianView } from "../brains/view.ts";

type Role = "presenter" | "spectator" | "bug";
interface Auth { role: Role }
interface BugMeta { limiter: RateLimiter; rerolls: number; pingReadyAt: number; identity: number }

const INPUT_PER_SECOND = 20;
const STATUS_HZ = 5;
const PING_MS = 1500;
const PING_COOLDOWN_MS = 5000;
const MAX_REROLLS = 5;
const MAX_HISTORY = 20; // rounds kept for the results card / coach history
const MAX_SPECTATORS = 8; // of the 10 extra seats; the rest stay free for the presenter

/** Room code -> room ID, for "open join" by typed code (NET-2). */
export const roomCodes = new Map<string, { roomId: string; room: ArenaRoom }>();

export class ArenaRoom extends Room {
  maxClients = config.maxClients + 10; // + presenter/spectators
  state = new ArenaState();
  private world: World = createWorld(randomInt(2 ** 31));
  private results: RoundResult[] = [];
  private brain: Brain = rulesBrain();
  private lastThreat: "low" | "medium" | "high" = "low";
  private meta = new Map<string, BugMeta>();
  private nextIdentity = 0;
  /** Bumped when open join turns off, so tokens handed out by /api/join stop working. */
  private openJoinEpoch = 0;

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
    });
    this.state.guardian = new Guardian({ xd: 0, zd: 40, action: "guard", threat: "low", breaker: "closed" });
    for (const r of RACKS) this.state.racks.push(new Rack({ id: r.id, xd: r.x * 10, zd: r.z * 10, tokens: 0, tokensStart: 0, firewalledUntil: 0 }));

    this.setSimulationInterval((dt) => this.tick(dt), SIM_STEP_MS);
    this.clock.setInterval(() => this.sendStatus(), 1000 / STATUS_HZ);
    this.clock.setInterval(() => this.brainTick(), config.brainTickMs);

    this.onMessage("input", (client, msg) => this.onInput(client, msg));
    this.onMessage("reroll", (client) => this.onReroll(client));
    this.onMessage("ping", (client) => this.onPing(client));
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
  }

  /** Join link details, sent only to the presenter (the token never goes into synced state). */
  lobbyInfo() {
    const token = config.joinSecret ? joinToken(this.roomId, config.joinSecret) : "";
    const base = config.phoneUrl || "";
    return { roomCode: this.state.roomCode, joinPath: `${base}/?r=${encodeURIComponent(this.roomId)}&j=${token}`, hasPhoneUrl: !!config.phoneUrl };
  }

  /** Used by GET /api/join?code=ABCD while open join is on. Differs from the QR token and rotates (see openJoinEpoch). */
  tokenForOpenJoin(): string | null {
    return this.state.openJoin && !this.state.locked && config.joinSecret ? joinToken(this.openJoinId(), config.joinSecret) : null;
  }

  private openJoinId() { return `${this.roomId}:open:${this.openJoinEpoch}`; }

  private addAllBugs(viewer: Client) {
    for (const bug of this.state.bugs.values()) viewer.view?.add(bug);
  }

  // ---------- bugs ----------
  private joinBug(client: Client) {
    const sim = addBug(this.world, client.sessionId);
    const identity = this.nextIdentity++;
    const bug = new Bug({ name: randomBugName(this.world.rng), xd: Math.round(sim.x * 10), zd: Math.round(sim.z * 10), alive: sim.alive, carrying: false, channelPct: 0, respawnAt: sim.respawnAt, score: 0, pingUntil: 0 });
    this.applyIdentity(bug, identity);
    this.state.bugs.set(client.sessionId, bug);
    for (const viewer of this.clients) if (viewer.view && viewer !== client) viewer.view.add(bug);
    this.state.nBugs = this.state.bugs.size;
    this.meta.set(client.sessionId, { limiter: new RateLimiter(INPUT_PER_SECOND, this.world.now), rerolls: 0, pingReadyAt: 0, identity });
    client.send("you", { name: bug.name, color: bug.color, shape: bug.shape });
  }

  /** 8 colors x 4 shapes = 32 identities, assigned round-robin so neighbours differ (NFR-7). */
  private applyIdentity(bug: Bug, identity: number) {
    bug.color = BUG_COLORS[identity % BUG_COLORS.length];
    bug.shape = BUG_SHAPES[Math.floor(identity / BUG_COLORS.length) % BUG_SHAPES.length];
  }

  private removeBug(id: string) {
    if (!this.state.bugs.has(id)) return;
    this.state.bugs.delete(id);
    simRemoveBug(this.world, id); // a carrier's token goes back to a rack
    this.meta.delete(id);
    this.state.nBugs = this.state.bugs.size;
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
    bug.name = randomBugName(this.world.rng);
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
      default: break; // forceOffline, budget and coach arrive in later phases
    }
    client.send("lobby", this.lobbyInfo());
  }

  // ---------- rounds (G-16..G-20) ----------
  private startRound(brain: unknown) {
    if (this.state.phase === "playing") return;
    const name: BrainName = brain === "random" || brain === "rules" || brain === "decision" || brain === "guard" ? brain : "rules";
    const seed = randomInt(2 ** 31);
    startRound(this.world, { seconds: config.roundSeconds, seed });
    // Random gets its own stream so its choices don't disturb spawn positions (paired seeds, BENCH-2).
    this.brain = name === "random" ? randomBrain(seededRng((seed ^ 0x85ebca6b) >>> 0)) : name === "rules" ? rulesBrain() : name === "guard" ? guardBrain() : decisionStandIn();
    this.state.brain = name;
    this.brainTick();
    this.syncState();
  }

  private stopRound() {
    if (this.state.phase === "lobby") return;
    stopRound(this.world);
    this.syncState();
  }

  private resetSession() {
    stopRound(this.world);
    this.world.round = 0;
    for (const b of this.world.bugs.values()) { b.score = 0; b.roundScore = 0; }
    this.results = [];
    this.syncState();
  }

  /** Asks the round's brain for the next action (AI-3). Every brain gets the same view on the same tick. */
  private brainTick() {
    if (this.world.phase !== "playing") return;
    const view = buildGuardianView(this.world);
    const result = this.brain.decide(view);
    if (result instanceof Promise) return; // async brains (Decision) arrive in Phase 4
    this.state.guardian.available = view.available_actions.join(",");
    this.applyBrainResult(result);
  }

  private applyBrainResult(r: BrainResult) {
    setGuardianAction(this.world, r.pick);
    const g = this.state.guardian;
    g.pHunt = r.scores.hunt; g.pGuard = r.scores.guard; g.pShockwave = r.scores.shockwave;
    g.pFirewall = r.scores.firewall; g.pReboot = r.scores.reboot;
    g.pick = r.pick;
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
      decisionCalls: 0, decisionFailures: 0, decisionP50Ms: null, decisionP95Ms: null, fallbackShare: 0, valid: true,
      topThieves: sum.thieves.map((t) => ({ name: name(t.id), score: t.score })),
    };
    this.results.push(result);
    if (this.results.length > MAX_HISTORY) this.results.shift();
    for (const c of this.clients) {
      const sim = this.world.bugs.get(c.sessionId);
      // `at` (sim ms) lets the phone tell this apart from a stale "playing" status still in flight.
      if (sim) c.send("roundEnd", { guardianWon: result.guardianWon, keptPct: result.keptPct, yourTokens: sim.roundScore, at: this.world.now });
      else c.send("roundResult", { ...result, history: this.results.slice(0, -1) });
    }
  }

  // ---------- loop ----------
  private tick(dtMs: number) {
    const summary = step(this.world, dtMs);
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
    for (const client of this.clients) {
      const sim = this.world.bugs.get(client.sessionId);
      const bug = this.state.bugs.get(client.sessionId);
      if (!sim || !bug) continue;
      const zone = zoneOf(sim.x, sim.z);
      const status: PhoneStatus = {
        alive: bug.alive, entering: sim.entering, respawnAt: bug.respawnAt, carrying: bug.carrying, channelPct: bug.channelPct,
        dashReadyAt: sim.dashReadyAt, score: bug.score, phase: this.state.phase, timeLeft: this.state.timeLeft,
        nearRack: zone.startsWith("rack_") ? zone : null,
      };
      client.send("status", { ...status, now: this.world.now });
    }
  }
}
