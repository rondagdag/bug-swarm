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
import { ARENA_HALF, EXIT, RACKS } from "@bugswarm/shared";

type Shape = "sphere" | "cube" | "cone" | "ring";
interface View { mesh: Mesh; shape: Shape; label: HTMLDivElement | null; lastPing: number; pulseUntil: number; name: string }

export function createScene(canvas: HTMLCanvasElement) {
  const engine = new Engine(canvas, true, { preserveDrawingBuffer: false, stencil: false });
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.043, 0.051, 0.071, 1);

  // Looking north from behind the exit, so racks sit at the top of the screen.
  const camera = new ArcRotateCamera("cam", -Math.PI / 2, 0.62, 60, new Vector3(0, 0, -2.5), scene);
  camera.inputs.clear();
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

  // Racks: tall boxes with a glowing cap.
  const rackMat = mat("rack", "#3f4654"), capMat = mat("cap", "#56B4E9", 0.6);
  for (const r of RACKS) {
    const box = MeshBuilder.CreateBox(r.id, { width: 2.4, depth: 1.4, height: 3.2 }, scene);
    box.position.set(r.x, 1.6, r.z);
    box.material = rackMat;
    const cap = MeshBuilder.CreateBox(`${r.id}-cap`, { width: 2.5, depth: 1.5, height: 0.15 }, scene);
    cap.position.set(r.x, 3.25, r.z);
    cap.material = capMat;
  }

  // Exit port.
  const exit = MeshBuilder.CreateTorus("exit", { diameter: 3, thickness: 0.35, tessellation: 40 }, scene);
  exit.position.set(EXIT.x, 0.2, EXIT.z);
  exit.material = mat("exit", "#009E73", 0.7);

  // Guardian (placeholder body; actions arrive in Phase 2).
  const guardian = MeshBuilder.CreateCylinder("guardian", { height: 2.6, diameterTop: 1.6, diameterBottom: 2.4, tessellation: 8 }, scene);
  guardian.position.set(0, 1.3, 4);
  guardian.material = mat("guardian", "#D55E00", 0.25);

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

  function sync(state: any, dtSec: number, nowMs: number) {
    const seen = new Set<string>();
    const ease = 1 - Math.exp(-dtSec * 14);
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
          v = { mesh, shape, label: null, lastPing: bug.pingUntil, pulseUntil: 0, name: bug.name };
          views.set(id, v);
        }
      }
      v.mesh.material = colorMat(bug.color);
      v.name = bug.name;
      const tx = bug.xd / 10, tz = bug.zd / 10;
      v.mesh.position.x += (tx - v.mesh.position.x) * ease;
      v.mesh.position.z += (tz - v.mesh.position.z) * ease;
      v.mesh.rotation.y += dtSec * 1.5;

      // Ping (NET-9): a changed pingUntil means "show me" for 1.5 s.
      if (bug.pingUntil !== v.lastPing) { v.lastPing = bug.pingUntil; v.pulseUntil = nowMs + 1500; }
      const pulsing = nowMs < v.pulseUntil;
      const s = pulsing ? 1.6 + 0.5 * Math.sin(nowMs / 70) : 1;
      v.mesh.scaling.setAll(s);
      if (pulsing) {
        if (!v.label) { v.label = document.createElement("div"); v.label.className = "label"; document.body.appendChild(v.label); }
        v.label.textContent = v.name;
        v.label.style.color = bug.color;
        const p = project(v.mesh.position);
        v.label.style.left = `${(p.x / engine.getRenderWidth()) * 100}vw`;
        v.label.style.top = `${(p.y / engine.getRenderHeight()) * 100}vh`;
      } else if (v.label) { v.label.remove(); v.label = null; }
    });
    for (const [id, v] of views) if (!seen.has(id)) { v.mesh.dispose(); v.label?.remove(); views.delete(id); }

    const g = state?.guardian;
    if (g) {
      guardian.position.x += (g.xd / 10 - guardian.position.x) * ease;
      guardian.position.z += (g.zd / 10 - guardian.position.z) * ease;
    }
    exit.rotation.y += dtSec * 0.8;
  }

  return {
    run(getState: () => any) {
      engine.runRenderLoop(() => {
        sync(getState(), engine.getDeltaTime() / 1000, performance.now());
        scene.render();
      });
      window.addEventListener("resize", () => engine.resize());
    },
  };
}
