/**
 * Projector (big screen). SPEC §8, through Phase 2:
 * arena, racks (height = tokens left, LOCKED when firewalled), Guardian with action + threat,
 * bugs (shape x color) with carry/grab/zap states, ping labels, round HUD and results card,
 * QR join panel, presenter key from the URL fragment, presenter keys 1/2/3 S RR L J Q P.
 */
import { Client, type Room } from "@colyseus/sdk";
import QRCode from "qrcode";
import { ACTIONS, BOT_TARGET_MAX, GUARDIAN_WIN_KEEP_PCT, type Action, type RoundResult } from "@bugswarm/shared";
import { createScene } from "./scene.ts";
import { createAudio } from "./audio.ts";
import { mountCoachCard } from "./coach-card.ts";
import { HighlightTracker, type Highlights } from "./highlights.ts";
import { createPlayer, createRecorder } from "./replay.ts";
import { isBlip } from "./thought.ts";

const $ = (id: string) => document.getElementById(id)!;
const KEY_STORE = "bs.presenterKey", ROOM_STORE = "bs.roomId";

// ---------- presenter key from the URL fragment (NET-3) ----------
const hash = new URLSearchParams(location.hash.slice(1));
if (hash.get("k")) {
  sessionStorage.setItem(KEY_STORE, hash.get("k")!);
  history.replaceState(null, "", location.pathname + location.search); // strip it from the address bar
}
const presenterKey = sessionStorage.getItem(KEY_STORE);
const spectateRoom = new URLSearchParams(location.search).get("room");
const spectateToken = new URLSearchParams(location.search).get("s") ?? "";

const serverUrl: string =
  import.meta.env.VITE_SERVER_URL ||
  (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin);

// Keep-alive for scale-to-zero hosting (DEP-1): Azure Container Apps scales on HTTP requests, and an open
// WebSocket alone may not count, so the replica could be removed mid-talk ~5 min after the last request.
// While a projector is open, a tiny request every 45 s keeps the one replica up (also under background-tab throttling).
setInterval(() => { fetch(`${serverUrl}/health`, { cache: "no-store" }).catch(() => {}); }, 45_000);

/** `html` is trusted static markup; `detail` (e.g. a server error) is shown as plain text. */
function notice(html: string | null, detail = "") {
  $("notice").style.display = html ? "flex" : "none";
  if (!html) return;
  $("noticeText").innerHTML = html;
  if (detail) { const small = document.createElement("small"); small.textContent = detail; $("noticeText").append(document.createElement("br"), small); }
}

const ROOM_NOT_FOUND = 522; // MATCHMAKE_INVALID_ROOM_ID
const isCode = (e: any, ...codes: number[]) => codes.includes(e?.code) || codes.includes(e?.status);

async function connect(): Promise<{ room: Room; role: "presenter" | "spectator" }> {
  const client = new Client(serverUrl);
  // An explicit spectator link wins over a presenter key cached in this tab.
  if (spectateRoom) return { room: await client.joinById(spectateRoom, { role: "spectator", token: spectateToken }), role: "spectator" };
  if (presenterKey) {
    const previous = sessionStorage.getItem(ROOM_STORE);
    if (previous) {
      try { return { room: await client.joinById(previous, { role: "presenter", key: presenterKey }), role: "presenter" }; }
      catch (e) {
        // Only a room that is really gone gets replaced; other errors keep the room ID for the next reload.
        // 522 also means "room is locked" (all seats taken): that room still has the phones.
        if (!isCode(e, ROOM_NOT_FOUND, 404) || /locked/i.test(String((e as any)?.message))) throw e;
        sessionStorage.removeItem(ROOM_STORE);
      }
    }
    const room = await client.create("arena", { role: "presenter", key: presenterKey });
    sessionStorage.setItem(ROOM_STORE, room.roomId);
    return { room, role: "presenter" };
  }
  throw new Error("no-role");
}

