/**
 * Projector juice: short, pooled effects for pickups, deliveries and zaps (see fx-events.ts).
 * Pure presentation. Nothing here reads or writes the sim; it only draws on top of synced state.
 */
import type { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";

const GOLD = "#F0E442", SPARK = "#D55E00", WHITE = "#ffffff", EXIT_GREEN = "#2bffb0";

interface Particle { mesh: Mesh; v: Vector3; born: number; life: number; size: number }
interface Flight { mesh: Mesh; from: Vector3; to: Vector3; born: number; life: number; arc: number; done?: () => void }
interface Ring { mesh: Mesh; mat: StandardMaterial; born: number; life: number; radius: number }

export interface Fx {
  /** A small burst of cubes. `n` is scaled down for bots by the caller. */
  burst(at: Vector3, color: "gold" | "spark" | "white", n: number, speed?: number): void;
  /** A token flies from one point to another along an arc, then `done` runs. */
  fly(from: Vector3, to: Vector3, ms: number, done?: () => void): void;
  /** A flat ring that grows and fades on the ground. */
  ring(at: Vector3, radius: number, color: "gold" | "green" | "spark", ms?: number): void;
  /** A floating "+1 Name" style text over a world point. `project` maps world → CSS px. */
  pop(at: Vector3, text: string, color: string, project: (p: Vector3) => { x: number; y: number }): void;
  /** Camera shake strength in metres (decays over ~0.35 s). */
  shake(amount: number): void;
  /** Current shake offset to add to the camera target. */
  update(nowMs: number, dtSec: number): Vector3;
}

export function createFx(scene: Scene): Fx {
  const mat = (name: string, hex: string) => {
    const m = new StandardMaterial(name, scene);
    m.diffuseColor = Color3.FromHexString(hex);
    m.emissiveColor = Color3.FromHexString(hex);
    m.disableLighting = true;
    return m;
  };
  const mats = { gold: mat("fx-gold", GOLD), spark: mat("fx-spark", SPARK), white: mat("fx-white", WHITE) };

  // Particles: one pool, recycled oldest first, so a 300-bug round can't grow it.
  const MAX_PARTICLES = 220;
  const particles: Particle[] = [];
  let nextParticle = 0;
  for (let i = 0; i < MAX_PARTICLES; i++) {
    const mesh = MeshBuilder.CreateBox(`fx-p${i}`, { size: 1 }, scene);
    mesh.isPickable = false; mesh.setEnabled(false);
    particles.push({ mesh, v: new Vector3(), born: 0, life: 0, size: 0.25 });
  }

  const flights: Flight[] = [];
  const flightPool: Mesh[] = [];
  const flightMesh = () => {
    const m = flightPool.pop() ?? MeshBuilder.CreateSphere("fx-token", { diameter: 0.8, segments: 8 }, scene);
    m.material = mats.gold; m.isPickable = false; m.setEnabled(true);
    return m;
  };

  const rings: Ring[] = [];
  const ringPool: Ring[] = [];
  const ringColor = { gold: GOLD, green: EXIT_GREEN, spark: SPARK };

  let shakeAmp = 0;
  let livePops = 0;
  const MAX_POPS = 8; // a crowd of 300 shouldn't paper the wall with "+1"s

  return {
    burst(at, color, n, speed = 6) {
      for (let i = 0; i < n; i++) {
        const p = particles[nextParticle];
        nextParticle = (nextParticle + 1) % MAX_PARTICLES;
        const a = Math.random() * Math.PI * 2, up = 0.4 + Math.random() * 0.8, s = speed * (0.5 + Math.random() * 0.7);
        p.v.set(Math.cos(a) * s * 0.6, up * s, Math.sin(a) * s * 0.6);
        p.mesh.position.copyFrom(at);
        p.mesh.material = mats[color];
        p.size = 0.18 + Math.random() * 0.18;
        p.mesh.scaling.setAll(p.size);
        p.born = performance.now(); p.life = 450 + Math.random() * 350;
        p.mesh.setEnabled(true);
      }
    },
    fly(from, to, ms, done) {
      const m = flightMesh();
      m.position.copyFrom(from);
      flights.push({ mesh: m, from: from.clone(), to: to.clone(), born: performance.now(), life: ms, arc: 2 + Vector3.Distance(from, to) * 0.15, done });
    },
    ring(at, radius, color, ms = 500) {
      let r = ringPool.pop();
      if (!r) {
        const m = mat(`fx-ring-m`, ringColor[color]);
        const mesh = MeshBuilder.CreateTorus("fx-ring", { diameter: 2, thickness: 0.1, tessellation: 48 }, scene);
        mesh.isPickable = false; mesh.material = m;
        r = { mesh, mat: m, born: 0, life: 0, radius: 1 };
      }
      const c = Color3.FromHexString(ringColor[color]);
      r.mat.diffuseColor = c; r.mat.emissiveColor = c;
      r.mesh.position.set(at.x, 0.15, at.z);
      r.born = performance.now(); r.life = ms; r.radius = radius;
      r.mesh.setEnabled(true);
      rings.push(r);
    },
    pop(at, text, color, project) {
      if (livePops >= MAX_POPS) return;
      const p = project(at);
      const el = document.createElement("div");
      el.className = "pop";
      el.textContent = text;
      el.style.color = color;
      el.style.left = `${p.x}px`;
      el.style.top = `${p.y}px`;
      livePops++;
      const remove = () => { if (el.isConnected) { el.remove(); livePops--; } };
      el.addEventListener("animationend", remove);
      setTimeout(remove, 1600); // belt and braces if the animation never runs (hidden tab)
      document.body.appendChild(el);
    },
    shake(amount) { shakeAmp = Math.max(shakeAmp, amount); },
    update(now, dt) {
      for (const p of particles) {
        if (!p.mesh.isEnabled()) continue;
        const age = (now - p.born) / p.life;
        if (age >= 1) { p.mesh.setEnabled(false); continue; }
        p.v.y -= 18 * dt;
        p.mesh.position.addInPlace(p.v.scale(dt));
        if (p.mesh.position.y < 0.1) { p.mesh.position.y = 0.1; p.v.y *= -0.35; p.v.x *= 0.7; p.v.z *= 0.7; }
        p.mesh.scaling.setAll(p.size * (1 - age));
        p.mesh.rotation.x += dt * 9; p.mesh.rotation.y += dt * 7;
      }
      for (let i = flights.length - 1; i >= 0; i--) {
        const f = flights[i];
        const t = Math.min(1, (now - f.born) / f.life);
        const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; // ease in-out
        Vector3.LerpToRef(f.from, f.to, e, f.mesh.position);
        f.mesh.position.y += Math.sin(Math.PI * t) * f.arc;
        f.mesh.scaling.setAll(0.7 + 0.4 * Math.sin(Math.PI * t));
        if (t >= 1) { f.mesh.setEnabled(false); flightPool.push(f.mesh); flights.splice(i, 1); f.done?.(); }
      }
      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i];
        const t = (now - r.born) / r.life;
        if (t >= 1) { r.mesh.setEnabled(false); ringPool.push(r); rings.splice(i, 1); continue; }
        const s = r.radius * (0.2 + 0.8 * (1 - Math.pow(1 - t, 3)));
        r.mesh.scaling.set(s, 1, s);
        r.mat.alpha = 1 - t;
      }
      shakeAmp *= Math.exp(-dt * 9);
      if (shakeAmp < 0.01) { shakeAmp = 0; return Vector3.Zero(); }
      return new Vector3((Math.random() - 0.5) * 2 * shakeAmp, 0, (Math.random() - 0.5) * 2 * shakeAmp);
    },
  };
}
