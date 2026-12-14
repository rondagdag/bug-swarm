"""Solo e2e (SOLO-1..8): one human in a browser against a full arena of bot teammates.

Start the server with bots on (the default target is 20), e.g.
  NODE_ENV=production PORT=2580 ADMIN_KEY=demo-presenter-key-0123 JOIN_SECRET=demo-join-secret-0123 ROUND_SECONDS=45 node --import tsx apps/server/src/main.ts
then: CHROME=/usr/bin/google-chrome python3 tools/e2e/solo.py
"""
import asyncio, os
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://localhost:2580")
KEY = os.environ.get("ADMIN_KEY", "demo-presenter-key-0123")
SHOT = os.environ.get("SHOTS", "/tmp/")
fails = 0
def note(ok, msg):
    global fails
    fails += 0 if ok else 1
    print(("OK  " if ok else "BUG ") + msg, flush=True)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None,
            args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
        errs = []
        proj = await b.new_page(viewport={"width": 1600, "height": 900})
        proj.on("pageerror", lambda e: errs.append(f"projector: {e}"))
        await proj.goto(BASE + "/screen/?debug#k=" + KEY)
        await proj.wait_for_function("document.getElementById('qr').dataset.url", timeout=20000)
        url = await proj.evaluate("document.getElementById('qr').dataset.url")
        ctx = await b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
        phone = await ctx.new_page()
        phone.on("pageerror", lambda e: errs.append(f"phone: {e}"))
        await phone.goto(url)
        await phone.wait_for_function("document.getElementById('name').textContent !== '…'", timeout=10000)
        name = await phone.text_content("#name")

        # SOLO-1: one human, 19 bots.
        await proj.wait_for_function("window.__bs.state.nBots === 19", timeout=5000)
        players = await proj.text_content("#players")
        note("1 player + 19 bots" in players, f"one human fills to 20 with bots: '{players}'")

        # SOLO-1: fast presses add up (each one used to start from the not-yet-synced target).
        await proj.keyboard.press("]"); await proj.keyboard.press("]")
        await asyncio.sleep(0.8)
        fast = await proj.evaluate("window.__bs.state.botTarget")
        await proj.keyboard.press("["); await proj.keyboard.press("[")
        await proj.wait_for_function("window.__bs.state.nBots === 19", timeout=5000)
        note(fast == 30, f"two quick ] presses raise the target by 10 (20 -> {fast}), two [ bring it back")

        # SOLO-8: the spotlight puts a name tag on the one human (and only them).
        await proj.keyboard.press("2")
        await asyncio.sleep(1.5)
        # A phone that joins after the projector waves for 4 s ("👋 name", #65): same tag, so drop the wave.
        tags = await proj.evaluate("[...document.querySelectorAll('.label:not(.tag)')].map(e => e.textContent.replace(/^👋 /, ''))")
        note(tags == [name], f"spotlight: name tag on the human only ({tags})")

        # SOLO-5 / SOLO-7 on the phone.
        danger = await phone.text_content("#danger")
        goal = await phone.text_content("#goal")
        note(any(w in danger for w in ["HUNTING", "GUARDING", "SHOCKWAVE", "FIREWALL", "REBOOTING"]) and " m" in danger, f"phone danger sense: '{danger}'")
        note("☆☆☆" in goal and "/2 tokens" in goal, f"phone goal: '{goal}'")
        # Phase 4.5 follow-up: the camera keeps the spawn line and the exit clear of the HUD panels.
        # The HUD scales with the window (hud.ts), so this holds on a 720p projector too.
        for w, h in [(1280, 720), (1600, 900)]:
            await proj.set_viewport_size({"width": w, "height": h})
            await asyncio.sleep(1.0)  # the refit waits 150 ms for a resize to settle
            covered = await proj.evaluate("""() => {
              const boxes = ['brainPanel', 'join', 'top'].map(id => document.getElementById(id).getBoundingClientRect()).filter(r => r.width);
              const pts = [];
              for (let x = -18; x <= 18; x += 2) for (const z of [-19, -17]) pts.push([x, z]);
              pts.push([0, -19]);
              return pts.filter(([x, z]) => { const [sx, sy] = window.__bs.project(x, 0, z);
                return sx < 0 || sy < 0 || sx > innerWidth || sy > innerHeight ||
                  boxes.some(b => sx >= b.left && sx <= b.right && sy >= b.top && sy <= b.bottom); }); }""")
            note(covered == [], f"spawn line and exit on screen and clear of the HUD panels at {w}x{h} (covered: {covered})")
        await proj.screenshot(path=SHOT + "solo-projector.png")
        await phone.screenshot(path=SHOT + "solo-phone.png")

        # Walk straight at the Guardian until the phone says DANGER (it vibrates there too).
        box = await phone.locator("#stick").bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        await phone.mouse.move(cx, cy); await phone.mouse.down()
        saw_danger = False
        for _ in range(60):
            st = await proj.evaluate(f"""() => {{ const s = window.__bs.state; let me = null;
              s.bugs.forEach(b => {{ if (b.name === {name!r}) me = b; }});
              return {{ gx: s.guardian.xd / 10, gz: s.guardian.zd / 10, x: me.xd / 10, z: me.zd / 10, alive: me.alive }}; }}""")
            dx, dz = st["gx"] - st["x"], st["gz"] - st["z"]
            d = (dx * dx + dz * dz) ** 0.5 or 1
            await phone.mouse.move(cx + dx / d * 60, cy - dz / d * 60, steps=2)
            if "DANGER" in (await phone.text_content("#danger")): saw_danger = True; break
            await asyncio.sleep(0.15)
        await phone.mouse.up()
        note(saw_danger, f"walking at the Guardian lights DANGER on the phone ('{await phone.text_content('#danger')}')")
        await phone.screenshot(path=SHOT + "solo-phone-danger.png")

        # The point of SOLO-1: with bots in, one human sees the Guardian use all five moves in a round.
        await proj.wait_for_function("window.__bs.state.phase === 'ended'", timeout=120000)
        # The highlight reel (#66) plays first; the card comes after it.
        await proj.wait_for_function("getComputedStyle(document.getElementById('result')).display !== 'none'", timeout=20000)
        await asyncio.sleep(0.3)
        moves = await proj.text_content("#result")
        seen = [a for a in ["hunt", "guard", "shockwave", "firewall", "reboot"] if a + " " in moves]
        note(len(seen) >= 4, f"Rules uses {len(seen)} of 5 moves in a solo round: {seen}")
        note("1 player + 19 bots" in moves, "results card says 1 player + 19 bots")
        note("bot" not in (await proj.evaluate("[...document.querySelectorAll('#result table td')].map(t => t.textContent).join('|')")),
             "no bot on the leaderboard")
        await proj.screenshot(path=SHOT + "solo-result.png")
        # SOLO-7: the stars stay on the phone after the round, even for a phone reloaded after it.
        await phone.reload()
        await phone.wait_for_function("document.getElementById('goal').textContent.includes('tokens')", timeout=10000)
        goal = await phone.text_content("#goal")
        note(("☆" in goal or "★" in goal) and "tokens" in goal, f"phone keeps its goal after the round, reloaded too: '{goal}'")
        await phone.screenshot(path=SHOT + "solo-phone-ended.png")
        note(not errs, f"no page errors ({errs[:3]})")
        await b.close()
    print(f"\n{'All solo checks passed' if not fails else f'{fails} solo check(s) failed'}")
    raise SystemExit(1 if fails else 0)

asyncio.run(main())
