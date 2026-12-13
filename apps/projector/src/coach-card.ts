/**
 * Coach card (SPEC CO-4, CO-5). Self-contained: its own DOM and CSS, so it stays clear of other HUD work.
 * Sits beside the results card and shows the Agent Framework Coach's tip, the tools it called,
 * and a word diff of its proposal. The presenter approves with A or rejects with X.
 * All server text goes in through textContent.
 */
import type { Room } from "@colyseus/sdk";
import { type CoachDecisionMsg, type CoachMsg } from "@bugswarm/shared";

export type DiffPart = { text: string; kind: "same" | "add" | "del" };

/**
 * Word-level diff (LCS). Texts are a sentence or two, so O(n*m) is fine.
 * Trailing punctuation doesn't make a word "changed" ("attackers" vs "attackers."); the new spelling wins.
 */
export function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.split(/\s+/).filter(Boolean), b = after.split(/\s+/).filter(Boolean);
  const bare = (w: string) => w.replace(/[.,;:!?]+$/, "");
  const A = a.map(bare), B = b.map(bare);
  const L = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) L[i]![j] = A[i] === B[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += " " + text; else out.push({ text, kind });
  };
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (A[i] === B[j]) { push(b[j]!, "same"); i++; j++; }
    else if (L[i + 1]![j]! >= L[i]![j + 1]!) push(a[i++]!, "del");
    else push(b[j++]!, "add");
  }
  while (i < a.length) push(a[i++]!, "del");
  while (j < b.length) push(b[j++]!, "add");
  return out;
}

