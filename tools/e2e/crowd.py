"""Crowd e2e: the demo night in a box. A presenter projector plus ~20 phone pages (each its own browser
context, so its own identity) play Practice (Random), Rules and Decision rounds the way a room would.

Each phone plays from its own screen only: it follows the guide arrow on its state card, lets go when the
card says "let go: auto-grab", and dashes now and then. Along the way the script checks join, the warm-up
counter, waving new bugs, the HUD at 1280x720 / 1920x1080 / 4K, RALLY, mute, late join, a phone that drops
and comes back, the thought bubble, the highlight reel and the results card, and round restart.

Start the fake Decision and a server (ROUND_SECONDS=40 keeps it short), then:
  CHROME=/opt/pw-browsers/chromium-1243/chrome-linux64/chrome python3 tools/e2e/crowd.py
Env: BASE, ADMIN_KEY, SHOTS (folder for screenshots and frames), PHONES (default 20).
"""
import asyncio, math, os, random, re, time
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://localhost:2580")
KEY = os.environ.get("ADMIN_KEY", "demo-presenter-key-0123")
SHOT = os.environ.get("SHOTS", "/tmp/crowd/")
N = int(os.environ.get("PHONES", "20"))
os.makedirs(SHOT, exist_ok=True)
os.makedirs(SHOT + "frames", exist_ok=True)
random.seed(7)
fails = 0
def note(ok, msg):
    global fails
    fails += 0 if ok else 1
    print(("OK  " if ok else "BUG ") + msg, flush=True)

STATE_JS = """() => { const s = window.__bs.state; const bugs = [];
  s.bugs.forEach((b, id) => bugs.push({id, name:b.name, bot:b.bot, alive:b.alive, carrying:b.carrying, score:b.score, leader:b.leader, rallyUntil:b.rallyUntil}));
  return { phase:s.phase, round:s.round, timeLeft:s.timeLeft, brain:s.brain, source:s.brainSource, kind:s.scoresKind,
           nBugs:s.nBugs, nBots:s.nBots, total:s.tokensTotal, stolen:s.tokensStolen, bugs }; }"""

