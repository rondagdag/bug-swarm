/**
 * The article's five charts, as SVG and (with Chrome or Edge installed) PNG at twice the size.
 * Plain SVG strings on purpose: no chart library to install. Fake runs carry a FAKE label on every picture.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ACTIONS, type Action } from "@bugswarm/shared";
import { actionShare, coachingCost, points, type Arm, type SizeResult, type TestResult } from "./coach-report.ts";
import type { ReviewEvent, RoundEvent, TestStore } from "./coach-store.ts";
import { meanCI, type Interval } from "./stats.ts";

const INK = "#191919", MUTED = "#666666", GRID = "#e6e6e6", BG = "#ffffff";
/** One color per version in every chart. The move colors are a separate set, used only in the action mix. */
const COLOR = { v1: "#8a8a8a", coach: "#257de0", repair: "#f47230", rules: "#00b894" };
const MOVE: Record<Action, string> = { hunt: "#257de0", guard: "#f47230", shockwave: "#00b894", firewall: "#f2a600", reboot: "#ee7fac" };
const NAME = { v1: "First wording", coach: "After the Coach", repair: "My own repair", rules: "Hand-written rules" };
const W = 1200;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f1 = (v: number) => Number(v.toFixed(1));
interface TextOpts { size?: number; color?: string; weight?: number; anchor?: "start" | "middle" | "end" }
const text = (x: number, y: number, s: string, o: TextOpts = {}) =>
  `<text x="${f1(x)}" y="${f1(y)}" font-size="${o.size ?? 18}" fill="${o.color ?? INK}" font-weight="${o.weight ?? 400}" text-anchor="${o.anchor ?? "start"}">${esc(s)}</text>`;
const line = (x1: number, y1: number, x2: number, y2: number, color: string, width = 1, dash = "") =>
  `<line x1="${f1(x1)}" y1="${f1(y1)}" x2="${f1(x2)}" y2="${f1(y2)}" stroke="${color}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ""} stroke-linecap="round"/>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, r = 0, extra = "") =>
  `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(Math.max(0, w))}" height="${f1(h)}" rx="${r}" fill="${fill}" ${extra}/>`;
const dot = (x: number, y: number, r: number, fill: string) => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="${fill}" stroke="${BG}" stroke-width="2"/>`;

export function wrap(s: string, chars: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of s.split(/\s+/)) {
    if (cur && cur.length + word.length + 1 > chars) { out.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  return cur ? [...out, cur] : out;
}

function page(h: number, title: string, sub: string, body: string, r: TestResult, foot: string): string {
  const c = r.saved.config, lines = wrap(`${foot} Bots only, ${c.examSeeds} exam rounds for each version.`, 125);
  const H = h + 30 + lines.length * 22;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif">
${rect(0, 0, W, H, BG)}
${text(50, 62, title, { size: 32, weight: 700 })}
${text(50, 96, sub, { size: 20, color: MUTED })}
${body}
${lines.map((l, i) => text(50, h + 24 + i * 22, l, { size: 15, color: MUTED })).join("\n")}
${r.saved.fake ? `${rect(W - 330, 22, 290, 34, "#191919", 6)}${text(W - 185, 45, "FAKE RUN, NOT A RESULT", { size: 17, color: "#ffffff", weight: 700, anchor: "middle" })}` : ""}
${!r.saved.fake && r.roundsLeft ? `${rect(W - 330, 22, 290, 34, "#191919", 6)}${text(W - 185, 45, "NOT FINISHED YET", { size: 17, color: "#ffffff", weight: 700, anchor: "middle" })}` : ""}
</svg>
`;
}

function legend(x: number, y: number, items: [string, string, ("dot" | "dash" | "box")?][]): string {
  return items.map(([name, color, kind = "dot"]) => {
    const mark = kind === "dash" ? line(x, y - 6, x + 26, y - 6, color, 3, "6 5") : kind === "box" ? rect(x + 6, y - 15, 16, 16, color, 3) : dot(x + 14, y - 6, 7, color);
    const s = mark + text(x + 34, y, name, { size: 17 });
    x += 34 + name.length * 9.2 + 26;
    return s;
  }).join("");
}

