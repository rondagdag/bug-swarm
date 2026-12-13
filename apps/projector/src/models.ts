/**
 * Chunky low-poly "toy" models for the projector, built in code from Babylon primitives (no asset files).
 * Pure presentation: nothing here reads or writes the sim.
 *
 *  - Guardian: a stocky robot with a visor, chest core and antenna. Poses and action telegraphs live in robot.ts.
 *  - Server tower: a cabinet with a 2 × 10 grid of gold token lights. One light goes dark per ~5% stolen.
 *  - Beetle: the bug. The shell is a per-bug clone in the player's colour; head, legs and the shape emblem
 *    on its back are instances, so 300 bugs stay a handful of extra draw calls.
 *  - Holiday parts (theme.ts): Santa hat, present stacks, gremlin heads, a wrapped present to carry.
 *
 * Multi-colour static parts use vertex colours, so one merged mesh is one draw call.
 * The camera looks north (+z), so a model's "front" faces -z.
 */
import type { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import "@babylonjs/core/Meshes/instancedMesh"; // side effect: Mesh.createInstance

export type Shape = "sphere" | "cube" | "cone" | "ring";

export function makeMat(scene: Scene, name: string, hex: string, emissive = 0, alpha = 1): StandardMaterial {
  const m = new StandardMaterial(name, scene);
  m.diffuseColor = Color3.FromHexString(hex);
  m.emissiveColor = Color3.FromHexString(hex).scale(emissive);
  m.specularColor = new Color3(0.12, 0.12, 0.12);
  if (alpha < 1) { m.alpha = alpha; m.backFaceCulling = false; }
  return m;
}

/** Paints every vertex of a mesh one colour (for merging into a vertex-coloured mesh). */
function paint(m: Mesh, hex: string): Mesh {
  const c = Color4.FromHexString(hex.length === 7 ? hex + "ff" : hex);
  const n = m.getTotalVertices();
  const data = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) data.set([c.r, c.g, c.b, c.a], i * 4);
  m.setVerticesData(VertexBuffer.ColorKind, data);
  return m;
}

/** Merges painted parts into one hidden source mesh with a vertex-colour material. */
function merged(scene: Scene, name: string, parts: Mesh[], emissive = 0.15): Mesh {
  const m = Mesh.MergeMeshes(parts, true, true)!;
  m.name = name;
  const mat = new StandardMaterial(`${name}-mat`, scene);
  mat.diffuseColor = Color3.White();
  mat.emissiveColor = new Color3(emissive, emissive, emissive);
  mat.specularColor = new Color3(0.1, 0.1, 0.1);
  m.material = mat;
  m.isPickable = false;
  return m;
}

const box = (scene: Scene, w: number, h: number, d: number, x: number, y: number, z: number) => {
  const m = MeshBuilder.CreateBox("p", { width: w, height: h, depth: d }, scene);
  m.position.set(x, y, z);
  return m;
};
const ball = (scene: Scene, dia: number, x: number, y: number, z: number, seg = 8) => {
  const m = MeshBuilder.CreateSphere("p", { diameter: dia, segments: seg }, scene);
  m.position.set(x, y, z);
  return m;
};

// ---------------------------------------------------------------- Guardian

export interface GuardianModel {
  root: TransformNode;      // position + facing
  body: TransformNode;      // crouch / kneel / bounce
  head: TransformNode;      // looks around (hunt sweep)
  armL: TransformNode; armR: TransformNode; // pivot at the shoulders
  legs: Mesh;
  steel: StandardMaterial;  // torso colour (the holiday skin paints it red)
  glow: StandardMaterial;   // visor, chest core and hover ring: the current action's colour
  bulb: StandardMaterial;   // antenna tip: threat colour
  hat: Mesh;                // holiday Santa hat
  core: Mesh;
}

