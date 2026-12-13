/**
 * Coach client (SPEC §6, CO-1..CO-5). The Coach itself is the Python Agent Framework service in apps/coach.
 * Everything here is best-effort: the game never waits on the Coach, and any failure turns into a
 * local summary (`source: "offline"`).
 */
import {
  ACTIONS, type Action, type CoachMsg, type CoachProposal, type CoachTraceStep, type GuardianView, type OptionSet, type RoundResult,
} from "@bugswarm/shared";
import type { DecisionClient } from "./brains/decision/client.ts";

const MAX_TEXT = 280;
const MAX_WORDING = 300;
/** A "moment" is how many tokens (in %) the Guardian lost over this window after a tick. */
const MOMENT_WINDOW_MS = 5000;

export interface Moment {
  at: number; pick: string; source: string; keptPctBefore: number; keptPctAfter: number;
  hottestRack: string | null; attackers: number; carriers: number; bugsNearGuardian: number; available: string[];
}

export interface TickSummary { ticks: number; pickCounts: Record<string, number>; fallbackShare: number; worstMoments: Moment[] }

export interface CoachRequest { result: RoundResult; history: RoundResult[]; log: TickSummary; optionSet: OptionSet }

interface Sample { t: number; kept: number; pick: string; source: string; view: GuardianView }

/** Remembers each brain tick of the current round, for the Coach's "top 5 moments" (CO-2). */
export class MomentTracker {
  private samples: Sample[] = [];
  private start = 0;

  reset(now: number) { this.samples = []; this.start = now; }

  push(now: number, view: GuardianView, pick: string, source: string) {
    this.samples.push({ t: now - this.start, kept: view.tokens_kept_pct, pick, source, view });
  }

  summary(fallbackShare: number, k = 5): TickSummary {
    const pickCounts: Record<string, number> = {};
    for (const s of this.samples) pickCounts[s.pick] = (pickCounts[s.pick] ?? 0) + 1;
    return { ticks: this.samples.length, pickCounts, fallbackShare, worstMoments: this.worst(k) };
  }

  /** The k ticks followed by the biggest drop in tokens kept, at least one window apart. */
  worst(k = 5): Moment[] {
    const s = this.samples;
    const scored: { i: number; after: number }[] = [];
    for (let i = 0, j = 0; i < s.length; i++) {
      while (j < s.length - 1 && s[j]!.t < s[i]!.t + MOMENT_WINDOW_MS) j++;
      const after = s[j]!.kept;
      if (s[i]!.kept - after > 0) scored.push({ i, after });
    }
    scored.sort((a, b) => (s[b.i]!.kept - b.after) - (s[a.i]!.kept - a.after));
    const picked: { i: number; after: number }[] = [];
    for (const c of scored) {
      if (picked.length >= k) break;
      if (picked.every((p) => Math.abs(s[p.i]!.t - s[c.i]!.t) >= MOMENT_WINDOW_MS)) picked.push(c);
    }
    return picked.map(({ i, after }) => {
      const { t, kept, pick, source, view } = s[i]!;
      const hot = [...view.racks].sort((a, b) => b.attackers - a.attackers)[0];
      return {
        at: Math.round(t / 100) / 10, pick, source, keptPctBefore: kept, keptPctAfter: after,
        hottestRack: hot && hot.attackers > 0 ? hot.id : null, attackers: hot?.attackers ?? 0,
        carriers: view.carriers.count, bugsNearGuardian: view.guardian.bugs_within_zap, available: view.available_actions,
      };
    });
  }
}

/** CO-4: what the projector shows when the Coach is down, slow or not configured. */
export function offlineSummary(r: RoundResult, why = "Coach offline"): string {
  const top = (Object.entries(r.actionCounts) as [Action, number][]).sort((a, b) => b[1] - a[1])[0];
  const brain = r.brain ? r.brain[0]!.toUpperCase() + r.brain.slice(1) : "?";
  const text = `Round ${r.round} (${brain}): the Guardian ${r.guardianWon ? "won" : "lost"}, keeping ${Math.round(r.keptPct)}% of tokens with ${r.zaps} zaps.`
    + (top && top[1] > 0 ? ` Favourite move: ${top[0]}.` : "") + ` (${why})`;
  return text.slice(0, MAX_TEXT);
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max) : "");

/** Only wording, only known actions, only the current text as "before" (CO-6). Anything else is dropped. */
export function checkProposal(p: unknown, set: OptionSet): CoachProposal | null {
  if (!p || typeof p !== "object") return null;
  const o = p as Record<string, unknown>;
  const after = str(o.after, MAX_WORDING);
  if (!after) return null;
  if (o.kind === "instructions") {
    if (after === set.instructions) return null;
    return { kind: "instructions", before: set.instructions, after, why: str(o.why, 160) };
  }
  if (o.kind === "criteria" && (ACTIONS as readonly string[]).includes(o.action as string)) {
    const action = o.action as Action;
    if (after === set.criteria[action]) return null;
    return { kind: "criteria", action, before: set.criteria[action], after, why: str(o.why, 160) };
  }
  return null;
}

export interface AskOpts { url: string; key?: string; timeoutMs: number; fetchImpl?: typeof fetch }

/** POST {COACH_URL}/coach (CO-1). Resolves to a CoachMsg; throws on timeout, HTTP error or a bad body. */
export async function askCoach(req: CoachRequest, o: AskOpts): Promise<CoachMsg> {
  const doFetch = o.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs);
  try {
    const res = await doFetch(`${o.url}/coach`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(o.key ? { "x-coach-key": o.key } : {}) },
      body: JSON.stringify(req),
      signal: ctrl.signal,
    });
    if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`); }
    const body = (await res.json()) as Record<string, unknown>;
    const text = str(body.text, MAX_TEXT);
    if (!text) throw new Error("empty text");
    const trace: CoachTraceStep[] = Array.isArray(body.trace)
      ? body.trace.slice(0, 12).map((t) => ({ tool: str((t as Record<string, unknown>)?.tool, 40), note: str((t as Record<string, unknown>)?.note, 80) })).filter((t) => t.tool)
      : [];
    return {
      round: req.result.round, text, source: "coach", proposal: checkProposal(body.proposal, req.optionSet), trace,
      model: str(body.model, 60) || undefined, ms: typeof body.ms === "number" ? Math.round(body.ms) : undefined,
    };
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error(`no answer within ${o.timeoutMs} ms`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** CO-5: approving makes a new option set, e.g. v1 -> v2-coached -> v3-coached. */
export function applyProposal(set: OptionSet, p: CoachProposal, version: number): OptionSet {
  const id = `v${version}-coached`;
  if (p.kind === "instructions") return { id, instructions: p.after, criteria: { ...set.criteria } };
  return { id, instructions: set.instructions, criteria: { ...set.criteria, [p.action!]: p.after } };
}

/** The process-wide Decision client, pinned to the room's current option set. */
export function withOptionSet(base: DecisionClient, set: OptionSet): DecisionClient {
  return { optionSetId: set.id, call: (view) => base.call(view, set) };
}

/**
 * Fire-and-forget GET /health at round start. A Coach that scaled to zero cold-starts during the round,
 * so the review at round end doesn't spend its 8 s waking up. Errors are ignored.
 */
export function wakeCoach(url: string, fetchImpl: typeof fetch = fetch): void {
  void doWake(url, fetchImpl);
}
async function doWake(url: string, fetchImpl: typeof fetch) {
  try {
    const res = await fetchImpl(`${url}/health`, { signal: AbortSignal.timeout(60_000) });
    res.body?.cancel().catch(() => {});
  } catch { /* the review at round end reports any real problem */ }
}
