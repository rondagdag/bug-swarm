/**
 * Smoke test: starts a real server, connects a presenter + N phone clients with the SDK,
 * and checks the Phase 1 promises end to end:
 *  1. only the presenter can create a room; a bad join token is rejected
 *  2. phones never receive world state (NET-6); the projector does
 *  3. input moves bugs; NaN input is ignored
 *  4. per-phone downstream bytes stay small (NFR-3)
 *  5. Decision against a local fake: live round, force offline, budget, breaker, /metrics, tick log (Phase 4)
 *
 * Run: npm run smoke   (env: BOTS=50 to change the crowd size)
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, type Room } from "@colyseus/sdk";
import { startFakeDecision } from "../../../tools/fake-decision/server.ts";
import { BOT_COLOR } from "@bugswarm/shared";

const PORT = 2599;
const BOTS = Number(process.env.BOTS ?? 30);
const KEY = "smoke-key", SECRET = "smoke-secret";
const url = `http://localhost:${PORT}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms: number) => { for (let t = 0; t < ms && !ok(); t += 50) await sleep(50); return ok(); };
let failures = 0;
const check = (ok: boolean, label: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failures++; };

const FAKE_PORT = 2598, FAKE_KEY = "fake-decision-key";
const fake = await startFakeDecision(FAKE_PORT, { latencyMs: 100, apiKey: FAKE_KEY });
const logDir = mkdtempSync(join(tmpdir(), "bugswarm-logs-"));
const server = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
  env: {
    ...process.env, PORT: String(PORT), ADMIN_KEY: KEY, JOIN_SECRET: SECRET, PHONE_URL: "http://phones.test", ROUND_SECONDS: "6",
    BOT_TARGET: "0", // most checks count real phones; section 8 turns bots on
    AZURE_ENDPOINT: `http://localhost:${FAKE_PORT}`, DEPLOYMENT_NAME: "fake", AZURE_API_KEY: FAKE_KEY, LOG_DIR: logDir,
  },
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
  const names = [...projState.bugs.values()].filter((b: any) => !b.bot).map((b: any) => b.name);
  check(new Set(names).size === names.length, `every phone gets its own name (${new Set(names).size} names for ${names.length} phones)`);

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
  // Watch the whole window, not just its end: the wiggle can bring a bug back to where it started (a 1-in-8 flake).
  const x0 = first.xd;
  let maxMove = 0;
  while (Date.now() - t0 < 3000) {
    maxMove = Math.max(maxMove, Math.hypot(first.xd - x0, first.zd - z0) / 10);
    await sleep(50);
  }
  clearInterval(wiggle);
  const secs = (Date.now() - t0) / 1000;
  check(maxMove >= 0.3, `a bug moved on the projector (up to ${maxMove.toFixed(1)} m from its start)`);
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

  // 6. Spectators need the spectator link (the room ID alone is in every QR code), and their seats are capped.
  const sTok = new URLSearchParams(lobby.spectateQuery).get("s");
  let bare = true;
  try { await new Client(url).joinById(roomId, { role: "spectator" }); } catch { bare = false; }
  let withJoinToken = true;
  try { await new Client(url).joinById(roomId, { role: "spectator", token }); } catch { withJoinToken = false; }
  check(!bare && !withJoinToken, "the room ID alone (or a phone's join token) doesn't open the spectator view");
  const spectators = [];
  for (let i = 0; i < 8; i++) spectators.push(await new Client(url).joinById(roomId, { role: "spectator", token: sTok }));
  let ninth = true;
  try { await new Client(url).joinById(roomId, { role: "spectator", token: sTok }); } catch { ninth = false; }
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
  await until(() => projState.phase === "ended", 8000);
  check(projState.phase === "ended", "round ends on time");
  check(results.length === 1 && typeof results[0].keptPct === "number" && Object.values(results[0].actionCounts ?? {}).reduce((a: number, b: any) => a + b, 0) > 0,
    `projector gets the round result (kept ${results[0]?.keptPct}%, guardian ${results[0]?.guardianWon ? "won" : "lost"})`);
  check(roundEnds.length === phones.length, `every phone gets its round end (${roundEnds.length}/${phones.length})`);
  // Brain wiring (AI-1..AI-4): each key's brain really plays, and the badge says which.
  for (const [brain, source, kind] of [["random", "random", "uniform"], ["rules", "rules", "pickOnly"], ["guard", "guard", "pickOnly"]]) {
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

  // 7. Decision (Phase 4), against the local fake. Order matters: the breaker test goes last (it stays open 10 s).
  presenter.send("presenter", { cmd: "start", brain: "decision" });
  const live = await until(() => projState.brainSource === "decision", 1500);
  check(live && projState.scoresKind === "probs" && projState.guardian.decisionMs > 0 && projState.guardian.breaker === "closed",
    `Decision plays live: source ${projState.brainSource}, ${projState.scoresKind}, ${projState.guardian.decisionMs} ms, breaker ${projState.guardian.breaker}`);
  check(projState.guardian.available.split(",").includes(projState.guardian.pick), `Decision's pick (${projState.guardian.pick}) is an available move`);

  presenter.send("presenter", { cmd: "forceOffline" });
  const offAt = Date.now();
  const flipped = await until(() => projState.brainSource === "fallback" && projState.guardian.breaker === "forced", 1500);
  const flipMs = Date.now() - offAt;
  check(flipped && flipMs <= 650, `force offline flips to FALLBACK within one tick (${flipMs} ms)`);
  const callsWhileOffline = fake.calls();
  await sleep(1100);
  check(fake.calls() <= callsWhileOffline + 1, `no Decision calls while offline (${fake.calls() - callsWhileOffline} new; one may have been in flight)`);
  presenter.send("presenter", { cmd: "forceOffline" });
  check(await until(() => projState.brainSource === "decision", 1500), "toggling offline again brings Decision back");

  const capBefore = projState.budgetCap;
  presenter.send("presenter", { cmd: "raiseBudget" });
  check(await until(() => projState.budgetCap === capBefore + 1000, 1000) && projState.budgetUsed > 0, `B raises the event budget (${capBefore} → ${projState.budgetCap}, ${projState.budgetUsed} used)`);

  presenter.send("presenter", { cmd: "stop" });
  await sleep(200);
  presenter.send("presenter", { cmd: "start", brain: "decision" });
  await until(() => results.length === 2, 9000);
  const dr = results[1];
  // The first tick always falls back (its call is still out), so a short round can't meet the 5% rule; a 90 s round does.
  // 6 s rounds (12 ticks) keep that one tick at ~8%, well under 20%; 4 s rounds flaked at 2 of 9 (22%).
  check(dr?.brain === "decision" && dr.decisionCalls > 0 && typeof dr.decisionP50Ms === "number" && dr.fallbackShare <= 0.2 && dr.decisionFailures === 0,
    `Decision round result: ${dr?.decisionCalls} calls, p50 ${dr?.decisionP50Ms} ms, fallback ${Math.round((dr?.fallbackShare ?? 1) * 100)}%, valid ${dr?.valid}`);

  // Breaker: every call fails -> open after 5 failures (AI-11).
  fake.opts.failRate = 1;
  presenter.send("presenter", { cmd: "start", brain: "decision" });
  const opened = await until(() => projState.guardian.breaker === "open", 3800);
  check(opened && projState.brainSource === "fallback", `5 failures open the breaker and the round plays on as FALLBACK (breaker ${projState.guardian.breaker})`);
  fake.opts.failRate = 0;

  // /metrics (NFR-2): presenter key only.
  check((await fetch(`${url}/metrics`)).status === 401, "/metrics needs the presenter key");
  const m = await (await fetch(`${url}/metrics`, { headers: { authorization: `Bearer ${KEY}` } })).json();
  const room0 = m.rooms?.[0];
  check(m.decision?.configured === true && room0?.decision?.calls > 0 && room0?.decision?.failures >= 5 && typeof room0?.simStepMs?.p95 === "number",
    `/metrics: ${room0?.decision?.calls} calls, ${room0?.decision?.failures} failures, breaker ${room0?.decision?.breaker}, sim step p95 ${room0?.simStepMs?.p95} ms`);
  // Wrong keys are rate-limited per IP, so /metrics isn't a fast presenter-key oracle. Runs last: it locks this IP out.
  let lastStatus = 0;
  for (let i = 0; i < 20; i++) lastStatus = (await fetch(`${url}/metrics`, { headers: { authorization: "Bearer guess" } })).status;
  check(lastStatus === 429, `/metrics locks out repeated wrong keys (status ${lastStatus})`);

  // Tick log (TEL-1): start, ticks with the view and source, end.
  presenter.send("presenter", { cmd: "stop" });
  await sleep(300);
  const day = readdirSync(logDir)[0];
  const files = day ? readdirSync(join(logDir, day)) : [];
  const lines = files.flatMap((f) => readFileSync(join(logDir, day, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)));
  const ticks = lines.filter((l) => l.type === "tick");
  check(files.length >= 1 && lines.some((l) => l.type === "start") && lines.some((l) => l.type === "end")
    && ticks.some((l) => l.source === "decision" && l.view?.available_actions) && ticks.every((l) => typeof l.breaker === "string"),
    `tick logs: ${files.length} files, ${ticks.length} ticks, ${ticks.filter((l) => l.source === "decision").length} by Decision`);
  check(!JSON.stringify(lines).includes(FAKE_KEY) && !JSON.stringify(lines).includes(KEY), "tick logs hold no keys");

  // 8. Bot teammates (SOLO-1..7): fill to the target, a human replaces a bot, bots stay off the leaderboard.
  presenter.send("presenter", { cmd: "stop" });
  await sleep(200);
  const humans = phones.length;
  presenter.send("presenter", { cmd: "botTarget", n: humans + 10 });
  const botBugs = () => [...projState.bugs.values()].filter((b: any) => b.bot);
  check(await until(() => projState.nBots === 10 && projState.nBugs === humans + 10, 1500)
    && botBugs().length === 10 && botBugs().every((b: any) => b.name === "bot" && b.color === BOT_COLOR),
    `bots fill to the target: ${humans} phones + ${projState.nBots} grey, nameless bots (target ${projState.botTarget})`);
  if (projState.locked) { presenter.send("presenter", { cmd: "lock" }); await until(() => !projState.locked, 1000); }
  // Phone 3D view (NET-6b): on = its own bug + nearby ones; off again = back to no world state, even as bugs come and go.
  const p3: any = phones[0].state;
  phones[0].send("view3d", { on: true });
  check(await until(() => p3?.bugs?.size > 0 && !!p3?.guardian, 1500) && p3.bugs.has(phones[0].sessionId),
    `a phone with 3D on sees its own bug, nearby bugs and the Guardian (${p3?.bugs?.size} bugs)`);
  phones[0].send("view3d", { on: false });
  check(await until(() => p3.bugs.size === 0, 1500), "turning 3D off drops the bugs again");
  const extra = await new Client(url).joinById(roomId, { role: "bug", token });
  check(await until(() => projState.nBots === 9 && projState.nBugs === humans + 10, 1500), `a human who joins replaces a bot (${projState.nBots} bots)`);
  await extra.leave();
  check(await until(() => projState.nBots === 10, 1500), `a bot takes the seat back when they leave (${projState.nBots} bots)`);
  await sleep(300);
  check(p3.bugs.size === 0, `a phone that turned 3D off gets no bugs that join later (${p3.bugs.size})`);
  phones[0].send("view3d", { on: true });
  check(await until(() => p3.bugs.has(phones[0].sessionId) && p3.bugs.size > 1, 1500), `3D back on shows nearby bugs again (${p3.bugs.size})`);
  phones[0].send("view3d", { on: false });
  await until(() => p3.bugs.size === 0, 1500);

  let st0: any = null;
  phones[0].onMessage("status", (s) => { st0 = s; });
  const before = results.length;
  presenter.send("presenter", { cmd: "start", brain: "rules" });
  await sleep(300); // the round-start respawn has synced
  const at = new Map(botBugs().map((b: any) => [b, `${b.xd},${b.zd}`]));
  await sleep(900);
  check(st0?.phase === "playing" && typeof st0.gAction === "string" && typeof st0.gDist === "number" && st0.dangerM > 0 && typeof st0.roundTokens === "number",
    `phones get danger sense and their goal count: ${st0?.gAction} at ${st0?.gDist} m (danger inside ${st0?.dangerM} m), ${st0?.roundTokens} tokens`);
  const moved = botBugs().filter((b: any) => at.has(b) && at.get(b) !== `${b.xd},${b.zd}`).length;
  check(moved >= 5, `bots play during the round (${moved} of ${at.size} moved in 0.9 s)`);
  await until(() => results.length > before, 8000);
  const br = results[results.length - 1];
  check(br?.bots === 10 && br.n === humans + 10 && br.topThieves.every((t: any) => t.name !== "bot" && typeof t.stars === "number"),
    `round result: ${br?.n} bugs incl. ${br?.bots} bots, top thieves humans only (${br?.topThieves.map((t: any) => t.name).join(", ") || "none"})`);
  presenter.send("presenter", { cmd: "botTarget", n: 0 });
  check(await until(() => projState.nBots === 0 && projState.nBugs === humans, 1500), "target 0 removes every bot (1v1 test mode)");
  presenter.send("presenter", { cmd: "botTarget", n: 1e9 });
  await sleep(200);
  check(projState.botTarget === 100, `the target is capped at 100 (${projState.botTarget})`);
  presenter.send("presenter", { cmd: "botTarget", n: 0 });
  await sleep(200);

  // A room disposed mid-round still closes its log with an end line (TEL-1).
  presenter.send("presenter", { cmd: "start", brain: "rules" });
  await sleep(600);
  for (const p of phones) await p.leave();
  await presenter.leave();
  const lastLines = () => readdirSync(join(logDir, day)).flatMap((f) => readFileSync(join(logDir, day, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)));
  check(await until(() => lastLines().some((l) => l.type === "end" && l.disposed === true), 3000), "disposing a room mid-round ends its tick log");
} catch (e) {
  console.error(e);
  failures++;
} finally {
  server.kill();
  fake.server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll smoke checks passed");
process.exit(failures ? 1 : 0);
