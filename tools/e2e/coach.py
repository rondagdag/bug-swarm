"""Coach e2e (SPEC §6, CO-1..CO-5): round end -> Coach card -> approve -> next Decision round uses the new option set.

Needs the Coach (scripted mode is enough), the fake Decision, and a server pointed at both, e.g.
  (cd apps/coach && uv run python -m coach) &     # :5080, scripted model
  npx tsx tools/fake-decision/server.ts &
  NODE_ENV=production PORT=2580 ADMIN_KEY=demo-presenter-key-0123 JOIN_SECRET=demo-join-secret-0123 ROUND_SECONDS=20 BOT_TARGET=60 \
    AZURE_ENDPOINT=http://localhost:7071 DEPLOYMENT_NAME=fake AZURE_API_KEY=x COACH_URL=http://localhost:5080 \
    node --import tsx apps/server/src/main.ts
then: CHROME=/path/to/chrome python3 tools/e2e/coach.py
Set COACH_DOWN=1 when the Coach is stopped, to check the offline summary instead.
"""
import asyncio, os
from playwright.async_api import async_playwright

BASE = os.environ.get("BASE", "http://localhost:2580")
KEY = os.environ.get("ADMIN_KEY", "demo-presenter-key-0123")
SHOT = os.environ.get("SHOTS", "/tmp/")
DOWN = os.environ.get("COACH_DOWN") == "1"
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
        proj = await b.new_page(viewport={"width": int(os.environ.get("W", 1920)), "height": int(os.environ.get("H", 1080))}, device_scale_factor=1)
        proj.on("pageerror", lambda e: errs.append(f"projector: {e}"))
        await proj.goto(BASE + "/screen/?debug#k=" + KEY)
        await proj.wait_for_function("window.__bs && window.__bs.state.nBots > 0", timeout=20000)

        await proj.keyboard.press("3")  # Decision
        await proj.wait_for_function("window.__bs.state.phase === 'playing'", timeout=5000)
        await proj.wait_for_function("document.getElementById('result').style.display === 'flex'", timeout=40000)
        if DOWN:
            await proj.wait_for_function("document.querySelector('#coach .head .src')?.textContent === 'offline'", timeout=12000)
            text = await proj.text_content("#coach .tip")
            note("Round 1 (Decision)" in text and "Coach offline" in text, f"offline summary when the Coach is down: '{text}'")
            await proj.screenshot(path=SHOT + "coach-offline.png")
        else:
            await proj.wait_for_selector("#coach .tools", timeout=10000)
            tools = await proj.evaluate("[...document.querySelectorAll('#coach .tool')].map(e => e.textContent)")
            note(len(tools) >= 3 and tools[0].startswith("get_round_summary()"), f"tool trace on the card: {tools}")
            has = await proj.evaluate("!!document.querySelector('#coach .diff')")
            note(has, "proposal diff shown after a Decision round")
            await proj.screenshot(path=SHOT + "coach-card.png")
            if has:
                ask = await proj.text_content("#coach .ask")
                note("Your call" in ask and "keeps the old wording" in ask, f"presenter prompt with countdown: '{ask[:90]}...'")
                await proj.wait_for_timeout(1500)
                await proj.screenshot(path=SHOT + "coach-ask.png")
                await proj.keyboard.press("a")
                await proj.wait_for_selector("#coach .verdict.ok", timeout=5000)
                v = await proj.text_content("#coach .verdict")
                note("v2-coached" in v, f"approve: '{v}'")
                await proj.screenshot(path=SHOT + "coach-approved.png")
                await proj.keyboard.press("Enter")
                await proj.keyboard.press("3")
                await proj.wait_for_function("window.__bs.state.phase === 'playing'", timeout=5000)
                os_id = await proj.evaluate("window.__bs.state.optionSet")
                note(os_id == "v2-coached", f"next Decision round uses the approved option set ({os_id})")
                await proj.keyboard.press("s")
        note(not errs, f"no page errors {errs}")
        await b.close()
    print("FAILS:", fails)

asyncio.run(main())
