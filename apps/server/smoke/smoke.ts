/**
 * Smoke test: starts a real server, connects a presenter + N phone clients with the SDK,
 * and checks the Phase 1 promises end to end:
 *  1. only the presenter can create a room; a bad join token is rejected
 *  2. phones never receive world state (NET-6); the projector does
 *  3. input moves bugs; NaN input is ignored
 *  4. per-phone downstream bytes stay small (NFR-3)
 *
 * Run: npm run smoke   (env: BOTS=50 to change the crowd size)
 */
import { spawn } from "node:child_process";
import { Client, type Room } from "@colyseus/sdk";

const PORT = 2599;
const BOTS = Number(process.env.BOTS ?? 30);
const KEY = "smoke-key", SECRET = "smoke-secret";
const url = `http://localhost:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok: boolean, label: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failures++; };

const server = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
  env: { ...process.env, PORT: String(PORT), ADMIN_KEY: KEY, JOIN_SECRET: SECRET, PHONE_URL: "http://phones.test", ROUND_SECONDS: "4" },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stderr.on("data", (d) => process.env.DEBUG && process.stderr.write(d));
for (let i = 0; i < 50; i++) { try { if ((await fetch(`${url}/health`)).ok) break; } catch {} await sleep(200); }

/** Count bytes this room receives on its websocket. */
function meter(room: Room) {
  const counter = { bytes: 0 };
  const ws: any = (room as any).connection?.transport?.ws;
  if (ws?.addEventListener) ws.addEventListener("message", (e: any) => {
    const d = e.data; counter.bytes += d?.byteLength ?? d?.length ?? d?.size ?? 0;
  });
  return counter;
}

try {
  const c = new Client(url);

  // 1. Room creation is presenter-only.
  let phoneCreated = true;
  try { await c.create("arena", { role: "bug" }); } catch { phoneCreated = false; }
  check(!phoneCreated, "a phone cannot create a room");
  let wrongKey = true;
  try { await c.create("arena", { role: "presenter", key: "nope" }); } catch { wrongKey = false; }
  check(!wrongKey, "a wrong presenter key cannot create a room");

  const presenter = await c.create("arena", { role: "presenter", key: KEY });
  const lobby: any = await new Promise((res) => presenter.onMessage("lobby", res));
  const joinUrl = new URL(lobby.joinPath);
  const roomId = joinUrl.searchParams.get("r")!, token = joinUrl.searchParams.get("j")!;
  check(roomId === presenter.roomId && token.length > 10 && /^[A-Z]{4}$/.test(lobby.roomCode), `presenter gets a join link and room code (${lobby.roomCode})`);

  let badToken = true;
  try { await c.joinById(roomId, { role: "bug", token: "forged" }); } catch { badToken = false; }
  check(!badToken, "a forged join token is rejected");

  // 2. Phones join; they get `you` and `status` but no world state.
  const phones: Room[] = [];
  const meters: { bytes: number }[] = [];
  const statusCount = new Map<Room, number>();
  let you: any = null;
  for (let i = 0; i < BOTS; i++) {
    const r = await new Client(url).joinById(roomId, { role: "bug", token });
    meters.push(meter(r));
    r.onMessage("you", (m) => { if (i === 0) you = m; });
    r.onMessage("status", () => statusCount.set(r, (statusCount.get(r) ?? 0) + 1));
    r.onMessage("lobby", () => {});
    phones.push(r);
  }
  const projMeter = meter(presenter);
  await sleep(500);
  check(!!you?.name && !!you?.color && !!you?.shape, `phone gets its identity (${you?.name}, ${you?.shape})`);
  const phoneState: any = phones[0].state;
  check(!phoneState?.bugs || phoneState.bugs.size === 0, "phones receive no bugs map (NET-6)");
  check(!phoneState?.guardian, "phones receive no guardian (NET-6)");
  const projState: any = presenter.state;
  check(projState?.bugs?.size === BOTS, `projector sees all ${BOTS} bugs`);

  // 3. Input moves bugs; junk input is ignored.
  const first = projState.bugs.get(phones[0].sessionId);
  const z0 = first.zd;
  phones.forEach((p, i) => p.send("input", { dx: Math.sin(i), dz: 1 }));
  phones[1].send("input", { dx: NaN, dz: 0 });
  phones[2].send("input", { dx: 1e308 * 10, dz: 0 });
  // Bots keep wiggling for the bandwidth window, ~8 msgs/s like a real thumb.
  const wiggle = setInterval(() => phones.forEach((p, i) => p.send("input", { dx: Math.sin(Date.now() / 300 + i), dz: Math.cos(Date.now() / 300 + i) })), 125);
  meters.forEach((m) => (m.bytes = 0)); projMeter.bytes = 0;
  const t0 = Date.now();
  await sleep(3000);
  clearInterval(wiggle);
  const secs = (Date.now() - t0) / 1000;
  check(first.zd !== z0, `a bug moved on the projector (z ${z0 / 10} -> ${first.zd / 10} m)`);
  const allFinite = [...projState.bugs.values()].every((b: any) => Number.isFinite(b.xd) && Number.isFinite(b.zd));
  check(allFinite, "no NaN/Infinity positions after junk input");

  // 4. Bandwidth.
  const perPhone = meters.reduce((a, m) => a + m.bytes, 0) / meters.length / secs;
  const proj = projMeter.bytes / secs;
  const statusHz = (statusCount.get(phones[0]) ?? 0) / ((Date.now() - t0) / 1000 + 0.5);
  console.log(`      phone down: ${perPhone.toFixed(0)} B/s · projector down: ${(proj / 1024).toFixed(1)} KB/s · status ~${statusHz.toFixed(1)} Hz`);
  if (meters.every((m) => m.bytes === 0)) console.log("      (byte meter unavailable in this SDK build; skipping NFR-3 check)");
  else check(perPhone < 3 * 1024, "phone downstream < 3 KB/s (NFR-3)");

  // 5. Presenter controls: open join by code, then lock.
  const closed = await fetch(`${url}/api/join?code=${lobby.roomCode}`);
  check(closed.status === 404, "typed room code doesn't work until open join is on");
  presenter.send("presenter", { cmd: "openJoin" });
  await sleep(200);
  const open = await fetch(`${url}/api/join?code=${lobby.roomCode}`);
  const openBody: any = open.ok ? await open.json() : {};
  check(open.ok && openBody.roomId === roomId, "open join returns the room for the typed code");
  const codePhone = await new Client(url).joinById(roomId, { role: "bug", token: openBody.token });
  await codePhone.leave();
  presenter.send("presenter", { cmd: "openJoin" }); // off: code-join tokens must stop working
  await sleep(200);
  let staleJoin = true;
  try { await new Client(url).joinById(roomId, { role: "bug", token: openBody.token }); } catch { staleJoin = false; }
  check(!staleJoin, "a code-join token stops working once open join is off");
  presenter.send("presenter", { cmd: "openJoin" });
  await sleep(200);
  presenter.send("presenter", { cmd: "lock" });
  await sleep(200);
  let lockedJoin = true;
  try { await new Client(url).joinById(roomId, { role: "bug", token }); } catch { lockedJoin = false; }
  check(!lockedJoin, "a locked room rejects new phones");
  const lockedCode = await fetch(`${url}/api/join?code=${lobby.roomCode}`);
  check(lockedCode.status === 404, "a locked room hides its typed code");

  // 6. Spectator seats are capped so they can't crowd out the presenter.
  const spectators = [];
  for (let i = 0; i < 8; i++) spectators.push(await new Client(url).joinById(roomId, { role: "spectator" }));
  let ninth = true;
  try { await new Client(url).joinById(roomId, { role: "spectator" }); } catch { ninth = false; }
  check(spectators.length === 8 && !ninth, "the 9th spectator is turned away");
  for (const s of spectators) await s.leave();

  // 6. A full round: presenter starts, racks fill, the round ends with results for everyone (G-16..G-20).
  const results: any[] = [], roundEnds: any[] = [];
  presenter.onMessage("roundResult", (m) => results.push(m));
  phones.forEach((p) => p.onMessage("roundEnd", (m) => roundEnds.push(m)));
  presenter.send("presenter", { cmd: "start", brain: "rules" });
  await sleep(400);
  check(projState.phase === "playing" && projState.tokensTotal > 0, `round starts with ${projState.tokensTotal} tokens for ${projState.nBugs} bugs`);
  check(projState.racks.every((r: any) => r.tokens === r.tokensStart && r.tokens > 0), "every rack is full at the start");
  await sleep(4500);
  check(projState.phase === "ended", "round ends on time");
  check(results.length === 1 && typeof results[0].keptPct === "number" && Object.values(results[0].actionCounts ?? {}).reduce((a: number, b: any) => a + b, 0) > 0,
    `projector gets the round result (kept ${results[0]?.keptPct}%, guardian ${results[0]?.guardianWon ? "won" : "lost"})`);
  check(roundEnds.length === phones.length, `every phone gets its round end (${roundEnds.length}/${phones.length})`);
  // Brain wiring (AI-1..AI-4): each key's brain really plays, and the badge says which.
  for (const [brain, source, kind] of [["random", "random", "uniform"], ["rules", "rules", "pickOnly"], ["decision", "fallback", "pickOnly"], ["guard", "guard", "pickOnly"]]) {
    presenter.send("presenter", { cmd: "stop" });
    await sleep(200);
    presenter.send("presenter", { cmd: "start", brain });
    await sleep(700);
    const g = projState.guardian;
    const sum = g.pHunt + g.pGuard + g.pShockwave + g.pFirewall + g.pReboot;
    check(projState.brain === brain && projState.brainSource === source && projState.scoresKind === kind && g.available.split(",").includes(g.action) && Math.abs(sum - 1) < 1e-3,
      `${brain} round: source ${projState.brainSource}, ${projState.scoresKind}, picked ${g.action} from [${g.available}]`);
  }
  presenter.send("presenter", { cmd: "start", brain: "rules" });
  await sleep(300);
  presenter.send("presenter", { cmd: "stop" });
  await sleep(300);
  check(projState.phase === "lobby" && results.length === 1, "stop returns to the lobby without a result");

  for (const p of phones) await p.leave();
  await presenter.leave();
} catch (e) {
  console.error(e);
  failures++;
} finally {
  server.kill();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll smoke checks passed");
process.exit(failures ? 1 : 0);
