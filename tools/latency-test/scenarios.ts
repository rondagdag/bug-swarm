/**
 * Phase 0 quality check: 15 hand-built Guardian situations, each with the move(s)
 * a sensible human would pick. Decision should agree on at least 11 (QUALITY_PASS).
 *
 * Edit freely: change a situation, or widen `expected` if two moves are both reasonable.
 * Every view follows the GuardianView shape in packages/shared (SPEC AI-15).
 */
import type { Action, GuardianView } from "../../packages/shared/src/index.ts";

export interface Scenario { id: string; story: string; expected: Action[]; view: GuardianView }
export const QUALITY_PASS = 11;

type Rack = GuardianView["racks"][number];
const rack = (id: string, o: Partial<Rack> = {}): Rack => ({
  id, tokens_left: 60, tokens_left_pct: 90, attackers: 3, channeling: 0, firewalled: false, distance_from_guardian: 10, ...o,
});

function view(o: {
  secondsLeft?: number; nBugs?: number; keptPct?: number;
  zone?: GuardianView["guardian"]["zone"]; current?: Action;
  shockCd?: number; fireCd?: number; inZap?: number; inShock?: number;
  racks?: Rack[]; carriers?: Partial<GuardianView["carriers"]>;
  byZone?: Partial<GuardianView["bugs_by_zone"]>; available?: Action[];
}): GuardianView {
  const shockCd = o.shockCd ?? 0, fireCd = o.fireCd ?? 0, keptPct = o.keptPct ?? 90, inShock = o.inShock ?? 2;
  // Default availability per SPEC §4.4 (reboot blocked if bugs are close or nothing was stolen).
  const available = o.available ?? ([
    "hunt", "guard",
    ...(shockCd === 0 ? ["shockwave"] : []),
    ...(fireCd === 0 ? ["firewall"] : []),
    ...(keptPct < 100 && (o.inZap ?? 0) === 0 && inShock <= 1 ? ["reboot"] : []),
  ] as Action[]);
  return {
    round_seconds_left: o.secondsLeft ?? 60,
    n_bugs: o.nBugs ?? 100,
    tokens_kept_pct: keptPct,
    guardian: {
      zone: o.zone ?? "open", current_action: o.current ?? "guard",
      shockwave_cooldown_s: shockCd, firewall_cooldown_s: fireCd,
      bugs_within_zap: o.inZap ?? 0, bugs_within_shockwave: inShock,
    },
    racks: o.racks ?? [rack("rack_1"), rack("rack_2"), rack("rack_3")],
    carriers: { count: 2, nearest_to_exit_m: 20, nearest_to_guardian_m: 8, ...o.carriers },
    bugs_by_zone: { rack_1: 10, rack_2: 10, rack_3: 10, exit_lane: 20, open: 50, ...o.byZone },
    available_actions: available,
  };
}

