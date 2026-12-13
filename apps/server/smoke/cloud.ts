/**
 * Cloud check (issues #12, #13): points the SDK at a deployed server and checks it over HTTPS/WSS.
 *  1. /health answers over HTTPS
 *  2. a presenter can open a room over WSS and gets a same-origin join link
 *  3. two phones join with that link and move their bugs; reports input -> projector delay
 *  4. optional: holds the sockets open for HOLD_S seconds with an idle phone, to catch proxy idle cut-offs
 *
 * Run: BASE=https://<app>.azurecontainerapps.io ADMIN_KEY=<key> npm run cloud-check --workspace @bugswarm/server
 *      add HOLD_S=300 for the long-hold check. Creates its own room and leaves it when done.
 */
import { Client, type Room } from "@colyseus/sdk";

const BASE = (process.env.BASE ?? "").replace(/\/+$/, "");
const KEY = process.env.ADMIN_KEY ?? "";
const HOLD_S = Number(process.env.HOLD_S ?? 0);
if (!BASE || !KEY) { console.error("Set BASE and ADMIN_KEY."); process.exit(2); }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok: boolean, label: string) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failures++; };

// 1. HTTPS health
const health = await fetch(`${BASE}/health`).then((r) => r.json()).catch((e) => ({ error: String(e) }));
check((health as any).ok === true, `GET ${BASE}/health -> ${JSON.stringify(health)}`);
if (BASE.startsWith("https://")) {
  const plain = await fetch(BASE.replace("https://", "http://") + "/health", { redirect: "manual" }).catch(() => null);
  check(!plain || [301, 302, 307, 308].includes(plain.status), `plain HTTP redirects to HTTPS (status ${plain?.status ?? "refused"})`);
}

// 2. Presenter over WSS
const rooms: Room[] = [];
try {
  const presenter = await new Client(BASE).create("arena", { role: "presenter", key: KEY });
  rooms.push(presenter);
  const lobby: any = await new Promise((res) => presenter.onMessage("lobby", res));
  const join = new URL(lobby.joinPath, BASE);
  check(join.origin === new URL(BASE).origin, `join link is same-origin: ${join.origin} (room code ${lobby.roomCode})`);
  const roomId = join.searchParams.get("r")!, token = join.searchParams.get("j")!;
  presenter.send("presenter", { cmd: "botTarget", n: 0 });

  // 3. Two phones move
  const phones: Room[] = [];
  for (let i = 0; i < 2; i++) {
    const r = await new Client(BASE).joinById(roomId, { role: "bug", token });
    r.onMessage("*", () => {});
    phones.push(r); rooms.push(r);
  }
  await sleep(800);
  const st: any = presenter.state;
  check(st?.bugs?.size >= 2, `projector sees both phones (${st?.bugs?.size} bugs)`);
  const delays: number[] = [];
  for (const [i, p] of phones.entries()) {
    const bug = st.bugs.get(p.sessionId);
    const z0 = bug?.zd;
    const t0 = performance.now();
    p.send("input", { dx: 0, dz: i ? 1 : -1 });
    while (bug && bug.zd === z0 && performance.now() - t0 < 3000) await sleep(5);
    const ms = performance.now() - t0;
    p.send("input", { dx: 0, dz: 0 });
    check(!!bug && bug.zd !== z0, `phone ${i + 1} moved its bug (input -> projector ${Math.round(ms)} ms)`);
    delays.push(ms);
  }
  console.log(`INFO  input -> projector delay from here: ${delays.map((d) => Math.round(d)).join(", ")} ms (includes one server tick)`);

  // 4. Long hold
  if (HOLD_S > 0) {
    console.log(`INFO  holding for ${HOLD_S}s; phone 1 sends nothing, phone 2 nudges every 10 s`);
    let dropped = "";
    phones.forEach((p, i) => p.onLeave((code) => { dropped ||= `phone ${i + 1} left with code ${code}`; }));
    presenter.onLeave((code) => { dropped ||= `presenter left with code ${code}`; });
    for (let t = 0; t < HOLD_S && !dropped; t += 10) { phones[1].send("input", { dx: (t / 10) % 2 ? 0.2 : -0.2, dz: 0 }); await sleep(10_000); }
    check(!dropped, `all sockets stayed open for ${HOLD_S}s${dropped ? `: ${dropped}` : ""}`);
  }
} catch (e) {
  check(false, `room flow over WSS: ${String((e as Error)?.message ?? e)}`);
} finally {
  await Promise.all(rooms.map((r) => r.leave().catch(() => {})));
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll cloud checks passed");
process.exit(failures ? 1 : 0);
