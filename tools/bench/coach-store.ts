/**
 * What the Coach test remembers on disk, one JSON line per finished thing, so a stopped run carries on where it was.
 * A results folder holds: config.json (what was run), events.jsonl (rounds and reviews) and, one level up, spend.json.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Action, CoachProposal, CoachTraceStep, RoundResult } from "@bugswarm/shared";
import type { TickSummary } from "../../apps/server/src/coach.ts";
import type { BenchOptionSet } from "./option-sets.ts";
import type { TestConfig } from "./coach-plan.ts";

export interface RoundEvent {
  type: "round"; key: string; phase: "practice" | "exam" | "noise" | "rules";
  n: number; seed: number; hash: string; setId: string;
  valid: boolean; guardianWon: boolean; keptPct: number; zaps: number; actions: Record<Action, number>;
  calls: number; failures: number; fallbackShare: number; p50Ms: number | null; p95Ms: number | null;
  /** Mean Decision input tokens per call this round. */
  tokensPerCall: number | null;
  /** Practice rounds only: what the Coach reads. */
  result?: RoundResult; log?: TickSummary;
}
export interface ReviewEvent {
  type: "review"; key: string; n: number; chain: number; step: number;
  outcome: "approved" | "no proposal"; text: string; proposal: CoachProposal | null;
  before: BenchOptionSet; after: BenchOptionSet; trace: CoachTraceStep[]; model: string; ms: number | null;
}
export type TestEvent = RoundEvent | ReviewEvent;

export interface SavedConfig { config: TestConfig; fake: boolean; v1: BenchOptionSet; repair: BenchOptionSet; codeHash: string; commit: string; startedAt: string }

export class TestStore {
  readonly rounds = new Map<string, RoundEvent>();
  readonly reviews = new Map<string, ReviewEvent>();
  private file: string;
  constructor(readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, "events.jsonl");
    if (!existsSync(this.file)) return;
    const text = readFileSync(this.file, "utf8");
    // Every line ends with a newline. Text after the last one was cut off mid-write: drop it, that round replays.
    const whole = text.slice(0, text.lastIndexOf("\n") + 1);
    if (whole.length !== text.length) writeFileSync(this.file, whole);
    for (const line of whole.split("\n")) if (line) this.remember(JSON.parse(line) as TestEvent);
  }
  private remember(e: TestEvent) { if (e.type === "round") this.rounds.set(e.key, e); else this.reviews.set(e.key, e); }
  add<T extends TestEvent>(e: T): T { appendFileSync(this.file, JSON.stringify(e) + "\n"); this.remember(e); return e; }

  get config(): SavedConfig | null {
    const f = join(this.dir, "config.json");
    return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as SavedConfig) : null;
  }
  /** First start saves the setup. A restart must match it, or old and new rounds couldn't be compared. */
  lockConfig(c: SavedConfig) {
    const old = this.config;
    if (!old) { writeFileSync(join(this.dir, "config.json"), JSON.stringify(c, null, 2) + "\n"); return; }
    const parts: [string, (x: SavedConfig) => unknown][] = [
      ["the test size", (x) => x.config], ["fake or real models", (x) => x.fake], ["the v1 wording", (x) => x.v1],
      ["the repair wording", (x) => x.repair], ["the game code", (x) => x.codeHash],
    ];
    const changed = parts.filter(([, f]) => JSON.stringify(f(old)) !== JSON.stringify(f(c))).map(([name]) => name);
    if (changed.length) throw new Error(`${this.dir} was started with different settings (${changed.join(", ")}). Put them back to resume, or start fresh with --out <new folder>`);
  }
}

/** Two runs in one folder would spend twice. The lock names the process, so a crashed run's lock is ignored. */
export function takeLock(file: string): () => void {
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) {
    const pid = Number(readFileSync(file, "utf8"));
    let alive = false;
    try { process.kill(pid, 0); alive = pid !== process.pid; } catch (e) { alive = (e as NodeJS.ErrnoException).code === "EPERM"; }
    if (alive) throw new Error(`the Coach test is already running in this folder (process ${pid}). Stop it first with Ctrl-C`);
  }
  writeFileSync(file, String(process.pid));
  return () => rmSync(file, { force: true });
}
