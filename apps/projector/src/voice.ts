/**
 * Guardian voice lines: a short taunt under the move call-out each time it switches move.
 * Personality, and it teaches the moves without a manual. Holiday variants for the Santa-bot (H).
 */
import type { Action } from "@bugswarm/shared";

export const LINES: Record<"classic" | "holiday", Record<Action, string[]>> = {
  classic: {
    guard: ["Not on my watch.", "This rack is MINE.", "Step away from the server.", "You shall not pass… packets."],
    hunt: ["I see you, little bugs…", "Coming to find you!", "Run. It helps. A little.", "Scanning for pests…"],
    shockwave: ["EVERYBODY OUT!", "Clear the area!", "Feel the BOOM!", "Personal space, please!"],
    firewall: ["Rack locked. Nice try.", "Access DENIED.", "Firewall UP!", "Password? Didn't think so."],
    reboot: ["Rebooting… don't touch my servers!", "Restoring backups…", "Have you tried turning it off and on?", "Patching… be right back."],
  },
  holiday: {
    guard: ["These presents are for GOOD bugs!", "Paws off the gifts!", "Santa-bot is watching."],
    hunt: ["You're on the naughty list!", "Ho ho… HERE I COME!", "I know when you've been stealing…"],
    shockwave: ["HO HO HO-LD ON!", "Snow day! Everybody out!", "Jingle BLAST!"],
    firewall: ["Wrapped and locked!", "No peeking before Christmas!", "Gift lock engaged!"],
    reboot: ["Re-wrapping the presents…", "Elves, restock!", "Restoring holiday cheer…"],
  },
};

/** A line for this move, never the same one twice in a row. `rnd` is for tests. */
export function pickLine(action: string, holiday: boolean, last = "", rnd = Math.random): string {
  const pool = LINES[holiday ? "holiday" : "classic"][action as Action];
  if (!pool?.length) return "";
  const options = pool.length > 1 ? pool.filter((l) => l !== last) : pool;
  return options[Math.floor(rnd() * options.length) % options.length];
}
