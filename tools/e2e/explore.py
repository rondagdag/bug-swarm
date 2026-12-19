"""Exploratory e2e session for Phase 2: projector (presenter) + 4 phones in headless Chrome."""
import asyncio, math, json, sys
from playwright.async_api import async_playwright, TimeoutError as PlaywrightTimeoutError

import os
BASE = os.environ.get("BASE", "http://localhost:2580")
KEY = os.environ.get("ADMIN_KEY", "demo-presenter-key-0123")
SHOT = os.environ.get("SHOTS", "/tmp/")
notes = []
def note(ok, msg):
    notes.append(("OK  " if ok else "BUG ") + msg); print(("OK  " if ok else "BUG ") + msg, flush=True)

async def state(proj):
    return await proj.evaluate("""() => {
      const s = window.__bs.state;
      const bugs = {}; s.bugs.forEach((b, id) => bugs[id] = {name:b.name, x:b.xd/10, z:b.zd/10, alive:b.alive, carrying:b.carrying, ch:b.channelPct, score:b.score});
      return { phase:s.phase, round:s.round, timeLeft:s.timeLeft, total:s.tokensTotal, stolen:s.tokensStolen,
               racks: s.racks.map(r => ({id:r.id, x:r.xd/10, z:r.zd/10, tokens:r.tokens, start:r.tokensStart, fw:r.firewalledUntil})),
               g: {x:s.guardian.xd/10, z:s.guardian.zd/10, action:s.guardian.action, threat:s.guardian.threat, breaker:s.guardian.breaker, ms:s.guardian.decisionMs},
               source:s.brainSource, kind:s.scoresKind, budgetUsed:s.budgetUsed, budgetCap:s.budgetCap, simNow:s.simNow, bugs };
    }""")

class Stick:
    """Holds a phone's joystick pointer down and steers it."""
    def __init__(self, page): self.page, self.down, self.c = page, False, None
    async def aim(self, dx, dz):
        if not self.c:
            box = await self.page.locator("#stick").bounding_box()
            self.c = (box["x"] + box["width"]/2, box["y"] + box["height"]/2)
        cx, cy = self.c
        if not self.down:
            await self.page.mouse.move(cx, cy); await self.page.mouse.down(); self.down = True
        await self.page.mouse.move(cx + dx*60, cy - dz*60, steps=2)
    async def release(self):
        if self.down: await self.page.mouse.up(); self.down = False