export function buildGuardian(scene: Scene): GuardianModel {
  const root = new TransformNode("guardian", scene);
  const body = new TransformNode("g-body", scene); body.parent = root;
  const steel = makeMat(scene, "g-steel", "#9aa4b8", 0.12);
  const dark = makeMat(scene, "g-dark", "#3a4150", 0.05);
  const glow = makeMat(scene, "g-glow", "#56B4E9", 0.9);
  const bulb = makeMat(scene, "g-bulb", "#0072B2", 0.9);

  // Stubby legs + feet (stay put while the body kneels, so the knees read).
  const legParts = [box(scene, 0.6, 1.3, 0.7, -0.55, 0.65, 0), box(scene, 0.6, 1.3, 0.7, 0.55, 0.65, 0),
    box(scene, 0.8, 0.3, 1.1, -0.55, 0.15, -0.15), box(scene, 0.8, 0.3, 1.1, 0.55, 0.15, -0.15)];
  const legs = Mesh.MergeMeshes(legParts, true)!; legs.name = "g-legs"; legs.material = dark; legs.parent = root;

  const add = (m: Mesh, mat: StandardMaterial, parent: TransformNode) => { m.material = mat; m.parent = parent; m.isPickable = false; return m; };
  add(box(scene, 1.7, 0.5, 1.1, 0, 1.45, 0), dark, body);            // hips
  add(box(scene, 2.3, 1.5, 1.4, 0, 2.4, 0), steel, body);            // torso
  add(box(scene, 2.5, 0.25, 1.5, 0, 3.2, 0), dark, body);            // shoulder plate
  const core = add(ball(scene, 0.7, 0, 2.45, -0.62, 12), glow, body); // chest core
  core.scaling.z = 0.5;
  // Glowing belt ring: reads the action colour from the back of the room.
  const belt = add(MeshBuilder.CreateTorus("g-belt", { diameter: 2.1, thickness: 0.16, tessellation: 24 }, scene), glow, body);
  belt.position.y = 1.7; belt.scaling.z = 0.75;

  const head = new TransformNode("g-head", scene); head.parent = body; head.position.y = 3.35;
  add(MeshBuilder.CreateCylinder("g-neck", { height: 0.3, diameter: 0.5, tessellation: 8 }, scene), dark, head).position.y = 0.1;
  add(box(scene, 1.4, 1.0, 1.15, 0, 0.7, 0), steel, head);
  add(box(scene, 1.2, 0.32, 0.08, 0, 0.75, -0.6), glow, head);        // visor
  add(MeshBuilder.CreateCylinder("g-ant", { height: 0.6, diameter: 0.08, tessellation: 6 }, scene), dark, head).position.y = 1.5;
  add(ball(scene, 0.32, 0, 1.85, 0), bulb, head);
  add(box(scene, 0.18, 0.45, 0.45, -0.78, 0.7, 0), dark, head);       // ear bolts
  add(box(scene, 0.18, 0.45, 0.45, 0.78, 0.7, 0), dark, head);

  const arm = (side: number) => {
    const pivot = new TransformNode("g-arm", scene); pivot.parent = body; pivot.position.set(side * 1.45, 3.0, 0);
    add(ball(scene, 0.75, 0, 0, 0), steel, pivot);                     // shoulder
    add(box(scene, 0.45, 1.3, 0.5, 0, -0.75, 0), dark, pivot);         // arm
    add(box(scene, 0.7, 0.55, 0.7, 0, -1.55, 0), steel, pivot);        // fist
    return pivot;
  };
  const armL = arm(-1), armR = arm(1);

  const hat = buildSantaHat(scene, "g-hat", 1.25);
  hat.parent = head; hat.position.set(0, 1.2, 0.05); hat.rotation.z = -0.25; hat.setEnabled(false);
  return { root, body, head, armL, armR, legs, steel, glow, bulb, hat, core };
}

/** A Santa hat: red cone, white brim and pompom. `s` is the brim diameter. */
export function buildSantaHat(scene: Scene, name: string, s: number): Mesh {
  const cone = paint(MeshBuilder.CreateCylinder("p", { height: s * 0.95, diameterTop: 0, diameterBottom: s * 0.9, tessellation: 10 }, scene), "#D6283B");
  cone.position.y = s * 0.5;
  const brim = paint(MeshBuilder.CreateTorus("p", { diameter: s * 0.92, thickness: s * 0.2, tessellation: 14 }, scene), "#ffffff");
  brim.position.y = s * 0.05;
  const pom = paint(ball(scene, s * 0.28, 0, s * 0.98, 0, 6), "#ffffff");
  return merged(scene, name, [cone, brim, pom], 0.25);
}

// ---------------------------------------------------------------- server tower

export const TOWER_H = 4.4;
/** Towers are drawn a bit larger than life so they read on a projector. TOWER_TOP is the drawn height. */
export const TOWER_SCALE = 1.2;
export const TOWER_TOP = TOWER_H * TOWER_SCALE;
const LIGHT_ROWS = 10, LIGHT_COLS = 2;
export const TOWER_LIGHTS = LIGHT_ROWS * LIGHT_COLS;

