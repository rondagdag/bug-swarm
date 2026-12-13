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

type Shape = "sphere" | "cube" | "cone" | "ring";
interface View { mesh: Mesh; shape: Shape; token: Mesh; channel: Mesh; halo: Mesh; label: HTMLDivElement | null; lastPing: number; pulseUntil: number; name: string; prev?: BugSnap; spot: Spot; squad: Mesh; rallyUntil: number; hello: number }

export function createScene(canvas: HTMLCanvasElement, audio?: Audio) {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: false });
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.043, 0.051, 0.071, 1);

  // Looking north from behind the exit, so racks sit at the top of the screen.
  const cameraTarget = new Vector3(0, 0, -2.5);
  const camera = new ArcRotateCamera("cam", -Math.PI / 2, 0.62, 60, cameraTarget.clone(), scene);
  camera.inputs.clear();
  // Keep the arena (and the spawn line) out from under the HUD panels at any window size.
  // CSS pixels throughout. The HUD scale is set first, so the panels' rects are final when the fit reads them.
  let framing: Framing;
  const frame = () => { const w = window.innerWidth, h = window.innerHeight; applyHudScale(w, h); framing = fitCamera(camera, w, h, reservedBoxes(w, h), cameraTarget); };
  frame();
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

  // Racks: the box height shows tokens left; the cap glows blue, or red while LOCKED (firewall).
  const RACK_H = 3.2;
  const rackMat = mat("rack", "#3f4654"), capMat = mat("cap", "#56B4E9", 0.6), lockedMat = mat("locked", "#D55E00", 0.8);
  const racks = RACKS.map((r) => {
    const box = MeshBuilder.CreateBox(r.id, { width: 2.4, depth: 1.4, height: RACK_H }, scene);
    box.position.set(r.x, RACK_H / 2, r.z);
    box.material = rackMat;
    const cap = MeshBuilder.CreateBox(`${r.id}-cap`, { width: 2.5, depth: 1.5, height: 0.15 }, scene);
    cap.position.set(r.x, RACK_H + 0.05, r.z);
    cap.material = capMat;
    return { box, cap, frac: 1, label: null as HTMLDivElement | null, bumpAt: -1e9, arrow: "", locked: false };
  });

  // Exit port.
  const exit = MeshBuilder.CreateTorus("exit", { diameter: 3, thickness: 0.35, tessellation: 40 }, scene);
  exit.position.set(EXIT.x, 0.2, EXIT.z);
  const exitMat = mat("exit", "#009E73", 0.7);
  exit.material = exitMat;
  const exitIdle = Color3.FromHexString("#009E73").scale(0.7), exitHot = Color3.FromHexString("#2bffb0");
  let exitBumpAt = -1e9;

  // Guardian (placeholder body; actions arrive in Phase 2).
  const guardian = MeshBuilder.CreateCylinder("guardian", { height: 2.6, diameterTop: 1.6, diameterBottom: 2.4, tessellation: 8 }, scene);
  guardian.position.set(0, 1.3, 4);
  const threatMats: Record<string, StandardMaterial> = {
    low: mat("g-low", "#0072B2", 0.25), medium: mat("g-med", "#E69F00", 0.3), high: mat("g-high", "#D55E00", 0.45),
  };
  guardian.material = threatMats.low;
  let guardianLabel: HTMLDivElement | null = null;
  const bubble = createBubble();

  // Shockwave blast ring (G-13).
  const blast = MeshBuilder.CreateTorus("blast", { diameter: 2, thickness: 0.12, tessellation: 64 }, scene);
  const blastMat = mat("blast", "#F0E442", 1);
  blast.material = blastMat;
  blast.setEnabled(false);
  let lastShock = -1, blastStart = -1, blastRadius = 6;

  // Zap range on the floor (G-9): a faint red disc under the Guardian, so dodging is readable.
  const zapDisc = MeshBuilder.CreateDisc("zapDisc", { radius: 1, tessellation: 48 }, scene);
  zapDisc.rotation.x = Math.PI / 2;
  const zapDiscMat = mat("zapDisc", "#D55E00", 0.6);
  zapDiscMat.alpha = 0.22;
  zapDisc.material = zapDiscMat;
  const zapEdge = MeshBuilder.CreateTorus("zapEdge", { diameter: 2, thickness: 0.1, tessellation: 64 }, scene);
  zapEdge.material = mat("zapEdge", "#D55E00", 0.9);
  zapDisc.isPickable = zapEdge.isPickable = false;

  const fx = createFx(scene);
  let wasPlaying = false;
  let shakeNow = Vector3.Zero();

  const tokenMat = mat("token", "#F0E442", 0.9);
  const haloMat = mat("halo", "#F0E442", 1);
  const channelMat = mat("channel", "#ffffff", 0.9);

  // Bug templates per shape, materials per color.
  const templates: Record<Shape, Mesh> = {
    sphere: MeshBuilder.CreateSphere("t-sphere", { diameter: 0.9, segments: 8 }, scene),
    cube: MeshBuilder.CreateBox("t-cube", { size: 0.8 }, scene),
    cone: MeshBuilder.CreateCylinder("t-cone", { height: 1, diameterTop: 0, diameterBottom: 0.95, tessellation: 10 }, scene),
    ring: MeshBuilder.CreateTorus("t-ring", { diameter: 0.9, thickness: 0.28, tessellation: 16 }, scene),
  };
  for (const t of Object.values(templates)) t.setEnabled(false);
  const colorMats = new Map<string, StandardMaterial>();
  const colorMat = (hex: string) => {
    if (!colorMats.has(hex)) colorMats.set(hex, mat(`c-${hex}`, hex || "#ffffff", 0.35));
    return colorMats.get(hex)!;
  };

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
    } else if (ev === "deliver") {
      fx.fly(at.add(new Vector3(0, 1.5, 0)), new Vector3(EXIT.x, 0.4, EXIT.z), 240, () => {
        exitBumpAt = performance.now();
        audio?.play("deliver", { quiet: !human });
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
      const shape = (bug.shape as Shape) in templates ? (bug.shape as Shape) : "sphere";
      if (!v || v.shape !== shape) {
        // New bug, or a reroll changed its shape: (re)build the mesh where the old one stood.
        const mesh = templates[shape].clone(`bug-${id}`)!;
        mesh.setEnabled(true);
        if (v) { mesh.position.copyFrom(v.mesh.position); v.mesh.dispose(); v.mesh = mesh; v.shape = shape; }
        else {
          mesh.position.set(bug.xd / 10, 0.5, bug.zd / 10);
          // A big, bobbing gold orb and a ground halo, so a carrier reads from the back of the room.
          const token = MeshBuilder.CreateSphere(`tok-${id}`, { diameter: 0.85, segments: 8 }, scene);
          token.material = tokenMat; token.setEnabled(false);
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
      v.mesh.position.x += (tx + v.spot.ox - v.mesh.position.x) * ease;
      v.mesh.position.z += (tz + v.spot.oz - v.mesh.position.z) * ease;
      v.mesh.rotation.y += dtSec * 1.5;
      // Zapped bugs vanish until they respawn; carriers show a token; a ring fills while grabbing (G-7..G-9).
      v.mesh.setEnabled(bug.alive !== false);
      const carrying = bug.alive !== false && !!bug.carrying;
      v.token.setEnabled(carrying);
      v.halo.setEnabled(carrying);
      if (carrying) {
        anyCarrier = true;
        const k = bug.bot ? 0.75 : 1;
        v.token.position.set(v.mesh.position.x, 1.5 + 0.18 * Math.sin(nowMs / 160), v.mesh.position.z);
        v.token.scaling.setAll(k);
        v.halo.position.set(v.mesh.position.x, 0.06, v.mesh.position.z);
        v.halo.scaling.setAll(k * (1 + 0.12 * Math.sin(nowMs / 120)));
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
      const base = bug.bot ? 0.75 : 1; // bots: grey and smaller (SOLO-2)
      const s = pulsing ? 1.6 + 0.5 * Math.sin(nowMs / 70) : base;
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
    for (const [id, v] of views) if (!seen.has(id)) { v.mesh.dispose(); v.token.dispose(); v.channel.dispose(); v.halo.dispose(); v.squad.dispose(); v.label?.remove(); views.delete(id); }

    const simNow = state?.simNow ?? 0;
    state?.racks?.forEach((r: any, i: number) => {
      const rk = racks[i];
      if (!rk) return;
      // A zapped carrier's token goes to the nearest rack (G-9), which can push it past its start: cap at full.
      const target = r.tokensStart > 0 ? Math.min(1, Math.max(0.04, r.tokens / r.tokensStart)) : 1;
      rk.frac += (target - rk.frac) * ease;
      rk.box.scaling.y = rk.frac;
      rk.box.position.y = (RACK_H * rk.frac) / 2;
      rk.cap.position.y = RACK_H * rk.frac + 0.05;
      const locked = playing && simNow < r.firewalledUntil;
      if (locked && !rk.locked) audio?.play("firewall");
      rk.locked = locked;
      rk.cap.material = locked ? lockedMat : capMat;
      // A pickup (or a token coming home) bounces the cap and flashes an arrow by the count.
      const bump = Math.max(0, 1 - (nowMs - rk.bumpAt) / 450);
      rk.cap.scaling.set(1 + 0.6 * bump, 1 + 2 * bump, 1 + 0.6 * bump);
      const arrow = bump > 0 ? ` ${rk.arrow}` : "";
      rk.label = placeLabel(rk.label, locked ? "LOCKED" : playing ? `${r.tokens}${arrow}` : null, rk.cap.position,
        locked ? "#D55E00" : bump > 0 ? "#F0E442" : "#f4f4f5");
    });

    const g = state?.guardian;
    if (g) {
      guardian.position.x += (g.xd / 10 - guardian.position.x) * ease;
      guardian.position.z += (g.zd / 10 - guardian.position.z) * ease;
      guardian.material = threatMats[g.threat] ?? threatMats.low;
      // Under the Guardian's feet: above it would collide with the token count of the rack it guards.
      const feet = guardian.position.add(new Vector3(0, -1.3, 0));
      guardianLabel = placeLabel(guardianLabel, playing ? String(g.action).toUpperCase() : null, feet, "#f4f4f5", true);
      bubble.update(playing ? thoughtFor({ brain: state.brain, brainSource: state.brainSource, scoresKind: state.scoresKind, guardian: g }) : null);
      if (playing) bubble.place(project(guardian.position.add(new Vector3(0, -1.3, 0))), engine.getRenderWidth(), engine.getRenderHeight());
      if (g.lastShockwaveAt !== lastShock) {
        // Only between two "playing" frames: switching to or from a replay changes it without a blast.
        if (g.lastShockwaveAt > 0 && lastShock !== -1 && playing && wasPlaying) { blastStart = nowMs; blastRadius = g.shockwaveRadius || 6; fx.shake(0.7); audio?.play("shockwave"); }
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
    // Zap range under the Guardian while a round runs.
    const zr = g?.zapRadius || 0;
    zapDisc.setEnabled(playing && zr > 0); zapEdge.setEnabled(playing && zr > 0);
    if (playing && zr > 0) {
      zapDisc.position.set(guardian.position.x, 0.03, guardian.position.z); zapDisc.scaling.setAll(zr);
      zapEdge.position.set(guardian.position.x, 0.05, guardian.position.z); zapEdge.scaling.set(zr, 1, zr);
    }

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
        const head = document.createElement("div");
        head.className = "head"; head.textContent = t.head;
        const rows = t.rows.map((r) => {
          const row = document.createElement("div");
          row.className = "row" + (r.chosen ? " chosen" : "");
          const name = document.createElement("span"); name.className = "name"; name.textContent = r.chosen ? actionWord(r.action) : r.action;
          const bar = document.createElement("span"); bar.className = "bar"; const fill = document.createElement("i"); fill.style.width = `${r.pct}%`; bar.append(fill);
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
