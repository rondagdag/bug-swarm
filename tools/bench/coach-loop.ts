/**
 * The Coach test (Part 2 of the article): does the Guardian win more after the Coach rewrites Decision's wording?
 * Steps for a real run: docs/COACH_TEST.md.
 *
 *   npm run coach-test -- fake      # the whole test with stand-ins, $0, about a minute
 *   npm run coach-test -- plan      # rounds, calls and worst-case cost; no calls
 *   npm run coach-test -- pilot     # small paid run (at most $1), then look at it
 *   npm run coach-test -- lean      # the overnight run (at most $10, pilot included); same command resumes
 *   npm run coach-test -- full      # examines every coaching step (at most $21)
 *   npm run coach-test -- report    # rebuild summary.md, rounds.csv and the charts from what's on disk
 *
 * Options: --workers 4 · --out <folder> · --repair <option set file> · --tpm <tokens per minute> (plan only)
 *          --cap <calls>, --usd-cap <dollars> and --review-cap <Coach reviews> change the limits on purpose
 *          --size, --exam-seeds, --seconds, --python-coach, --no-charts (fake runs and tests)
 */
import { createHash } from "node:crypto";
import { execSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { askCoach } from "../../apps/server/src/coach.ts";
import { createDecisionClient } from "../../apps/server/src/brains/decision/client.ts";
import { startFakeDecision } from "../fake-decision/server.ts";
import type { AddressInfo } from "node:net";
import { drawCharts } from "./coach-charts.ts";
import { roundsLeft, runCoachTest, V1 } from "./coach-engine.ts";
import { planFor, PRICE, REVIEW_CAP, SIZES, usdFor, WORKER_TPM, workersFor, type SizeName, type TestConfig } from "./coach-plan.ts";
import { analyse, writeReport } from "./coach-report.ts";
import { chooseByText, COACH_TIMEOUT_MS, startCoachService, startFakeCoach, type CoachHandle } from "./coach-service.ts";
import { takeLock, TestStore, type SavedConfig } from "./coach-store.ts";
import { callsPerRound } from "./cost.ts";
import { loadOptionSet } from "./option-sets.ts";
import { meteredFetch, SpendMeter, sturdyClient, type StopSignal } from "./spend.ts";

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, "../..");
/** What a round depends on. If one of these changes mid-run, old and new rounds can't be compared. */
const GAME_FILES = [
  "packages/shared/src/index.ts", "apps/server/src/sim/world.ts", "apps/server/src/sim/guardian.ts", "apps/server/src/sim/bots.ts",
  "apps/server/src/brains/view.ts", "apps/server/src/brains/brain.ts", "apps/server/src/coach.ts", "apps/coach/coach/agent.py", "apps/coach/coach/tools.py",
  "tools/bench/option-sets.ts",
];

