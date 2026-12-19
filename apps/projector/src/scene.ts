/**
 * Babylon.js arena. Reads synced state every frame and eases meshes toward their targets (PJ-2).
 * Positions arrive as int16 decimeters (NET-7): metres = value / 10.
 */
import { Engine } from "@babylonjs/core/Engines/engine";
import { Scene } from "@babylonjs/core/scene";
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import "@babylonjs/core/Rendering/outlineRenderer"; // side effect: enables mesh.renderOutline (spotlight, SOLO-8)
import { ARENA_HALF, EXIT, RACKS, SPOTLIGHT_MAX_HUMANS } from "@bugswarm/shared";
import { fitCamera, reservedBoxes, type Framing } from "./framing.ts";
import { applyHudScale } from "./hud.ts";
import { createFx } from "./fx.ts";
import type { Audio } from "./audio.ts";
import { spread, type Spot } from "./spread.ts";
import { detectEvent, nearestRack, type BugSnap } from "./fx-events.ts";
import { thoughtFor, thoughtText, actionWord, type Thought } from "./thought.ts";
import { buildBeetleKit, buildTower, buildTowerKit, dressBeetle, disposeBeetle, setBeetleTheme, setTowerLights, lightsFor, angleTo, yawFor, TOWER_TOP, type BeetleParts, type Shape } from "./models.ts";
import { createRobot } from "./robot.ts";
import { actionColor, actionTag } from "./actions.ts";
import { createSnow, createTrail } from "./trail.ts";
import { getTheme, onTheme, toggleTheme } from "./theme.ts";
import { RESPAWN_SECONDS, shockWarning } from "@bugswarm/shared";
import { pickLine } from "./voice.ts";

interface View { mesh: Mesh; shape: Shape; token: Mesh; channel: Mesh; halo: Mesh; label: HTMLDivElement | null; lastPing: number; pulseUntil: number; name: string; prev?: BugSnap; spot: Spot; squad: Mesh; rallyUntil: number; hello: number }

