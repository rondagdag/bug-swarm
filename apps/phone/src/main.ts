/**
 * Phone controller (SPEC §9). Joins from the QR link (?r=<roomId>&j=<token>) with no typing,
 * or by room code while the presenter allows open join. Sends input on change, at most 10 Hz.
 */
import { Client, type Room } from "@colyseus/sdk";
import { screenDeg, stickCurve, stickToWorld } from "./chase.ts";
import type { View3d } from "./view3d.ts";
import { ASSIST_RADIUS_M, BUG_COLOR_NAMES, DASH_COOLDOWN_SECONDS, STAR_GOALS, assistInput, starsFor, type PhoneStatus } from "@bugswarm/shared";

const MOVE_WORD: Record<string, string> = { hunt: "HUNTING", guard: "GUARDING", shockwave: "SHOCKWAVE", firewall: "FIREWALL", reboot: "REBOOTING" };
const starText = (n: number) => "★".repeat(n) + "☆".repeat(STAR_GOALS.length - n);

const $ = (id: string) => document.getElementById(id)!;
const show = (id: "sJoin" | "sPlay") => { $("sJoin").classList.toggle("on", id === "sJoin"); $("sPlay").classList.toggle("on", id === "sPlay"); };

const serverUrl: string =
  import.meta.env.VITE_SERVER_URL ||
  (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin);

const SHAPE_ICON: Record<string, string> = { sphere: "●", cube: "■", cone: "▲", ring: "◯" };
const SHAPE_LABEL: Record<string, string> = { sphere: "circle", cube: "square", cone: "triangle", ring: "ring" };
const RECONNECT_STORE = "bs.reconnect"; // lets a reload resume the seat the server holds for 30 s
const VIEW3D_STORE = "bs.3d"; // the player's 3D choice on this phone (off by default, #68)
const FORCE_3D = new URLSearchParams(location.search).has("3d"); // ?3d for testing; read before join() strips the query

// In-app browsers (QR scanners, social apps) often break touch handling (PH-5).
if (/FBAN|FBAV|Instagram|Line\/|LinkedInApp|Snapchat|Twitter|; wv\)/i.test(navigator.userAgent)) $("inApp").style.display = "block";

function joinError(msg: string, allowCode: boolean) {
  show("sJoin");
  $("joinMsg").textContent = msg;
  ($("codeForm") as HTMLFormElement).style.display = allowCode ? "flex" : "none";
}

async function join(roomId: string, token: string) {
  const client = new Client(serverUrl);
  const room = await client.joinById(roomId, { role: "bug", token });
  history.replaceState(null, "", location.pathname); // don't leave the token in the address bar
  play(room);
}

const submitBtn = $("codeForm").querySelector("button") as HTMLButtonElement;
($("codeForm") as HTMLFormElement).addEventListener("submit", async (e) => {
  e.preventDefault();
  if (submitBtn.disabled) return; // a join is already in flight
  submitBtn.disabled = true;
  const code = ($("codeInput") as HTMLInputElement).value.trim().toUpperCase();
  try {
    const res = await fetch(`${serverUrl}/api/join?code=${encodeURIComponent(code)}`);
    if (res.status === 429) return joinError("Too many tries. Wait a few minutes and try again.", true);
    if (!res.ok) return joinError("No open room with that code. Check the big screen.", true);
    const { roomId, token } = await res.json();
    await join(roomId, token);
  } catch {
    joinError("Couldn't reach the game. Check your connection and try again.", true);
  } finally {
    submitBtn.disabled = false;
  }
});