export interface TowerKit { lit: Mesh; dark: Mesh; cabinet: Mesh; presents: Mesh }

/** Shared sources for every tower (hidden), so lights are 2 draw calls for all racks. */
export function buildTowerKit(scene: Scene): TowerKit {
  const lit = MeshBuilder.CreateBox("tl-lit", { width: 0.78, height: 0.26, depth: 0.08 }, scene);
  lit.material = makeMat(scene, "tl-lit", "#FFD23F", 1);
  const dark = MeshBuilder.CreateBox("tl-dark", { width: 0.78, height: 0.26, depth: 0.08 }, scene);
  dark.material = makeMat(scene, "tl-dark", "#1a1d24", 0);
  // Cabinet: body, darker front bezel, vents on the sides, a plinth.
  const c = [
    paint(box(scene, 2.8, TOWER_H, 1.8, 0, TOWER_H / 2, 0), "#2f3646"),
    paint(box(scene, 2.3, TOWER_H - 0.5, 0.06, 0, TOWER_H / 2, -0.9), "#161a22"),
    paint(box(scene, 3.1, 0.3, 2.1, 0, 0.15, 0), "#222733"),
    paint(box(scene, 0.06, 2.6, 1.2, -1.41, TOWER_H / 2, 0), "#4a5468"),
    paint(box(scene, 0.06, 2.6, 1.2, 1.41, TOWER_H / 2, 0), "#4a5468"),
  ];
  for (let i = 0; i < 4; i++) c.push(paint(box(scene, 0.12, TOWER_H, 0.12, i < 2 ? -1.4 : 1.4, TOWER_H / 2, i % 2 ? 0.9 : -0.9), "#6b7690"));
  const cabinet = merged(scene, "tower-cab", c, 0.12);
  // Holiday: three stacked presents with ribbons and a bow.
  const p: Mesh[] = [];
  const present = (w: number, h: number, y: number, rot: number, col: string) => {
    const parts = [paint(box(scene, w, h, w * 0.7, 0, 0, 0), col),
      paint(box(scene, w + 0.04, h + 0.04, 0.3, 0, 0, 0), "#F7E7A1"), paint(box(scene, 0.3, h + 0.04, w * 0.7 + 0.04, 0, 0, 0), "#F7E7A1")];
    for (const q of parts) { q.rotation.y = rot; q.position.y = y + h / 2; }
    p.push(...parts);
  };
  present(3.0, 1.8, 0, 0, "#C8102E");
  present(2.5, 1.4, 1.8, 0.25, "#1E7B3A");
  present(2.0, 1.2, 3.2, -0.15, "#C8102E");
  const bowL = paint(MeshBuilder.CreateTorus("p", { diameter: 0.6, thickness: 0.16, tessellation: 12 }, scene), "#F7E7A1");
  bowL.position.set(-0.25, TOWER_H + 0.15, 0); bowL.rotation.set(Math.PI / 2, 0, 0.6);
  const bowR = paint(MeshBuilder.CreateTorus("p", { diameter: 0.6, thickness: 0.16, tessellation: 12 }, scene), "#F7E7A1");
  bowR.position.set(0.25, TOWER_H + 0.15, 0); bowR.rotation.set(Math.PI / 2, 0, -0.6);
  p.push(bowL, bowR);
  const presents = merged(scene, "tower-presents", p, 0.18);
  for (const m of [lit, dark, cabinet, presents]) { m.setEnabled(false); m.isPickable = false; }
  return { lit, dark, cabinet, presents };
}

export interface Tower { root: TransformNode; cabinet: Mesh; presents: Mesh; lit: Mesh[]; dark: Mesh[]; shown: number }