/** Win rate over several chains, averaged per seed first: the chains share seeds, so they aren't separate evidence. */
function poolRate(arms: Arm[]): Interval {
  const bySeed = new Map<number, RoundEvent[]>();
  for (const a of arms) for (const r of a.valid) (bySeed.get(r.seed) ?? bySeed.set(r.seed, []).get(r.seed)!).push(r);
  return meanCI([...bySeed.values()].filter((rs) => rs.length === arms.length).map((rs) => rs.filter((r) => r.guardianWon).length / rs.length));
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Moves labels apart when two lines end at nearly the same height. */
export function spread(ys: number[], gap: number): number[] {
  const order = ys.map((y, i) => ({ y, i })).sort((a, b) => a.y - b.y);
  for (let k = 1; k < order.length; k++) order[k]!.y = Math.max(order[k]!.y, order[k - 1]!.y + gap);
  const out = [...ys];
  for (const o of order) out[o.i] = o.y;
  return out;
}

function learningCurve(r: TestResult): string {
  const c = r.saved.config, top = 200, bottom = 540, steps = [0, ...c.examSteps], k = r.sizes.length, gap = 60, pw = (W - 130 - 50 - gap * (k - 1)) / k;
  const Y = (v: number) => bottom - clamp01(v) * (bottom - top);
  let s = legend(50, 140, [["Coach, average with 95% range", COLOR.coach], [`Each of the ${c.chains === 1 ? "practice runs" : `${c.chains} practice runs`}`, "#a8cbf4"], [NAME.repair, COLOR.repair, "dash"], [NAME.rules, COLOR.rules, "dash"]]);
  r.sizes.forEach((z, i) => {
    const x0 = 110 + i * (pw + gap), X = (step: number) => x0 + 14 + (step / c.steps) * (pw - 28);
    s += text(x0, top - 22, `${z.n} bugs`, { weight: 600, size: 20 });
    for (const v of [0, 0.25, 0.5, 0.75, 1]) { s += line(x0, Y(v), x0 + pw, Y(v), GRID); if (i === 0) s += text(x0 - 12, Y(v) + 6, `${v * 100}%`, { size: 16, color: MUTED, anchor: "end" }); }
    for (const st of steps) s += text(X(st), bottom + 28, String(st), { size: 16, color: MUTED, anchor: "middle" });
    for (const [a, color] of [[z.repair, COLOR.repair], [z.rules, COLOR.rules]] as const) if (a.valid.length) s += line(x0, Y(a.win.value), x0 + pw, Y(a.win.value), color, 3, "7 6");
    const at = (ch: number, st: number) => (st === 0 ? z.v1 : z.chains[ch]!.arms.find((a) => a.step === st)!);
    for (let ch = 0; ch < z.chains.length; ch++) {
      const pts = steps.map((st) => [st, at(ch, st)] as const).filter(([, a]) => a.valid.length);
      if (z.chains.length > 1) s += `<polyline fill="none" stroke="#a8cbf4" stroke-width="2" points="${pts.map(([st, a]) => `${f1(X(st))},${f1(Y(a.win.value))}`).join(" ")}"/>`;
    }
    const avg = steps.map((st) => [st, poolRate(st === 0 ? [z.v1] : z.chains.map((x, ch) => at(ch, st)).filter((a) => a.valid.length))] as const).filter(([, v]) => v.n);
    if (avg.length) {
      const up = avg.map(([st, v]) => `${f1(X(st))},${f1(Y(v.high))}`), down = [...avg].reverse().map(([st, v]) => `${f1(X(st))},${f1(Y(v.low))}`);
      s += `<polygon points="${[...up, ...down].join(" ")}" fill="${COLOR.coach}" opacity="0.13"/>`;
      s += `<polyline fill="none" stroke="${COLOR.coach}" stroke-width="3" points="${avg.map(([st, v]) => `${f1(X(st))},${f1(Y(v.value))}`).join(" ")}"/>`;
      for (const [st, v] of avg) s += dot(X(st), Y(v.value), 7, COLOR.coach);
      for (const [st, v] of [avg[0]!, avg.at(-1)!]) s += text(X(st), Y(v.value) - 15, `${Math.round(v.value * 100)}%`, { weight: 700, size: 18, anchor: st === 0 ? "start" : "end" });
    }
  });
  s += text(110 + (W - 160) / 2, bottom + 62, "Practice rounds reviewed by the Coach", { size: 17, color: MUTED, anchor: "middle" });
  return page(bottom + 90, "Did reflecting help?", "Rounds that the Guardian won in the exam", s, r, "Every wording played the same rounds, which the Coach never saw.");
}

function fourVersions(r: TestResult): string {
  const x0 = 300, x1 = 860, X = (v: number) => x0 + clamp01(v) * (x1 - x0), rowH = 38, groupH = 4 * rowH + 50, top = 178;
  const bottom = top + r.sizes.length * groupH - 20;
  let s = "";
  for (const v of [0, 0.25, 0.5, 0.75, 1]) s += line(X(v), top - 10, X(v), bottom, GRID) + text(X(v), bottom + 26, `${v * 100}%`, { size: 16, color: MUTED, anchor: "middle" });
  s += text(900, 146, "Points vs the first wording", { size: 17, color: MUTED });
  r.sizes.forEach((z, i) => {
    const y0 = top + i * groupH;
    s += text(50, y0 + 6, `${z.n} bugs`, { weight: 700, size: 20 });
    const rows: [keyof typeof NAME, Interval, string][] = [
      ["v1", z.v1.win, ""], ["coach", poolRate(z.finals), points(z.coachVsV1.win)], ["repair", z.repair.win, points(z.repairVsV1.win)], ["rules", z.rules.win, ""],
    ];
    rows.forEach(([a, v, d], j) => {
      const y = y0 + 36 + j * rowH;
      s += text(x0 - 20, y + 6, NAME[a], { anchor: "end", size: 17 });
      if (!v.n) { s += text(x0 + 8, y + 6, "not played yet", { size: 16, color: MUTED }); return; }
      s += line(X(v.low), y, X(v.high), y, COLOR[a], 4) + dot(X(v.value), y, 9, COLOR[a]) + text(X(v.high) + 12, y + 6, `${Math.round(v.value * 100)}%`, { weight: 600, size: 17 });
      if (d) s += text(900, y + 6, d, { size: 17 });
    });
  });
  return page(bottom + 40, "Four versions, the same exam", "Rounds that the Guardian won. The lines are 95% ranges.", s, r, "Points are paired, seed by seed. If the range in brackets crosses 0, the difference can be luck.");
}

function actionMix(r: TestResult): string {
  const x0 = 300, x1 = 1150, rowH = 44, groupH = 4 * rowH + 44, top = 190;
  let s = legend(50, 140, ACTIONS.map((a) => [a[0]!.toUpperCase() + a.slice(1), MOVE[a], "box"]));
  r.sizes.forEach((z, i) => {
    const y0 = top + i * groupH;
    s += text(50, y0 + 6, `${z.n} bugs`, { weight: 700, size: 20 });
    ([["v1", z.v1.valid], ["coach", z.finals.flatMap((a) => a.valid)], ["repair", z.repair.valid], ["rules", z.rules.valid]] as [keyof typeof NAME, RoundEvent[]][]).forEach(([a, rows], j) => {
      const y = y0 + 18 + j * rowH, m = actionShare(rows);
      s += text(x0 - 20, y + 22, NAME[a], { anchor: "end", size: 17 });
      if (!rows.length) { s += text(x0 + 8, y + 22, "not played yet", { size: 16, color: MUTED }); return; }
      let x = x0;
      for (const act of ACTIONS) {
        const w = m[act] * (x1 - x0);
        if (w > 0.5) s += rect(x, y, Math.max(1, w - 2), 32, MOVE[act], 3);
        if (w > 48) s += text(x + w / 2, y + 22, `${Math.round(m[act] * 100)}%`, { size: 16, weight: 600, anchor: "middle" });
        x += w;
      }
    });
  });
  return page(top + r.sizes.length * groupH, "What changed in the Guardian's behavior?", "Share of moves in the exam", s, r, "Moves under about 6% have no number here; summary.md has them all.");
}

/** The change shown on the card: from the coached version that gained the most. Chosen after the fact, and the card says so. */
export function cardChange(r: TestResult): { review: ReviewEvent; size: SizeResult; gain: number } | null {
  let best: { review: ReviewEvent; size: SizeResult; gain: number } | null = null;
  for (const z of r.sizes) for (const a of z.finals) {
    const gain = a.win.value - z.v1.win.value, mine = r.reviews.filter((x) => x.n === z.n && x.chain === a.chain && x.proposal);
    if (mine.length && (!best || gain > best.gain)) best = { review: mine.at(-1)!, size: z, gain };
  }
  return best;
}

function rewriteCard(r: TestResult): string {
  const c = cardChange(r);
  if (!c) return page(240, "What the Coach wrote", "No change was approved in this run", text(50, 170, "The Coach proposed no wording changes."), r, "");
  const p = c.review.proposal!, a = wrap(p.before, 98), b = wrap(p.after, 98), why = p.why ? wrap(`Why: ${p.why}`, 110) : [], lh = 30;
  let y = 150, s = "";
  for (const [name, lines, color] of [["Before", a, COLOR.v1], ["After", b, COLOR.coach]] as const) {
    const h = 56 + lines.length * lh;
    s += rect(50, y, 1100, h, "#f6f8fc", 10) + rect(50, y, 8, h, color, 4) + text(84, y + 36, name, { weight: 700, size: 18, color: MUTED });
    lines.forEach((l, i) => { s += text(84, y + 70 + i * lh, l, { size: 21 }); });
    y += h + 20;
  }
  why.forEach((l, i) => { s += text(50, y + 22 + i * 26, l, { size: 19 }); });
  return page(y + 30 + why.length * 26, `The Coach rewrote "${p.action ?? "the instructions"}"`, `${c.size.n} bugs, practice run ${c.review.chain}, round ${c.review.step}`, s, r,
    `The last change in the practice run that gained the most (${c.gain >= 0 ? "+" : ""}${Math.round(c.gain * 100)} points). I picked it after the exam, as an example.`);
}

function costPerPoint(store: TestStore, r: TestResult): string {
  const rows = r.sizes.map((z) => ({ z, c: coachingCost(store, r.saved.config, z.n) })), max = Math.max(0.01, ...rows.map(({ c }) => c.practiceUsd + c.reviewUsd));
  const x0 = 200, x1 = 760, X = (v: number) => (v / max) * (x1 - x0), top = 190, rowH = 90;
  let s = legend(50, 140, [["Decision, practice rounds", COLOR.coach, "box"], ["Coach reviews, highest possible price", "#a8cbf4", "box"]]);
  rows.forEach(({ z, c }, i) => {
    const y = top + i * rowH, w1 = X(c.practiceUsd), w2 = X(c.reviewUsd);
    s += text(x0 - 20, y + 31, `${z.n} bugs`, { anchor: "end", weight: 600, size: 19 });
    s += rect(x0, y, Math.max(2, w1 - 2), 48, COLOR.coach, 4) + rect(x0 + w1, y, Math.max(2, w2), 48, "#a8cbf4", 4);
    s += text(x0 + w1 + w2 + 16, y + 21, `$${(c.practiceUsd + c.reviewUsd).toFixed(2)}`, { weight: 700, size: 19 });
    s += text(x0 + w1 + w2 + 16, y + 44, z.coachVsV1.win.n ? `${points(z.coachVsV1.win)} points` : "no exam yet", { size: 17, color: MUTED });
  });
  return page(top + rows.length * rowH + 10, "What does one practice run cost?", "Cost to coach one version, and the win-rate points it gained", s, r, "The exam isn't included: you pay for it only to measure.");
}

// ---------- SVG to PNG ----------
function findBrowser(): string | null {
  const mac = (app: string) => `/Applications/${app}.app/Contents/MacOS/${app}`;
  return [process.env.CHROME ?? "", mac("Google Chrome"), mac("Microsoft Edge"), mac("Chromium"), mac("Brave Browser"),
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"].find((p) => p && existsSync(p)) ?? null;
}

function toPng(browser: string, svgFile: string, png: string, w: number, h: number): Promise<boolean> {
  const profile = mkdtempSync(join(tmpdir(), "coach-charts-")); // its own profile, so an open Chrome doesn't get in the way
  const args = ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", `--user-data-dir=${profile}`, "--force-device-scale-factor=2", `--window-size=${w},${h}`, `--screenshot=${png}`, pathToFileURL(svgFile).href];
  if (process.getuid?.() === 0) args.unshift("--no-sandbox"); // Chrome refuses to start as root without it (containers)
  return new Promise((done) => execFile(browser, args, { timeout: 30_000 }, () => {
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    done(existsSync(png) && statSync(png).size > 0);
  }));
}

export function chartSvgs(store: TestStore, r: TestResult): Record<string, string> {
  return { "1-learning-curve": learningCurve(r), "2-four-versions": fourVersions(r), "3-action-mix": actionMix(r), "4-rewrite-card": rewriteCard(r), "5-cost-per-point": costPerPoint(store, r) };
}

export async function drawCharts(store: TestStore, r: TestResult): Promise<{ files: string[]; note: string }> {
  const dir = join(store.dir, "charts"), browser = findBrowser(), files: string[] = [];
  mkdirSync(dir, { recursive: true });
  let failed = 0;
  for (const [name, svg] of Object.entries(chartSvgs(store, r))) {
    const file = join(dir, `${name}.svg`), png = join(dir, `${name}.png`);
    writeFileSync(file, svg); files.push(file);
    rmSync(png, { force: true }); // never leave an old picture next to new numbers
    if (!browser) continue;
    const [, w, h] = svg.match(/width="(\d+)" height="(\d+)"/)!;
    if (await toPng(browser, file, png, Number(w), Number(h))) files.push(png); else failed++;
  }
  const note = !browser ? "No Chrome or Edge found, so the charts are SVG only. Set CHROME to your browser's path, then run report again." : failed ? `${failed} charts couldn't be turned into PNG; the SVG files are fine.` : "";
  return { files, note };
}
