/**
 * Phase 0 spike for Bug Swarm vs. the Guardian (see docs/IMPLEMENTATION_PLAN.md).
 *
 *   MODE=latency  (default)  N calls, p50/p95, error rate, tick-rate verdict.
 *   MODE=quality             15 hand-built situations (scenarios.ts), each asked REPEATS times;
 *                            passes if Decision's majority pick is sensible in >= 11 of 15.
 *
 * Both modes send only the actions available in each situation (SPEC AI-6) and print
 * the first raw response so you can confirm where per-option scores live (OQ-1).
 *
 * Run: npx tsx latency-test.ts     Env: see README.md
 */
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { ACTIONS, OPTION_SET_V1, type Action, type GuardianView } from "../../packages/shared/src/index.ts";
import { SCENARIOS, QUALITY_PASS } from "./scenarios.ts";

// ---------- config ----------
const MODE = (process.env.MODE ?? "latency") as "latency" | "quality";
const ENDPOINT = (process.env.AZURE_ENDPOINT ?? "").replace(/\/+$/, "");
const DEPLOYMENT = process.env.DEPLOYMENT_NAME ?? "";
const API_KEY = process.env.AZURE_API_KEY;
const N = Number(process.env.N ?? 500);
const WARMUP = Number(process.env.WARMUP ?? 10);
const CONCURRENCY = Number(process.env.CONCURRENCY ?? 1);
const TICK_MS = Number(process.env.TICK_MS ?? 0);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS ?? 3000);
const QUESTIONS_N = Number(process.env.QUESTIONS ?? 1); // 1 = next_move, 2 = + threat_level (OQ-3)
const REPEATS = Number(process.env.REPEATS ?? 3);
const LABEL = process.env.LABEL ?? MODE;

if (!ENDPOINT || !DEPLOYMENT) {
  console.error("Set AZURE_ENDPOINT and DEPLOYMENT_NAME (see README.md).");
  process.exit(1);
}
const URL_ = `${ENDPOINT}/providers/microsoft/v1/systemone`;

// ---------- auth ----------
let tokenCache: { token: string; expiresOn: number } | null = null;
async function authHeaders(): Promise<Record<string, string>> {
  if (API_KEY) return { "api-key": API_KEY };
  if (!tokenCache || tokenCache.expiresOn - Date.now() < 60_000) {
    const { DefaultAzureCredential } = await import("@azure/identity");
    const t = await new DefaultAzureCredential().getToken("https://cognitiveservices.azure.com/.default");
    if (!t) throw new Error("Could not get an Entra ID token (try `az login`).");
    tokenCache = { token: t.token, expiresOn: t.expiresOnTimestamp };
  }
  return { Authorization: `Bearer ${tokenCache.token}` };
}

// ---------- request ----------
function questionsFor(view: GuardianView) {
  const criteria = Object.fromEntries(view.available_actions.map((a) => [a, OPTION_SET_V1.criteria[a]]));
  const q: Record<string, unknown> = {
    next_move: { type: "choice", instructions: OPTION_SET_V1.instructions, criteria },
  };
  if (QUESTIONS_N >= 2) {
    q.threat_level = {
      type: "choice",
      instructions: "How dangerous is the situation for the racks right now?",
      criteria: { low: "Racks are safe; few attackers", medium: "Some pressure on one rack", high: "Tokens are leaving fast or a rack is nearly empty" },
    };
  }
  return q;
}

/** Tolerant score extraction (SPEC AI-8): any object under answers.next_move whose keys are actions and values numbers. */
function extractScores(answer: any): Partial<Record<Action, number>> | null {
  if (!answer || typeof answer !== "object") return null;
  for (const v of Object.values(answer)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const entries = Object.entries(v as Record<string, unknown>);
      if (entries.length && entries.every(([k, n]) => (ACTIONS as readonly string[]).includes(k) && typeof n === "number"))
        return Object.fromEntries(entries) as Partial<Record<Action, number>>;
    }
  }
  return null;
}

