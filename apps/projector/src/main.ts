/**
 * Projector (big screen). SPEC §8, Phase 1 scope:
 * arena, racks, exit, Guardian, bugs (shape x color) with interpolation, ping labels,
 * QR join panel, presenter key from the URL fragment, presenter keys L / J / Q / P.
 */
import { Client, type Room } from "@colyseus/sdk";
import QRCode from "qrcode";
import { createScene } from "./scene.ts";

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

const serverUrl: string =
  import.meta.env.VITE_SERVER_URL ||
  (import.meta.env.DEV ? `${location.protocol}//${location.hostname}:2567` : location.origin);

function notice(html: string | null) {
  $("notice").style.display = html ? "flex" : "none";
  if (html) $("noticeText").innerHTML = html;
}

async function connect(): Promise<{ room: Room; role: "presenter" | "spectator" }> {
  const client = new Client(serverUrl);
  if (presenterKey) {
    const previous = sessionStorage.getItem(ROOM_STORE);
    if (previous) {
      try { return { room: await client.joinById(previous, { role: "presenter", key: presenterKey }), role: "presenter" }; }
      catch { sessionStorage.removeItem(ROOM_STORE); }
    }
    const room = await client.create("arena", { role: "presenter", key: presenterKey });
    sessionStorage.setItem(ROOM_STORE, room.roomId);
    return { room, role: "presenter" };
  }
  if (spectateRoom) return { room: await client.joinById(spectateRoom, { role: "spectator" }), role: "spectator" };
  throw new Error("no-role");
}

async function main() {
  const canvas = $("c") as HTMLCanvasElement;
  const scene = createScene(canvas);

  let room: Room, role: "presenter" | "spectator";
  try {
    ({ room, role } = await connect());
  } catch (e: any) {
    if (e?.message === "no-role")
      notice("Open this page with the presenter key:<br><code>/screen/#k=YOUR_KEY</code><br><br>or as a spectator:<br><code>/screen/?room=ROOM_ID</code>");
    else {
      notice(`Could not connect to the game server.<br><small>${String(e?.message ?? e)}</small>`);
      sessionStorage.removeItem(KEY_STORE);
    }
    return;
  }
  notice(null);
  $("conn").textContent = role === "presenter" ? "presenter" : "spectator";

  // ---------- join panel ----------
  let showJoin = true;
  const renderJoin = async (info: { roomCode: string; joinPath: string; hasPhoneUrl: boolean }) => {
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
  const hud = () => {
    $("players").textContent = `${state.nBugs ?? 0} bug${state.nBugs === 1 ? "" : "s"}`;
    $("phase").textContent = String(state.phase ?? "lobby").toUpperCase();
    $("pLock").textContent = state.locked ? "ON" : "off";
    $("pOpen").textContent = state.openJoin ? "ON" : "off";
    $("codeWrap").style.display = state.openJoin ? "block" : "none";
    $("phase").className = "badge" + (state.locked ? " warn" : "");
  };
  room.onStateChange(hud);

  // ---------- presenter keys (PJ-4, Phase 1 subset) ----------
  if (role === "presenter") {
    $("presenter").style.display = "block";
    window.addEventListener("keydown", (e) => {
      const k = e.key.toLowerCase();
      if (k === "l") room.send("presenter", { cmd: "lock" });
      if (k === "j") room.send("presenter", { cmd: "openJoin" });
      if (k === "p") $("presenter").style.display = $("presenter").style.display === "none" ? "block" : "none";
      if (k === "q") { showJoin = !showJoin; $("join").style.display = showJoin ? "block" : "none"; }
    });
  }

  room.onLeave(() => $("conn").textContent = "disconnected — reload to reconnect");

  scene.run(() => state);
}

main();