// ---------- playing ----------
function play(room: Room) {
  show("sPlay");
  let v3d: View3d | null = null;
  let status: PhoneStatus & { now: number } | null = null;
  let statusAt = 0;

  let me = { color: "#ffffff", shape: "sphere" };
  room.onMessage("you", (you: { name: string; color: string; shape: string; rerollsLeft?: number }) => {
    me = { color: you.color, shape: you.shape };
    const card = $("card");
    card.style.setProperty("--me", you.color);
    card.style.setProperty("--me-bg", `color-mix(in srgb, ${you.color} 28%, #0b0d12)`);
    $("name").textContent = you.name;
    $("swatch").textContent = SHAPE_ICON[you.shape] ?? "●";
    $("swatch").style.color = you.color;
    $("swatch").setAttribute("aria-label", `your bug: ${BUG_COLOR_NAMES[you.color] ?? you.color} ${SHAPE_LABEL[you.shape] ?? you.shape}`);
    if (you.rerollsLeft === 0) ($("reroll") as HTMLButtonElement).disabled = true;
    render();
  });
  room.onMessage("status", (s: PhoneStatus & { now: number }) => { status = s; statusAt = performance.now(); feel(s); render(); });
  room.onMessage("*", () => {});
  type RoundEnd = { guardianWon: boolean; keptPct: number; yourTokens: number; stars?: number; at: number };
  // Close call (SOLO-6): a short flash and buzz.
  let flashTimer = 0;
  const flash = (text: string, kind: "" | "zap" | "win" = "", buzz: number | number[] = 0, ms = 1200) => {
    const el = $("flash");
    el.textContent = text;
    el.className = kind;
    el.style.display = "block";
    if (buzz) navigator.vibrate?.(buzz);
    clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => { el.style.display = "none"; }, ms);
  };
  room.onMessage("closeCall", (m: { kind: string }) => flash(m.kind === "shockwave" ? "DODGED! +1" : "CLOSE CALL! +1", "", [30, 30, 30]));
  // Game feel: the phone is where a player looks, so pickups, steals and zaps each get a flash and a buzz pattern.
  let prev: PhoneStatus | null = null;
  const feel = (s: PhoneStatus) => {
    const p = prev; prev = s;
    if (!p || s.phase !== "playing" || p.phase !== "playing") return;
    if (p.alive && !s.alive) flash(p.carrying ? "ZAPPED! token dropped" : "ZAPPED!", "zap", 220, 1400);
    else if (!p.carrying && s.carrying && s.alive) flash("GOT ONE!", "", [40, 30, 90]);
    else if ((s.roundTokens ?? 0) > (p.roundTokens ?? 0)) flash("STOLEN! +1", "win", [30, 30, 30, 30, 120], 1400);
  };
  let lastShockBuzz = 0;
  let lastBuzz = 0;
  let lastRound: RoundEnd | null = null;
  room.onMessage("roundEnd", (m: RoundEnd) => {
    lastRound = m;
    navigator.vibrate?.([60, 40, 60]);
    render();
  });

  const banner = (text: string | null) => { $("banner").style.display = text ? "block" : "none"; $("banner").textContent = text ?? ""; };
  const r: any = room;
  if (r.reconnection) r.reconnection.minUptime = 0; // SDK default (5 s) drops an app switch right after joining
  const saveSeat = () => sessionStorage.setItem(RECONNECT_STORE, room.reconnectionToken);
  saveSeat();
  r.onDrop?.(() => banner("Reconnecting…"));
  r.onReconnect?.(() => { banner(null); saveSeat(); send(true); if (v3d) room.send("view3d", { on: true }); }); // resend input: the server zeroed it on drop
  room.onLeave((code: number) => {
    sessionStorage.removeItem(RECONNECT_STORE);
    // The phone never calls leave(), so a consented close means the server ended the room.
    if (code === 4000) joinError("The game has ended. Thanks for playing!", false);
    else joinError("Disconnected. Scan the QR code again to rejoin.", false);
  });

  function render() {
    if (!status) return;
    $("score").textContent = String(status.score);
    const simNow = status.now + (performance.now() - statusAt);
    const secs = Math.max(0, Math.ceil((status.respawnAt - simNow) / 1000));
    renderCard(status, secs);
    // The small line under your name: the same state in words (and what the e2e scripts read).
    const parts: string[] = [];
    if (!status.alive) parts.push(status.entering ? `entering the arena in ${secs}s` : `zapped — back in ${secs}s`);
    else if (status.carrying) parts.push("GOT ONE! Run to the green exit ⬇");
    else if (status.channelPct > 0) parts.push(`hold still… grabbing ${status.channelPct}%`);
    else if (status.phase === "playing") parts.push(`go steal a token · ${status.timeLeft}s`);
    else if (status.phase === "ended") parts.push("round over — next one soon");
    else parts.push("lobby — move around!");
    $("status").textContent = parts.join(" · ");
    const play = $("sPlay");
    play.classList.toggle("carry", status.alive && status.carrying);
    play.classList.toggle("zapped", !status.alive && !status.entering && status.phase === "playing");

    // Danger sense (SOLO-5): the Guardian's move and distance; buzz at most once a second inside the danger zone.
    const playing = status.phase === "playing";
    const hot = playing && status.alive && status.gDist !== undefined && status.dangerM !== undefined && status.gDist <= status.dangerM;
    $("danger").textContent = playing && status.gAction && status.gDist !== undefined
      ? hot ? `DANGER · ${MOVE_WORD[status.gAction] ?? status.gAction.toUpperCase()} ${Math.round(status.gDist)} m`
      : `${MOVE_WORD[status.gAction] ?? status.gAction.toUpperCase()} · ${Math.round(status.gDist)} m` : "";
    $("danger").classList.toggle("hot", !!hot);
    if (hot && performance.now() - lastBuzz > 1000) { lastBuzz = performance.now(); navigator.vibrate?.(40); }
    // Shockwave dodge moment: you're inside a charged shockwave's reach and it's likely to fire. Scatter!
    const shock = playing && !!status.shockWarn;
    document.body.classList.toggle("shock", shock);
    if (shock) {
      $("danger").textContent = "💥 SHOCKWAVE INCOMING · RUN!";
      $("danger").classList.add("hot");
      if (performance.now() - lastShockBuzz > 1500) { lastShockBuzz = performance.now(); navigator.vibrate?.([90, 50, 90]); }
    }

    // Personal goal (SOLO-7): stars for 2 / 4 / 6 tokens this round; still up once it ends (dead or reloaded too).
    const tokens = status.roundTokens ?? 0;
    const next = STAR_GOALS.find((g) => tokens < g);
    $("goal").innerHTML = "";
    if (playing || status.phase === "ended") {
      const b = document.createElement("b"); b.textContent = starText(starsFor(tokens));
      $("goal").append(b, ` ${tokens}${next ? `/${next}` : ""} tokens`);
    }
    ($("reroll") as HTMLButtonElement).style.display = status.phase === "lobby" ? "" : "none";
    // Rally squad: shown during rounds; lit while your squad follows you, greyed while it cools down.
    const rally = $("rally") as HTMLButtonElement;
    rally.style.display = playing ? "block" : "none";
    const rallyLeft = Math.max(0, Math.ceil(((status.rallyReadyAt ?? 0) - simNow) / 1000));
    const squad = status.squad ?? 0;
    rally.classList.toggle("on", squad > 0);
    rally.disabled = squad === 0 && rallyLeft > 0;
    rally.textContent = squad > 0 ? `📣 SQUAD ×${squad}` : rallyLeft > 0 ? `📣 ${rallyLeft}s` : "📣 RALLY";
    // Only a "playing" status newer than the round end means a new round (statuses can lag the roundEnd message).
    if (status.phase === "playing" && lastRound && status.now > lastRound.at) lastRound = null;
  }

  // ---------- state card: one word, one colour, one arrow (big-room play) ----------
  const COLOR_WORD = (c: string) => (BUG_COLOR_NAMES[c] ?? "").toUpperCase();
  let lastCard = "";
  function renderCard(s: PhoneStatus, secs: number) {
    const card = $("card"), word = $("cWord"), sub = $("cSub"), big = $("cBig");
    let st: string, w: string, html = "";
    const aim = s.aim;
    const steps = '<div class="steps"><span>1 grab at a rack</span><span>2 carry to the exit</span><span>3 dodge the red circle</span></div>';
    if (s.phase === "lobby") {
      st = "lobby"; w = "WARM-UP";
      html = `Move around and find your <b>${COLOR_WORD(me.color)} ${SHAPE_ICON[me.shape] ?? "●"}</b> on the big screen.${steps}`;
    } else if (s.phase === "ended") {
      st = lastRound ? (lastRound.guardianWon ? "lose" : "win") : "wait";
      w = lastRound ? (lastRound.guardianWon ? "GUARDIAN HELD" : "BUGS WIN!") : "ROUND OVER";
      html = lastRound ? `You stole ${lastRound.yourTokens} ${starText(lastRound.stars ?? starsFor(lastRound.yourTokens))}<small>next round soon</small>` : "next round soon";
    } else if (!s.alive) {
      st = s.entering ? "wait" : "zap"; w = s.entering ? "GET READY" : "ZAPPED";
      html = s.entering ? "you enter the arena in…" : "back in…";
      big.textContent = String(secs);
    } else if (s.carrying) {
      st = "carry"; w = "RUN HOME";
      html = aim ? `to the green exit · ${Math.round(aim.d)} m<small>follow the arrow</small>` : "to the green exit";
    } else if (s.channelPct > 0) {
      st = "grab"; w = "GRABBING";
      html = "hold here…";
      $("ringFill").setAttribute("stroke-dashoffset", String(251.3 * (1 - s.channelPct / 100)));
    } else {
      st = "go"; w = "GO GRAB";
      if (!aim) html = "every rack is locked or empty<small>dodge and wait</small>";
      else if (aim.d <= ASSIST_RADIUS_M) html = steering() ? `rack ${Math.round(aim.d)} m<small>let go: 🧲 auto-grab</small>` : "🧲 auto-grab<small>walking you in…</small>";
      else html = `rack ${Math.round(aim.d)} m<small>follow the arrow</small>`;
    }
    // In 3D the arrow points relative to the chase cam, so "up" means "straight ahead on screen".
    if (aim && (st === "go" || st === "carry")) $("arrow").style.transform = `rotate(${screenDeg(aim.x, aim.z, v3d?.heading() ?? 0)}deg)`;
    if (card.dataset.s !== st) {
      card.dataset.s = st;
      if (st === "grab" && lastCard === "go") navigator.vibrate?.(15);
      lastCard = st;
    }
    word.textContent = w;
    sub.innerHTML = html; // only our own strings and numbers
  }

  // Dash cooldown ring.
  const tickCooldown = () => {
    if (status) {
      const simNow = status.now + (performance.now() - statusAt);
      const left = Math.max(0, status.dashReadyAt - simNow);
      ($("dash").querySelector(".cool") as HTMLElement).style.width = `${(left / (DASH_COOLDOWN_SECONDS * 1000)) * 100}%`;
      $("dash").classList.toggle("cooling", left > 0);
    }
    if (v3d) $("fps").textContent = `${v3d.fps()} fps`;
    requestAnimationFrame(tickCooldown);
  };
  requestAnimationFrame(tickCooldown);

  // ---------- joystick (PH-3), input on change at most 10 Hz (NET-8) ----------
  const stick = $("stick"), knob = $("knob");
  const RADIUS = 70;
  let origin: { x: number; y: number } | null = null, pointerId = -1;
  let dx = 0, dz = 0, dashQueued = false, lastSent = { dx: 0, dz: 0 }, lastSendAt = 0;
  // 3D (#68): the stick is relative to the chase cam. The camera heading is locked when you touch the stick,
  // so pushing right walks right and the camera swings after you, instead of the two chasing each other in circles.
  let stickH = 0;
  const setStick = (x: number, y: number) => {
    if (!v3d) { dx = x; dz = y; return; }
    const c = stickCurve(x, y);
    const w = stickToWorld(c.x, c.y, stickH);
    dx = Math.max(-1, Math.min(1, w.dx)); dz = Math.max(-1, Math.min(1, w.dz));
  };

  const send = (force = false) => {
    const now = performance.now();
    const changed = Math.abs(dx - lastSent.dx) > 0.05 || Math.abs(dz - lastSent.dz) > 0.05 || dashQueued;
    // Unchanged input is still resent once a second, so a message the server's rate limit dropped (e.g. a stop) gets fixed.
    if (!changed && !force && now - lastSendAt < 1000) return;
    if (!force && now - lastSendAt < 100) return;
    room.send("input", { dx: +dx.toFixed(2), dz: +dz.toFixed(2), dash: dashQueued });
    lastSent = { dx, dz }; lastSendAt = now; dashQueued = false;
  };
  // Auto-grab assist: let go near a rack and the phone walks your bug in (input only; the sim rule is unchanged).
  const steering = () => origin !== null || held.size > 0;
  let assisting = false;
  setInterval(() => {
    if (!steering()) {
      const s = status, a = s && s.phase === "playing" && s.alive && !s.carrying ? assistInput(s.aim) : null;
      if (a) { dx = a.dx; dz = a.dz; assisting = true; }
      else if (assisting) { dx = 0; dz = 0; assisting = false; }
    }
    send();
  }, 100);

  stick.addEventListener("pointerdown", (e) => {
    pointerId = e.pointerId; stick.setPointerCapture(e.pointerId);
    const r = stick.getBoundingClientRect();
    origin = { x: e.clientX - r.left, y: e.clientY - r.top };
    knob.style.left = `${origin.x}px`; knob.style.top = `${origin.y}px`; knob.style.opacity = "0.9";
    stickH = v3d?.heading() ?? 0;
    wakeLock();
  });
  stick.addEventListener("pointermove", (e) => {
    if (!origin || e.pointerId !== pointerId) return;
    const r = stick.getBoundingClientRect();
    let x = e.clientX - r.left - origin.x, y = e.clientY - r.top - origin.y;
    const len = Math.hypot(x, y);
    if (len > RADIUS) { x = (x / len) * RADIUS; y = (y / len) * RADIUS; }
    knob.style.left = `${origin.x + x}px`; knob.style.top = `${origin.y + y}px`;
    setStick(x / RADIUS, -y / RADIUS); // screen up = north (+z) in 2D, straight ahead in 3D
  });
  const release = (e: PointerEvent) => {
    if (e.pointerId !== pointerId) return;
    origin = null; pointerId = -1; knob.style.opacity = "0"; dx = 0; dz = 0;
    send(true);
  };
  stick.addEventListener("pointerup", release);
  stick.addEventListener("pointercancel", release);

  // Keyboard / switch access: arrows or WASD while the stick has focus; stop on release or blur.
  const KEY_DIR: Record<string, [number, number]> = {
    ArrowUp: [0, 1], w: [0, 1], ArrowDown: [0, -1], s: [0, -1], ArrowLeft: [-1, 0], a: [-1, 0], ArrowRight: [1, 0], d: [1, 0],
  };
  const held = new Set<string>();
  const applyKeys = () => {
    let x = 0, z = 0;
    for (const k of held) { x += KEY_DIR[k][0]; z += KEY_DIR[k][1]; }
    const len = Math.hypot(x, z) || 1;
    setStick(x / len, z / len);
    send(true);
  };
  stick.addEventListener("keydown", (e) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (!KEY_DIR[k]) return;
    e.preventDefault();
    if (!held.has(k)) { if (!held.size) stickH = v3d?.heading() ?? 0; held.add(k); applyKeys(); wakeLock(); }
  });
  stick.addEventListener("keyup", (e) => {
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (held.delete(k)) applyKeys();
  });
  stick.addEventListener("blur", () => { if (held.size) { held.clear(); applyKeys(); } });

  const dash = () => { dashQueued = true; send(true); navigator.vibrate?.(20); };
  $("dash").addEventListener("pointerdown", dash); // pointer: fire on touch, not on lift
  $("dash").addEventListener("click", (e) => { if (e.detail === 0) dash(); }); // Enter/Space only (detail 0)
  $("ping").addEventListener("click", () => room.send("ping"));
  $("reroll").addEventListener("click", () => room.send("reroll"));
  $("rally").addEventListener("click", () => { room.send("rally"); navigator.vibrate?.([20, 40, 20]); });

  // ---------- optional 3D view (#68), off by default ----------
  const btn3d = $("v3d") as HTMLButtonElement;
  let loading3d = false;
  const set3d = async (on: boolean, gesture = false) => {
    if (loading3d || on === !!v3d) return;
    btn3d.setAttribute("aria-pressed", String(on));
    localStorage.setItem(VIEW3D_STORE, on ? "1" : "0");
    if (!on) {
      v3d?.dispose(); v3d = null;
      unlockLandscape();
      document.body.classList.remove("v3d");
      room.send("view3d", { on: false });
      return;
    }
    loading3d = true;
    if (gesture) lockLandscape(); // needs the tap itself (user gesture), so before any await
    try {
      document.body.classList.add("v3d");
      room.send("view3d", { on: true });
      const { createView3d } = await import("./view3d.ts"); // Babylon loads only for players who turn 3D on
      v3d = createView3d($("view3d") as HTMLCanvasElement, room, () => me.color);
    } catch (e) {
      console.warn("3D view failed, staying in 2D", e);
      document.body.classList.remove("v3d"); btn3d.setAttribute("aria-pressed", "false");
      room.send("view3d", { on: false });
    } finally { loading3d = false; }
  };
  btn3d.addEventListener("click", () => set3d(!v3d, true));
  if (localStorage.getItem(VIEW3D_STORE) === "1" || FORCE_3D) set3d(true);
}

