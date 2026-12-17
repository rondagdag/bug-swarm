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
/* --c = HUD scale x fit. fit() lowers --fit only when the card can't fit the screen any other way. */
#coach { --c: calc(var(--k, 1) * var(--fit, 1)); flex: 0 0 calc(820px * var(--k, 1)); max-width: 92vw; max-height: 100%; box-sizing: border-box;
  display: flex; flex-direction: column; background: rgba(9, 9, 11, 0.97); font-size: calc(22px * var(--c)); line-height: 1.4;
  padding: calc(20px * var(--c)) calc(26px * var(--c)); border: 2px solid #3f3f46; }
#coach > * { flex: none; }
#coach.live { border-color: var(--accent); }
#coach .head { display: flex; gap: 10px; align-items: baseline; color: #a1a1aa; font-size: calc(17px * var(--c)); margin-bottom: calc(6px * var(--c)); }
#coach .head b { color: var(--ink); font-size: calc(24px * var(--c)); }
#coach .head .src { margin-left: auto; }
#coach .tip { font-size: calc(25px * var(--c)); color: #fafafa; }
#coach .tools { display: flex; flex-wrap: wrap; gap: calc(6px * var(--c)); margin: calc(10px * var(--c)) 0 0; }
#coach .tool { font: calc(15px * var(--c)) ui-monospace, Menlo, Consolas, monospace; background: #18181b; border: 1px solid #3f3f46; border-radius: 6px; padding: 1px 8px; color: #d4d4d8; }
#coach .tool i { font-style: normal; color: #a1a1aa; }
/* The proposal: new wording first, big and clean; the old wording below, dim, with the dropped words struck. */
#coach .diff { flex: 0 1 auto; min-height: 0; overflow: hidden; margin-top: calc(12px * var(--c)); padding: calc(12px * var(--c)) calc(16px * var(--c));
  border-radius: 10px; background: #18181b; border-left: calc(5px * var(--c)) solid #86efac; }
#coach .diff .cap { display: block; color: #a1a1aa; font-size: calc(15px * var(--c)); font-weight: 700; text-transform: uppercase; letter-spacing: 1px; margin-bottom: calc(2px * var(--c)); }
#coach .diff .now { font-size: calc(23px * var(--c)); color: #fafafa; }
#coach .diff .add { color: #86efac; font-weight: 700; text-decoration: underline; text-decoration-thickness: 2px; text-underline-offset: 3px; }
#coach .diff .was { margin-top: calc(8px * var(--c)); font-size: calc(17px * var(--c)); color: #a1a1aa; }
#coach .diff .was .cap { display: inline; font-size: inherit; margin-right: 6px; }
#coach .diff .del { color: #fca5a5; text-decoration: line-through; }
#coach .why { color: #d4d4d8; font-size: calc(17px * var(--c)); margin-top: calc(8px * var(--c)); }
#coach .why::before { content: "Why: "; color: #a1a1aa; font-weight: 700; }
#coach.fit1 .why, #coach.fit2 .tool i, #coach.fit3 .was { display: none; }
#coach.asking { border-color: var(--warn); animation: coachpulse 1.4s ease-in-out infinite; }
@keyframes coachpulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(230, 159, 0, 0.0); } 50% { box-shadow: 0 0 calc(28px * var(--k, 1)) calc(4px * var(--k, 1)) rgba(230, 159, 0, 0.55); } }
#coach .ask { margin-top: calc(12px * var(--c)); padding: calc(12px * var(--c)) calc(16px * var(--c)); border-radius: 10px; background: var(--warn); color: #111; font-weight: 700; font-size: calc(22px * var(--c)); }
#coach .ask .row { display: flex; gap: calc(10px * var(--c)) calc(24px * var(--c)); flex-wrap: wrap; align-items: center; margin-top: calc(8px * var(--c)); font-size: calc(21px * var(--c)); }
#coach .ask kbd { display: inline-block; min-width: 1.4em; text-align: center; background: #111; color: #fff; border-radius: 6px; padding: 2px 10px; margin-right: 8px; font-size: 1.1em; }
#coach .ask .left { font-weight: 500; font-size: calc(17px * var(--c)); margin-top: calc(6px * var(--c)); }
#coach .ask .bar { height: 5px; background: rgba(0,0,0,0.25); border-radius: 3px; margin-top: 8px; overflow: hidden; }
#coach .ask .bar i { display: block; height: 100%; background: #111; transition: width 0.25s linear; }
#coach .verdict { margin-top: calc(12px * var(--c)); padding: calc(10px * var(--c)) calc(14px * var(--c)); border-radius: 10px; font-weight: 700; font-size: calc(22px * var(--c)); }
#coach .verdict.ok { color: #111; background: #86efac; } #coach .verdict.no { color: var(--ink); background: #27272a; }
#coach .verdict small { display: block; font-weight: 400; font-size: calc(17px * var(--c)); margin-top: 2px; }
#coach .next { margin-top: calc(12px * var(--c)); color: #a1a1aa; font-size: calc(17px * var(--c)); }
#coach .next kbd { border: 1px solid #52525b; border-radius: 5px; padding: 0 6px; margin: 0 2px; color: var(--ink); }
#coach .dots::after { content: ""; animation: coachdots 1.2s steps(4) infinite; }
@keyframes coachdots { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75% { content: "..."; } }
/* Next to the Coach, the results card gives up some width so the two never crowd each other. */
#result:has(#coach[style*="block"]) #resultBody { max-width: 720px; } /* design px: #resultBody scales with zoom */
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
      diff.append(el("span", "cap", p.kind === "criteria" ? `New rule for "${p.action}"` : "New instructions"));
      const parts = wordDiff(p.before, p.after);
      const now = el("div", "now"), was = el("div", "was");
      was.append(el("span", "cap", "Was:"));
      for (const part of parts) {
        if (part.kind !== "del") now.append(part.kind === "add" ? el("span", "add", part.text) : document.createTextNode(part.text), document.createTextNode(" "));
        if (part.kind !== "add") was.append(part.kind === "del" ? el("span", "del", part.text) : document.createTextNode(part.text), document.createTextNode(" "));
      }
      diff.append(now, was);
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
    fit();
  };

  /**
   * Keep the whole card on screen, A/X prompt included (Ron's Dec 16 screenshot: a long live proposal pushed it off the bottom).
   * Drop the least needed lines first, then shrink the text a little; the diff box clips last, never the prompt.
   */
  const over = () => {
    const d = card.querySelector<HTMLElement>(".diff");
    return card.scrollHeight > card.clientHeight + 1 || (!!d && d.scrollHeight > d.clientHeight + 1);
  };
  const fit = () => {
    if (card.style.display === "none") return;
    card.classList.remove("fit1", "fit2", "fit3");
    card.style.removeProperty("--fit");
    for (const step of ["fit1", "fit2", "fit3"]) {
      if (!over()) return;
      card.classList.add(step);
    }
    for (let f = 0.95; f >= 0.7 && over(); f -= 0.05) card.style.setProperty("--fit", f.toFixed(2));
  };
  addEventListener("resize", () => requestAnimationFrame(fit));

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