async function main() {
  const canvas = $("c") as HTMLCanvasElement;
  const audio = createAudio();
  // Browsers start audio only after a gesture: the presenter's first key, or a click from a spectator.
  for (const ev of ["keydown", "pointerdown"]) window.addEventListener(ev, () => audio.unlock(), { capture: true });
  const scene = createScene(canvas, audio);

  let room: Room, role: "presenter" | "spectator";
  try {
    ({ room, role } = await connect());
  } catch (e: any) {
    if (e?.message === "no-role")
      notice("Open this page with the presenter key:<br><code>/screen/#k=YOUR_KEY</code><br><br>or with a spectator link from the presenter's browser console");
    else {
      notice("Could not connect to the game server. Reload to try again.", String(e?.message ?? e));
      if (isCode(e, 403)) sessionStorage.removeItem(KEY_STORE); // only forget a key the server rejected
    }
    return;
  }
  notice(null);
  $("conn").textContent = role === "presenter" ? "presenter" : "spectator";

  // ---------- join panel ----------
  let showJoin = true;
  let spectateLogged = false;
  const renderJoin = async (info: { roomCode: string; joinPath: string; hasPhoneUrl: boolean; spectateQuery?: string }) => {
    if (info.spectateQuery && !spectateLogged) { spectateLogged = true; console.info("Spectator link:", location.origin + location.pathname + info.spectateQuery); }
    const joinUrl = info.hasPhoneUrl ? info.joinPath : new URL(info.joinPath, location.origin).toString();
    $("qr").dataset.url = joinUrl; // handy for tests and for copying the link
    ($("qr") as HTMLImageElement).src = await QRCode.toDataURL(joinUrl, { margin: 1, width: 520, errorCorrectionLevel: "M" });
    $("code").textContent = info.roomCode;
    $("joinNote").textContent = new URL(joinUrl).host;
    $("join").style.display = showJoin ? "block" : "none";
  };
  room.onMessage("lobby", renderJoin);
  room.onMessage("*", () => {});

  // ---------- state -> HUD ----------
  const state: any = room.state;
  // Opt-in hook for end-to-end tests: exposes only state this page already renders.
  if (new URLSearchParams(location.search).has("debug")) (window as any).__bs = { state, sessionId: room.sessionId, presenter: (m: unknown) => room.send("presenter", m), ...scene.debug };
  const FALLBACK_WHY: Record<string, string> = { forced: "offline", budget: "budget", open: "breaker open", "half-open": "retrying", off: "not set up", closed: "waiting" };
  const BREAKER_LABEL: Record<string, string> = { closed: "online", open: "breaker OPEN (10 s)", "half-open": "trying again", budget: "out of BUDGET", forced: "forced OFFLINE" };
  // SOLO-1: the bot target last asked for, until the state catches up, so fast "]" "]" presses add up.
  let botWant: number | null = null;
  let shownJoined = 0;
  const hud = () => {
    if (botWant === state.botTarget) botWant = null;
    const humans = (state.nBugs ?? 0) - (state.nBots ?? 0);
    $("players").textContent = `${humans} player${humans === 1 ? "" : "s"}` + (state.nBots ? ` + ${state.nBots} bot${state.nBots === 1 ? "" : "s"}` : "");
    $("phase").textContent = String(state.phase ?? "lobby").toUpperCase();
    $("pLock").textContent = state.locked ? "ON" : "off";
    const br = String(state.guardian?.breaker ?? "");
    $("pDecision").textContent = br === "off" ? "not configured (key 3 plays Rules as FALLBACK)" : BREAKER_LABEL[br] ?? br;
    $("pOffline").textContent = br === "forced" ? "ON" : "off";
    $("pBudget").textContent = `${state.budgetUsed ?? 0} / ${state.budgetCap ?? 0}`;
    $("pBots").textContent = `fill to ${state.botTarget ?? 0} (${state.nBots ?? 0} bots now)`;
    $("pOpen").textContent = state.openJoin ? "ON" : "off";
    $("codeWrap").style.display = state.openJoin ? "block" : "none";
    $("phase").className = "badge" + (state.locked ? " warn" : "");
    const inRound = state.phase === "playing" || state.phase === "ended";
    $("stats").style.display = inRound ? "block" : "none";
    $("howto").style.display = state.phase === "lobby" ? "block" : "none";
    // Warm-up banner + join counter in the lobby; a PRACTICE tag while Random plays (key 1).
    const practice = state.phase === "playing" && state.brain === "random";
    $("warm").style.display = state.phase === "lobby" || practice ? "block" : "none";
    $("warmTitle").textContent = practice ? "PRACTICE ROUND · THE GUARDIAN IS GUESSING" : "WARM-UP · SCAN & MOVE YOUR BUG";
    $("warmSub").textContent = practice ? "Grab at a rack, run to the green exit" : "Find your colour + shape. New bugs wave 👋";
    if (humans !== shownJoined) {
      const el = $("joined");
      el.textContent = String(humans);
      $("joinedWord").textContent = humans === 1 ? "bug joined" : "bugs joined";
      if (humans > shownJoined) { el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump"); }
      shownJoined = humans;
    }
    $("join").classList.toggle("mini", state.phase === "playing");
    if (inRound) {
      $("round").textContent = String(state.round);
      $("timer").textContent = String(state.timeLeft ?? 0);
      const kept = state.tokensTotal ? Math.round(((state.tokensTotal - state.tokensStolen) / state.tokensTotal) * 100) : 100;
      $("kept").textContent = `${kept}%`;
      // Heist meter (G-19): bugs win once they steal more than 100 - GUARDIAN_WIN_KEEP_PCT.
      const need = 100 - GUARDIAN_WIN_KEEP_PCT, stolen = 100 - kept;
      ($("heist").querySelector("i") as HTMLElement).style.width = `${Math.min(100, stolen)}%`;
      ($("heist").querySelector(".line") as HTMLElement).style.left = `${need}%`;
      $("stolenPct").textContent = `${stolen}%`;
      $("needPct").textContent = stolen > need ? "BUGS AHEAD!" : `${need}%`;
      $("heist").classList.toggle("win", stolen > need);
      // Badge = the brain that actually played the last move; amber when Decision fell back (PJ-3),
      // with the reason, so the audience knows the AI didn't just get dumb.
      const chosen = String(state.brain).toUpperCase(), src = String(state.brainSource || state.brain || "").toUpperCase();
      const ms = state.guardian?.decisionMs ?? 0;
      const breaker = String(state.guardian?.breaker ?? ""), why = FALLBACK_WHY[breaker] ?? "";
      // A fallback tick with the breaker closed is a blip (first ticks of a round, an answer a moment late, or for a
      // move that just got blocked): nothing failed, so no amber. Amber is for a real outage: open, budget, forced, off.
      const blip = src === "FALLBACK" && isBlip(breaker);
      $("brain").textContent = src === chosen
        ? (src === "DECISION" && ms ? `${chosen} · ${ms} ms` : chosen)
        : blip ? (state.phase === "playing" ? `${chosen} · thinking…` : chosen) : `${chosen} → ${src}${src === "FALLBACK" && why ? ` (${why})` : ""}`;
      $("brain").className = "badge" + (src === "FALLBACK" && !blip ? " fallback" : "");
      $("threat").textContent = String(state.guardian?.threat ?? "low").toUpperCase();
    }
    if (state.phase === "playing") { $("result").style.display = "none"; if (player.active) endReplay(false); }
    renderBars();
  };

  // ---------- probability bars (PJ-3) ----------
  const LABEL: Record<Action, string> = { hunt: "Hunt", guard: "Guard", shockwave: "Shockwave", firewall: "Firewall", reboot: "Reboot" };
  const KIND: Record<string, string> = { probs: "model probabilities", pickOnly: "pick only (not probabilities)", uniform: "uniform: random pick" };
  const rows = new Map<Action, HTMLElement>();
  for (const a of ACTIONS) {
    const row = document.createElement("div");
    row.className = "bar";
    row.innerHTML = '<span class="name"></span><span class="track"><span class="fill"></span></span><span class="pct"></span>';
    (row.querySelector(".name") as HTMLElement).textContent = LABEL[a];
    $("bars").append(row);
    rows.set(a, row);
  }
  function renderBars() {
    const g = state.guardian;
    const show = state.phase === "playing" && !!g;
    $("brainPanel").style.display = show ? "block" : "none";
    if (!show) return;
    const avail = new Set(String(g.available || "").split(",").filter(Boolean));
    const score: Record<Action, number> = { hunt: g.pHunt, guard: g.pGuard, shockwave: g.pShockwave, firewall: g.pFirewall, reboot: g.pReboot };
    $("scoresKind").textContent = KIND[state.scoresKind] ?? "";
    for (const a of ACTIONS) {
      const row = rows.get(a)!, na = !avail.has(a), p = Math.round((score[a] ?? 0) * 100);
      row.classList.toggle("na", na);
      row.classList.toggle("chosen", a === g.pick);
      (row.querySelector(".fill") as HTMLElement).style.width = `${na ? 0 : p}%`;
      (row.querySelector(".pct") as HTMLElement).textContent = na ? "n/a" : `${p}%`;
      row.setAttribute("aria-label", `${LABEL[a]}: ${na ? "not available" : `${p} percent`}${a === g.pick ? ", chosen" : ""}`);
    }
  }
  room.onStateChange(hud);

  // ---------- sound cues from round state ----------
  let lastPhase = "", lastTick = -1;
  room.onStateChange(() => {
    const phase = String(state.phase ?? "lobby"), t = state.timeLeft ?? 0;
    if (phase === "playing" && lastPhase && lastPhase !== "playing") audio.play("start");
    if (phase === "playing" && t <= 10 && t > 0 && t !== lastTick) audio.play("tick");
    lastTick = t; lastPhase = phase;
    // The pulse speeds up as time runs out or as the bugs close in on the win line (G-19).
    const stolen = state.tokensTotal ? state.tokensStolen / state.tokensTotal : 0;
    const heat = Math.max(Math.min(1, (20 - t) / 20), Math.min(1, stolen / ((100 - GUARDIAN_WIN_KEEP_PCT) / 100)));
    audio.music(phase === "playing", phase === "playing" ? heat : 0);
  });

  // ---------- highlight reel: record what we draw, replay the best moment at round end ----------
  const tracker = new HighlightTracker();
  const recorder = createRecorder();
  const player = createPlayer(recorder);
  let recRound = -1;
  room.onStateChange(() => {
    if (state.phase !== "playing") return;
    if (state.round !== recRound) { recRound = state.round; tracker.reset(); recorder.reset(); }
    const got = recorder.record(state);
    if (got) tracker.add(got.frame);
  });
  const endReplay = (finish: boolean) => {
    document.body.classList.remove("replaying");
    player.stop(finish);
  };
  const replayTick = () => {
    if (!player.active) return;
    ($("replayBar").querySelector("i") as HTMLElement).style.width = `${Math.round(player.progress() * 100)}%`;
    requestAnimationFrame(replayTick);
  };
  const onRoundResult = (r: RoundResult) => {
    const h = tracker.result();
    if (!h.replay || !recorder.frames.length) { showResult(r, h); return; }
    $("replayCaption").textContent = h.replay.caption;
    document.body.classList.add("replaying");
    audio.play("rally"); // a whoosh into the replay
    player.play(h.replay, state, () => { document.body.classList.remove("replaying"); showResult(r, h); });
    requestAnimationFrame(replayTick);
  };

  const secs = (ms: number) => { const n = Math.max(1, Math.round(ms / 1000)); return `in ${n} second${n === 1 ? "" : "s"}`; };
  /** The three highlight tiles on the results card. */
  const highlightTiles = (h: Highlights) => {
    const tiles: [string, string, string][] = [];
    if (h.mvp) tiles.push(["🏆 MVP", h.mvp.name, `${h.mvp.tokens} token${h.mvp.tokens === 1 ? "" : "s"} stolen${h.mvp.zaps ? ` · zapped ${h.mvp.zaps}×` : " · never zapped"}`]);
    if (h.heist) tiles.push(["💰 Biggest heist", `${h.heist.count} tokens`, secs(h.heist.to - h.heist.from)]);
    if (h.close) tiles.push(["😱 Closest call", h.close.name, h.close.gapM < 0.1 ? "brushed the zap ring and got away" : `${h.close.gapM} m from a zap, and got away`]);
    else if (h.combo) tiles.push(["🤖 Guardian combo", `${h.combo.count} zaps`, secs(h.combo.to - h.combo.from)]);
    if (!tiles.length) return null;
    const wrap = document.createElement("div");
    wrap.className = "highlights";
    for (const [title, big, small] of tiles) {
      const t = document.createElement("div");
      t.className = "tile";
      const a = document.createElement("div"); a.className = "t"; a.textContent = title;
      const b = document.createElement("div"); b.className = "big"; b.textContent = big;
      const c = document.createElement("div"); c.className = "small"; c.textContent = small;
      t.append(a, b, c);
      wrap.append(t);
    }
    return wrap;
  };

  // ---------- results card (G-20) ----------
  const showResult = (r: RoundResult, hl?: Highlights) => {
    audio.play(r.guardianWon ? "lose" : "win"); // the crowd plays the bugs: their win gets the fanfare
    const body = $("resultBody");
    body.replaceChildren();
    const h = document.createElement("h2");
    h.className = r.guardianWon ? "won" : "lost";
    h.textContent = r.guardianWon ? "The Guardian held!" : "The bugs got through!";
    const line = document.createElement("div");
    line.textContent = `Round ${r.round} · ${r.brain.toUpperCase()} brain · kept ${r.tokensKept}/${r.tokensTotal} tokens (${r.keptPct}%) · ${r.zaps} zap${r.zaps === 1 ? "" : "s"} · ${r.n - (r.bots ?? 0)} player${r.n - (r.bots ?? 0) === 1 ? "" : "s"}${r.bots ? ` + ${r.bots} bot${r.bots === 1 ? "" : "s"}` : ""}`;
    body.append(h, line);
    const tiles = hl ? highlightTiles(hl) : null;
    if (tiles) body.append(tiles);
    if (r.topThieves.length) {
      const t = document.createElement("table");
      const cap = document.createElement("div"); cap.className = "quiet"; cap.textContent = "Top thieves";
      r.topThieves.forEach((x, i) => {
        const tr = t.insertRow();
        tr.insertCell().textContent = `${i + 1}.`;
        tr.insertCell().textContent = x.name;
        tr.insertCell().textContent = `${x.score} token${x.score === 1 ? "" : "s"}`;
        const st = tr.insertCell(); // personal goal (SOLO-7), with words for screen readers
        st.textContent = "★".repeat(x.stars ?? 0) + "☆".repeat(3 - (x.stars ?? 0));
        st.setAttribute("aria-label", `${x.stars ?? 0} of 3 stars`);
      });
      body.append(cap, t);
    }
    const acts = document.createElement("div");
    acts.className = "quiet";
    acts.textContent = "Guardian moves: " + Object.entries(r.actionCounts).filter(([, n]) => n > 0).map(([a, n]) => `${a} ${n}`).join(" · ");
    body.append(acts);
    $("result").style.display = "flex";
  };
  room.onMessage("roundResult", onRoundResult);
  const coachKey = mountCoachCard(room, $("result"), role === "presenter"); // CO-4/CO-5, beside the results card

  // ---------- presenter keys (PJ-4) ----------
  if (role === "presenter") {
    let resetArmedAt = 0;
    $("presenter").style.display = "block";
    document.body.classList.add("presenter"); // shows "Enter to skip" on the replay
    $("pSound").textContent = audio.muted ? "off" : "on";
    window.addEventListener("keydown", (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return; // held keys and browser shortcuts aren't commands
      const k = e.key.toLowerCase();
      if (k === "1") room.send("presenter", { cmd: "start", brain: "random" });
      if (k === "2") room.send("presenter", { cmd: "start", brain: "rules" });
      if (k === "3") room.send("presenter", { cmd: "start", brain: "decision" });
      if (k === "s") room.send("presenter", { cmd: "stop" });
      if (k === "r") { // two presses within 2 s, so a stray key can't wipe the scores
        if (Date.now() - resetArmedAt < 2000) { room.send("presenter", { cmd: "reset" }); resetArmedAt = 0; $("result").style.display = "none"; }
        else resetArmedAt = Date.now();
      }
      if (k === "escape" || k === "enter") {
        // During a replay: skip straight to the results card. Otherwise: close the card.
        if (player.active) endReplay(true);
        else $("result").style.display = "none";
      }
      if (k === "l") room.send("presenter", { cmd: "lock" });
      if (k === "j") room.send("presenter", { cmd: "openJoin" });
      if (k === "o") room.send("presenter", { cmd: "forceOffline" });  // AI-13: demo the fallback
      if (k === "b") room.send("presenter", { cmd: "raiseBudget" });   // AI-12: +1,000 calls
      if (k === "a" || k === "x") coachKey(k === "a");                 // CO-5: approve / reject the Coach's proposal
      // SOLO-1: bot fill target, in steps of 5 ("[" fewer, "]" more).
      if (k === "[" || k === "]") {
        botWant = Math.min(BOT_TARGET_MAX, Math.max(0, (botWant ?? room.state.botTarget ?? 0) + (k === "]" ? 5 : -5)));
        room.send("presenter", { cmd: "botTarget", n: botWant });
      }
      if (k === "m") $("pSound").textContent = audio.toggleMute() ? "off" : "on";
      if (k === "p") $("presenter").style.display = $("presenter").style.display === "none" ? "block" : "none";
      if (k === "q") { showJoin = !showJoin; $("join").style.display = showJoin ? "block" : "none"; }
    });
  }

  room.onLeave(() => $("conn").textContent = "disconnected — reload to reconnect");

  // While a replay runs, the scene draws recorded frames; when it ends it calls back to show the results card.
  scene.run(() => (player.active ? player.state(performance.now()) ?? state : state));
}

main();
