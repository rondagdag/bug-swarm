/**
 * Optional 3D view on the phone (#68): a low-poly chase cam that swings behind your bug.
 * Loaded only when the player turns 3D on (dynamic import), so the 2D controller stays as light as before.
 *
 * Pure presentation. It reads the filtered state the server sends a 3D phone (own bug, nearby bugs,
 * Guardian, racks) and reuses the projector's code-built models, so there are no asset files.
 * Perf: no shadows, no post-FX, one light pair, capped at 30 fps, at most 2x device pixels.
 */
import { Engine } from "@babylonjs/core/Engines/engine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { ARENA_HALF, EXIT, RACKS } from "@bugswarm/shared";
// Shared with the projector. Moving these into a shared package is a hardening step (see #68),
// left for after the projector reskin PR lands so the two don't conflict.
import { angleTo, buildBeetleKit, buildTower, buildTowerKit, dressBeetle, disposeBeetle, lightsFor, makeMat, setTowerLights, yawFor, type BeetleParts, type Shape } from "../../projector/src/models.ts";
import { createRobot } from "../../projector/src/robot.ts";
import { goalHeading } from "./chase.ts";
import { outOfTower, towerBlocks } from "./draw.ts";

export interface View3d {
  /** Camera heading (radians, 0 = north/+z, positive turns toward +x). The joystick and arrow use it. */
  heading(): number;
  /** Frames drawn per second over the last second, for the debug corner. */
  fps(): number;
  dispose(): void;
}

const FPS_CAP = 30;
const CAM_BACK = 7, CAM_UP = 6, LOOK_AHEAD = 3.5;
const CAM_UP_OVER = 10.5, CAM_BACK_OVER = 5.5; // when a tower would hide your bug: look down over it
const CAM_LIMIT = ARENA_HALF - 0.6; // the camera stays inside the walls, so it never looks through one

