# Exploratory end-to-end run

Drives a real browser: the projector as presenter plus 4 phone pages (mobile viewport, touch). It plays a round the way a person would: joystick to a rack (around the back, away from the Guardian), grab, carry to the exit, walk into the Guardian, late join, round end, stop, reset, presenter reload, phone reload. It prints `OK` / `BUG` lines and saves screenshots.

```bash
pip install playwright && python -m playwright install chromium
npm run build
npx tsx tools/fake-decision/server.ts &
NODE_ENV=production PORT=2580 ADMIN_KEY=demo-key-123 JOIN_SECRET=demo-secret ROUND_SECONDS=60 \
  AZURE_ENDPOINT=http://localhost:7071 DEPLOYMENT_NAME=fake AZURE_API_KEY=demo \
  node --import tsx apps/server/src/main.ts &
python tools/e2e/explore.py          # BASE, ADMIN_KEY, SHOTS env vars override the defaults
```

The local fake answers using Rules with synthetic probabilities; it exercises the live Decision wiring, not a model.

The projector exposes its state to the script only with `?debug` in the URL (state it already renders).
Two checks are timing-sensitive and can report `BUG` on a slow machine without a product bug: the 0.75 s grab text, and reaching the grab spot within 0.4 m.
