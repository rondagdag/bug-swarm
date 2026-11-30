/**
 * Decision response parser (SPEC AI-8).
 *
 * The pick is `answers.next_move.choice`. The per-option probability field is not confirmed yet (OQ-1, issue #4),
 * so scores are found tolerantly: a map of action → number, or a list of { option/choice/label/name, probability/score/p }.
 * Once the raw sample lands in docs/decision-response-sample.json, pin the shape and drop the guesses.
 */
import { ACTIONS, THREATS, type Action, type ActionScores, type ScoresKind, type Threat } from "@bugswarm/shared";

export interface DecisionAnswer {
  pick: Action;
  scores: ActionScores;
  scoresKind: Extract<ScoresKind, "probs" | "pickOnly">;
  threat?: Threat;
}

/** A response we can't use. It counts as a failed call for the breaker (AI-8, AI-11). */
export class ParseError extends Error {
  constructor(message: string) { super(message); this.name = "ParseError"; }
}

const isAction = (s: unknown): s is Action => typeof s === "string" && (ACTIONS as readonly string[]).includes(s);
const zero = () => Object.fromEntries(ACTIONS.map((a) => [a, 0])) as ActionScores;

/** Finds per-action numbers anywhere directly under the answer object. */
function findScores(answer: Record<string, unknown>): Partial<Record<Action, number>> | null {
  for (const v of Object.values(answer)) {
    if (!v || typeof v !== "object") continue;
    if (Array.isArray(v)) {
      const out: Partial<Record<Action, number>> = {};
      for (const e of v) {
        if (!e || typeof e !== "object") continue;
        const o = e as Record<string, unknown>;
        const key = [o.option, o.choice, o.label, o.name].find(isAction);
        const num = [o.probability, o.score, o.p].find((n) => typeof n === "number");
        if (key && typeof num === "number") out[key] = num;
      }
      if (Object.keys(out).length) return out;
    } else {
      const entries = Object.entries(v as Record<string, unknown>);
      if (entries.length && entries.every(([k, n]) => isAction(k) && typeof n === "number"))
        return Object.fromEntries(entries) as Partial<Record<Action, number>>;
    }
  }
  return null;
}

export function parseDecision(json: unknown, available: readonly Action[]): DecisionAnswer {
  const answers = (json as { answers?: Record<string, unknown> } | null)?.answers;
  const next = answers?.next_move as Record<string, unknown> | undefined;
  if (!next || typeof next !== "object") throw new ParseError("no answers.next_move in the response");
  const pick = next.choice;
  if (!isAction(pick)) throw new ParseError(`next_move.choice is not an action: ${JSON.stringify(pick)}`);
  if (!available.includes(pick)) throw new ParseError(`pick "${pick}" is not available (${available.join(",")})`);

  const threatRaw = (answers?.threat_level as { choice?: unknown } | undefined)?.choice;
  const threat = typeof threatRaw === "string" && (THREATS as readonly string[]).includes(threatRaw) ? (threatRaw as Threat) : undefined;

  return { pick, ...normaliseScores(findScores(next), pick, available), threat };
}

/** Probabilities: keep only available actions, drop junk, renormalise a copy so the bars sum to 1. */
export function normaliseScores(raw: Partial<Record<Action, number>> | null, pick: Action, available: readonly Action[]): Pick<DecisionAnswer, "scores" | "scoresKind"> {
  const scores = zero();
  let sum = 0;
  if (raw) for (const a of available) {
    const v = raw[a];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) { scores[a] = v; sum += v; }
  }
  if (sum > 0) {
    for (const a of ACTIONS) scores[a] /= sum;
    return { scores, scoresKind: "probs" };
  }
  // No usable scores: one-hot on the pick, labelled "pick only" on the HUD.
  const oneHot = zero();
  oneHot[pick] = 1;
  return { scores: oneHot, scoresKind: "pickOnly" };
}
