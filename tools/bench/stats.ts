/** Small, dependency-free stats for the benchmark report (BENCH-6). */

const Z95 = 1.96;

export interface Interval { value: number; low: number; high: number; n: number }

/** Win rate with a 95% Wilson interval. Safe for 0 or n wins. */
export function wilson(wins: number, n: number): Interval {
  if (n === 0) return { value: 0, low: 0, high: 0, n: 0 };
  const p = wins / n, z = Z95;
  const den = 1 + (z * z) / n, mid = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return { value: p, low: Math.max(0, mid - half), high: Math.min(1, mid + half), n };
}

/**
 * Mean with a 95% normal-approximation interval (fine for n ≥ ~30; the grid uses ≥ 100).
 * Used for mean kept % and for paired differences.
 */
export function meanCI(xs: number[]): Interval {
  const n = xs.length;
  if (n === 0) return { value: 0, low: 0, high: 0, n: 0 };
  const m = xs.reduce((a, x) => a + x, 0) / n;
  if (n === 1) return { value: m, low: m, high: m, n };
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
  const half = (Z95 * sd) / Math.sqrt(n);
  return { value: m, low: m - half, high: m + half, n };
}

/** Nearest-rank quantile (same rule as DecisionStats.pct). Null for no data. */
export function quantile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
}

export interface PairedRow { seed: number; guardianWon: boolean; keptPct: number }
export interface PairedDiff { pairs: number; winDiff: Interval; keptDiff: Interval }

/**
 * Paired difference A − B on the seeds both sides played (BENCH-2, BENCH-6).
 * Win diff is in win-rate points (−1..1); kept diff is in percentage points.
 */
export function pairedDiff(a: PairedRow[], b: PairedRow[]): PairedDiff {
  const bySeed = new Map(b.map((r) => [r.seed, r]));
  const wins: number[] = [], kept: number[] = [];
  for (const ra of a) {
    const rb = bySeed.get(ra.seed);
    if (!rb) continue;
    wins.push(Number(ra.guardianWon) - Number(rb.guardianWon));
    kept.push(ra.keptPct - rb.keptPct);
  }
  return { pairs: wins.length, winDiff: meanCI(wins), keptDiff: meanCI(kept) };
}