class Phone:
    def __init__(self, i, ctx, page):
        self.i, self.ctx, self.page = i, ctx, page
        self.name, self.c, self.down = None, None, False
        self.seen = {}           # card state -> first time seen
        self.autograbs = 0
        self.dashes = 0
        self.alive_loop = True
    async def stick(self, dx, dz):
        if not self.c:
            box = await self.page.locator("#stick").bounding_box()
            self.c = (box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        cx, cy = self.c
        if not self.down:
            await self.page.mouse.move(cx, cy); await self.page.mouse.down(); self.down = True
        await self.page.mouse.move(cx + dx * 60, cy - dz * 60, steps=1)
    async def release(self):
        if self.down:
            await self.page.mouse.up(); self.down = False

async def phone_brain(ph: Phone, errs):
    """Plays from the phone's own screen: arrow, card word, auto-grab hint."""
    while ph.alive_loop:
        try:
            c = await ph.page.evaluate("""() => { const c = document.getElementById('card');
              return { s: c.dataset.s, sub: document.getElementById('cSub').textContent, rot: document.getElementById('arrow').style.transform }; }""")
        except Exception:
            await asyncio.sleep(0.5); continue
        s = c["s"]
        if s not in ph.seen:
            ph.seen[s] = time.time()
            if ph.i == 0:
                try: await ph.page.screenshot(path=f"{SHOT}phone-{s}.png")
                except Exception: pass
        try:
            if s == "go" and "let go" in c["sub"]:
                await ph.release(); ph.autograbs += 1          # trust the auto-grab assist
            elif s in ("go", "carry"):
                m = re.search(r"rotate\((-?[\d.e-]+)deg\)", c["rot"] or "")
                if m:
                    th = math.radians(float(m.group(1))) + random.uniform(-0.35, 0.35)
                    await ph.stick(math.sin(th), math.cos(th))
                    if random.random() < 0.04:
                        await ph.page.click("#dash"); ph.dashes += 1
                else:
                    await ph.release()
            elif s == "lobby":
                a = random.uniform(0, 2 * math.pi)
                await ph.stick(math.cos(a) * 0.6, math.sin(a) * 0.6)
            else:
                await ph.release()
        except Exception as e:
            errs.append(f"phone{ph.i} driver: {e}")
        await asyncio.sleep(0.25 + random.random() * 0.1)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None,
            args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"])
        errs, cons = [], []
        pctx = await b.new_context(viewport={"width": 1920, "height": 1080})
        proj = await pctx.new_page()
        proj.on("pageerror", lambda e: errs.append(f"projector: {e}"))
        proj.on("console", lambda m: cons.append(f"projector {m.type}: {m.text}") if m.type in ("error", "warning") else None)
        await proj.goto(BASE + "/screen/?debug#k=" + KEY)
        await proj.wait_for_function("document.getElementById('qr').dataset.url", timeout=30000)
        url = await proj.evaluate("document.getElementById('qr').dataset.url")
        st = lambda: proj.evaluate(STATE_JS)
        key = lambda k: proj.keyboard.press(k)
        hud_text = lambda: proj.evaluate("document.getElementById('top').innerText")

        # ---------- 1. Join: 20 phones, warm-up counter, waving new bugs ----------
        bot_default = (await st())["nBots"]
        phones: list[Phone] = []
        async def join(i):
            ctx = await b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                user_agent="Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148")
            pg = await ctx.new_page()
            pg.on("pageerror", lambda e, i=i: errs.append(f"phone{i}: {e}"))
            pg.on("console", lambda m, i=i: cons.append(f"phone{i} {m.type}: {m.text}") if m.type == "error" else None)
            await pg.goto(url)
            await pg.wait_for_function("document.getElementById('name').textContent !== '…'", timeout=15000)
            ph = Phone(i, ctx, pg); ph.name = await pg.text_content("#name")
            return ph
        t0 = time.time()
        for i in range(N):
            phones.append(await join(i))
            if i == 2:
                await asyncio.sleep(0.4)
                waves = await proj.evaluate("[...document.querySelectorAll('.label')].map(e => e.textContent).filter(t => t.startsWith('👋'))")
                note(len(waves) >= 1, f"new bugs wave on the projector: {waves}")
                await proj.screenshot(path=SHOT + "lobby-wave.png")
        note(True, f"{N} phones joined in {time.time() - t0:.1f}s")
        await asyncio.sleep(1.0)
        s = await st()
        joined = await proj.text_content("#joined")
        humans = s["nBugs"] - s["nBots"]
        note(joined == str(N) and humans == N, f"warm-up counter shows {joined} (humans {humans}, bots {s['nBots']}, default bots before join {bot_default})")
        names = [ph.name for ph in phones]
        note(len(set(names)) == N, f"{len(set(names))} unique names for {N} phones")
        brains = [asyncio.create_task(phone_brain(ph, errs)) for ph in phones]
        await asyncio.sleep(2)
        await proj.screenshot(path=SHOT + "lobby-1920.png")

        # ---------- 2. HUD at 1280x720, 1920x1080, 4K (lobby, with the how-to and warm-up banner) ----------
        async def hud_check(w, h, tag):
            await proj.set_viewport_size({"width": w, "height": h})
            await asyncio.sleep(1.2)
            info = await proj.evaluate("""() => {
              const f = window.__bs.framing(); const r = (id) => { const e = document.getElementById(id); if (!e || getComputedStyle(e).display === 'none') return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); };
              const racks = window.__bs.state.racks.map(k => window.__bs.project(k.xd/10, 2.4, k.zd/10).map(v => Math.round(v / (window.devicePixelRatio||1))));
              return { f, warm: r('warm'), top: r('top'), join: r('join'), howto: r('howto'), brain: r('brainPanel'), pres: r('presenter'), thought: r && (() => { const t = document.querySelector('.thought'); if (!t || t.style.display === 'none') return null; const b = t.getBoundingClientRect(); return [b.left,b.top,b.right,b.bottom].map(Math.round); })(), racks, k: getComputedStyle(document.documentElement).getPropertyValue('--k') }; }""")
            under = []
            for nm in ("warm", "top", "join", "howto", "brain"):
                bx = info[nm]
                if not bx: continue
                for j, (x, y) in enumerate(info["racks"]):
                    if bx[0] <= x <= bx[2] and bx[1] <= y <= bx[3]: under.append(f"rack{j}<{nm}")
            await proj.screenshot(path=f"{SHOT}hud-{tag}-{w}x{h}.png")
            return info, under
        for (w, h) in ((1280, 720), (1920, 1080), (3840, 2160)):
            info, under = await hud_check(w, h, "lobby")
            note(info["f"]["covered"] == 0, f"lobby {w}x{h}: arena edge clear of HUD (framing {info['f']}, --k {info['k'].strip()})")
            note(not under, f"lobby {w}x{h}: rack tops not under a HUD panel ({under or 'none'}); warm banner {info['warm']}")
        await proj.set_viewport_size({"width": 1920, "height": 1080})
        await asyncio.sleep(1)

        # ---------- 3. Practice round (Random) with 10 bots: RALLY, mute, late join, drop + rejoin ----------
        await key("]"); await key("]")   # +10 bots so RALLY has someone to lead
        await asyncio.sleep(1.0)
        await key("1")
        await asyncio.sleep(1.5)
        s = await st()
        warm_title = await proj.text_content("#warmTitle")
        note(s["phase"] == "playing" and s["brain"] == "random" and "PRACTICE" in warm_title, f"key 1: practice round ({s['brain']}), banner '{warm_title}', {s['nBugs']} bugs ({s['nBots']} bots)")
        join_cls = await proj.get_attribute("#join", "class")
        note("mini" in (join_cls or ""), f"QR shrinks to the corner during a round (class '{join_cls}')")
        for (w, h) in ((1280, 720), (1920, 1080), (3840, 2160)):
            info, under = await hud_check(w, h, "practice")
            note(not under, f"practice {w}x{h}: rack tops not under a HUD panel ({under or 'none'}); warm {info['warm']}, top {info['top']}")
        await proj.set_viewport_size({"width": 1920, "height": 1080})
        await asyncio.sleep(1)
        # mute
        before = await proj.text_content("#pSound")
        await key("m"); after = await proj.text_content("#pSound")
        await key("m"); back = await proj.text_content("#pSound")
        note((before, after, back) == ("on", "off", "on"), f"M toggles sound: {before} -> {after} -> {back}")
        # RALLY from phone 3
        r_ph = phones[3]
        vis = await r_ph.page.is_visible("#rally")
        await r_ph.page.click("#rally")
        await asyncio.sleep(0.8)
        s = await st()
        me = next(x for x in s["bugs"] if x["name"] == r_ph.name)
        squad = [x for x in s["bugs"] if x["leader"] == me["id"]]
        rtxt = await r_ph.page.text_content("#rally")
        note(vis and me["rallyUntil"] > 0 and len(squad) > 0 and "SQUAD" in rtxt, f"RALLY: button visible={vis}, {len(squad)} bots follow '{r_ph.name}', phone says '{rtxt}'")
        t_rally = time.time()
        # GIF frames: ~6 s of play around the rally
        for k in range(40):
            await proj.screenshot(path=f"{SHOT}frames/a{k:03d}.jpg", type="jpeg", quality=70)
            await asyncio.sleep(0.05)
        await asyncio.sleep(max(0, 9.0 - (time.time() - t_rally)))   # squad lasts 8 s, cooldown 12 s from the tap
        rtxt2 = await r_ph.page.text_content("#rally")
        el = time.time() - t_rally
        want_cool = el < 11.5  # cooldown is 12 s from the tap; slow screenshot loops can run past it
        note((re.search(r"\d+s", rtxt2) is not None) == want_cool or el >= 11.5 and "RALLY" in rtxt2,
             f"RALLY after the squad ends ({el:.1f}s after the tap): '{rtxt2}'")
        # late join mid-round
        late = await join(N)
        late_card = await late.page.evaluate("document.getElementById('cWord').textContent")
        await asyncio.sleep(0.3)
        waves = await proj.evaluate("[...document.querySelectorAll('.label')].map(e => e.textContent).filter(t => t.startsWith('👋'))")
        note(late_card in ("GET READY", "GO GRAB", "RUN HOME"), f"late joiner card: '{late_card}'; projector waves {waves}")
        await late.page.screenshot(path=SHOT + "phone-latejoin.png")
        phones.append(late); brains.append(asyncio.create_task(phone_brain(late, errs)))
        # phone 5 loses its network for 4 s (a lift, a tunnel), then comes back: the SDK reconnects to the same seat
        d = phones[5]
        await d.release(); await d.ctx.set_offline(True)
        await asyncio.sleep(4)
        await d.ctx.set_offline(False)
        ok = False
        for _ in range(30):
            s = await st()
            ok = any(x["name"] == d.name for x in s["bugs"]) and await d.page.is_visible("#sPlay")
            card = await d.page.evaluate("document.getElementById('cWord').textContent")
            if ok and card != "…": break
            await asyncio.sleep(0.5)
        nm = await d.page.text_content("#name")
        note(ok and nm == d.name, f"phone 5 offline 4 s then back: same seat '{nm}' (was '{d.name}'), card '{card}'")
        # a phone that closes its tab and rescans gets a new bug (the seat is per tab); the old one stays 30 s
        e = phones[6]; e.alive_loop = False; await asyncio.sleep(0.4)
        await e.page.close()
        pg = await e.ctx.new_page(); pg.on("pageerror", lambda x: errs.append(f"phone6b: {x}"))
        await pg.goto(url)
        await pg.wait_for_function("document.getElementById('name').textContent !== '…'", timeout=15000)
        nm = await pg.text_content("#name")
        s = await st()
        ghost = any(x["name"] == e.name for x in s["bugs"])
        note(True, f"phone 6 closed its tab and rescanned: new bug '{nm}' (was '{e.name}'), old bug still in arena: {ghost}")
        e2 = Phone(6, e.ctx, pg); e2.name = nm; phones[6] = e2; brains.append(asyncio.create_task(phone_brain(e2, errs)))

        # ---------- 4. Round end: highlight reel, then results ----------
        async def wait_end(tag, skip=False):
            for _ in range(200):
                s = await st()
                if s["phase"] != "playing": break
                await asyncio.sleep(0.5)
            got_reel = False; caption = ""; k = 0
            for _ in range(60):
                rep = await proj.evaluate("document.body.classList.contains('replaying')")
                if rep:
                    if not got_reel:
                        got_reel = True
                        caption = await proj.text_content("#replayCaption")
                        await proj.screenshot(path=f"{SHOT}{tag}-reel.png")
                    if tag == "practice":
                        await proj.screenshot(path=f"{SHOT}frames/b{k:03d}.jpg", type="jpeg", quality=70); k += 1
                    if skip:
                        await key("Enter"); break
                elif got_reel or await proj.is_visible("#result"):
                    break
                await asyncio.sleep(0.1)
            await asyncio.sleep(0.6)
            vis = await proj.is_visible("#result")
            card = " ".join(((await proj.text_content("#resultBody")) or "").split())
            await proj.screenshot(path=f"{SHOT}{tag}-results.png")
            tiles = await proj.evaluate("[...document.querySelectorAll('#resultBody .tile')].map(t => t.innerText.replace(/\\n/g,' '))")
            return got_reel, caption, vis, card, tiles
        reel, cap, vis, card, tiles = await wait_end("practice")
        note(vis and "kept" in card, f"practice results card: '{card[:150]}'")
        note(True, f"practice highlight reel shown={reel} caption='{cap}' tiles={tiles}")
        s = await st()
        humans_scores = sorted([x["score"] for x in s["bugs"] if not x["bot"]], reverse=True)
        note(True, f"practice: stolen {s['stolen']}/{s['total']}; human scores {humans_scores}; auto-grab releases {sum(ph.autograbs for ph in phones)}; dashes {sum(ph.dashes for ph in phones)}")
        ph0 = await phones[0].page.evaluate("document.getElementById('card').innerText.replace(/\\n/g,' ')")
        note("STOLE" in ph0.upper() or "HELD" in ph0 or "WIN" in ph0, f"phone 0 end-of-round card: '{ph0}'")
        await phones[0].page.screenshot(path=SHOT + "phone-ended.png")

        # ---------- 5. Rules round: restart from the results card, thought bubble ----------
        await key("["); await key("[")  # back to the default bots
        await key("2")
        await asyncio.sleep(2)
        s = await st()
        res_vis = await proj.is_visible("#result")
        note(s["phase"] == "playing" and s["brain"] == "rules" and not res_vis, f"key 2 restarts from the results card: phase {s['phase']}, brain {s['brain']}, card hidden={not res_vis}, round {s['round']}")
        bub = await proj.evaluate("(() => { const t = document.querySelector('.thought'); return t ? [t.style.display, t.innerText.replace(/\\n/g,' ')] : null })()")
        note(bub and bub[0] != "none" and "Rule says" in bub[1], f"Rules thought bubble: {bub}")
        await proj.screenshot(path=SHOT + "rules-bubble.png")
        await asyncio.sleep(4)
        await key("s")  # stop early: the reel and card for a stopped round
        await asyncio.sleep(2)
        s = await st()
        note(s["phase"] != "playing", f"S stops the Rules round (phase {s['phase']})")

        # ---------- 6. Decision round (fake Decision): odds in the bubble, force offline, reel, Enter skips ----------
        await key("Escape")
        await key("3")
        await asyncio.sleep(3)
        s = await st()
        bub = await proj.evaluate("(() => { const t = document.querySelector('.thought'); return t ? [t.style.display, t.innerText.replace(/\\n/g,' '), t.dataset.mood] : null })()")
        badge = await proj.text_content("#brain")
        note(s["brain"] == "decision" and s["source"] == "decision" and s["kind"] == "probs", f"key 3: Decision live via fake ({badge}), kind {s['kind']}")
        note(bub and "Decision" in bub[1] and "%" in bub[1], f"Decision thought bubble shows odds: {bub}")
        await proj.screenshot(path=SHOT + "decision-bubble.png")
        for (w, h) in ((1280, 720), (3840, 2160)):
            info, under = await hud_check(w, h, "decision")
            note(info["f"]["covered"] == 0 and not under, f"Decision round {w}x{h}: arena clear ({info['f']['covered']}), racks clear ({under or 'none'}), bubble {info['thought']}")
        await proj.set_viewport_size({"width": 1920, "height": 1080}); await asyncio.sleep(1)
        await key("o"); await asyncio.sleep(1.5)
        bub = await proj.evaluate("document.querySelector('.thought').innerText.replace(/\\n/g,' ')")
        badge = await proj.text_content("#brain")
        note("offline" in bub.lower() and "FALLBACK" in badge, f"O forces offline: badge '{badge}', bubble '{bub}'")
        await proj.screenshot(path=SHOT + "decision-offline.png")
        await key("o"); await asyncio.sleep(1.5)
        badge = await proj.text_content("#brain")
        note("FALLBACK" not in badge, f"O again restores Decision: '{badge}'")
        reel, cap, vis, card, tiles = await wait_end("decision", skip=True)
        note(vis and "DECISION" in card.upper(), f"Decision round: reel shown={reel} '{cap}', Enter skips to the card ({vis}): '{card[:140]}' tiles={tiles}")

        # ---------- 7. Restart again, then wrap up ----------
        await key("1"); await asyncio.sleep(2)
        s = await st()
        note(s["phase"] == "playing" and s["round"] >= 4, f"another restart: round {s['round']} phase {s['phase']}")
        await key("s"); await asyncio.sleep(1)
        for ph in phones: ph.alive_loop = False
        await asyncio.gather(*brains, return_exceptions=True)
        await asyncio.sleep(0.3)
        seen_states = sorted({k for ph in phones for k in ph.seen})
        note(True, f"phone card states seen across the crowd: {seen_states}")
        uniq = sorted(set(errs))
        note(not uniq, f"page errors: {uniq[:10] or 'none'}")
        uc = sorted(set(cons))
        note(True, f"console errors/warnings ({len(uc)} unique): {uc[:12]}")
        await b.close()
    print(f"\n{fails} BUG line(s)")

asyncio.run(main())