type Result = {
  i: number; ms: number; ok: boolean; status: number;
  pick?: Action; threat?: string; scores?: Partial<Record<Action, number>> | null; error?: string;
};
let firstRaw: unknown = null;

async function callOnce(i: number, view: GuardianView): Promise<Result> {
  const body = JSON.stringify({ model: DEPLOYMENT, state: view, questions: questionsFor(view) });
  const headers = { "Content-Type": "application/json", Accept: "application/json", ...(await authHeaders()) };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const t0 = performance.now();
  try {
    const res = await fetch(URL_, { method: "POST", headers, body, signal: ctrl.signal });
    const json: any = await res.json().catch(() => null);
    const ms = performance.now() - t0;
    if (firstRaw === null && json) firstRaw = json;
    if (!res.ok) return { i, ms, ok: false, status: res.status, error: JSON.stringify(json)?.slice(0, 200) };
    const pick = json?.answers?.next_move?.choice as Action | undefined;
    if (!pick || !view.available_actions.includes(pick))
      return { i, ms, ok: false, status: res.status, pick, error: `pick not in available: ${pick}` };
    return { i, ms, ok: true, status: res.status, pick, threat: json?.answers?.threat_level?.choice, scores: extractScores(json?.answers?.next_move) };
  } catch (e: any) {
    return { i, ms: performance.now() - t0, ok: false, status: 0, error: e?.name === "AbortError" ? "timeout" : String(e?.message ?? e) };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- helpers ----------
const pct = (sorted: number[], p: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : NaN;
const tally = (xs: (string | undefined)[]) =>
  xs.reduce<Record<string, number>>((m, x) => ((m[x ?? "(missing)"] = (m[x ?? "(missing)"] ?? 0) + 1), m), {});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const header = () => {
  console.log(`Decision ${MODE} test [${LABEL}]`);
  console.log(`  ${URL_}`);
  console.log(`  questions=${QUESTIONS_N} timeout=${TIMEOUT_MS}ms auth=${API_KEY ? "api-key" : "Entra ID"}`);
};
function printFirstRaw() {
  console.log("\nFirst raw response (OQ-1: where do per-option scores live?):");
  console.log(JSON.stringify(firstRaw, null, 2)?.slice(0, 2000), "\n");
}

// ---------- latency mode ----------
async function latency() {
  header();
  console.log(`  N=${N} warmup=${WARMUP} concurrency=${CONCURRENCY} tick=${TICK_MS ? `${TICK_MS}ms` : "none"}`);
  const views = SCENARIOS.map((s) => s.view);
  for (let i = 0; i < WARMUP; i++) await callOnce(-1, views[i % views.length]);
  printFirstRaw();

  const results: Result[] = [];
  let next = 0;
  const t0 = performance.now();
  async function worker() {
    while (next < N) {
      const i = next++;
      const start = performance.now();
      results.push(await callOnce(i, views[i % views.length]));
      if (results.length % 50 === 0) process.stdout.write(`  ${results.length}/${N}\n`);
      if (TICK_MS) await sleep(Math.max(0, TICK_MS - (performance.now() - start)));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const wallS = (performance.now() - t0) / 1000;

  const ok = results.filter((r) => r.ok);
  const lat = ok.map((r) => r.ms).sort((a, b) => a - b);
  const under = (ms: number) => ((lat.filter((x) => x <= ms).length / Math.max(1, results.length)) * 100).toFixed(1);
  const p50 = pct(lat, 50), p90 = pct(lat, 90), p95 = pct(lat, 95), p99 = pct(lat, 99);
  const okRate = ok.length / Math.max(1, results.length);

  console.log(`\nResults [${LABEL}]: ${results.length} calls in ${wallS.toFixed(1)}s (${(results.length / wallS).toFixed(1)} calls/s)`);
  console.log(`  success: ${ok.length}/${results.length} (${(okRate * 100).toFixed(1)}%)`);
  console.log(`  latency ms  p50 ${p50.toFixed(0)} | p90 ${p90.toFixed(0)} | p95 ${p95.toFixed(0)} | p99 ${p99.toFixed(0)} | max ${lat.at(-1)?.toFixed(0)}`);
  console.log(`  within      <=250ms ${under(250)}% | <=400ms ${under(400)}% | <=500ms ${under(500)}% | <=1000ms ${under(1000)}%`);
  console.log(`  picks:`, tally(ok.map((r) => r.pick)));
  if (QUESTIONS_N >= 2) console.log(`  threat:`, tally(ok.map((r) => r.threat)));
  console.log(`  scores present: ${ok.filter((r) => r.scores).length}/${ok.length}`);
  const errs = tally(results.filter((r) => !r.ok).map((r) => r.error ?? `HTTP ${r.status}`));
  if (Object.keys(errs).length) console.log(`  errors:`, errs);

  let verdict: string;
  if (okRate < 0.98) verdict = "UNSTABLE: more than 2% failures. Fix network or quota first.";
  else if (p95 <= 400) verdict = "GO: BRAIN_TICK_MS=500.";
  else if (p95 <= 900) verdict = "ADJUST: BRAIN_TICK_MS=1000 (applies to every brain).";
  else verdict = "SLOW: BRAIN_TICK_MS=1000; lean on lockstep benchmark results for the story.";
  console.log(`\n  VERDICT: ${verdict}`);

  const file = `results-${LABEL}-${Date.now()}.csv`;
  writeFileSync(file, ["i,ms,ok,status,pick,threat,error", ...results.map((r) =>
    [r.i, r.ms.toFixed(1), r.ok, r.status, r.pick ?? "", r.threat ?? "", JSON.stringify(r.error ?? "")].join(","))].join("\n"));
  console.log(`  saved ${file}`);
}

// ---------- quality mode ----------
async function quality() {
  header();
  console.log(`  scenarios=${SCENARIOS.length} repeats=${REPEATS} pass>=${QUALITY_PASS}`);
  const rows: { id: string; story: string; expected: Action[]; majority?: Action; picks: Record<string, number>; pass: boolean; scores: unknown; p50: number }[] = [];
  for (const s of SCENARIOS) {
    const rs: Result[] = [];
    for (let k = 0; k < REPEATS; k++) rs.push(await callOnce(k, s.view));
    const ok = rs.filter((r) => r.ok);
    const picks = tally(ok.map((r) => r.pick));
    const majority = Object.entries(picks).sort((a, b) => b[1] - a[1])[0]?.[0] as Action | undefined;
    const pass = !!majority && s.expected.includes(majority);
    const p50 = pct(ok.map((r) => r.ms).sort((a, b) => a - b), 50);
    rows.push({ id: s.id, story: s.story, expected: s.expected, majority, picks, pass, scores: ok[0]?.scores ?? null, p50 });
    const sc = ok[0]?.scores
      ? Object.entries(ok[0].scores).map(([a, v]) => `${a} ${(Number(v) * 100).toFixed(0)}%`).join(", ")
      : "no scores";
    console.log(`  ${pass ? "PASS" : "MISS"} ${s.id}  picked ${majority ?? "(none)"}  expected ${s.expected.join("|")}  [${sc}]`);
    if (!pass) console.log(`        ${s.story}  picks=${JSON.stringify(picks)}${ok.length < rs.length ? `  failures=${rs.length - ok.length}` : ""}`);
  }
  printFirstRaw();
  const passed = rows.filter((r) => r.pass).length;
  console.log(`Quality: ${passed}/${SCENARIOS.length} sensible picks (gate: ${QUALITY_PASS}).`);
  console.log(passed >= QUALITY_PASS
    ? "  VERDICT: PROCEED."
    : "  VERDICT: REWORK the option wording (OPTION_SET_V1) or GuardianView fields, then rerun. Note what changed for the article.");
  const file = `results-${LABEL}-${Date.now()}.json`;
  writeFileSync(file, JSON.stringify({ when: new Date().toISOString(), questions: QUESTIONS_N, repeats: REPEATS, passed, rows, firstRaw }, null, 2));
  console.log(`  saved ${file}`);
}

(MODE === "quality" ? quality() : latency()).catch((e) => { console.error(e); process.exit(1); });
