/**
 * The Guardian acts out each move, so the room can read it in half a second without reading text:
 *
 *   🛡 guard      blue shield dome over its (red) zap range, arms up in a block
 *   🎯 hunt       red searchlight sweeping ahead of it, arms pumping as it walks
 *   💥 shockwave  crouches, glows, then the yellow blast ring (scene.ts) goes out
 *   🔧 reboot     kneels facing the emptiest tower, green beams pour tokens back in
 *   🔥 firewall   points at the tower; an orange wall rises around it while it is locked
 *
 * Pure presentation from synced state (guardian.action, racks[].tokens / firewalledUntil, lastShockwaveAt).
 * The emptiest-tower pick mirrors the sim's reboot target, but only for drawing.
 */
import type { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { RACKS } from "@bugswarm/shared";
import { ACTION_COLOR, actionColor } from "./actions.ts";
import { angleTo, buildGuardian, makeMat, TOWER_TOP, yawFor, type GuardianModel } from "./models.ts";

const THREAT_COLOR: Record<string, string> = { low: "#0072B2", medium: "#E69F00", high: "#D55E00" };

export interface RackView { locked: boolean; frac: number }

export interface RobotInput {
  playing: boolean; action: string; threat: string; x: number; z: number; zapRadius: number;
  /** True shockwave radius (BAL-3) and whether it is off cooldown, so its reach is drawn while it is charged. */
  shockRadius: number; shockReady: boolean;
  /** A charged shockwave is likely to fire (shockWarning): the reach ring turns into a pulsing red alarm. */
  shockWarn?: boolean;
  racks: RackView[];
}

export interface Robot {
  model: GuardianModel;
  /** Where the Guardian stands now (eased), for labels and the blast ring. */
  position: Vector3;
  update(inp: RobotInput, nowMs: number, dt: number): void;
  /** Shockwave just fired: crouch, flash and blast out to `radius` (the real one). */
  blast(nowMs: number, radius: number): void;
  setHoliday(on: boolean): void;
}

export function createRobot(scene: Scene): Robot {
  const model = buildGuardian(scene);
  const { root, body, head, armL, armR, glow, bulb, steel } = model;
  root.position.set(0, 0, 4);
  root.scaling.setAll(1.45); // a boss should look like one
  const steelIdle = steel.diffuseColor.clone(), steelHoliday = Color3.FromHexString("#C8283A");

  // Floor ring: the zap range. Always red, because the phones and the how-to say "dodge the red circle".
  const disc = MeshBuilder.CreateDisc("zapDisc", { radius: 1, tessellation: 48 }, scene);
  disc.rotation.x = Math.PI / 2;
  disc.material = makeMat(scene, "zapDisc", "#D55E00", 0.6, 0.22);
  const edge = MeshBuilder.CreateTorus("zapEdge", { diameter: 2, thickness: 0.12, tessellation: 64 }, scene);
  edge.material = makeMat(scene, "zapEdge", "#D55E00", 0.9);

  // Aura: a thick ring in the move's colour just outside the red zap circle, so the move reads from the back row.
  const aura = MeshBuilder.CreateTorus("g-aura", { diameter: 2, thickness: 0.34, tessellation: 64 }, scene);
  const auraMat = makeMat(scene, "g-aura", ACTION_COLOR.guard, 1, 0.9);
  aura.material = auraMat;

  // 💥 shockwave: while charged, a dashed yellow ring shows its true reach; on a blast, a flash disc and thick rings.
  const SHOCK = ACTION_COLOR.shockwave;
  const charge = MeshBuilder.CreateTorus("g-charge", { diameter: 2, thickness: 0.07, tessellation: 96 }, scene);
  charge.material = makeMat(scene, "g-charge", SHOCK, 0.9, 0.55);
  const flash = MeshBuilder.CreateDisc("g-flash", { radius: 1, tessellation: 64 }, scene);
  flash.rotation.x = Math.PI / 2;
  const flashMat = makeMat(scene, "g-flash", "#FFF6B0", 1, 0.5);
  flash.material = flashMat;
  const waves = [0, 1].map((i) => {
    const m = MeshBuilder.CreateTorus(`g-wave${i}`, { diameter: 2, thickness: i ? 0.25 : 0.5, tessellation: 96 }, scene);
    const mm = makeMat(scene, `g-wave${i}`, i ? "#ffffff" : SHOCK, 1, 1); m.material = mm;
    return { m, mm };
  });
  let blastR = 6;

  // 🛡 guard: a see-through shield dome over the zap range.
  const dome = MeshBuilder.CreateSphere("g-dome", { diameter: 2, segments: 16, slice: 0.5 }, scene);
  const domeMat = makeMat(scene, "g-dome", ACTION_COLOR.guard, 0.95, 0.32);
  dome.material = domeMat;

  // 🎯 hunt: a searchlight cone from the visor down to the floor ahead, plus the lit spot.
  const BEAM_L = 7.5;
  const cone = MeshBuilder.CreateCylinder("g-search", { height: BEAM_L, diameterTop: 0.5, diameterBottom: 4.2, tessellation: 20, cap: Mesh.NO_CAP }, scene);
  cone.position.y = -BEAM_L / 2; cone.bakeCurrentTransformIntoVertices();   // apex at the origin
  cone.material = makeMat(scene, "g-search", ACTION_COLOR.hunt, 0.8, 0.2);
  cone.parent = head; cone.position.set(0, 0.75, -0.6); cone.rotation.x = 1.05; // tilt the beam forward-down
  const spot = MeshBuilder.CreateDisc("g-spot", { radius: 2.2, tessellation: 32 }, scene);
  spot.rotation.x = Math.PI / 2;
  spot.material = makeMat(scene, "g-spot", ACTION_COLOR.hunt, 0.9, 0.35);

  // 🔧 reboot: beams from the chest to the tower being repaired, with packets flowing along them.
  const beam = MeshBuilder.CreateCylinder("g-beam", { height: 1, diameter: 0.45, tessellation: 8 }, scene);
  beam.rotation.x = Math.PI / 2; beam.bakeCurrentTransformIntoVertices(); // axis along +z, so lookAt aims it
  beam.material = makeMat(scene, "g-beam", ACTION_COLOR.reboot, 1, 0.55);
  const packetMat = makeMat(scene, "g-packet", "#b8ffd6", 1);
  const packets = Array.from({ length: 6 }, (_, i) => {
    const p = MeshBuilder.CreateBox(`g-pk${i}`, { size: 0.38 }, scene); p.material = packetMat; p.isPickable = false; return p;
  });

  // 🔥 firewall: an orange wall around each tower while it is locked.
  const wallMat = makeMat(scene, "g-wall", ACTION_COLOR.firewall, 0.9, 0.38);
  const walls = RACKS.map((r) => {
    const w = MeshBuilder.CreateCylinder(`wall-${r.id}`, { height: 1, diameter: 5, tessellation: 28, cap: Mesh.NO_CAP }, scene);
    w.position.set(r.x, 0, r.z); w.material = wallMat; w.isPickable = false; w.setEnabled(false);
    return { mesh: w, h: 0 };
  });

  for (const m of [disc, edge, dome, cone, spot, beam, aura, charge, flash, ...waves.map((w) => w.m)]) { m.isPickable = false; m.setEnabled(false); }
  for (const p of packets) p.setEnabled(false);

  const position = root.position;
  let yaw = 0, sweep = 0, kneel = 0, blastAt = -1e9, firewallAt = -1e9, lastAction = "", lastLocked = RACKS.map(() => false), pointAt = 0;
  let px = position.x, pz = position.z, speed = 0;
  const colour = new Color3(), target = new Color3();

  function update(inp: RobotInput, now: number, dt: number) {
    const ease = 1 - Math.exp(-dt * 14), slow = 1 - Math.exp(-dt * 6);
    position.x += (inp.x - position.x) * ease;
    position.z += (inp.z - position.z) * ease;
    const vx = (position.x - px) / Math.max(dt, 1e-3), vz = (position.z - pz) / Math.max(dt, 1e-3);
    px = position.x; pz = position.z;
    speed += (Math.hypot(vx, vz) - speed) * slow;
    const a = inp.playing ? inp.action : "";
    if (a === "firewall" && lastAction !== "firewall") firewallAt = now;
    lastAction = a;

    // A tower that just locked: point at it.
    inp.racks.forEach((r, i) => { if (r.locked && !lastLocked[i]) { firewallAt = now; pointAt = i; } lastLocked[i] = r.locked; });

    // Which tower a reboot is filling: the emptiest, like the sim (draw only).
    let fixIdx = 0;
    inp.racks.forEach((r, i) => { if (r.frac < inp.racks[fixIdx].frac) fixIdx = i; });
    const fix = RACKS[fixIdx];

    // Facing: reboot and firewall face their tower; walking faces where it goes; otherwise the crowd.
    const pointing = now - firewallAt < 1400;
    let want = 0;
    if (a === "reboot") want = yawFor(fix.x - position.x, fix.z - position.z);
    else if (pointing) want = yawFor(RACKS[pointAt].x - position.x, RACKS[pointAt].z - position.z);
    else if (speed > 0.8) want = yawFor(vx, vz);
    yaw += angleTo(yaw, want) * (1 - Math.exp(-dt * 8));
    root.rotation.y = yaw;

    // Body: kneel for reboot, crouch-and-pop for a shockwave, a little hover bob otherwise.
    kneel += ((a === "reboot" ? 1 : 0) - kneel) * slow;
    const bt = (now - blastAt) / 1000;
    const crouch = bt < 0.12 ? bt / 0.12 : bt < 0.5 ? 1 - (bt - 0.12) / 0.38 : 0;
    body.position.y = -0.75 * kneel - 0.6 * crouch + 0.06 * Math.sin(now / 260);
    body.rotation.x = 0.3 * kneel + 0.15 * crouch;
    const sx = 1 + 0.25 * crouch;
    body.scaling.set(sx, 1 - 0.15 * crouch, sx);

    // Arms (positive x swings the fist forward, z lifts it sideways).
    const walk = Math.min(1, speed / 4) * Math.sin(now / 140);
    let lx = 0.25, rx = 0.25, lz = -0.15, rz = 0.15;
    if (a === "guard") { lx = rx = 1.35; lz = -0.45; rz = 0.45; }                // arms up in a block
    if (a === "hunt") { lx = 0.5 + 0.7 * walk; rx = 0.5 - 0.7 * walk; }           // pumping
    if (a === "reboot") { lx = rx = 1.2; lz = -0.1; rz = 0.1; }                   // reaching for the tower
    if (crouch > 0) { lz = -1.3 * crouch; rz = 1.3 * crouch; }                    // arms thrown wide
    if (pointing) { rx = 2.6; rz = 0.2; }                                         // right arm points
    armL.rotation.x += (lx - armL.rotation.x) * ease; armL.rotation.z += (lz - armL.rotation.z) * ease;
    armR.rotation.x += (rx - armR.rotation.x) * ease; armR.rotation.z += (rz - armR.rotation.z) * ease;

    // Hunt: the head sweeps its searchlight; otherwise it settles forward.
    sweep = a === "hunt" ? 0.55 * Math.sin(now / 420) : sweep * (1 - slow);
    head.rotation.y = sweep;

    // Colour: the move colour on the visor, chest core and belt; white flash on a blast.
    target.copyFrom(Color3.FromHexString(a ? actionColor(a) : ACTION_COLOR.guard));
    if (crouch > 0) Color3.LerpToRef(target, Color3.White(), crouch, target);
    Color3.LerpToRef(colour, target, ease, colour);
    const pulse = 0.85 + 0.15 * Math.sin(now / 180);
    glow.diffuseColor.copyFrom(colour); glow.emissiveColor.copyFrom(colour).scaleInPlace(pulse);
    const th = Color3.FromHexString(THREAT_COLOR[inp.threat] ?? THREAT_COLOR.low);
    bulb.diffuseColor.copyFrom(th); bulb.emissiveColor.copyFrom(th).scaleInPlace(inp.threat === "high" ? (Math.sin(now / 90) > 0 ? 1 : 0.3) : 0.9);

    const zr = inp.zapRadius || 0, ring = inp.playing && zr > 0;
    disc.setEnabled(ring); edge.setEnabled(ring);
    if (ring) {
      disc.position.set(position.x, 0.03, position.z); disc.scaling.setAll(zr);
      edge.position.set(position.x, 0.05, position.z); edge.scaling.set(zr, 1, zr);
    }

    aura.setEnabled(ring);
    if (ring) {
      aura.position.set(position.x, 0.08, position.z);
      const ar = zr + 0.9 + 0.15 * Math.sin(now / 150);
      aura.scaling.set(ar, 1.5, ar);
      auraMat.diffuseColor.copyFrom(colour); auraMat.emissiveColor.copyFrom(colour);
    }

    // Shockwave reach: dashed-looking (it spins) yellow ring at the true radius while it's charged.
    const charged = inp.playing && inp.shockReady && inp.shockRadius > 0 && bt > 1;
    charge.setEnabled(charged);
    if (charged) {
      charge.position.set(position.x, 0.1, position.z);
      const cm = charge.material as StandardMaterial;
      if (inp.shockWarn) {
        const beat = 0.5 + 0.5 * Math.sin(now / 70);
        charge.scaling.set(inp.shockRadius, 4, inp.shockRadius);
        cm.alpha = 0.55 + 0.4 * beat;
        cm.emissiveColor.set(1, 0.15 + 0.5 * beat, 0.1); cm.diffuseColor.copyFrom(cm.emissiveColor);
        flash.setEnabled(true); flash.position.set(position.x, 0.11, position.z); flash.scaling.setAll(inp.shockRadius); flashMat.alpha = 0.08 + 0.1 * beat;
      } else {
        charge.scaling.set(inp.shockRadius, 1, inp.shockRadius);
        cm.alpha = 0.22 + 0.08 * Math.sin(now / 200);
        cm.diffuseColor.copyFrom(Color3.FromHexString(SHOCK)); cm.emissiveColor.copyFrom(cm.diffuseColor).scaleInPlace(0.9);
      }
    }
    // Blast: flash disc to the full radius, a thick yellow wave and a white one chasing it.
    const fl = bt < 0.7;
    if (!(charged && inp.shockWarn) || fl) flash.setEnabled(fl);
    if (fl) { flash.position.set(position.x, 0.12, position.z); flash.scaling.setAll(blastR * Math.min(1, bt / 0.15)); flashMat.alpha = 0.55 * (1 - bt / 0.7); }
    waves.forEach((w, i) => {
      const t = (bt - i * 0.12) / 0.6;
      const on = t > 0 && t < 1;
      w.m.setEnabled(on);
      if (on) { const r = blastR * Math.min(1, t * 1.6); w.m.position.set(position.x, 0.3, position.z); w.m.scaling.set(r, 2, r); w.mm.alpha = 1 - t; }
    });

    const guarding = a === "guard" && ring;
    dome.setEnabled(guarding);
    if (guarding) {
      dome.position.set(position.x, 0, position.z);
      dome.scaling.set(zr, Math.min(zr, 3.2) * (0.95 + 0.05 * Math.sin(now / 200)), zr);
    }

    const hunting = a === "hunt";
    cone.setEnabled(hunting); spot.setEnabled(hunting);
    if (hunting) {
      const dir = yaw + sweep, reach = 6.2;
      spot.position.set(position.x - Math.sin(dir) * reach, 0.06, position.z - Math.cos(dir) * reach);
      (cone.material as any).alpha = 0.16 + 0.06 * Math.sin(now / 90);
    }

    const rebooting = a === "reboot";
    beam.setEnabled(rebooting);
    for (const p of packets) p.setEnabled(rebooting);
    if (rebooting) {
      const from = new Vector3(position.x, 2.4, position.z);
      const to = new Vector3(fix.x, TOWER_TOP * 0.55, fix.z - 1.1);
      const len = Vector3.Distance(from, to);
      beam.position.copyFrom(from.add(to).scaleInPlace(0.5));
      beam.scaling.set(1 + 0.25 * Math.sin(now / 70), 1 + 0.25 * Math.sin(now / 70), len);
      beam.lookAt(to);
      packets.forEach((p, i) => {
        const t = ((now / 900) + i / packets.length) % 1;
        Vector3.LerpToRef(from, to, t, p.position);
        p.position.y += Math.sin(t * Math.PI) * 0.8;
        p.rotation.y = now / 200 + i;
      });
    }

    // Walls rise fast, sink a little slower, and flicker like heat.
    walls.forEach((w, i) => {
      const on = inp.playing && !!inp.racks[i]?.locked;
      w.h += ((on ? 5.2 : 0) - w.h) * (on ? ease : slow);
      w.mesh.setEnabled(w.h > 0.05);
      if (w.h > 0.05) { w.mesh.scaling.set(1, w.h, 1); w.mesh.position.y = w.h / 2; }
    });
    wallMat.alpha = 0.3 + 0.1 * Math.sin(now / 60) + 0.05 * Math.sin(now / 23);
  }

  return {
    model, position, update,
    blast(now, radius) { blastAt = now; blastR = radius || 6; },
    setHoliday(on) {
      model.hat.setEnabled(on);
      steel.diffuseColor.copyFrom(on ? steelHoliday : steelIdle);
      steel.emissiveColor.copyFrom(steel.diffuseColor).scaleInPlace(0.12);
    },
  };
}
