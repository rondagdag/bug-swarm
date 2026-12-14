# Exploratory end-to-end run

Drives a real browser: the projector as presenter plus 4 phone pages (mobile viewport, touch). It plays a round the way a person would: joystick to a rack (around the back, away from the Guardian), grab, carry to the exit, walk into the Guardian, late join, round end, stop, reset, presenter reload, phone reload. It prints `OK` / `BUG` lines and saves screenshots.

```bash
pip install playwright && python -m playwright install chromium
npm run build
npx tsx tools/fake-decision/server.ts &
NODE_ENV=production PORT=2580 ADMIN_KEY=demo-presenter-key-0123 JOIN_SECRET=demo-join-secret-0123 ROUND_SECONDS=60 \
  AZURE_ENDPOINT=http://localhost:7071 DEPLOYMENT_NAME=fake AZURE_API_KEY=demo \
  node --import tsx apps/server/src/main.ts &
python tools/e2e/explore.py          # BASE, ADMIN_KEY, SHOTS env vars override the defaults
```

The local fake answers using Rules with synthetic probabilities; it exercises the live Decision wiring, not a model.

The projector exposes its state to the script only with `?debug` in the URL (state it already renders).
Two checks are timing-sensitive and can report `BUG` on a slow machine without a product bug: the 0.75 s grab text, and reaching the grab spot within 0.4 m.

## Coach run (`coach.py`)

Plays a short Decision round, waits for the Coach card, checks the tool trace and the proposal diff, presses `A`, and checks the next Decision round uses `v2-coached`. Start the Coach first (`cd apps/coach && uv run python -m coach`, scripted model) and add `COACH_URL=http://localhost:5080 BOT_TARGET=60 ROUND_SECONDS=20` to the server line above. With the Coach stopped, `COACH_DOWN=1 python tools/e2e/coach.py` checks the offline summary instead. `W`/`H` set the viewport (default 1920x1080).

## Solo run (`solo.py`)

One human against a full arena of bot teammates (SOLO-1..8). Start the server with bots on (default target 20) and `ROUND_SECONDS=45`, then `python3 tools/e2e/solo.py`. `CHROME` points at a Chrome binary if Playwright's own isn't installed.

## Crowd run (`crowd.py`)

The demo night in a box: a presenter projector plus ~20 phones, each its own browser context, play Practice, Rules and Decision rounds. Phones follow their own guide arrow and auto-grab. It checks join, the warm-up counter, waving bugs, the HUD at 720p / 1080p / 4K, RALLY, mute, late join, a dropped phone, the thought bubble, the highlight reel, the results card and round restart. Start the fake Decision and a server with `ROUND_SECONDS=40`, then `python3 tools/e2e/crowd.py`. Env: `BASE`, `ADMIN_KEY`, `SHOTS`, `PHONES` (default 20), `CHROME`.