const has = (name: string) => process.argv.includes(`--${name}`);
function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value`);
  return v;
}
function num(name: string, def: number, whole = true): number {
  const v = arg(name);
  if (v === undefined) return def;
  const x = Number(v);
  if (!Number.isFinite(x) || x <= 0 || (whole && !Number.isInteger(x))) throw new Error(`--${name} must be a positive ${whole ? "whole " : ""}number (got ${v})`);
  return x;
}
const int = (n: number) => n.toLocaleString("en-US"), usd = (n: number) => `$${n.toFixed(2)}`;
/** Where the command was typed. npm itself runs this from tools/bench, which would make --out surprising. */
const cwd = process.env.INIT_CWD ?? process.cwd();
const show = (f: string) => { const r = relative(cwd, f); return r.startsWith("../..") ? f : r || "."; };

function printPlan() {
  const tpm = arg("tpm") ? num("tpm", 0) : null, per = 370 / 3_600_000;
  console.log("The Coach test, worst case for each size (nothing is called or paid by this command)\n");
  console.log("size    rounds   Decision calls   Coach reviews   likely cost   worst case   hard stop");
  let before = { rounds: 0, calls: 0, reviews: 0 };
  for (const name of ["pilot", "lean", "full"] as SizeName[]) {
    const p = planFor(SIZES[name].config), calls = p.calls + before.calls, reviews = p.reviews + before.reviews;
    const likely = (calls * PRICE.typicalTokens * PRICE.decisionPer1M) / 1e6 + reviews * PRICE.reviewTypical;
    console.log(`${name.padEnd(8)}${int(p.rounds + before.rounds).padStart(6)}${int(calls).padStart(17)}${String(reviews).padStart(16)}${usd(likely).padStart(14)}${usd(usdFor(calls, reviews)).padStart(13)}   ${int(SIZES[name].callCap)} calls or ${usd(SIZES[name].usdCap)}`);
    if (name === "pilot") before = { rounds: p.rounds, calls: p.calls, reviews: p.reviews };
  }
  const lean = planFor(SIZES.lean.config).calls;
  console.log(`\nlean and full include the pilot. The run stops itself at the hard stop, even below the worst case.`);
  console.log(`Time for lean: about ${(lean * per / 4).toFixed(0)} h with 4 workers, ${(lean * per / 2).toFixed(0)} h with 2, ${(lean * per).toFixed(0)} h with 1.`);
  console.log(`Rate limit: each worker needs about ${int(WORKER_TPM)} tokens per minute (TPM) and ${Math.round(60_000 / 370)} requests per minute.`);
  if (tpm) console.log(`With ${int(tpm)} TPM, use --workers ${Math.min(8, workersFor(tpm))}.`);
  else console.log(`4 workers need a limit of about ${int(Math.ceil((4 * WORKER_TPM) / 0.9 / 1000) * 1000)} TPM. Check yours, then: npm run coach-test -- plan --tpm <your limit>`);
}

function buildConfig(size: SizeName, fake: boolean): TestConfig {
  const c = { ...SIZES[size].config };
  if (!fake && (arg("exam-seeds") || arg("seconds"))) throw new Error("--exam-seeds and --seconds are for fake runs only");
  return { ...c, examSeeds: num("exam-seeds", fake && !has("size") ? 10 : c.examSeeds), seconds: num("seconds", c.seconds) };
}

async function run(size: SizeName, fake: boolean) {
  if (!(size in SIZES)) throw new Error(`--size must be one of ${Object.keys(SIZES).join(", ")}`);
  const base = resolve(cwd, arg("out") ?? join(root, fake ? "logs/coach-test-fake" : "docs/results/coach-test"));
  mkdirSync(base, { recursive: true });
  const unlock = takeLock(join(base, ".lock"));
  // A fake run starts over each time, unless it was given a folder of its own (to try stopping and resuming).
  if (fake && !arg("out")) for (const f of ["pilot", "lean", "full", "spend.json"]) rmSync(join(base, f), { recursive: true, force: true });
  const closers: (() => void)[] = [unlock], stop: StopSignal = { reason: null };
  let meter: SpendMeter | null = null;
  const onSignal = () => {
    if (stop.reason) { meter?.save(false); process.exit(130); } // asked twice
    console.log("\nStopping after the calls in flight. Press Ctrl-C again to quit at once.");
    stop.reason = "you stopped it";
  };
  process.on("SIGINT", onSignal); process.on("SIGTERM", onSignal);
  try {
    const config = buildConfig(size, fake), store = new TestStore(join(base, size));
    const repair = loadOptionSet(resolve(cwd, arg("repair") ?? join(here, "option-sets/repair.json")));
    const git = (cmd: string) => { try { return execSync(`git ${cmd}`, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return ""; } };
    const codeHash = createHash("sha256").update(GAME_FILES.map((f) => readFileSync(join(root, f), "utf8")).join("\0")).digest("hex").slice(0, 12);
    const saved: SavedConfig = { config, fake, v1: V1, repair, codeHash, commit: git("rev-parse --short HEAD") || "unknown", startedOn: new Date().toLocaleDateString("en-CA") };

    // Look before you pay: the big run needs a finished pilot in the same folder.
    if (!fake && size !== "pilot" && !has("skip-pilot")) {
      const pilot = existsSync(join(base, "pilot/config.json")) ? new TestStore(join(base, "pilot")) : null;
      if (!pilot?.config || pilot.config.fake || roundsLeft({ config: pilot.config.config, repair: pilot.config.repair, store: pilot }).rounds)
        throw new Error("run the pilot first (npm run coach-test -- pilot) and look at its summary, or pass --skip-pilot");
    }
    store.lockConfig(saved);

    // BENCH_CALL_CAP can only lower the size's own cap. Raising a limit takes --cap or --usd-cap, on purpose.
    const sizeCap = SIZES[size].callCap, envCap = Number(process.env.BENCH_CALL_CAP || sizeCap);
    meter = new SpendMeter(num("cap", Math.min(envCap, sizeCap)), num("usd-cap", SIZES[size].usdCap, false), join(base, "spend.json"), num("review-cap", REVIEW_CAP));
    const left = roundsLeft({ config, repair, store }), per = callsPerRound(config.seconds, config.tickMs), calls = left.rounds * per;
    const workers = num("workers", 4);
    console.log(`Coach test · ${size}${fake ? " · FAKE: no Azure, no cost, made-up results" : ""} · ${show(store.dir)}`);
    console.log(`${int(left.rounds)} Decision rounds and ${left.reviews} Coach reviews to go · ${int(calls)} calls · ${workers} at a time`);
    console.log(`used so far: ${int(meter.used)} calls, at most ${usd(meter.usd)} · hard stop: ${int(meter.cap)} calls or ${usd(meter.usdCap)}`);
    if (left.rounds && meter.used + calls > meter.cap) {
      const need = `this needs ${int(meter.used + calls)} calls in all, over the cap of ${int(meter.cap)}`;
      if (envCap < sizeCap && !arg("cap")) throw new Error(`${need}. BENCH_CALL_CAP is ${int(envCap)} in your .env; put BENCH_CALL_CAP=${sizeCap} in front of the command.`);
      // A new run that can't finish isn't worth starting. One that replayed a few rounds after a stop is worth ending:
      // the last rounds in line are only the noise check.
      if (![...store.rounds.values()].some((r) => r.calls)) throw new Error(`${need}. Raise it on purpose with --cap, or use a smaller size.`);
      console.log(`note: ${need}, so the last rounds may not be played. --cap ${int(meter.used + calls + 1000).replace(/,/g, "")} would cover them.`);
    }

    if (left.rounds || left.reviews) {
      // A laptop that falls asleep only pauses the run, but it costs hours of the night.
      if (process.platform === "darwin") spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" }).on("error", () => {});
      let endpoint = (process.env.AZURE_ENDPOINT ?? "").trim(), deployment = (process.env.DEPLOYMENT_NAME ?? "").trim(), apiKey = process.env.AZURE_API_KEY || undefined, coach: CoachHandle;
      if (fake) {
        const f = await startFakeDecision(0, { latencyMs: 0, failRate: Number(process.env.FAKE_FAIL_RATE ?? 0), choose: chooseByText });
        closers.push(() => { f.server.close(); f.server.closeAllConnections(); });
        endpoint = `http://127.0.0.1:${(f.server.address() as AddressInfo).port}`; deployment = "fake"; apiKey = undefined;
      }
      if (!endpoint || !deployment) throw new Error("Decision needs AZURE_ENDPOINT and DEPLOYMENT_NAME in .env");
      coach = fake && !has("python-coach") ? await startFakeCoach()
        : await startCoachService({ root, mode: fake ? "scripted" : "azure", logFile: join(base, "coach.log"), port: num("coach-port", 5081), reviewCap: meter.reviewCap });
      closers.push(coach.close);
      console.log(`Coach ready: ${coach.model}\n`);

      const spend = meter;
      let retries = 0, saidAt = 0;
      const client = sturdyClient(createDecisionClient({
        endpoint, deployment, apiKey, timeoutMs: 10_000, fetchImpl: meteredFetch(spend),
        tokenProvider: fake ? async () => ({ token: "fake", expiresOnTimestamp: Date.now() + 3_600_000 }) : undefined,
      }), {
        meter: spend, stop, delaysMs: fake ? [5, 10, 20, 40, 80, 160] : undefined,
        onRetry: (e) => { retries++; if (Date.now() - saidAt > 30_000) { saidAt = Date.now(); console.log(`  waiting and retrying (${e.message}${e.status === 429 ? ": rate limit, fewer --workers may be faster" : ""}) · ${retries} retries so far`); } },
      });
      const r = await runCoachTest({
        config, repair, store, meter: spend, stop, client, workers, log: (s) => console.log(s),
        askCoach: (req) => askCoach(req, { url: coach.url, key: coach.key, timeoutMs: COACH_TIMEOUT_MS + 5000 }),
      });
      if (retries) console.log(`${retries} calls were retried`);
      if (r.status !== "done") {
        console.log(`\n${r.status === "stopped" ? "Stopped" : "Not finished"}: ${r.reason}.`);
        for (const x of r.parked) console.log(`  ${x}`);
        console.log("Everything finished so far is saved. Run the same command again to carry on.");
        process.exitCode = 1;
      }
    }
    await report(store, meter);
    if (!fake && size === "pilot" && !process.exitCode) console.log("\nThat was the pilot, and nothing else will run. Read the summary before you start the overnight run.");
  } finally {
    closers.reverse().forEach((f) => f());
    process.off("SIGINT", onSignal); process.off("SIGTERM", onSignal);
  }
}

