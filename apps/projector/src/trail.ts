/**
 * Gold breadcrumbs behind every carrier, so a steal draws a line from the tower to the exit.
 * One pooled set of instances (one draw call), recycled oldest first, so a 300-bug round can't grow it.
 * Also the holiday snowfall: one more pooled set of instances.
 */
import type { Scene } from "@babylonjs/core/scene";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import { ARENA_HALF } from "@bugswarm/shared";
import { makeMat } from "./models.ts";

const MAX = 240, LIFE_MS = 1300;

export interface Trail { drop(x: number, z: number, size: number, now: number): void; update(now: number): void; setHoliday(on: boolean): void }

export function createTrail(scene: Scene): Trail {
  const src = MeshBuilder.CreateDisc("trail", { radius: 0.32, tessellation: 10 }, scene);
  src.rotation.x = Math.PI / 2; src.bakeCurrentTransformIntoVertices();
  const gold = makeMat(scene, "trail", "#FFD23F", 1, 0.85);
  src.material = gold; src.isPickable = false;
  src.position.y = -50; // the source itself stays out of sight (instances need it enabled)
  const dots: { m: InstancedMesh; born: number; size: number }[] = [];
  for (let i = 0; i < MAX; i++) {
    const m = src.createInstance(`trail${i}`); m.isPickable = false; m.setEnabled(false);
    dots.push({ m, born: -1e9, size: 1 });
  }
  let next = 0;
  return {
    drop(x, z, size, now) {
      const d = dots[next]; next = (next + 1) % MAX;
      d.m.position.set(x, 0.04, z); d.born = now; d.size = size; d.m.setEnabled(true);
    },
    update(now) {
      for (const d of dots) {
        if (!d.m.isEnabled()) continue;
        const t = (now - d.born) / LIFE_MS;
        if (t >= 1) { d.m.setEnabled(false); continue; }
        d.m.scaling.setAll(d.size * (1 - t));
      }
    },
    setHoliday(on) { gold.diffuseColor.fromHexString(on ? "#ffffff" : "#FFD23F"); gold.emissiveColor.copyFrom(gold.diffuseColor); },
  };
}

export interface Snow { setEnabled(on: boolean): void; update(dt: number): void }

export function createSnow(scene: Scene, n = 260): Snow {
  // Tiny, faint, pale-blue flakes that melt away above head height: on the floor they looked like bugs.
  const src = MeshBuilder.CreateBox("snow", { size: 0.07 }, scene) as Mesh;
  src.material = makeMat(scene, "snow", "#DDEBFF", 0.9, 0.6);
  src.isPickable = false; src.position.y = -50;
  const H = 22, LOW = 4, R = ARENA_HALF + 4;
  const flakes = Array.from({ length: n }, (_, i) => {
    const m = src.createInstance(`snow${i}`); m.isPickable = false;
    m.position.set((Math.random() * 2 - 1) * R, LOW + Math.random() * (H - LOW), (Math.random() * 2 - 1) * R);
    return { m, v: 1.2 + Math.random() * 1.6, ph: Math.random() * 6 };
  });
  let on = false;
  const show = (v: boolean) => { src.setEnabled(v); for (const f of flakes) f.m.setEnabled(v); };
  show(false);
  return {
    setEnabled(v) { on = v; show(v); },
    update(dt) {
      if (!on) return;
      for (const f of flakes) {
        f.m.position.y -= f.v * dt;
        f.ph += dt;
        f.m.position.x += Math.sin(f.ph) * 0.4 * dt;
        f.m.rotation.y += dt;
        if (f.m.position.y < LOW) { f.m.position.y = H; f.m.position.x = (Math.random() * 2 - 1) * R; f.m.position.z = (Math.random() * 2 - 1) * R; }
      }
    },
  };
}