// ---------- landscape for the 3D view (#68) ----------
// Android Chrome can lock landscape, but only in fullscreen. iOS Safari can't lock at all, so the
// layout adapts instead (CSS) and portrait shows a "turn sideways" hint. Failures are fine: it's a nicety.
function lockLandscape() {
  const o: any = (screen as any).orientation;
  if (!o?.lock || !document.documentElement.requestFullscreen) return;
  document.documentElement.requestFullscreen({ navigationUI: "hide" })
    .then(() => o.lock("landscape"))
    .catch(() => { /* not allowed here (iOS, desktop, in-app browser) */ });
}
function unlockLandscape() {
  try { (screen as any).orientation?.unlock?.(); } catch { /* ignore */ }
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

// ---------- screen wake lock (PH-5) ----------
let lock: any = null;
async function wakeLock() {
  try {
    if (lock || !("wakeLock" in navigator)) return;
    const l = await (navigator as any).wakeLock.request("screen");
    lock = l;
    l.addEventListener?.("release", () => { if (lock === l) lock = null; }); // an old sentinel mustn't clear a newer lock
  } catch { /* not supported, or page hidden */ }
}
// The browser releases the lock when the page is hidden; take it again when play resumes.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && $("sPlay").classList.contains("on")) { lock = null; wakeLock(); }
});

// ---------- entry ----------
const q = new URLSearchParams(location.search);
const roomId = q.get("r"), token = q.get("j");
const seat = sessionStorage.getItem(RECONNECT_STORE);
if (!(roomId && token) && seat) {
  // Reloaded mid-game: resume the held seat (same bug, same score) instead of asking for a new scan.
  new Client(serverUrl).reconnect(seat).then(play).catch(() => {
    sessionStorage.removeItem(RECONNECT_STORE);
    joinError("Scan the QR code on the big screen to join, or enter the room code if the presenter shows one.", true);
  });
} else if (roomId && token) {
  join(roomId, token).catch((e) => {
    const m = String(e?.message ?? e);
    if (/locked/i.test(m)) joinError("The room is locked. Ask the presenter.", false);
    else if (/full/i.test(m)) joinError("The room is full.", false);
    else if (/invalid join link/i.test(m)) joinError("This join link isn't valid. Scan the QR code on the big screen again.", true);
    else joinError("Couldn't join. The game may have ended, or your connection dropped. Scan the QR code again.", true);
  });
} else {
  joinError("Scan the QR code on the big screen to join, or enter the room code if the presenter shows one.", true);
}
