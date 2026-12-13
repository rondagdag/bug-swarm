/**
 * Coach card (SPEC CO-4, CO-5). Self-contained: its own DOM and CSS, so it stays clear of other HUD work.
 * Sits beside the results card and shows the Agent Framework Coach's tip, the tools it called,
 * and a word diff of its proposal. The presenter approves with A or rejects with X.
 * All server text goes in through textContent.
 */
import type { Room } from "@colyseus/sdk";
import type { CoachDecisionMsg, CoachMsg } from "@bugswarm/shared";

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
#coach .keys { margin-top: 10px; font-size: calc(18px * var(--k, 1)); }
#coach .keys kbd { border: 1px solid #52525b; border-radius: 5px; padding: 0 6px; margin-right: 4px; }
#coach .verdict { margin-top: 12px; font-weight: 700; }
#coach .verdict.ok { color: #86efac; } #coach .verdict.no { color: var(--quiet); }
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

  const render = (m: CoachMsg, verdict?: CoachDecisionMsg) => {
    current = m;
    card.replaceChildren();
    card.classList.toggle("live", m.source !== "offline");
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
      if (presenter) {
        const keys = el("div", "keys");
        keys.append(el("kbd", "", "A"), document.createTextNode(" approve   "), el("kbd", "", "X"), document.createTextNode(" reject"));
        diff.append(keys);
      }
      card.append(diff);
    }
    if (verdict) {
      card.append(el("div", verdict.approved ? "verdict ok" : "verdict no",
        verdict.approved ? `Approved: Decision uses option set ${verdict.optionSet} from the next round.` : "Rejected: the wording stays as it is."));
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