export function createScene(canvas: HTMLCanvasElement, audio?: Audio) {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: false });
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.043, 0.051, 0.071, 1);

  // Looking north from behind the exit, so racks sit at the top of the screen.
  const cameraTarget = new Vector3(0, 0, -2.5);
  // A 3/4 view: low enough to see the robot's and towers' sides, high enough to see the whole floor.
  const HOME_ALPHA = -Math.PI / 2, HOME_BETA = 0.72;
  const camera = new ArcRotateCamera("cam", HOME_ALPHA, HOME_BETA, 60, cameraTarget.clone(), scene);
  camera.inputs.clear();
  // Keep the arena (and the spawn line) out from under the HUD panels at any window size.
  // CSS pixels throughout. The HUD scale is set first, so the panels' rects are final when the fit reads them.
  let framing: Framing;
  const frame = () => {
    // Fit from the home angle (the lobby orbit may have the camera elsewhere), then put the orbit back.
    const a = camera.alpha, b = camera.beta;
    camera.alpha = HOME_ALPHA; camera.beta = HOME_BETA;
    const w = window.innerWidth, h = window.innerHeight; applyHudScale(w, h); framing = fitCamera(camera, w, h, reservedBoxes(w, h), cameraTarget);
    camera.alpha = a; camera.beta = b;
  };
  frame();

  // Lobby: the camera slowly orbits and can be dragged; a round snaps it back to the home view. C resets it.
  let autoOrbit = true, dragging = false, lastDrag = -1e9, lastX = 0, lastY = 0, orbitHome = false;
  canvas.addEventListener("pointerdown", (e) => { dragging = true; lastX = e.clientX; lastY = e.clientY; lastDrag = performance.now(); });
  window.addEventListener("pointerup", () => { dragging = false; lastDrag = performance.now(); });
  window.addEventListener("pointermove", (e) => {
    if (!dragging || !orbitFree) return;
    autoOrbit = true; orbitHome = false;
    camera.alpha -= (e.clientX - lastX) * 0.006;
    camera.beta = Math.min(1.25, Math.max(0.35, camera.beta - (e.clientY - lastY) * 0.004));
    lastX = e.clientX; lastY = e.clientY; lastDrag = performance.now();
  });
  window.addEventListener("keydown", (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "c") { orbitHome = true; autoOrbit = false; } // home, and stay there until someone drags
    if (k === "h") toggleTheme();
  });
  let orbitFree = false;
  function orbit(lobby: boolean, now: number, dt: number) {
    orbitFree = lobby;
    const idle = now - lastDrag > 4000;
    if (lobby && autoOrbit && !orbitHome && !dragging && idle) camera.alpha += dt * 0.1;
    if (!lobby || orbitHome) {
      const k = 1 - Math.exp(-dt * 4);
      camera.alpha += angleTo(camera.alpha, HOME_ALPHA) * k;
      camera.beta += (HOME_BETA - camera.beta) * k;
      if (Math.abs(angleTo(camera.alpha, HOME_ALPHA)) < 0.002 && Math.abs(camera.beta - HOME_BETA) < 0.002) orbitHome = false;
    }
  }
  new HemisphericLight("sky", new Vector3(0, 1, 0), scene).intensity = 0.75;
  const sun = new DirectionalLight("sun", new Vector3(-0.4, -1, 0.6), scene);
  sun.intensity = 0.55;

  const mat = (name: string, hex: string, emissive = 0) => {
    const m = new StandardMaterial(name, scene);
    m.diffuseColor = Color3.FromHexString(hex);
    m.emissiveColor = Color3.FromHexString(hex).scale(emissive);
    m.specularColor = new Color3(0.1, 0.1, 0.1);
    return m;
  };

  // Ground + grid lines.
  const ground = MeshBuilder.CreateGround("ground", { width: ARENA_HALF * 2, height: ARENA_HALF * 2 }, scene);
  ground.material = mat("ground", "#15181f");
  const gridPts: Vector3[][] = [];
  for (let v = -ARENA_HALF; v <= ARENA_HALF; v += 4) {
    gridPts.push([new Vector3(v, 0.01, -ARENA_HALF), new Vector3(v, 0.01, ARENA_HALF)]);
    gridPts.push([new Vector3(-ARENA_HALF, 0.01, v), new Vector3(ARENA_HALF, 0.01, v)]);
  }
  const grid = MeshBuilder.CreateLineSystem("grid", { lines: gridPts }, scene);
  grid.color = new Color3(0.16, 0.18, 0.23);

  // Racks are server towers (models.ts): a column of gold token lights goes dark as tokens are stolen.
  // The cap on top glows blue, or red while LOCKED (firewall); robot.ts raises the orange wall.
  const capMat = mat("cap", "#56B4E9", 0.6), lockedMat = mat("locked", "#D55E00", 0.8);
  const towerKit = buildTowerKit(scene);
  const racks = RACKS.map((r) => {
    const tower = buildTower(scene, towerKit, r.id, r.x, r.z);
    const cap = MeshBuilder.CreateBox(`${r.id}-cap`, { width: 3.5, depth: 2.3, height: 0.2 }, scene);
    cap.position.set(r.x, TOWER_TOP + 0.1, r.z);
    cap.material = capMat;
    // Beside the tower, half way up, for the small % label (its front is where the bugs crowd).
    const foot = new Vector3(r.x + 2.3, TOWER_TOP * 0.55, r.z);
    return { tower, cap, foot, frac: 1, label: null as HTMLDivElement | null, pct: null as HTMLDivElement | null, bumpAt: -1e9, arrow: "", locked: false };
  });

  // Exit port.
  const exit = MeshBuilder.CreateTorus("exit", { diameter: 3, thickness: 0.35, tessellation: 40 }, scene);
  exit.position.set(EXIT.x, 0.2, EXIT.z);
  const exitMat = mat("exit", "#009E73", 0.7);
  exit.material = exitMat;
  const exitIdle = Color3.FromHexString("#009E73").scale(0.7), exitHot = Color3.FromHexString("#2bffb0");
  let exitBumpAt = -1e9;

  // Guardian: a toy robot that acts out its move (robot.ts).
  const robot = createRobot(scene);
  const guardian = robot.model.root; // eased toward the synced spot by robot.update()
  let guardianLabel: HTMLDivElement | null = null;
  const bubble = createBubble();

  // Move call-out: a big "🔧 REBOOT" over the robot each time it switches move (at most every 1.2 s,
  // except shockwave and firewall, which always shout), so the room learns the colours.
  const moveEl = document.createElement("div");
  moveEl.className = "movecall"; moveEl.style.display = "none"; document.body.appendChild(moveEl);
  let lastMove = "", lastCall = -1e9, hideCall = 0, lastLine = "";
  function callMove(a: string, now: number, always = false) {
    if (!always && now - lastCall < 1200) return;
    lastCall = now;
    // The move's name, and under it a taunt in the Guardian's voice (voice.ts).
    const tag = document.createElement("div"); tag.textContent = actionTag(a);
    const line = pickLine(a, holiday, lastLine); lastLine = line;
    const say = document.createElement("div"); say.className = "say"; say.textContent = line ? `“${line}”` : "";
    moveEl.replaceChildren(tag, say);
    moveEl.style.color = actionColor(a); moveEl.style.borderColor = actionColor(a);
    moveEl.style.display = "block"; moveEl.classList.remove("go"); void moveEl.offsetWidth; moveEl.classList.add("go");
    clearTimeout(hideCall); hideCall = window.setTimeout(() => { moveEl.style.display = "none"; }, 2200);
  }

  // Shockwave dodge moment (shared shockWarning): a banner while a charged shockwave is likely to fire.
  const warnEl = document.createElement("div");
  warnEl.className = "shockwarn"; warnEl.textContent = "💥 SHOCKWAVE INCOMING!"; warnEl.style.display = "none";
  document.body.appendChild(warnEl);
  let warnUntil = 0, lastWarnSfx = -1e9;

  // Shockwave blast ring (G-13).
  const blast = MeshBuilder.CreateTorus("blast", { diameter: 2, thickness: 0.12, tessellation: 64 }, scene);
  const blastMat = mat("blast", "#F0E442", 1);
  blast.material = blastMat;
  blast.setEnabled(false);
  let lastShock = -1, blastStart = -1, blastRadius = 6;

  const fx = createFx(scene);
  const trail = createTrail(scene);
  const snow = createSnow(scene);
  let wasPlaying = false;
  let shakeNow = Vector3.Zero();

  const haloMat = mat("halo", "#F0E442", 1);
  const channelMat = mat("channel", "#ffffff", 0.9);

  // Bugs are beetles (models.ts): a shell per bug in the player's colour, instanced head, legs and shape emblem.
  const beetles = buildBeetleKit(scene);
  const colorMats = new Map<string, StandardMaterial>();
  const colorMat = (hex: string) => {
    if (!colorMats.has(hex)) colorMats.set(hex, mat(`c-${hex}`, hex || "#ffffff", 0.3));
    return colorMats.get(hex)!;
  };
  /** Per-bug extras kept beside View: instanced parts, facing, zap flip. */
  interface Look { parts: BeetleParts; yaw: number; px: number; pz: number; speed: number; deadAt: number; lastCrumb: number }
  const looks = new Map<string, Look>();

  const views = new Map<string, View>();
  const project = (p: Vector3) =>
    Vector3.Project(p, Matrix.Identity(), scene.getTransformMatrix(), camera.viewport.toGlobal(engine.getRenderWidth(), engine.getRenderHeight()));

  /** Keeps an HTML label over a world position; null text removes it. */
  function placeLabel(el: HTMLDivElement | null, text: string | null, at: Vector3, color: string, below = false): HTMLDivElement | null {
    if (text === null) { el?.remove(); return null; }
    if (!el) { el = document.createElement("div"); el.className = below ? "label tag below" : "label tag"; document.body.appendChild(el); }
    if (el.textContent !== text) el.textContent = text;
    el.style.color = color;
    const p = project(at);
    el.style.left = `${(p.x / engine.getRenderWidth()) * 100}vw`;
    el.style.top = `${(p.y / engine.getRenderHeight()) * 100}vh`;
    return el;
  }

  const toCss = (p: Vector3) => { const s = project(p); const c = engine.getRenderingCanvas()!; return { x: (s.x / engine.getRenderWidth()) * c.clientWidth, y: (s.y / engine.getRenderHeight()) * c.clientHeight }; };

  /** Pickup, delivery and zap juice. Humans get the full show; bots get a smaller one, so 300 bugs stay readable. */
  function onEvent(ev: string, v: View, bug: any) {
    const at = v.mesh.position.clone();
    const human = !bug.bot;
    if (ev === "pickup") {
      const i = nearestRack(at.x, at.z), rk = racks[i];
      rk.bumpAt = performance.now(); rk.arrow = "▼";
      fx.fly(rk.cap.position, at.add(new Vector3(0, 1.5, 0)), human ? 320 : 220);
      fx.burst(rk.cap.position, "gold", human ? 12 : 4, 5);
      if (human) fx.pop(at.add(new Vector3(0, 0, -1.6)), "GOT ONE!", "#F0E442", toCss);
      audio?.play("pickup", { quiet: !human });
      if (holiday) audio?.play("bells", { quiet: !human });
    } else if (ev === "deliver") {
      fx.fly(at.add(new Vector3(0, 1.5, 0)), new Vector3(EXIT.x, 0.4, EXIT.z), 240, () => {
        exitBumpAt = performance.now();
        audio?.play("deliver", { quiet: !human });
        if (holiday) audio?.play("bells");
        fx.burst(new Vector3(EXIT.x, 0.6, EXIT.z), "gold", human ? 22 : 8, 8);
        fx.ring(new Vector3(EXIT.x, 0, EXIT.z), human ? 5 : 3, "green", 550);
      });
      fx.pop(new Vector3(EXIT.x, 4.5, EXIT.z), human ? `+1 ${bug.name}` : "+1", human ? bug.color : "#F0E442", toCss);
    } else {
      fx.burst(at.add(new Vector3(0, 0.5, 0)), "spark", human ? 14 : 6, 7);
      audio?.play("zap", { quiet: !human });
      fx.ring(at, 1.6, "spark", 350);
      if (human) fx.shake(0.25);
      if (ev === "zapDrop") {
        // The dropped token goes back to the nearest rack (G-9): show it fly home.
        const i = nearestRack(at.x, at.z), rk = racks[i];
        fx.fly(at.add(new Vector3(0, 1.5, 0)), rk.cap.position, 650, () => { rk.bumpAt = performance.now(); rk.arrow = "▲"; });
      }
    }
  }

  // ---------- skins (theme.ts): classic data center, or Glitches of Christmas ----------
  const exitClassic = { idle: exitIdle.clone(), hot: exitHot.clone() };
  let holiday = false;
  onTheme((t) => {
    holiday = t === "holiday";
    scene.clearColor = holiday ? new Color4(0.03, 0.05, 0.11, 1) : new Color4(0.043, 0.051, 0.071, 1);
    (ground.material as StandardMaterial).diffuseColor = Color3.FromHexString(holiday ? "#2b3a55" : "#15181f");
    grid.color = holiday ? new Color3(0.36, 0.45, 0.6) : new Color3(0.16, 0.18, 0.23);
    snow.setEnabled(holiday);
    trail.setHoliday(holiday);
    robot.setHoliday(holiday);
    for (const rk of racks) { rk.tower.cabinet.setEnabled(!holiday); rk.tower.presents.setEnabled(holiday); }
    exitIdle.copyFrom(holiday ? Color3.FromHexString("#C8102E").scale(0.7) : exitClassic.idle);
    exitHot.copyFrom(holiday ? Color3.FromHexString("#ff5a6e") : exitClassic.hot);
    for (const [id, v] of views) {
      const lk = looks.get(id); if (lk) setBeetleTheme(lk.parts, holiday);
      v.token.isVisible = !holiday; v.token.getChildMeshes()[0]?.setEnabled(holiday);
    }
  });

  const HELLO_MS = 4000;
  let primed = false; // bugs already there when the projector (re)loads don't wave
  let lastReplay = false; // bugs that reappear going into or out of a replay don't wave either
  function sync(state: any, dtSec: number, nowMs: number) {
    const seen = new Set<string>();
    const replaySwitch = !!state?.replay || lastReplay;
    lastReplay = !!state?.replay;
    const playing = state?.phase === "playing";
    let anyCarrier = false;
    const crowd: Spot[] = [];
    const ease = 1 - Math.exp(-dtSec * 14);
    // Spotlight (SOLO-8): with only a few humans among bots, outline them and keep their names up.
    let humans = 0;
    state?.bugs?.forEach((b: any) => { if (!b.bot) humans++; });
    const spotlight = humans > 0 && humans <= SPOTLIGHT_MAX_HUMANS && humans < (state?.bugs?.size ?? 0);
    state?.bugs?.forEach((bug: any, id: string) => {
      seen.add(id);
      let v = views.get(id);
      const shape = (bug.shape as Shape) in beetles.emblem ? (bug.shape as Shape) : "sphere";
      if (!v || v.shape !== shape) {
        // New bug, or a reroll changed its shape: (re)build the beetle where the old one stood.
        // The shell is the bug's mesh; head, legs and the shape emblem on its back hang off it.
        const mesh = beetles.shell.clone(`bug-${id}`)!;
        mesh.setEnabled(true);
        const old = looks.get(id);
        if (old) disposeBeetle(old.parts);
        looks.set(id, { parts: dressBeetle(beetles, mesh, shape, getTheme() === "holiday"), yaw: 0, px: bug.xd / 10, pz: bug.zd / 10, speed: 0, deadAt: 0, lastCrumb: 0 });
        if (v) { mesh.position.copyFrom(v.mesh.position); v.mesh.dispose(); v.mesh = mesh; v.shape = shape; }
        else {
          mesh.position.set(bug.xd / 10, 0, bug.zd / 10);
          // A spinning gold coin held over its head (a wrapped present in the holiday skin) and a ground halo.
          const token = beetles.coin.clone(`tok-${id}`)!;
          const gift = beetles.gift.clone(`gift-${id}`)!; gift.parent = token;
          gift.setEnabled(getTheme() === "holiday"); token.isVisible = getTheme() !== "holiday";
          token.setEnabled(false);
          const channel = MeshBuilder.CreateTorus(`ch-${id}`, { diameter: 1.4, thickness: 0.08, tessellation: 24 }, scene);
          channel.material = channelMat; channel.setEnabled(false);
          const halo = MeshBuilder.CreateTorus(`halo-${id}`, { diameter: 1.7, thickness: 0.12, tessellation: 24 }, scene);
          halo.material = haloMat; halo.setEnabled(false); halo.isPickable = false;
          // Rally: a ring in the leader's colour under each bot in their squad.
          const squad = MeshBuilder.CreateTorus(`sq-${id}`, { diameter: 1.25, thickness: 0.16, tessellation: 20 }, scene);
          squad.setEnabled(false); squad.isPickable = false;
          // "That's you!": a phone that joins after the first frame waves for 4 s, so the new player spots their bug.
          const hello = primed && !bug.bot && !replaySwitch ? nowMs + HELLO_MS : 0;
          v = { mesh, shape, token, channel, halo, label: null, lastPing: bug.pingUntil, pulseUntil: hello, hello, name: bug.name, spot: { x: 0, z: 0, r: 0.45, ox: 0, oz: 0 }, squad, rallyUntil: bug.rallyUntil ?? 0 };
          views.set(id, v);
        }
      }
      v.mesh.material = colorMat(bug.color);
      v.name = bug.name;
      const tx = bug.xd / 10, tz = bug.zd / 10;
      // Drawn a little apart from overlapping bugs (spread.ts); the true spot is tx, tz.
      v.spot.x = tx; v.spot.z = tz; v.spot.r = (bug.bot ? 0.36 : 0.48) * (bug.carrying ? 1.6 : 1); // carriers make room for their halo
      if (bug.alive !== false) crowd.push(v.spot); else { v.spot.ox = 0; v.spot.oz = 0; }
      const look = looks.get(id)!;
      const alive = bug.alive !== false;
      if (alive) {
        // Back from a zap: pop up at the spawn line instead of sliding across the arena.
        if (look.deadAt) { v.mesh.position.x = tx; v.mesh.position.z = tz; look.deadAt = 0; v.mesh.rotation.z = 0; v.mesh.position.y = 0; }
        v.mesh.position.x += (tx + v.spot.ox - v.mesh.position.x) * ease;
        v.mesh.position.z += (tz + v.spot.oz - v.mesh.position.z) * ease;
      } else if (!look.deadAt) look.deadAt = nowMs;
      // Face where it is walking; legs scuttle with speed.
      const vx = (v.mesh.position.x - look.px) / Math.max(dtSec, 1e-3), vz = (v.mesh.position.z - look.pz) / Math.max(dtSec, 1e-3);
      look.px = v.mesh.position.x; look.pz = v.mesh.position.z;
      look.speed += (Math.hypot(vx, vz) - look.speed) * (1 - Math.exp(-dtSec * 8));
      if (alive && look.speed > 0.6) look.yaw += angleTo(look.yaw, yawFor(vx, vz)) * (1 - Math.exp(-dtSec * 12));
      v.mesh.rotation.y = look.yaw;
      const wig = Math.min(1, look.speed / 4) * Math.sin(nowMs / 45 + v.spot.x);
      look.parts.legL.rotation.y = 0.35 * wig; look.parts.legR.rotation.y = -0.35 * wig;
      // Zapped: flips onto its back, sparks, and shrinks away until it respawns (RESPAWN_SECONDS).
      const deadFor = look.deadAt ? (nowMs - look.deadAt) / 1000 : 0;
      v.mesh.setEnabled(alive || deadFor < RESPAWN_SECONDS);
      if (!alive) {
        const flip = Math.min(1, deadFor / 0.25);
        v.mesh.rotation.z = Math.PI * flip;
        v.mesh.position.y = 0.85 * flip + (deadFor < 0.4 ? Math.sin((deadFor / 0.4) * Math.PI) * 0.8 : 0);
        look.parts.legL.rotation.y = 0.6 * Math.sin(nowMs / 30); look.parts.legR.rotation.y = -look.parts.legL.rotation.y; // legs kick
        if (deadFor < 1.5 && Math.floor(deadFor * 3) !== Math.floor((deadFor - dtSec) * 3) && !bug.bot) fx.burst(v.mesh.position, "spark", 3, 3);
      }
      const carrying = alive && !!bug.carrying;
      v.token.setEnabled(carrying);
      v.halo.setEnabled(carrying);
      if (carrying) {
        anyCarrier = true;
        const k = bug.bot ? 0.75 : 1;
        // Held up over its head, spinning, with a gold trail of crumbs back toward the tower.
        v.token.position.set(v.mesh.position.x, 1.6 * k + 0.12 * Math.sin(nowMs / 160), v.mesh.position.z);
        v.token.rotation.y = 0.6 * Math.sin(nowMs / 300 + v.spot.x); // wobble, never edge-on to the room
        v.token.scaling.setAll(k);
        v.halo.position.set(v.mesh.position.x, 0.06, v.mesh.position.z);
        v.halo.scaling.setAll(k * (1 + 0.12 * Math.sin(nowMs / 120)));
        if (nowMs - look.lastCrumb > (bug.bot ? 170 : 85) && look.speed > 0.5) { trail.drop(v.mesh.position.x, v.mesh.position.z, k, nowMs); look.lastCrumb = nowMs; }
      }

      // Game-feel events (fx-events.ts): only between two "playing" frames, so a round reset is quiet.
      const snap: BugSnap = { alive: bug.alive !== false, carrying: !!bug.carrying, x: tx, z: tz };
      const ev = playing && wasPlaying ? detectEvent(v.prev, snap) : null;
      v.prev = snap;
      if (ev) onEvent(ev, v, bug);

      // Rally: the leader shouts, and the squad wears the leader's colour.
      if ((bug.rallyUntil ?? 0) !== v.rallyUntil) {
        if (playing && bug.rallyUntil > 0) {
          fx.pop(v.mesh.position.add(new Vector3(0, 0, -1.6)), "RALLY!", bug.color, toCss);
          fx.ring(v.mesh.position, 6, "gold", 600);
          audio?.play("rally");
        }
        v.rallyUntil = bug.rallyUntil ?? 0;
      }
      const lead = bug.leader ? state.bugs.get(bug.leader) : null;
      v.squad.setEnabled(!!lead && bug.alive !== false);
      if (lead && bug.alive !== false) {
        v.squad.material = colorMat(lead.color);
        v.squad.position.set(v.mesh.position.x, 0.08, v.mesh.position.z);
      }
      const ch = bug.alive !== false && bug.channelPct > 0;
      v.channel.setEnabled(ch);
      if (ch) { v.channel.position.set(v.mesh.position.x, 0.05, v.mesh.position.z); v.channel.scaling.setAll(0.3 + 0.7 * (bug.channelPct / 100)); }

      // Ping (NET-9): a changed pingUntil means "show me" for 1.5 s.
      if (bug.pingUntil !== v.lastPing) { v.lastPing = bug.pingUntil; v.pulseUntil = nowMs + 1500; }
      const pulsing = nowMs < v.pulseUntil;
      const base = bug.bot ? 0.85 : 1.25; // bots: grey and smaller (SOLO-2)
      const shrink = alive ? 1 : Math.max(0.2, 1 - deadFor / RESPAWN_SECONDS);
      const s = (pulsing ? 1.6 + 0.5 * Math.sin(nowMs / 70) : base) * shrink;
      v.mesh.scaling.setAll(s);
      // The replay's hero (highlights.ts) gets the same outline and name tag.
      const lit = (spotlight && !bug.bot || !!bug.hero) && bug.alive !== false;
      if (v.mesh.renderOutline !== lit) {
        v.mesh.renderOutline = lit;
        v.mesh.outlineColor = Color3.White();
        v.mesh.outlineWidth = 0.08;
      }
      if (pulsing || lit) {
        if (!v.label) { v.label = document.createElement("div"); v.label.className = "label"; document.body.appendChild(v.label); }
        v.label.textContent = nowMs < v.hello ? `👋 ${v.name}` : v.name || "bot";
        v.label.style.color = bug.color;
        const p = project(v.mesh.position);
        v.label.style.left = `${(p.x / engine.getRenderWidth()) * 100}vw`;
        v.label.style.top = `${(p.y / engine.getRenderHeight()) * 100}vh`;
      } else if (v.label) { v.label.remove(); v.label = null; }
    });
    spread(crowd, dtSec);
    if (state?.bugs) primed = true;
    for (const [id, v] of views) if (!seen.has(id)) { const lk = looks.get(id); if (lk) disposeBeetle(lk.parts); looks.delete(id); v.mesh.dispose(); v.token.dispose(); v.channel.dispose(); v.halo.dispose(); v.squad.dispose(); v.label?.remove(); views.delete(id); }

    const simNow = state?.simNow ?? 0;
    state?.racks?.forEach((r: any, i: number) => {
      const rk = racks[i];
      if (!rk) return;
      // A zapped carrier's token goes to the nearest rack (G-9), which can push it past its start: cap at full.
      const target = r.tokensStart > 0 ? Math.min(1, Math.max(0.04, r.tokens / r.tokensStart)) : 1;
      rk.frac += (target - rk.frac) * ease;
      setTowerLights(rk.tower, r.tokensStart > 0 ? lightsFor(r.tokens / r.tokensStart) : 20);
      const locked = playing && simNow < r.firewalledUntil;
      if (locked && !rk.locked) audio?.play("firewall");
      rk.locked = locked;
      rk.cap.material = locked ? lockedMat : capMat;
      rk.cap.setEnabled(!holiday || locked); // the presents wear a bow instead
      // A pickup (or a token coming home) bounces the cap and flashes an arrow by the count.
      const bump = Math.max(0, 1 - (nowMs - rk.bumpAt) / 450);
      rk.cap.scaling.set(1 + 0.6 * bump, 1 + 2 * bump, 1 + 0.6 * bump);
      const arrow = bump > 0 ? ` ${rk.arrow}` : "";
      rk.label = placeLabel(rk.label, locked ? "LOCKED" : playing ? `${r.tokens}${arrow}` : null, rk.cap.position,
        locked ? "#D55E00" : bump > 0 ? "#F0E442" : "#f4f4f5");
      // Small % left under the tower, for narrating ("this one's at 40%, time to reboot…").
      const left = r.tokensStart > 0 ? Math.round((100 * r.tokens) / r.tokensStart) : 100;
      rk.pct = placeLabel(rk.pct, playing ? `${Math.min(100, left)}%` : null, rk.foot, left < 40 ? "#FF8C1A" : "#c9ced8");
      if (rk.pct) rk.pct.classList.add("pct");
    });

    const g = state?.guardian;
    if (g) {
      // Shockwave warning: live bugs inside its true reach, and whether Decision rates it the top move.
      const shockReady = (state?.simNow ?? 0) >= (g.shockwaveReadyAt ?? 0), sr = g.shockwaveRadius || 0;
      let inReach = 0;
      if (playing && shockReady) state.bugs?.forEach((b: any) => { if (b.alive !== false && Math.hypot(b.xd / 10 - g.xd / 10, b.zd / 10 - g.zd / 10) <= sr) inReach++; });
      const leading = state.scoresKind === "probs" && g.pShockwave > 0 && g.pShockwave >= Math.max(g.pHunt, g.pGuard, g.pFirewall, g.pReboot);
      const warn = playing && shockWarning(inReach, state.nBugs ?? state.bugs?.size ?? 0, shockReady, leading);
      if (warn) warnUntil = nowMs + 400; // a little hold, so it doesn't flicker on the edge
      const warning = nowMs < warnUntil && playing;
      if (warning && warnEl.style.display === "none") { warnEl.style.display = "block"; if (nowMs - lastWarnSfx > 1500) { lastWarnSfx = nowMs; audio?.play("warn"); } }
      if (!warning && warnEl.style.display !== "none") warnEl.style.display = "none";
      if (warning) { const p = project(guardian.position.add(new Vector3(0, 0, -(sr + 1.5)))); warnEl.style.left = `${(p.x / engine.getRenderWidth()) * 100}vw`; warnEl.style.top = `${(p.y / engine.getRenderHeight()) * 100}vh`; }
      robot.update({ playing, action: String(g.action), threat: String(g.threat), x: g.xd / 10, z: g.zd / 10, zapRadius: g.zapRadius || 0,
        shockRadius: sr, shockReady, shockWarn: warning,
        racks: racks.map((rk) => ({ locked: rk.locked, frac: rk.frac })) }, nowMs, dtSec);
      // Under the Guardian's feet (the robot stands on the ground): above it would collide with the token count of the rack it guards.
      const feet = guardian.position.clone();
      guardianLabel = placeLabel(guardianLabel, playing ? actionTag(String(g.action)) : null, feet, actionColor(String(g.action)), true);
      if (playing && wasPlaying && String(g.action) !== lastMove) callMove(String(g.action), nowMs, g.action === "firewall");
      lastMove = playing ? String(g.action) : "";
      if (moveEl.style.display !== "none") { const p = project(guardian.position.add(new Vector3(0, 7, 0))); moveEl.style.left = `${(p.x / engine.getRenderWidth()) * 100}vw`; moveEl.style.top = `${(p.y / engine.getRenderHeight()) * 100}vh`; }
      bubble.update(playing ? thoughtFor({ brain: state.brain, brainSource: state.brainSource, scoresKind: state.scoresKind, guardian: g }) : null);
      if (playing) bubble.place(project(feet), engine.getRenderWidth(), engine.getRenderHeight());
      if (g.lastShockwaveAt !== lastShock) {
        // Only between two "playing" frames: switching to or from a replay changes it without a blast.
        if (g.lastShockwaveAt > 0 && lastShock !== -1 && playing && wasPlaying) { blastStart = nowMs; blastRadius = g.shockwaveRadius || 6; fx.shake(1.1); audio?.play("shockwave"); robot.blast(nowMs, blastRadius);
          fx.burst(guardian.position.add(new Vector3(0, 2, 0)), "gold", 24, 10); callMove("shockwave", nowMs, true); warnUntil = 0; }
        lastShock = g.lastShockwaveAt;
      }
    }
    const age = (nowMs - blastStart) / 600;
    blast.setEnabled(blastStart > 0 && age < 1);
    if (blastStart > 0 && age < 1) {
      blast.position.set(guardian.position.x, 0.3, guardian.position.z);
      blast.scaling.setAll(Math.max(0.05, age * blastRadius));
      blastMat.alpha = 1 - age;
    }
    trail.update(nowMs);
    snow.update(dtSec);
    orbit(!state?.phase || state.phase === "lobby", nowMs, dtSec);

    // The exit wakes up while anyone carries, and bounces on each delivery.
    exit.rotation.y += dtSec * (anyCarrier ? 2.4 : 0.8);
    const eb = Math.max(0, 1 - (nowMs - exitBumpAt) / 400);
    exit.scaling.setAll(1 + 0.45 * eb + (anyCarrier ? 0.06 * Math.sin(nowMs / 140) : 0));
    exitMat.emissiveColor = anyCarrier || eb > 0 ? exitHot : exitIdle;

    wasPlaying = playing;
    camera.target.subtractInPlace(shakeNow);
    shakeNow = fx.update(nowMs, dtSec);
    camera.target.addInPlace(shakeNow);
  }

  /**
   * The Guardian's thought bubble (thought.ts), under its action tag: the racks sit up-screen of where the
   * Guardian guards, so this clears their token counts. It flips above the Guardian when the Guardian is low on screen.
   */
  function createBubble() {
    const el = document.createElement("div");
    el.className = "thought";
    el.setAttribute("role", "status");
    el.style.display = "none";
    document.body.appendChild(el);
    let key = "", pick = "";
    return {
      update(t: Thought | null) {
        el.style.display = t ? "block" : "none";
        if (!t) { key = ""; pick = ""; return; }
        const k = t.head + "|" + t.rows.map((r) => `${r.action}${r.pct}${r.chosen ? "*" : ""}`).join(",");
        if (k === key) return;
        key = k;
        el.dataset.mood = t.mood;
        const chosen = t.rows.find((r) => r.chosen)?.action;
        el.style.borderColor = chosen && t.mood !== "torn" ? actionColor(chosen) : "";
        const head = document.createElement("div");
        head.className = "head"; head.textContent = t.head;
        const rows = t.rows.map((r) => {
          const row = document.createElement("div");
          row.className = "row" + (r.chosen ? " chosen" : "");
          const name = document.createElement("span"); name.className = "name"; name.textContent = r.chosen ? actionWord(r.action) : r.action;
          const bar = document.createElement("span"); bar.className = "bar"; const fill = document.createElement("i"); fill.style.width = `${r.pct}%`; bar.append(fill);
          // Same colour as the robot's move telegraph (actions.ts), so the bubble and the arena teach each other.
          fill.style.background = actionColor(r.action); if (r.chosen) name.style.color = actionColor(r.action);
          const pct = document.createElement("span"); pct.className = "pct"; pct.textContent = `${r.pct}%`;
          row.append(name, bar, pct);
          return row;
        });
        el.replaceChildren(head, ...rows);
        el.setAttribute("aria-label", "Guardian thinks: " + thoughtText(t));
        // A changed mind gets a little bounce, so the crowd sees the AI switch plans.
        const now = t.rows.find((r) => r.chosen)?.action ?? t.head;
        if (pick && now !== pick) { el.classList.remove("flip"); void el.offsetWidth; el.classList.add("flip"); }
        pick = now;
      },
      place(p: Vector3, w: number, h: number) {
        el.classList.toggle("up", p.y / h > 0.62);
        el.style.left = `${(p.x / w) * 100}vw`;
        el.style.top = `${(p.y / h) * 100}vh`;
      },
    };
  }

  return {
    /** For the ?debug e2e hook: screen position of a ground point, and the current framing. */
    debug: {
      project: (x: number, y: number, z: number) => { const p = project(new Vector3(x, y, z)); return [p.x, p.y]; },
      framing: () => framing,
    },
    run(getState: () => any) {
      engine.runRenderLoop(() => {
        sync(getState(), engine.getDeltaTime() / 1000, performance.now());
        scene.render();
      });
      let refit = 0; // the fit takes up to ~150 ms, so wait for a window drag to settle
      window.addEventListener("resize", () => { engine.resize(); applyHudScale(); clearTimeout(refit); refit = window.setTimeout(() => { frame(); camera.target.addInPlace(shakeNow); }, 150); }); // re-fit resets the target; keep the shake balanced
    },
  };
}
