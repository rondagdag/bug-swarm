# The Coach test

Does the Guardian win more after the Coach rewrites Decision's wording? This is the test that Part 1 of the article promised.

1. **Practice:** Decision plays a round, the Coach reviews it, and a program approves every valid change. Five rounds make one practice run. Each crowd size (20, 100, 300 bugs) gets three, because the Coach is a language model and won't write the same thing twice.
2. **Exam:** the wording is frozen and plays 50 new rounds that the Coach never saw.
3. **Compare:** four versions play the same rounds: the first wording, the Coach's wording, Ron's own repair, and the hand-written rules.

## Before you start

You need the repo's `.env` with `AZURE_ENDPOINT` and `DEPLOYMENT_NAME` (Decision), plus `COACH_DEPLOYMENT` (the name of your gpt-5-mini deployment). You also need [uv](https://docs.astral.sh/uv/) for the Coach, and Chrome or Edge for the PNG charts.

Read the repair's wording first: [`tools/bench/option-sets/repair.json`](../tools/bench/option-sets/repair.json). It turns the article's two repairs into an option set: code works out the limits and sends plain facts such as `"under_heavy_attack": true`, and no size word is left without a meaning. Edit it before the pilot, not after: a run refuses to go on with a changed wording.

## Run it

Run everything from the repo's folder.

**1. The free run ($0, about a minute).** Stand-ins play both models. Look for a table of win rates and five charts, all marked FAKE.

```bash
npm run coach-test -- fake
```

**2. Check Decision's rate limit (free).** Find the resource, then list its deployments. In `limits`, look for the token rule: `count` is tokens per `seconds`. If `limits` is empty, `capacity` is usually thousands of tokens per minute.

```bash
az login
az cognitiveservices account list --query "[].{name:name, group:resourceGroup}" -o table
az cognitiveservices account deployment list -g <group> -n <name> --query "[].{name:name, model:properties.model.name, capacity:sku.capacity, limits:properties.rateLimits[].{rule:key, count:count, seconds:renewalPeriod}}" -o json
```

Four workers need about 508,000 tokens per minute. This prints the right number of workers for your limit:

```bash
npm run coach-test -- plan --tpm 500000
```

**3. The pilot (at most $1, about half an hour).** One practice run and a 20-round exam at 100 bugs. It stops by itself.

```bash
npm run coach-test -- pilot
```

Then open `docs/results/coach-test/pilot/summary.md`. Check that the Coach's changes read like real advice, that no rounds are invalid, and that the cost looks right.

**4. The overnight run (stops itself at $10, pilot included; about 6 hours).** Keep the Mac plugged in with the lid open. The command keeps it awake, but a closed lid still sleeps.

```bash
BENCH_CALL_CAP=250000 npm run coach-test -- lean
```

Add `--workers 3` (or fewer) if step 2 said so. Don't play live Decision rounds meanwhile: they share the rate limit.

## If it stops

Run the same command again. Finished rounds and reviews are saved one by one, so at most the rounds in progress are replayed (one per worker). The spending count carries over.

- **The Mac slept or the Wi-Fi dropped:** it retries for about four minutes, then stops with a message. Run it again.
- **Sign-in expired:** `az login`, then run it again.
- **Ctrl-C:** safe at any time.
- **"HTTP 429":** the rate limit. It waits and retries. Fewer `--workers` may be faster.
- **The Coach failed in a practice run:** the rest carries on, and the same command tries that run again. Its log is `docs/results/coach-test/coach.log`.
- **"started with different settings":** the game code or a wording changed since the start. Put it back, or start over in a new folder with `--out`.

## Cost

| Size | Decision rounds | Calls | Likely cost | It stops itself at |
|---|---|---|---|---|
| `pilot` | 85 | 15,300 | $0.48 | 17,000 calls or $1 |
| `lean` (with the pilot) | 1,380 | 248,400 | $7.59 | 250,000 calls or $10 |
| `full` (with the pilot) | 2,730 | 491,400 | $14.78 | 500,000 calls or $21 |

- **Likely cost** uses 704 tokens per call (measured on Dec 13), $0.042 per 1M tokens and half a cent per Coach review. Longer wording costs a little more.
- **The dollar limit** counts the real tokens that Decision reports. It charges 3 cents for each Coach review, which is the most that one can cost, because the Coach doesn't report its tokens. Up to one call per worker can still land after the limit.
- `BENCH_CALL_CAP` can only lower the call limit. To raise a limit on purpose, use `--cap`, `--usd-cap` or `--review-cap` (60 Coach reviews, retries included).
- Two versions with the same words are played once, so a Coach that skips changes makes the run cheaper.

`full` examines the wording after every coaching step instead of after steps 2 and 5.

## Where this differs from the plan

- **Four versions, not three.** The plan had no "own repair"; the article promises it.
- **A smaller pilot.** It examines the first, middle and final wording plus the repair (85 rounds), not all six wordings (125). That is what makes room for the fourth version under the plan's 250,000-call limit. The pilot has its own seeds, so looking at it doesn't spoil the exam.

## Results

Each size has its own folder in `docs/results/coach-test/`: `summary.md`, `rounds.csv`, `events.jsonl` (every round, and every change that the Coach made) and `charts/`. To rebuild the summary and charts without any calls:

```bash
npm run coach-test -- report
```