export function createView3d(canvas: HTMLCanvasElement, room: { state: any; sessionId: string }, myColor: () => string): View3d {
  const engine = new Engine(canvas, true, { powerPreference: "low-power", stencil: false, preserveDrawingBuffer: false, antialias: true }, false);
  engine.setHardwareScalingLevel(1 / Math.min(window.devicePixelRatio || 1, 1.5)); // full-screen landscape: 1.5x is sharp enough and much cheaper
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.043, 0.051, 0.071, 1);
  scene.skipPointerMovePicking = true;
  scene.autoClear = true;
  scene.fogMode = Scene.FOGMODE_LINEAR; scene.fogStart = 22; scene.fogEnd = 46; scene.fogColor = new Color3(0.043, 0.051, 0.071);

  const cam = new FreeCamera("chase", new Vector3(0, CAM_UP, -18 - CAM_BACK), scene);
  cam.fov = 1.0; cam.minZ = 0.3; cam.maxZ = 80;
  cam.inputs.clear();

  new HemisphericLight("sky", new Vector3(0, 1, 0), scene).intensity = 0.8;
  const sun = new DirectionalLight("sun", new Vector3(-0.4, -1, 0.6), scene); sun.intensity = 0.6;

  // Arena: floor, grid, edge walls (low, so you see out), exit ring.
  const ground = MeshBuilder.CreateGround("ground", { width: ARENA_HALF * 2, height: ARENA_HALF * 2 }, scene);
  ground.material = makeMat(scene, "ground", "#15181f");
  const lines: Vector3[][] = [];
  for (let v = -ARENA_HALF; v <= ARENA_HALF; v += 4) {
    lines.push([new Vector3(v, 0.01, -ARENA_HALF), new Vector3(v, 0.01, ARENA_HALF)]);
    lines.push([new Vector3(-ARENA_HALF, 0.01, v), new Vector3(ARENA_HALF, 0.01, v)]);
  }
  MeshBuilder.CreateLineSystem("grid", { lines }, scene).color = new Color3(0.16, 0.18, 0.23);
  const wallMat = makeMat(scene, "wall", "#2a3040", 0.2);
  for (const [w, d, x, z] of [[ARENA_HALF * 2, 0.4, 0, ARENA_HALF], [ARENA_HALF * 2, 0.4, 0, -ARENA_HALF], [0.4, ARENA_HALF * 2, ARENA_HALF, 0], [0.4, ARENA_HALF * 2, -ARENA_HALF, 0]]) {
    const m = MeshBuilder.CreateBox("wall", { width: w, depth: d, height: 0.5 }, scene); m.position.set(x, 0.25, z); m.material = wallMat;
  }
  const exit = MeshBuilder.CreateTorus("exit", { diameter: 3, thickness: 0.35, tessellation: 32 }, scene);
  exit.position.set(EXIT.x, 0.2, EXIT.z);
  exit.material = makeMat(scene, "exit", "#009E73", 0.8);

  // Racks: the projector's server towers; lights go dark as tokens are stolen. Red cap while locked.
  const capMat = makeMat(scene, "cap", "#56B4E9", 0.6), lockedMat = makeMat(scene, "locked", "#D55E00", 0.8);
  const kit = buildTowerKit(scene);
  const towers = RACKS.map((r) => {
    const tower = buildTower(scene, kit, r.id, r.x, r.z);
    const cap = MeshBuilder.CreateBox(`${r.id}-cap`, { width: 3.5, depth: 2.3, height: 0.2 }, scene);
    cap.position.set(r.x, 5.4, r.z); cap.material = capMat;
    return { tower, cap, frac: 1, locked: false, tokens: -1, bumpAt: -1e9, fade: 1, x: r.x, z: r.z };
  });

  const robot = createRobot(scene);

  // Bugs: the projector's beetles. Yours gets a ring in your colour and stands a bit taller.
  const beetles = buildBeetleKit(scene);
  const mats = new Map<string, StandardMaterial>();
  const colorMat = (hex: string) => { let m = mats.get(hex); if (!m) { m = makeMat(scene, `c${hex}`, hex || "#888888", 0.25); mats.set(hex, m); } return m; };
  const mine = MeshBuilder.CreateTorus("mine", { diameter: 1.9, thickness: 0.14, tessellation: 32 }, scene);
  mine.position.y = 0.06;
  const mineMat = makeMat(scene, "mine", "#ffffff", 0.9); mine.material = mineMat;
  const chMat = makeMat(scene, "channel", "#F0E442", 0.9);
  type BugView = { mesh: Mesh; parts: BeetleParts; shape: Shape; coin: Mesh; ch: Mesh; yaw: number; px: number; pz: number; speed: number; carrying: boolean; popAt: number };
  const views = new Map<string, BugView>();

  let heading = 0, frames = 0, fps = 0, fpsAt = performance.now(), last = performance.now(), lastFrame = 0;
  const seen = new Set<string>();

  function frame(nowMs: number) {
    const dt = Math.min(0.1, (nowMs - last) / 1000); last = nowMs;
    const ease = 1 - Math.exp(-dt * 12);
    const st = room.state;
    const playing = st?.phase === "playing";
    seen.clear();
    st?.bugs?.forEach((b: any, id: string) => {
      seen.add(id);
      const shape: Shape = (b.shape as Shape) in beetles.emblem ? (b.shape as Shape) : "sphere";
      let v = views.get(id);
      if (!v || v.shape !== shape) {
        if (v) { disposeBeetle(v.parts); v.mesh.dispose(); v.coin.dispose(); v.ch.dispose(); }
        const mesh = beetles.shell.clone(`bug-${id}`)!; mesh.setEnabled(true);
        mesh.position.set(b.xd / 10, 0, b.zd / 10);
        const coin = beetles.coin.clone(`coin-${id}`)!; coin.parent = mesh; coin.position.set(0, 1.5, 0); coin.setEnabled(false);
        // Grab progress: a gold ring that closes in around the bug while it channels at a tower.
        const ch = MeshBuilder.CreateTorus(`ch-${id}`, { diameter: 2.2, thickness: 0.16, tessellation: 28 }, scene);
        ch.material = chMat; ch.position.y = 0.08; ch.setEnabled(false);
        v = { mesh, parts: dressBeetle(beetles, mesh, shape, false), shape, coin, ch, yaw: 0, px: b.xd / 10, pz: b.zd / 10, speed: 0, carrying: !!b.carrying, popAt: -1e9 };
        views.set(id, v);
      }
      v.mesh.material = colorMat(b.color);
      const alive = b.alive !== false;
      v.mesh.setEnabled(alive);
      // No tower collision in the sim (you grab within 1.5 m of the rack's centre, inside the cabinet),
      // so draw the bug at the tower's face where you can see it (draw.ts). Draw-only.
      const face = outOfTower(b.xd / 10, b.zd / 10, RACKS);
      const tx = face ? face.x : b.xd / 10, tz = face ? face.z : b.zd / 10;
      if (Math.hypot(tx - v.mesh.position.x, tz - v.mesh.position.z) > 6) v.mesh.position.set(tx, 0, tz); // respawn: pop, don't slide
      v.mesh.position.x += (tx - v.mesh.position.x) * ease;
      v.mesh.position.z += (tz - v.mesh.position.z) * ease;
      const vx = (v.mesh.position.x - v.px) / Math.max(dt, 1e-3), vz = (v.mesh.position.z - v.pz) / Math.max(dt, 1e-3);
      v.px = v.mesh.position.x; v.pz = v.mesh.position.z;
      v.speed += (Math.hypot(vx, vz) - v.speed) * (1 - Math.exp(-dt * 8));
      if (v.speed > 0.6) v.yaw += angleTo(v.yaw, yawFor(vx, vz)) * (1 - Math.exp(-dt * 12));
      v.mesh.rotation.y = v.yaw;
      const wig = Math.min(1, v.speed / 4) * Math.sin(nowMs / 45 + tx);
      v.parts.legL.rotation.y = 0.35 * wig; v.parts.legR.rotation.y = -0.35 * wig;
      // Grab ring: wide at 0%, snug at 100%.
      const chPct = alive && !b.carrying ? (b.channelPct ?? 0) : 0;
      v.ch.setEnabled(chPct > 0);
      if (chPct > 0) { const k = 1.15 - 0.55 * (chPct / 100); v.ch.position.x = v.mesh.position.x; v.ch.position.z = v.mesh.position.z; v.ch.scaling.set(k, 1, k); }
      // Got one: the coin pops up out of the tower and lands over the bug's head, bouncing.
      if (b.carrying && !v.carrying) v.popAt = nowMs;
      v.carrying = !!b.carrying;
      v.coin.setEnabled(!!b.carrying && alive);
      if (b.carrying) {
        const t = Math.min(1, (nowMs - v.popAt) / 500);
        const mineK = id === room.sessionId ? 1.3 : 1;
        v.coin.position.y = 0.6 + 1.1 * t + 1.2 * Math.sin(Math.PI * t) + 0.12 * Math.sin(nowMs / 160);
        v.coin.scaling.setAll(mineK * (1 + 0.9 * (1 - t)));
        v.coin.rotation.y += dt * (4 + 14 * (1 - t));
      }
      v.mesh.scaling.setAll(id === room.sessionId ? 1.25 : 1);
    });
    for (const [id, v] of views) if (!seen.has(id)) { disposeBeetle(v.parts); v.mesh.dispose(); v.coin.dispose(); v.ch.dispose(); views.delete(id); }

    // Chase cam: swings behind your bug as it moves (chase.ts), eased so it never whips around.
    const me = views.get(room.sessionId);
    if (me) {
      // The camera faces your goal (towers, or the exit while carrying), not your walk: see chase.ts.
      const myBug = room.state?.bugs?.get(room.sessionId);
      heading = goalHeading(heading, !!myBug?.carrying && myBug?.alive !== false, dt);
      const fx = Math.sin(heading), fz = Math.cos(heading);
      const p = me.mesh.position;
      const clamp = (v: number) => Math.max(-CAM_LIMIT, Math.min(CAM_LIMIT, v));
      // A tower between the camera and your bug (e.g. walking out after a grab): fade it to x-ray
      // and lift the camera to look down over it, so you always see yourself and what's ahead.
      const want = { x: clamp(p.x - fx * CAM_BACK), z: clamp(p.z - fz * CAM_BACK) };
      let blocked = false;
      for (const t of towers) {
        const hit = towerBlocks(want, p, t);
        blocked ||= hit;
        t.fade += ((hit ? 0.22 : 1) - t.fade) * (1 - Math.exp(-dt * 10));
        t.tower.cabinet.visibility = t.fade; t.cap.visibility = t.fade;
      }
      over += ((blocked ? 1 : 0) - over) * (1 - Math.exp(-dt * 4));
      const back = CAM_BACK + (CAM_BACK_OVER - CAM_BACK) * over, up = CAM_UP + (CAM_UP_OVER - CAM_UP) * over;
      cam.position.set(clamp(p.x - fx * back), up, clamp(p.z - fz * back));
      cam.setTarget(new Vector3(p.x + fx * LOOK_AHEAD, 0.6, p.z + fz * LOOK_AHEAD));
      mine.setEnabled(me.mesh.isEnabled());
      mine.position.x = p.x; mine.position.z = p.z;
      mineMat.emissiveColor = Color3.FromHexString(myColor() || "#ffffff");
    }

    // Racks and Guardian, the same way the projector reads them.
    const simNow = st?.simNow ?? 0;
    st?.racks?.forEach((r: any, i: number) => {
      const t = towers[i]; if (!t) return;
      t.frac += ((r.tokensStart > 0 ? Math.min(1, Math.max(0.04, r.tokens / r.tokensStart)) : 1) - t.frac) * ease;
      setTowerLights(t.tower, r.tokensStart > 0 ? lightsFor(r.tokens / r.tokensStart) : 20);
      t.locked = playing && simNow < r.firewalledUntil;
      t.cap.material = t.locked ? lockedMat : capMat;
      // A token leaves: the cap jumps, so a steal reads from across the arena.
      if (t.tokens >= 0 && r.tokens < t.tokens) t.bumpAt = nowMs;
      t.tokens = r.tokens;
      const bump = Math.max(0, 1 - (nowMs - t.bumpAt) / 450);
      t.cap.scaling.set(1 + 0.6 * bump, 1 + 2.5 * bump, 1 + 0.6 * bump);
    });
    const g = st?.guardian;
    if (g) {
      robot.update({
        playing, action: String(g.action), threat: String(g.threat), x: g.xd / 10, z: g.zd / 10, zapRadius: g.zapRadius || 0,
        shockRadius: g.shockwaveRadius || 0, shockReady: simNow >= (g.shockwaveReadyAt ?? 0),
        racks: towers.map((t) => ({ locked: t.locked, frac: t.frac })),
      }, nowMs, dt);
      if (g.lastShockwaveAt && g.lastShockwaveAt !== lastShock && lastShock !== -1 && playing) robot.blast(nowMs, g.shockwaveRadius || 6);
      lastShock = g.lastShockwaveAt ?? 0;
    }
    exit.rotation.y += dt * 0.8;
  }
  let lastShock = -1;
  let over = 0; // 0 = normal chase cam, 1 = lifted over a tower

  engine.runRenderLoop(() => {
    const now = performance.now();
    if (now - lastFrame < 1000 / FPS_CAP - 2) return; // 30 fps cap: saves battery and heat
    lastFrame = now;
    frame(now);
    scene.render();
    frames++;
    if (now - fpsAt >= 1000) { fps = frames; frames = 0; fpsAt = now; }
  });
  const onResize = () => engine.resize();
  window.addEventListener("resize", onResize);
  const ro = new ResizeObserver(onResize); ro.observe(canvas);

  return {
    heading: () => heading,
    fps: () => fps,
    dispose() { window.removeEventListener("resize", onResize); ro.disconnect(); engine.stopRenderLoop(); scene.dispose(); engine.dispose(); },
  };
}
