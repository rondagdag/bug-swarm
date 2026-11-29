/**
 * GuardianView (SPEC AI-15): the compact summary every brain sees.
 * Turning hundreds of bugs into this is the "state design is prompt design" lesson,
 * so every brain (Random, Rules, Decision) gets exactly the same view.
 */
import { ATTACK_RADIUS, EXIT, ZONES, zoneOf, type GuardianView, type Zone } from "@bugswarm/shared";
import { availableActions, countWithin, type World } from "../sim/world.ts";
import { mostAttackedRack } from "../sim/guardian.ts";

const r1 = (v: number) => Math.round(v * 10) / 10;

export function buildGuardianView(w: World): GuardianView {
  const g = w.guardian;
  const byZone = Object.fromEntries(ZONES.map((z) => [z, 0])) as Record<Zone, number>;
  let carriers = 0, nearestExit: number | null = null, nearestGuardian: number | null = null;
  const channeling = new Map<string, number>();
  for (const b of w.bugs.values()) {
    if (!b.alive) continue;
    byZone[zoneOf(b.x, b.z)]++;
    if (b.channelRack) channeling.set(b.channelRack, (channeling.get(b.channelRack) ?? 0) + 1);
    if (b.carrying) {
      carriers++;
      const de = Math.hypot(b.x - EXIT.x, b.z - EXIT.z), dg = Math.hypot(b.x - g.x, b.z - g.z);
      if (nearestExit === null || de < nearestExit) nearestExit = de;
      if (nearestGuardian === null || dg < nearestGuardian) nearestGuardian = dg;
    }
  }
  return {
    round_seconds_left: Math.max(0, Math.ceil((w.roundEndsAt - w.now) / 1000)),
    n_bugs: w.bugs.size,
    tokens_kept_pct: w.tokensTotal ? r1(((w.tokensTotal - w.tokensStolen) / w.tokensTotal) * 100) : 100,
    guardian: {
      zone: zoneOf(g.x, g.z),
      current_action: g.action,
      shockwave_cooldown_s: r1(Math.max(0, (g.shockwaveReadyAt - w.now) / 1000)),
      firewall_cooldown_s: r1(Math.max(0, (g.firewallReadyAt - w.now) / 1000)),
      bugs_within_zap: countWithin(w, g.x, g.z, w.balance.zapRadius),
      bugs_within_shockwave: countWithin(w, g.x, g.z, w.balance.shockwaveRadius),
    },
    racks: w.racks.map((r) => ({
      id: r.id,
      tokens_left: r.tokens,
      tokens_left_pct: r.tokensStart ? r1((r.tokens / r.tokensStart) * 100) : 0,
      attackers: countWithin(w, r.x, r.z, ATTACK_RADIUS),
      channeling: channeling.get(r.id) ?? 0,
      firewalled: w.now < r.firewalledUntil,
      distance_from_guardian: r1(Math.hypot(r.x - g.x, r.z - g.z)),
    })),
    carriers: {
      count: carriers,
      nearest_to_exit_m: nearestExit === null ? null : r1(nearestExit),
      nearest_to_guardian_m: nearestGuardian === null ? null : r1(nearestGuardian),
    },
    bugs_by_zone: byZone,
    firewall_target: mostAttackedRack(w).id,
    available_actions: availableActions(w),
  };
}