async function report(store: TestStore, meter: SpendMeter) {
  const result = analyse(store);
  const files = writeReport(store, result, { calls: meter.used, tokensPerCall: meter.tokensPerCall, decisionUsd: meter.decisionUsd, reviews: meter.reviews, usd: meter.usd });
  console.log("");
  for (const s of result.sizes) console.log(`${String(s.n).padStart(3)} bugs: v1 ${pc(s.v1.win)} · after the Coach ${pc(s.coachWin)} · my repair ${pc(s.repair.win)} · rules ${pc(s.rules.win)}  ->  the Coach: ${s.verdict}`);
  if (result.roundsLeft) console.log(`(${int(result.roundsLeft)} rounds still to play)`);
  console.log("");
  if (!has("no-charts")) {
    const c = await drawCharts(store, result);
    files.push(...c.files);
    if (c.note) console.log(c.note);
  }
  console.log(`Saved in ${show(store.dir)}:`);
  for (const f of files) console.log(`  ${relative(store.dir, f)}`);
}
const pc = (i: { value: number; n: number }) => (i.n ? `${Math.round(i.value * 100)}%` : "–");

async function main() {
  const cmd = process.argv[2] ?? "";
  if (cmd === "plan") return printPlan();
  if (cmd === "fake") return run((arg("size") ?? "lean") as SizeName, true);
  if (cmd === "pilot" || cmd === "lean" || cmd === "full") return run(cmd, false);
  if (cmd === "report") {
    const base = resolve(cwd, arg("out") ?? join(root, "docs/results/coach-test"));
    for (const size of arg("size") ? [arg("size")!] : ["pilot", "lean", "full"]) {
      if (!existsSync(join(base, size, "config.json"))) continue;
      console.log(`\n== ${size}`);
      await report(new TestStore(join(base, size)), new SpendMeter(SIZES[size as SizeName].callCap, SIZES[size as SizeName].usdCap, join(base, "spend.json")));
    }
    return;
  }
  console.log("Use one of: fake, plan, pilot, lean, full, report. Start with docs/COACH_TEST.md");
  process.exitCode = 1;
}

// A command, not a library: always run, so npm, npx and a symlinked folder all work.
main().catch((e: Error) => { console.error(`\n${e.message}`); process.exit(1); });