export function buildTower(scene: Scene, kit: TowerKit, id: string, x: number, z: number): Tower {
  const root = new TransformNode(id, scene);
  root.position.set(x, 0, z);
  root.scaling.setAll(TOWER_SCALE);
  const cabinet = kit.cabinet.clone(`${id}-cab`)!; cabinet.parent = root; cabinet.setEnabled(true);
  const presents = kit.presents.clone(`${id}-gift`)!; presents.parent = root; presents.setEnabled(false);
  const lit: Mesh[] = [], dark: Mesh[] = [];
  // Lit from the bottom up, so a draining tower empties from the top like a battery.
  for (let i = 0; i < TOWER_LIGHTS; i++) {
    const row = Math.floor(i / LIGHT_COLS), col = i % LIGHT_COLS;
    const px = (col - 0.5) * 0.95, py = 0.65 + row * 0.36, pz = -0.95;
    const a = kit.lit.createInstance(`${id}-l${i}`); a.parent = root; a.position.set(px, py, pz);
    const b = kit.dark.createInstance(`${id}-d${i}`); b.parent = root; b.position.set(px, py, pz); b.setEnabled(false);
    lit.push(a as unknown as Mesh); dark.push(b as unknown as Mesh);
  }
  return { root, cabinet, presents, lit, dark, shown: TOWER_LIGHTS };
}

/** Lights left on for a fill fraction: any token left keeps at least one on. */
export function lightsFor(frac: number): number {
  if (frac <= 0) return 0;
  return Math.max(1, Math.min(TOWER_LIGHTS, Math.round(frac * TOWER_LIGHTS)));
}

export function setTowerLights(t: Tower, n: number) {
  if (n === t.shown) return;
  for (let i = 0; i < TOWER_LIGHTS; i++) { t.lit[i].setEnabled(i < n); t.dark[i].setEnabled(i >= n); }
  t.shown = n;
}

// ---------------------------------------------------------------- beetle bugs

export interface BeetleKit {
  shell: Mesh;                       // cloned per bug, coloured per player
  head: Mesh;                        // head, eyes, antennae, shell seam (instanced)
  gremlin: Mesh;                     // holiday head: green, pointy ears, Santa hat (instanced)
  legL: Mesh; legR: Mesh;            // three legs a side (instanced, wiggled)
  emblem: Record<Shape, Mesh>;       // the player's shape on its back (instanced)
  coin: Mesh;                        // carried token (cloned per bug)
  gift: Mesh;                        // holiday carried token
}

