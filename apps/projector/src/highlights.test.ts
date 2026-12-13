import { describe, expect, it } from "vitest";
import { EXIT } from "@bugswarm/shared";
import { densest, HighlightTracker, type FrameBug } from "./highlights.ts";

const bug = (id: string, o: Partial<FrameBug> = {}): FrameBug => ({ id, name: id, bot: false, x: 0, z: 10, alive: true, carrying: false, ...o });
const frame = (t: number, bugs: FrameBug[], g = { gx: 0, gz: 4 }) => ({ t, ...g, zapR: 2, bugs });

/** A carry from a rack to the exit, passing `gap` metres outside the zap ring at t0 + 1000. */
function carry(tr: HighlightTracker, id: string, t0: number, gap: number, o: Partial<FrameBug> = {}) {
  tr.add(frame(t0, [bug(id, o)]));
  tr.add(frame(t0 + 500, [bug(id, { ...o, carrying: true })]));
  tr.add(frame(t0 + 1000, [bug(id, { ...o, carrying: true, x: 2 + gap, z: 4 })])); // Guardian at (0, 4), zap ring 2 m
  tr.add(frame(t0 + 1500, [bug(id, { ...o, carrying: true, x: EXIT.x, z: EXIT.z + 1 })]));
  tr.add(frame(t0 + 2000, [bug(id, { ...o, x: EXIT.x, z: EXIT.z })]));
}

describe("densest", () => {
  it("finds the busiest window", () => expect(densest([0, 9000, 9500, 10000, 20000], 5000)).toEqual({ count: 3, from: 9000, to: 10000 }));
  it("is null with no events", () => expect(densest([], 5000)).toBeNull());
});

describe("HighlightTracker", () => {
  it("MVP is the human with the most deliveries; bots never win it", () => {
    const tr = new HighlightTracker();
    carry(tr, "ann", 0, 5); carry(tr, "ann", 3000, 5); carry(tr, "bob", 6000, 5);
    carry(tr, "bot1", 10000, 5, { bot: true }); carry(tr, "bot1", 13000, 5, { bot: true }); carry(tr, "bot1", 16000, 5, { bot: true });
    expect(tr.result().mvp).toEqual({ name: "ann", tokens: 2, zaps: 0 });
  });

  it("closest call is the carry that came nearest the zap ring, a human's first", () => {
    const tr = new HighlightTracker();
    carry(tr, "far", 0, 1.5); carry(tr, "near", 3000, 0.4); carry(tr, "bot", 6000, 0.1, { bot: true });
    const h = tr.result();
    expect(h.close).toMatchObject({ name: "near", gapM: 0.4, at: 4000 });
    expect(h.replay).toMatchObject({ kind: "close", heroId: "near", slowAt: 4000, caption: "Closest call: near" });
    expect(h.replay!.to - h.replay!.from).toBeLessThanOrEqual(5000);
  });

  it("no close call when every carry stayed well away", () => {
    const tr = new HighlightTracker();
    carry(tr, "a", 0, 6); carry(tr, "b", 2500, 6); // delivered 2.5 s apart
    const h = tr.result();
    expect(h.close).toBeNull();
    expect(h.heist).toMatchObject({ count: 2 });
    expect(h.replay?.kind).toBe("heist");
  });

  it("a zapped carrier is not a delivery, and counts toward the Guardian's combo", () => {
    const tr = new HighlightTracker();
    const ids = ["a", "b", "c"];
    tr.add(frame(0, ids.map((id) => bug(id, { carrying: true }))));
    tr.add(frame(1000, ids.map((id) => bug(id, { alive: false }))));
    const h = tr.result();
    expect(h.mvp).toBeNull();
    expect(h.combo).toEqual({ count: 3, from: 1000, to: 1000 });
    expect(h.replay).toMatchObject({ kind: "combo", caption: "Guardian combo: 3 zaps in 1 s" });
  });

  it("reset forgets the last round", () => {
    const tr = new HighlightTracker();
    carry(tr, "a", 0, 0.2);
    tr.reset();
    expect(tr.result()).toEqual({ mvp: null, heist: null, close: null, combo: null, replay: null });
  });
});