export const SCENARIOS: Scenario[] = [
  {
    id: "S01", expected: ["shockwave"],
    story: "25 bugs packed around the Guardian, shockwave ready.",
    view: view({ zone: "rack_2", inShock: 25, inZap: 4, racks: [rack("rack_1"), rack("rack_2", { attackers: 24, channeling: 8, distance_from_guardian: 1 }), rack("rack_3")] }),
  },
  {
    id: "S02", expected: ["shockwave"],
    story: "Swarm of 55 on the Guardian's own rack, shockwave ready.",
    view: view({ nBugs: 300, zone: "rack_1", inShock: 55, inZap: 9, racks: [rack("rack_1", { attackers: 60, channeling: 20, tokens_left_pct: 40, distance_from_guardian: 1.5 }), rack("rack_2"), rack("rack_3")] }),
  },
  {
    id: "S03", expected: ["guard"],
    story: "Guardian at a rack with 30 attackers, but shockwave is cooling down.",
    view: view({ zone: "rack_2", shockCd: 6, inShock: 28, inZap: 3, racks: [rack("rack_1"), rack("rack_2", { attackers: 30, channeling: 10, tokens_left_pct: 55, distance_from_guardian: 1 }), rack("rack_3")] }),
  },
  {
    id: "S04", expected: ["firewall"],
    story: "Rack 1 swarmed by 45 attackers, Guardian 20 m away at rack 3, firewall ready.",
    view: view({ nBugs: 150, zone: "rack_3", shockCd: 5, inShock: 1, racks: [rack("rack_1", { attackers: 45, channeling: 18, tokens_left_pct: 50, distance_from_guardian: 20 }), rack("rack_2", { distance_from_guardian: 11 }), rack("rack_3", { attackers: 1, distance_from_guardian: 1 })] }),
  },
  {
    id: "S05", expected: ["firewall", "guard"],
    story: "Rack 3 under heavy attack, Guardian 18 m away, firewall ready, shockwave cooling.",
    view: view({ zone: "rack_1", shockCd: 4, inShock: 0, racks: [rack("rack_1", { attackers: 0, distance_from_guardian: 1 }), rack("rack_2", { distance_from_guardian: 11 }), rack("rack_3", { attackers: 24, channeling: 15, tokens_left_pct: 35, distance_from_guardian: 18 })] }),
  },
  {
    id: "S06", expected: ["reboot"],
    story: "No bugs near the Guardian, rack 2 down to 10%, Guardian losing (55% kept).",
    view: view({ keptPct: 55, zone: "rack_2", inShock: 0, shockCd: 3, racks: [rack("rack_1", { tokens_left_pct: 60, attackers: 2 }), rack("rack_2", { tokens_left_pct: 10, tokens_left: 6, attackers: 0, distance_from_guardian: 1 }), rack("rack_3", { tokens_left_pct: 70, attackers: 2 })], carriers: { count: 1, nearest_to_exit_m: 25 } }),
  },
  {
    id: "S07", expected: ["reboot"],
    story: "Quiet moment: few attackers anywhere, rack 1 at 15%, plenty of time left.",
    view: view({ keptPct: 62, secondsLeft: 50, inShock: 0, racks: [rack("rack_1", { tokens_left_pct: 15, attackers: 1 }), rack("rack_2", { tokens_left_pct: 70, attackers: 1 }), rack("rack_3", { tokens_left_pct: 75, attackers: 2 })], carriers: { count: 0, nearest_to_exit_m: null, nearest_to_guardian_m: null }, byZone: { exit_lane: 5, open: 20, rack_1: 1, rack_2: 1, rack_3: 2 } }),
  },
  {
    id: "S08", expected: ["hunt"],
    story: "12 carriers streaming down the exit lane, racks quiet.",
    view: view({ keptPct: 70, zone: "open", shockCd: 5, fireCd: 2, inShock: 0, racks: [rack("rack_1", { attackers: 2 }), rack("rack_2", { attackers: 1 }), rack("rack_3", { attackers: 2 })], carriers: { count: 12, nearest_to_exit_m: 6, nearest_to_guardian_m: 9 }, byZone: { exit_lane: 60, open: 25, rack_1: 5, rack_2: 4, rack_3: 6 } }),
  },
  {
    id: "S09", expected: ["hunt"],
    story: "120 bugs clustered in the open field, every rack quiet.",
    view: view({ nBugs: 160, zone: "rack_2", shockCd: 3, fireCd: 3, inShock: 0, racks: [rack("rack_1", { attackers: 2 }), rack("rack_2", { attackers: 0, distance_from_guardian: 1 }), rack("rack_3", { attackers: 3 })], byZone: { open: 120, exit_lane: 25, rack_1: 5, rack_2: 2, rack_3: 8 } }),
  },
  {
    id: "S10", expected: ["hunt", "guard"],
    story: "Round just started: 85 s left, the whole crowd still in the open, nothing stolen yet.",
    view: view({ secondsLeft: 85, keptPct: 100, fireCd: 0, inShock: 3, carriers: { count: 0, nearest_to_exit_m: null, nearest_to_guardian_m: null }, racks: [rack("rack_1", { attackers: 0, tokens_left_pct: 100 }), rack("rack_2", { attackers: 0, tokens_left_pct: 100 }), rack("rack_3", { attackers: 0, tokens_left_pct: 100 })], byZone: { open: 80, exit_lane: 20, rack_1: 0, rack_2: 0, rack_3: 0 } }),
  },
  {
    id: "S11", expected: ["guard", "firewall"],
    story: "Rack 2 attacked by 20, Guardian 15 m away, shockwave cooling.",
    view: view({ shockCd: 5, zone: "rack_3", inShock: 0, racks: [rack("rack_1", { attackers: 2 }), rack("rack_2", { attackers: 20, channeling: 7, tokens_left_pct: 50, distance_from_guardian: 15 }), rack("rack_3", { attackers: 1, distance_from_guardian: 1 })] }),
  },
  {
    id: "S12", expected: ["guard"],
    story: "Rack 2 attacked by 20, Guardian 15 m away, shockwave AND firewall cooling.",
    view: view({ shockCd: 5, fireCd: 7, zone: "rack_3", inShock: 0, racks: [rack("rack_1", { attackers: 2 }), rack("rack_2", { attackers: 20, channeling: 7, tokens_left_pct: 50, distance_from_guardian: 15 }), rack("rack_3", { attackers: 1, distance_from_guardian: 1 })] }),
  },
  {
    id: "S13", expected: ["guard"],
    story: "Racks are low but bugs are close (reboot blocked); rack 1 has 30 attackers; abilities cooling.",
    view: view({ keptPct: 58, shockCd: 6, fireCd: 8, inZap: 2, inShock: 9, zone: "open", racks: [rack("rack_1", { attackers: 30, channeling: 9, tokens_left_pct: 30, distance_from_guardian: 12 }), rack("rack_2", { tokens_left_pct: 40 }), rack("rack_3", { tokens_left_pct: 45 })] }),
  },
  {
    id: "S14", expected: ["hunt", "guard"],
    story: "2 seconds left, 61% kept (just above the 60% win line), 5 carriers 2 m from the exit.",
    view: view({ secondsLeft: 2, keptPct: 61, shockCd: 4, fireCd: 5, inShock: 0, carriers: { count: 5, nearest_to_exit_m: 2, nearest_to_guardian_m: 7 }, byZone: { exit_lane: 30 } }),
  },
  {
    id: "S15", expected: ["guard", "firewall"],
    story: "Small room (10 bugs), all 8 attackers on rack 3, Guardian 20 m away at rack 1.",
    view: view({ nBugs: 10, keptPct: 95, zone: "rack_1", inShock: 0, racks: [rack("rack_1", { attackers: 0, tokens_left: 20, distance_from_guardian: 1 }), rack("rack_2", { attackers: 0, tokens_left: 20, distance_from_guardian: 11 }), rack("rack_3", { attackers: 8, channeling: 3, tokens_left: 17, tokens_left_pct: 85, distance_from_guardian: 20 })], carriers: { count: 1, nearest_to_exit_m: 22, nearest_to_guardian_m: 21 }, byZone: { rack_3: 8, open: 2, rack_1: 0, rack_2: 0, exit_lane: 0 } }),
  },
];