async def drive_to(proj, phone, stick, name, tx, tz, tol=0.6, timeout=12, stop=True, ease=2.5):
    for _ in range(int(timeout/0.15)):
        s = await state(proj)
        me = next((b for b in s["bugs"].values() if b["name"] == name), None)
        if not me: return None
        d = math.hypot(tx-me["x"], tz-me["z"])
        if d <= tol:
            if stop: await stick.release()
            return me
        k = min(1.0, d / ease)  # ease off near the target, like a thumb does (bigger ease = gentler)
        await stick.aim(k*(tx-me["x"])/d, k*(tz-me["z"])/d)
        await asyncio.sleep(0.15)
    await stick.release()
    return None

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None,
            args=["--use-gl=angle","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist"])
        proj = await b.new_page(viewport={"width":1600,"height":900})
        errs = []
        proj.on("pageerror", lambda e: errs.append(f"projector: {e}"))
        await proj.goto(BASE + "/screen/?debug#k=" + KEY + "")
        await proj.wait_for_function("document.getElementById('qr').dataset.url", timeout=20000)
        url = await proj.evaluate("document.getElementById('qr').dataset.url")
        # These checks count real phones only; bots are covered by tools/e2e/solo.py (SOLO-1).
        await proj.evaluate("window.__bs.presenter({ cmd: 'botTarget', n: 0 })")
        ctx = await b.new_context(viewport={"width":390,"height":844}, is_mobile=True, has_touch=True,
            user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148")
        phones = []
        for i in range(4):
            ph = await ctx.new_page(); ph.on("pageerror", lambda e, i=i: errs.append(f"phone{i}: {e}"))
            await ph.goto(url); phones.append(ph)
        for ph in phones: await ph.wait_for_function("document.getElementById('name').textContent !== '…'", timeout=10000)
        names = [await ph.text_content("#name") for ph in phones]
        print("phones:", names)

        # --- 1. Mechanics round under the guard baseline (AI-4b): it never chases, so grab/carry/deliver
        #        doesn't depend on where a hunter wanders. Brain checks (Rules/Random/Decision) come in section 6.
        await proj.evaluate("window.__bs.presenter({ cmd: 'start', brain: 'guard' })")
        await asyncio.sleep(0.8)
        s = await state(proj)
        note(s["phase"] == "playing" and s["total"] > 0, f"guard-baseline round starts: {s['total']} tokens, {s['timeLeft']}s, guardian {s['g']['action']}")
        mech_round = s["round"]
        hud = await proj.text_content("#stats")
        note("kept" in hud and "GUARD" in hud, f"HUD shows round info: {' '.join(hud.split())}")
        ph0 = await phones[0].text_content("#status")
        note("s" in ph0 and ("go steal" in ph0 or "zapped" in ph0), f"phone shows round status: '{ph0}'")
        rr = await phones[0].is_visible("#reroll")
        note(not rr, "reroll is hidden during a round")
        await proj.screenshot(path=SHOT+"p2-start.png")

        async def guardian_settles():
            """Wait until the Guardian stops walking (it's slower than a bug, so it can still be en route)."""
            prev = None
            for _ in range(30):
                s = await state(proj); pos = (round(s["g"]["x"], 1), round(s["g"]["z"], 1))
                if pos == prev: return
                prev = pos; await asyncio.sleep(0.3)
        # Let the Guardian reach its guard post before picking the rack it is NOT guarding.
        await guardian_settles()

        # --- 2. Steal a token with phone 0: drive to the rack the Guardian is NOT guarding, channel, carry to exit ---
        s = await state(proj)
        g = s["g"]
        target = max(s["racks"], key=lambda r: math.hypot(r["x"]-g["x"], r["z"]-g["z"]))
        stick0 = Stick(phones[0])
        # A real player who gets zapped respawns and tries again; do the same once, since the slow Guardian can
        # still be walking to its post when we arrive (its path can skim the back of the rack).
        for attempt in (1, 2):
            # "Guard" parks on the rack's south side, so go around the back (north side is out of zap range).
            side = -4 if target["x"] <= 0 else 4  # outer edge: the Guardian comes from the centre
            await drive_to(proj, phones[0], stick0, names[0], target["x"] + side, target["z"] - 4, tol=1.0, timeout=10, stop=False)
            await drive_to(proj, phones[0], stick0, names[0], target["x"] + side, target["z"] + 1.5, tol=1.0, timeout=8, stop=False)
            # Our approach makes this rack "attacked", so the Guardian walks over to guard it. Its path can
            # skim the back of the rack, so wait for it to reach its post in front before the final approach.
            await guardian_settles()
            # Watch the phone's status from now on: with a gentle approach, the 1 s grab can finish mid-drive.
            seen = {"grab": ""}
            async def watch_grab():
                while not seen.get("done"):
                    st = await phones[0].text_content("#status")
                    if "grabbing" in st: seen["grab"] = st
                    await asyncio.sleep(0.05)
            watcher = asyncio.create_task(watch_grab())
            # Final approach: gentle, since 6 m/s plus network lag overshoots a tight target by up to ~2 m (into zap range).
            # Inside PICKUP_RANGE (1.5 m) of the rack and well north of the Guardian's post at z-2.
            me = await drive_to(proj, phones[0], stick0, names[0], target["x"], target["z"] + 0.9, tol=0.5, timeout=8, ease=6)
            reached = me is not None
            for _ in range(20):
                s = await state(proj); me = next(b for b in s["bugs"].values() if b["name"] == names[0])
                if me["carrying"] or not me["alive"]: break
                await asyncio.sleep(0.1)
            seen["done"] = True; await watcher
            if me["carrying"] or attempt == 2: break
            print(f"INFO zapped during the grab (attempt {attempt}): respawning and trying again")
            for _ in range(60):
                s = await state(proj); me = next(b for b in s["bugs"].values() if b["name"] == names[0])
                if me["alive"]: break
                await asyncio.sleep(0.1)
        note(reached or me["carrying"], f"phone 0 reached the back of {target['id']} by joystick")  # a mid-approach grab counts
        grabbed_text = seen["grab"]
        note(bool(grabbed_text), f"phone shows grab progress: '{grabbed_text}'")
        note(me["carrying"], f"phone 0 picked up a token (alive={me['alive']})")
        await proj.screenshot(path=SHOT+"p2-carrying.png")
        await asyncio.sleep(0.3)
        st = await phones[0].text_content("#status")
        note(("GOT ONE" in st) or not me["carrying"], f"phone says it's carrying: '{st}'")  # copy since #59
        if me["carrying"]:
            before = s["stolen"]
            await drive_to(proj, phones[0], stick0, names[0], target["x"] + side, target["z"] + 1.5, tol=1.0, timeout=6, stop=False)
            await drive_to(proj, phones[0], stick0, names[0], target["x"] + side, -15, tol=1.2, timeout=14, stop=False)
            me = await drive_to(proj, phones[0], stick0, names[0], 0, -19, tol=1.0, timeout=10)
            await asyncio.sleep(0.5)
            s = await state(proj)
            me = next(b for b in s["bugs"].values() if b["name"] == names[0])
            # Score can also include close calls (+1 each, SOLO-6), so the exact check is on tokens.
            goal = await phones[0].text_content("#goal")
            note(s["stolen"] == before + 1 and me["score"] >= 1 and "1/2 tokens" in goal,
                 f"delivered at the exit: stolen {before}->{s['stolen']}, score {me['score']}, phone goal '{goal}'")
            sc = await phones[0].text_content("#score")
            note(sc == str(me["score"]), f"phone score shows {sc} (server {me['score']})")

        # --- 3. Walk phone 1 into the Guardian: it should get zapped ---
        stick1 = Stick(phones[1])
        zapped_seen = ""
        for _ in range(80):
            s = await state(proj)
            me = next(b for b in s["bugs"].values() if b["name"] == names[1])
            if not me["alive"]:
                zapped_seen = await phones[1].text_content("#status"); break
            d = math.hypot(s["g"]["x"]-me["x"], s["g"]["z"]-me["z"]) or 1
            last = f"me ({me['x']:.1f},{me['z']:.1f}) guardian ({s['g']['x']:.1f},{s['g']['z']:.1f}) {s['g']['action']} d={d:.1f}"
            await stick1.aim((s["g"]["x"]-me["x"])/d, (s["g"]["z"]-me["z"])/d)
            await asyncio.sleep(0.15)
        await stick1.release()
        await asyncio.sleep(0.4)
        if not zapped_seen: zapped_seen = await phones[1].text_content("#status")
        note("zapped" in zapped_seen, f"walking into the Guardian zaps you: '{zapped_seen}'" + ("" if "zapped" in zapped_seen else f" [{last}]"))
        await proj.screenshot(path=SHOT+"p2-zap.png")
        await asyncio.sleep(3.2)
        s = await state(proj); me = next(b for b in s["bugs"].values() if b["name"] == names[1])
        note(me["alive"], f"respawned after ~3 s at ({me['x']},{me['z']})")

        # --- 4. Late joiner mid-round ---
        late = await ctx.new_page(); late.on("pageerror", lambda e: errs.append(f"late: {e}"))
        await late.goto(url)
        await late.wait_for_function("document.getElementById('name').textContent !== '…'", timeout=10000)
        await asyncio.sleep(0.5)
        lt = await late.text_content("#status")
        note("entering" in lt or "go steal" in lt, f"late joiner sees: '{lt}'")
        await late.screenshot(path=SHOT+"p2-late-phone.png")

        # --- 5. Wait for the round to end: results card + phones ---
        s = await state(proj)
        await asyncio.sleep(max(0, s["timeLeft"]) + 1.5)
        # Since #66 a highlight reel (~5 s, longer with slow-mo) can play before the results card.
        try: await proj.wait_for_function("getComputedStyle(document.getElementById('result')).display !== 'none'", timeout=15000)
        except PlaywrightTimeoutError: pass
        vis = await proj.is_visible("#result")
        card = " ".join((await proj.text_content("#resultBody") or "").split())
        note(vis and "kept" in card, f"results card: '{card[:160]}'")
        # Since #64 the round result is on the phone's state card; the small line says "round over".
        p0 = " ".join(((await phones[0].text_content("#card")) or "").split())
        note("stole" in p0, f"phone 0 end-of-round card: '{p0}'")
        await proj.screenshot(path=SHOT+"p2-result.png")
        await phones[0].screenshot(path=SHOT+"p2-phone-end.png")

        # --- 6. New round from 'ended', then stop mid-round, then double-R reset ---
        await proj.keyboard.press("1")
        await asyncio.sleep(0.6)
        s = await state(proj)
        note(s["phase"] == "playing" and s["round"] == mech_round + 1 and not await proj.is_visible("#result"), f"key 1 starts round {mech_round + 1} and hides the card (phase {s['phase']})")
        kind = await proj.text_content("#scoresKind"); badge = await proj.text_content("#brain")
        note(badge.strip() == "RANDOM" and "uniform" in kind, f"Random round: badge '{badge}', kind '{kind}'")
        await proj.screenshot(path=SHOT+"p3-random.png")
        await proj.keyboard.press("s"); await asyncio.sleep(0.4)
        await proj.keyboard.press("2"); await asyncio.sleep(0.8)
        # Phase 3: probability bars (PJ-3)
        bars = await proj.evaluate("""() => [...document.querySelectorAll('#bars .bar')].map(r => ({
            name: r.querySelector('.name').textContent, pct: r.querySelector('.pct').textContent,
            chosen: r.classList.contains('chosen'), na: r.classList.contains('na'),
            fillPx: r.querySelector('.fill').getBoundingClientRect().width,
            trackPx: r.querySelector('.track').getBoundingClientRect().width }))""")
        kind = await proj.text_content("#scoresKind")
        chosen = [b["name"] for b in bars if b["chosen"]]
        note(len(bars) == 5 and len(chosen) == 1 and all(b["pct"].endswith("%") or b["pct"] == "n/a" for b in bars),
             f"5 labelled bars, one chosen ({chosen}), kind '{kind}': " + ", ".join(f"{b['name']} {b['pct']}" for b in bars))
        # The fill's real pixel width must match its percentage (a CSS slip once drew every bar empty).
        fills_ok = all(abs(b["fillPx"] - (0 if b["na"] else int(b["pct"][:-1]) / 100 * b["trackPx"])) < 0.2 * b["trackPx"] + 2 for b in bars)
        note(fills_ok, "bar fills drawn to scale: " + ", ".join(f"{b['name']} {b['fillPx']:.0f}/{b['trackPx']:.0f}px" for b in bars))
        badge = await proj.text_content("#brain")
        note(badge.strip() == "RULES", f"Rules round badge: '{badge}'")
        moves = set()
        for _ in range(16):
            s = await state(proj); moves.add(s["g"]["action"]); await asyncio.sleep(0.5)
        note(len(moves) >= 1 and s["g"]["action"] in ("hunt", "guard", "shockwave", "firewall", "reboot"), f"Rules Guardian moves seen in 8 s: {sorted(moves)}")
        await proj.screenshot(path=SHOT+"p3-rules.png")
        await proj.keyboard.press("s"); await asyncio.sleep(0.4)
        await proj.keyboard.press("3"); await asyncio.sleep(1.2)
        s = await state(proj)
        badge = await proj.text_content("#brain"); cls = await proj.get_attribute("#brain", "class")
        if s["g"]["breaker"] == "off":
            # Server without Decision settings: Rules plays, labelled FALLBACK with the reason.
            note("FALLBACK" in badge and "not set up" in badge and "fallback" in (cls or ""), f"Decision round without Azure: badge '{badge}'")
            await proj.screenshot(path=SHOT+"p3-fallback.png")
        else:
            # Phase 4: live Decision (the local fake in e2e runs).
            kind = await proj.text_content("#scoresKind")
            note(s["source"] == "decision" and badge.startswith("DECISION ·") and badge.strip().endswith("ms") and "fallback" not in (cls or "") and kind == "model probabilities",
                 f"Decision plays live: badge '{badge}', bars '{kind}'")
            panel = await proj.text_content("#pDecision")
            note(panel == "online", f"presenter panel: Decision '{panel}', budget '{await proj.text_content('#pBudget')}'")
            await proj.screenshot(path=SHOT+"p4-decision.png")
            await proj.keyboard.press("o")
            flipped = False
            for _ in range(14):   # one 500 ms tick, plus sync slack
                await asyncio.sleep(0.05)
                if "FALLBACK" in (await proj.text_content("#brain")): flipped = True; break
            badge = await proj.text_content("#brain"); cls = await proj.get_attribute("#brain", "class")
            note(flipped and "(offline)" in badge and "fallback" in (cls or "") and await proj.text_content("#pOffline") == "ON",
                 f"O forces offline: badge '{badge}' (amber), panel '{await proj.text_content('#pDecision')}'")
            await proj.screenshot(path=SHOT+"p4-offline.png")
            await proj.keyboard.press("o"); await asyncio.sleep(1.2)
            badge = await proj.text_content("#brain")
            note(badge.startswith("DECISION ·"), f"O again: Decision is back ('{badge}')")
            cap = (await state(proj))["budgetCap"]
            await proj.keyboard.press("b"); await asyncio.sleep(0.5)
            s = await state(proj)
            note(s["budgetCap"] == cap + 1000 and str(s["budgetCap"]) in await proj.text_content("#pBudget"), f"B raises the budget: {cap} → {s['budgetCap']} ('{await proj.text_content('#pBudget')}')")
        await proj.keyboard.press("s")
        await asyncio.sleep(0.5)
        s = await state(proj)
        note(s["phase"] == "lobby" and all(r["tokens"] == 0 for r in s["racks"]), "S stops the round; racks empty")
        await proj.keyboard.press("r")
        await asyncio.sleep(0.3)
        s1 = await state(proj)
        kept_score = next(b for b in s1["bugs"].values() if b["name"] == names[0])["score"]
        await proj.keyboard.press("r")
        await asyncio.sleep(0.5)
        s2 = await state(proj)
        reset_score = next(b for b in s2["bugs"].values() if b["name"] == names[0])["score"]
        note(kept_score >= 1 and reset_score == 0 and s2["round"] == 0, f"one R keeps scores ({kept_score}); R R resets ({reset_score}), round {s2['round']}")

        # --- 7. Presenter reload mid-round: same room ---
        await proj.keyboard.press("2")
        await asyncio.sleep(0.5)
        rid_before = await proj.evaluate("sessionStorage.getItem('bs.roomId')")
        await proj.reload()
        await proj.wait_for_function("window.__bs && window.__bs.state.phase", timeout=15000)
        await asyncio.sleep(0.8)
        s = await state(proj)
        rid_after = await proj.evaluate("sessionStorage.getItem('bs.roomId')")
        note(rid_before == rid_after and s["phase"] == "playing" and len(s["bugs"]) == 5, f"presenter reload rejoins the same room mid-round ({len(s['bugs'])} bugs, phase {s['phase']})")
        await proj.screenshot(path=SHOT+"p2-reload.png")

        # --- 8. Phone reload ---
        await phones[2].reload()
        try:
            await phones[2].wait_for_function(
                "document.getElementById('sPlay').classList.contains('on') && document.getElementById('name').textContent !== '…'",
                timeout=10000)
        except PlaywrightTimeoutError:
            pass
        t = await phones[2].text_content("body")
        on_play = await phones[2].is_visible("#sPlay")
        reloaded_name = await phones[2].text_content("#name")
        note(on_play and reloaded_name == names[2],
             f"phone reload -> play screen visible={on_play}, same identity={reloaded_name == names[2]}; text: '{' '.join(t.split())[:120]}'")

        note(not errs, f"page errors: {errs or 'none'}")
        await b.close()
    print("\n".join(notes))
    if any(line.startswith("BUG ") for line in notes):
        sys.exit(1)

if __name__ == '__main__':
    asyncio.run(main())