const CSS = `
#coach { flex: 0 1 calc(600px * var(--k, 1)); max-width: 92vw; background: rgba(9, 9, 11, 0.94); font-size: calc(22px * var(--k, 1)); line-height: 1.4; padding: calc(22px * var(--k, 1)) calc(26px * var(--k, 1)); border: 2px solid #3f3f46; }
#coach.live { border-color: var(--accent); }
#coach .head { display: flex; gap: 10px; align-items: baseline; color: var(--quiet); font-size: calc(17px * var(--k, 1)); margin-bottom: 8px; }
#coach .head b { color: var(--ink); font-size: calc(24px * var(--k, 1)); }
#coach .head .src { margin-left: auto; }
#coach .tip { font-size: calc(26px * var(--k, 1)); }
#coach .tools { display: flex; flex-wrap: wrap; gap: 6px; margin: 12px 0 2px; }
#coach .tool { font: calc(15px * var(--k, 1)) ui-monospace, Menlo, Consolas, monospace; background: #18181b; border: 1px solid #3f3f46; border-radius: 6px; padding: 2px 8px; color: #d4d4d8; }
#coach .tool i { font-style: normal; color: var(--quiet); }
#coach .diff { margin-top: 14px; padding: 12px 14px; border-radius: 10px; background: #111114; font-size: calc(19px * var(--k, 1)); }
#coach .diff .cap { display: block; color: var(--quiet); font-size: calc(15px * var(--k, 1)); text-transform: uppercase; letter-spacing: 1px; margin: 4px 0 2px; }
#coach .del { color: #fca5a5; text-decoration: line-through; }
#coach .add { color: #111; background: #86efac; border-radius: 4px; padding: 0 3px; }
#coach .why { color: var(--quiet); font-size: calc(17px * var(--k, 1)); margin-top: 8px; }
#coach.asking { border-color: var(--warn); animation: coachpulse 1.4s ease-in-out infinite; }
@keyframes coachpulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(230, 159, 0, 0.0); } 50% { box-shadow: 0 0 calc(28px * var(--k, 1)) calc(4px * var(--k, 1)) rgba(230, 159, 0, 0.55); } }
#coach .ask { margin-top: 14px; padding: 12px 14px; border-radius: 10px; background: var(--warn); color: #111; font-weight: 700; font-size: calc(22px * var(--k, 1)); }
#coach .ask .row { display: flex; gap: 18px; flex-wrap: wrap; align-items: center; margin-top: 6px; font-size: calc(21px * var(--k, 1)); }
#coach .ask kbd { display: inline-block; min-width: 1.3em; text-align: center; background: #111; color: #fff; border-radius: 6px; padding: 0 8px; margin-right: 6px; }
#coach .ask .left { font-weight: 400; font-size: calc(17px * var(--k, 1)); margin-top: 6px; }
#coach .ask .bar { height: 5px; background: rgba(0,0,0,0.25); border-radius: 3px; margin-top: 8px; overflow: hidden; }
#coach .ask .bar i { display: block; height: 100%; background: #111; transition: width 0.25s linear; }
#coach .verdict { margin-top: 14px; padding: 10px 14px; border-radius: 10px; font-weight: 700; font-size: calc(22px * var(--k, 1)); }
#coach .verdict.ok { color: #111; background: #86efac; } #coach .verdict.no { color: var(--ink); background: #27272a; }
#coach .verdict small { display: block; font-weight: 400; font-size: calc(17px * var(--k, 1)); margin-top: 2px; }
#coach .next { margin-top: 12px; color: var(--quiet); font-size: calc(17px * var(--k, 1)); }
#coach .next kbd { border: 1px solid #52525b; border-radius: 5px; padding: 0 6px; margin: 0 2px; color: var(--ink); }
#coach .dots::after { content: ""; animation: coachdots 1.2s steps(4) infinite; }
@keyframes coachdots { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75% { content: "..."; } }
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** Mounts the card into the results overlay (`host`). Returns the presenter's approve/reject handler. */
export function mountCoachCard(room: Room, host: HTMLElement, presenter: boolean) {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  host.style.gap = "calc(24px * var(--k, 1))";
  host.style.flexWrap = "wrap";
  host.style.zIndex = "3"; // round-end cards sit above the corner panels (QR, presenter keys)

  const card = el("div", "panel");
  card.id = "coach";
  card.style.display = "none";
  host.append(card);

  let current: CoachMsg | null = null;
  let deadline = 0; // local clock: when the server keeps the current wording on its own
  let ticker = 0;

  const render = (m: CoachMsg, verdict?: CoachDecisionMsg) => {
    current = m;
    clearInterval(ticker);
    card.replaceChildren();
    card.classList.toggle("live", m.source !== "offline");
    card.classList.toggle("asking", !!m.proposal);
    const head = el("div", "head");
    head.append(el("b", "", "Coach"), el("span", "", m.source === "offline" ? "local summary" : "Microsoft Agent Framework"));
    const src = m.source === "coach" ? [m.model, m.ms != null ? `${(m.ms / 1000).toFixed(1)} s` : ""].filter(Boolean).join(" · ")
      : m.source === "offline" ? "offline" : "";
    head.append(el("span", "src", src));
    card.append(head);

    const tip = el("div", m.source === "thinking" ? "tip dots" : "tip", m.text);
    card.append(tip);

    if (m.trace?.length) {
      const tools = el("div", "tools");
      for (const t of m.trace) {
        const chip = el("span", "tool", `${t.tool}() `);
        if (t.note) chip.append(el("i", "", t.note));
        tools.append(chip);
      }
      card.append(tools);
    }

    const p = m.proposal;
    if (p) {
      const diff = el("div", "diff");
      diff.append(el("span", "cap", p.kind === "criteria" ? `Proposal: reword "${p.action}"` : "Proposal: reword the instructions"));
      const line = el("div");
      for (const part of wordDiff(p.before, p.after)) {
        line.append(part.kind === "same" ? document.createTextNode(part.text) : el("span", part.kind, part.text), document.createTextNode(" "));
      }
      diff.append(line);
      if (p.why) diff.append(el("div", "why", p.why));
      card.append(diff);

      // The one thing the room waits on: say who decides, how, and what happens if nobody does.
      const ask = el("div", "ask", presenter ? "Your call, presenter: use the Coach's wording?" : "Waiting for the presenter to decide...");
      if (presenter) {
        const row = el("div", "row");
        const yes = el("span"); yes.append(el("kbd", "", "A"), document.createTextNode("Yes, Decision uses it next round"));
        const no = el("span"); no.append(el("kbd", "", "X"), document.createTextNode("No, keep the old wording"));
        row.append(yes, no);
        ask.append(row);
      }
      const left = el("div", "left");
      const bar = el("div", "bar"), fill = el("i");
      bar.append(fill);
      ask.append(left, bar);
      card.append(ask);
      const limit = m.decideInMs;
      if (limit == null) { // no time limit (COACH_DECIDE_SECONDS=0)
        left.textContent = presenter ? "Waits for your answer. Starting a round keeps the old wording." : "";
        bar.remove();
      } else {
      deadline = performance.now() + limit;
      const tick = () => {
        const ms = Math.max(0, deadline - performance.now());
        left.textContent = `No answer in ${Math.ceil(ms / 1000)} s keeps the old wording. Starting a round does too.`;
        fill.style.width = `${(100 * ms) / Math.max(limit, 1)}%`;
      };
      tick();
      ticker = window.setInterval(tick, 250);
      }
    }
    if (verdict) {
      const v = el("div", verdict.approved ? "verdict ok" : "verdict no",
        verdict.approved ? `Approved ✓ New wording is live: option set ${verdict.optionSet}` : verdict.auto ? "No answer, so the old wording stays." : "Rejected ✗ The old wording stays.");
      v.append(el("small", "", verdict.approved ? "Press 3 to play Decision with it and compare." : "Decision keeps playing as before."));
      card.append(v);
    }
    // Never leave the stage guessing what comes next.
    if (presenter && m.source !== "thinking" && !m.proposal) {
      const next = el("div", "next", "Next round: ");
      next.append(el("kbd", "", "1"), document.createTextNode(" Random  "), el("kbd", "", "2"), document.createTextNode(" Rules  "),
        el("kbd", "", "3"), document.createTextNode(" Decision  ·  "), el("kbd", "", "Enter"), document.createTextNode(" close"));
      card.append(next);
    }
    card.style.display = "block";
  };

  room.onMessage("coach", (m: CoachMsg) => render(m));
  room.onMessage("coachDecision", (d: CoachDecisionMsg) => {
    if (current) render({ ...current, proposal: null }, d);
  });

  /** A / X from the presenter keyboard. Only acts while a proposal is on screen. */
  return (approve: boolean) => {
    if (!current?.proposal) return;
    room.send("presenter", { cmd: approve ? "approve" : "reject" });
  };
}
