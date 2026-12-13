# Guardian Coach (apps/coach)

The Coach is "System 2" (SPEC §6). Between rounds it reviews what the Guardian did and suggests **one wording change** for Microsoft Decision. The presenter approves it with `A` or rejects it with `X`.

It is a small Python web service (FastAPI) built on **Microsoft Agent Framework** for Python (`agent-framework-core` + `agent-framework-openai`). Agent Framework is the agent harness: it runs the model, the tool loop, the middleware and the typed output.

```mermaid
flowchart LR
  S[Game server<br/>round ends] -- POST /coach, 8 s timeout --> A
  subgraph A[Coach: Agent Framework Agent]
    M[Chat model<br/>Foundry / Azure OpenAI deployment<br/>or scripted stand-in]
    T1[get_round_summary]
    T2[get_worst_moments]
    T3[get_session_history]
    T4[get_option_set]
    P[propose_wording_change<br/>validated guardrail]
    MW[function middleware<br/>logs + trace]
    M <--> MW --> T1 & T2 & T3 & T4 & P
  end
  A -- text + proposal + trace --> S
  S -- coach message --> PJ[Projector card<br/>A approve / X reject]
```

## What the harness does

| Agent Framework piece | Where | Why it's there |
|---|---|---|
| `Agent` with instructions | `coach/agent.py` | One agent, built per review, bound to that round's data |
| Function tools (`@tool` on methods) | `coach/tools.py` | The model pulls only the data it needs: summary, worst moments, history, current wording |
| Guardrail tool | `propose_wording_change` | The only way to propose. Wording only, known actions only, one per round, 300 chars max (CO-6) |
| Function middleware (`@function_middleware`) | `coach/agent.py` | Logs every tool call to the console and builds the trace the projector shows |
| Structured output (`response_format=CoachReply`, Pydantic) | `coach/agent.py` | The final answer is typed JSON, not free text to parse |
| Tool-loop cap (`max_iterations`) | `COACH_MAX_ITERATIONS` | Caps cost and latency |
| Custom chat client (`BaseChatClient` + `FunctionInvocationLayer`) | `coach/scripted.py` | A scripted stand-in model, so the whole harness runs with no Azure and no cost |

## Run it

You need Python 3.11+ (3.12 recommended). The easy way is [uv](https://docs.astral.sh/uv/), which also fetches Python for you:

```bash
brew install uv                  # once
cd apps/coach
uv sync                          # creates .venv with the pinned packages (uv.lock)
uv run python -m coach           # scripted model: no Azure, no cost, on :5080
curl localhost:5080/health
```

Without uv:

```bash
cd apps/coach
python3 -m venv .venv && source .venv/bin/activate
pip install agent-framework-core==1.27.0 agent-framework-openai==1.18.2 azure-identity fastapi uvicorn
python -m coach
```

Then start the game with `COACH_URL=http://localhost:5080` in the repo's `.env`, play a round, and the card appears next to the results.

### With a real model (Foundry / Azure OpenAI deployment)

1. In the Foundry portal, deploy a small chat model on the same resource as Decision. Recommended: **gpt-4.1-mini** (fast, tools + structured outputs, no reasoning tokens).
2. Your account needs the **Cognitive Services OpenAI User** role (or Azure AI User) on that resource.
3. Run:

```bash
az login
cd apps/coach
COACH_DEPLOYMENT=gpt-4.1-mini uv run python -m coach
```

`COACH_AZURE_ENDPOINT` falls back to `AZURE_ENDPOINT` (the Decision resource, already in `.env`). With no key it signs in with `DefaultAzureCredential` (az login on a laptop, managed identity in Azure).

## Settings

The Coach reads env vars, plus the repo's `.env` (the nearest one, up to four folders up). Real env vars win.

| Env var | Default | What |
|---|---|---|
| `COACH_PORT` | 5080 | Listen port (8080 in the container). Not `PORT`: that one is the game server's |
| `COACH_MODE` | `azure` when endpoint + deployment are set, else `scripted` | Force `scripted` as a stage backup |
| `COACH_AZURE_ENDPOINT` | `AZURE_ENDPOINT` | Resource root, no path |
| `COACH_DEPLOYMENT` | | Chat deployment name |
| `COACH_API_KEY` | | Optional. Empty = Entra ID |
| `COACH_TIMEOUT_MS` | 7000 | Gives up before the server's 8 s window |
| `COACH_MAX_OUTPUT_TOKENS` | 800 | Per model call |
| `COACH_MAX_ITERATIONS` | 4 | Model round-trips per review |
| `COACH_CALL_CAP` | 300 | Reviews per process; then 429 and the server's offline summary |
| `COACH_KEY` | | Optional shared secret; the server sends it as `x-coach-key` |

## Cost

One review is about 2 to 3 model calls (tools first, answer last): roughly 3,000 to 5,000 input tokens and 200 to 400 output tokens.

At gpt-4.1-mini list prices ($0.40 per 1M input, $1.60 per 1M output; check the [Azure OpenAI pricing page](https://azure.microsoft.com/pricing/details/azure-openai/) for your region and deployment type), that's about **$0.002 to $0.003 per round**. A 10-round demo is about 3 cents. The 300-review cap keeps a runaway process under $1.

## When things break

The game never waits on the Coach. If the Coach is down, slow (> 8 s), over its cap or misconfigured, the server shows its own one-line summary marked "offline", and the game carries on. To rehearse it: stop the Coach and play a round.

## Tests

```bash
cd apps/coach
uv run pytest          # agent loop (scripted model), guardrail, call cap, settings, HTTP contract
```

The browser run in `tools/e2e/coach.py` checks the card, the tool trace, approve, and that the next Decision round uses the new option set.
