/** The Coach test's sizes, seeds and worst-case cost. Everything that decides what gets paid for is in this file. */
import { ROUND_SECONDS } from "@bugswarm/shared";
import { callsPerRound } from "./cost.ts";

export type SizeName = "pilot" | "lean" | "full";

export interface TestConfig {
  size: SizeName; ns: number[];
  /** Independent coaching runs per crowd size, and coaching steps in each. */
  chains: number; steps: number;
  /** Which coaching steps sit the exam (step 2 = the plan's "v3", step 5 = "v6"). Step 0 (v1) always does. */
  examSteps: number[];
  /** Exam rounds per version, and the first exam seed. The Coach never sees these. */
  examSeeds: number; examFirst: number;
  /** First practice seed. Every chain and step gets its own. */
  trainFirst: number;
  /** v1 plays the exam a second time at these sizes, to measure Decision's own noise. */
  noiseNs: number[];
  seconds: number; tickMs: number;
}

const base = { steps: 5, examSteps: [2, 5], seconds: ROUND_SECONDS, tickMs: 500 };

/**
 * The plan's sizes, plus the article's fourth version ("my own repair"). To fit that version under the plan's
 * 250,000-call cap, the pilot examines v1, the middle and the final version instead of all six.
 * The pilot has its own seeds, so looking at it doesn't spoil the exam.
 */
export const SIZES: Record<SizeName, { config: TestConfig; callCap: number; usdCap: number }> = {
  pilot: { callCap: 17_000, usdCap: 1, config: { ...base, size: "pilot", ns: [100], chains: 1, examSeeds: 20, examFirst: 2000, trainFirst: 5900, noiseNs: [] } },
  lean: { callCap: 250_000, usdCap: 10, config: { ...base, size: "lean", ns: [20, 100, 300], chains: 3, examSeeds: 50, examFirst: 1000, trainFirst: 5000, noiseNs: [100] } },
  full: { callCap: 500_000, usdCap: 21, config: { ...base, size: "full", ns: [20, 100, 300], chains: 3, examSeeds: 50, examFirst: 1000, trainFirst: 5000, noiseNs: [100], examSteps: [1, 2, 3, 4, 5] } },
};

/** Practice seeds never repeat across sizes, chains or steps (room for 10 steps and 10 chains per size). */
export const trainSeed = (c: TestConfig, n: number, chain: number, step: number) =>
  c.trainFirst + c.ns.indexOf(n) * 100 + (chain - 1) * 10 + (step - 1);

// ---------- money ----------
export const PRICE = {
  /** USD per 1M Decision input tokens; output is free (docs/results/cost-check.md). */
  decisionPer1M: Number(process.env.DECISION_USD_PER_1M ?? 0.042),
  /** Tokens per call measured on Dec 13, and the worst case we charge when a call doesn't report its tokens. */
  typicalTokens: 704, worstTokens: 900,
  /**
   * Charged per Coach review. An upper bound, not an estimate: 4 model calls x 3,000 output tokens x $2 per 1M,
   * plus their input at $0.25 per 1M (gpt-5-mini list price). The plan's estimate for a usual review is half a cent.
   */
  reviewMax: 0.03, reviewTypical: 0.005,
};
export const COACH_MAX_OUTPUT_TOKENS = 3000;
/** All Coach reviews in one results folder, retries included. */
export const REVIEW_CAP = 60;

export interface TestPlan { practiceRounds: number; examRounds: number; noiseRounds: number; rounds: number; calls: number; reviews: number }

export function planFor(c: TestConfig): TestPlan {
  const practiceRounds = c.ns.length * c.chains * c.steps;
  // v1 and the repair, once per crowd size; then the coached versions of every chain.
  const examRounds = c.ns.length * c.examSeeds * (2 + c.chains * c.examSteps.length);
  const noiseRounds = c.noiseNs.length * c.examSeeds;
  const rounds = practiceRounds + examRounds + noiseRounds;
  return { practiceRounds, examRounds, noiseRounds, rounds, calls: rounds * callsPerRound(c.seconds, c.tickMs), reviews: practiceRounds };
}

export const usdFor = (calls: number, reviews: number, tokensPerCall = PRICE.worstTokens) =>
  (calls * tokensPerCall * PRICE.decisionPer1M) / 1e6 + reviews * PRICE.reviewMax;

/** One lockstep worker makes about one call per 370 ms (Dec 13), so this many tokens a minute. */
export const WORKER_TPM = Math.round((60_000 / 370) * PRICE.typicalTokens);
/** Workers that fit a deployment's tokens-per-minute limit with 10% to spare. */
export const workersFor = (tpm: number) => Math.max(1, Math.floor((tpm * 0.9) / WORKER_TPM));