export function buildBeetleKit(scene: Scene): BeetleKit {
  const shell = MeshBuilder.CreateSphere("bk-shell", { diameter: 1, segments: 10 }, scene);
  shell.scaling.set(0.9, 0.62, 1.15);
  shell.bakeCurrentTransformIntoVertices();
  shell.position.y = 0.42; shell.bakeCurrentTransformIntoVertices(); // pivot on the ground

  const H = "#1d1f27";
  const head = merged(scene, "bk-head", [
    paint(ball(scene, 0.5, 0, 0.36, -0.58), H),
    paint(ball(scene, 0.17, -0.13, 0.46, -0.78, 6), "#ffffff"), paint(ball(scene, 0.17, 0.13, 0.46, -0.78, 6), "#ffffff"),
    paint(ball(scene, 0.08, -0.13, 0.47, -0.86, 4), "#000000"), paint(ball(scene, 0.08, 0.13, 0.47, -0.86, 4), "#000000"),
    antenna(scene, -1, H), antenna(scene, 1, H),
    paint(box(scene, 0.05, 0.05, 0.95, 0, 0.73, 0.05), "#0b0c10"),   // wing-case seam
  ], 0.1);

  const G = "#3FB34F";
  const ear = (side: number) => {
    const m = paint(MeshBuilder.CreateCylinder("p", { height: 0.42, diameterTop: 0, diameterBottom: 0.2, tessellation: 6 }, scene), G);
    m.rotation.z = side * -1.2; m.position.set(side * 0.34, 0.5, -0.6); return m;
  };
  const hat = paint(MeshBuilder.CreateCylinder("p", { height: 0.5, diameterTop: 0, diameterBottom: 0.42, tessellation: 8 }, scene), "#D6283B");
  hat.position.set(0.04, 0.84, -0.56); hat.rotation.z = -0.35;
  const brim = paint(MeshBuilder.CreateTorus("p", { diameter: 0.42, thickness: 0.1, tessellation: 10 }, scene), "#ffffff");
  brim.position.set(0, 0.62, -0.58);
  const pom = paint(ball(scene, 0.14, 0.2, 1.06, -0.56, 4), "#ffffff");
  const gremlin = merged(scene, "bk-gremlin", [
    paint(ball(scene, 0.58, 0, 0.4, -0.58), G),
    paint(ball(scene, 0.15, -0.13, 0.48, -0.82, 6), "#FFE14D"), paint(ball(scene, 0.15, 0.13, 0.48, -0.82, 6), "#FFE14D"),
    paint(ball(scene, 0.07, -0.13, 0.49, -0.89, 4), "#000000"), paint(ball(scene, 0.07, 0.13, 0.49, -0.89, 4), "#000000"),
    paint(box(scene, 0.3, 0.04, 0.05, 0, 0.3, -0.85), "#16361d"), // grumpy mouth
    ear(-1), ear(1), hat, brim, pom,
  ], 0.12);

  const legSide = (side: number) => {
    const parts: Mesh[] = [];
    for (let i = -1; i <= 1; i++) {
      const l = paint(box(scene, 0.62, 0.1, 0.11, side * 0.58, 0.16, i * 0.32), "#6f7686"); // lighter than the floor, so they read
      l.rotation.set(0, side * i * 0.45, side * -0.35);
      parts.push(l);
    }
    return merged(scene, side < 0 ? "bk-legL" : "bk-legR", parts, 0.05);
  };
  const legL = legSide(-1), legR = legSide(1);

  const white = makeMat(scene, "bk-emblem", "#ffffff", 0.55);
  const em = (m: Mesh) => { m.material = white; m.position.y = 0.82; m.position.z = 0.12; m.isPickable = false; return m; };
  const ring = MeshBuilder.CreateTorus("bk-ring", { diameter: 0.36, thickness: 0.11, tessellation: 12 }, scene);
  const emblem: Record<Shape, Mesh> = {
    sphere: em(MeshBuilder.CreateSphere("bk-sphere", { diameter: 0.32, segments: 6 }, scene)),
    cube: em(MeshBuilder.CreateBox("bk-cube", { size: 0.3 }, scene)),
    cone: em(MeshBuilder.CreateCylinder("bk-cone", { height: 0.36, diameterTop: 0, diameterBottom: 0.34, tessellation: 8 }, scene)),
    ring: em(ring),
  };

  const coin = MeshBuilder.CreateCylinder("bk-coin", { height: 0.2, diameter: 1.0, tessellation: 20 }, scene);
  coin.rotation.x = Math.PI / 2; coin.bakeCurrentTransformIntoVertices();
  coin.material = makeMat(scene, "bk-coin", "#FFD23F", 0.75);
  const gift = merged(scene, "bk-gift", [
    paint(box(scene, 0.75, 0.6, 0.75, 0, 0, 0), "#C8102E"),
    paint(box(scene, 0.79, 0.64, 0.18, 0, 0, 0), "#FFD23F"), paint(box(scene, 0.18, 0.64, 0.79, 0, 0, 0), "#FFD23F"),
  ], 0.45);

  for (const m of [shell, head, gremlin, legL, legR, coin, gift, ...Object.values(emblem)]) { m.setEnabled(false); m.isPickable = false; }
  return { shell, head, gremlin, legL, legR, emblem, coin, gift };
}

function antenna(scene: Scene, side: number, hex: string): Mesh {
  const a = paint(MeshBuilder.CreateCylinder("p", { height: 0.45, diameter: 0.04, tessellation: 4 }, scene), hex);
  a.rotation.set(-0.7, 0, side * -0.45);
  a.position.set(side * 0.16, 0.62, -0.72);
  return a;
}

export interface BeetleParts { head: Mesh; gremlin: Mesh; legL: Mesh; legR: Mesh; emblem: Mesh }

/** Hangs a beetle's instanced parts off its shell, so position, scale and enable cascade from the shell. */
export function dressBeetle(kit: BeetleKit, shell: Mesh, shape: Shape, holiday: boolean): BeetleParts {
  const inst = (src: Mesh) => { const i = src.createInstance(`${shell.name}-${src.name}`); i.parent = shell; i.isPickable = false; return i as unknown as Mesh; };
  const parts = { head: inst(kit.head), gremlin: inst(kit.gremlin), legL: inst(kit.legL), legR: inst(kit.legR), emblem: inst(kit.emblem[shape]) };
  setBeetleTheme(parts, holiday);
  return parts;
}

export function setBeetleTheme(p: BeetleParts, holiday: boolean) {
  p.head.setEnabled(!holiday); p.gremlin.setEnabled(holiday);
}

export function disposeBeetle(p: BeetleParts) {
  for (const m of Object.values(p)) m.dispose();
}

/** Yaw that turns a model's -z front toward a direction on the ground. */
export const yawFor = (dx: number, dz: number) => Math.atan2(-dx, -dz);

/** Smallest signed angle from a to b. */
export function angleTo(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
