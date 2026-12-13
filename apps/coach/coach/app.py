"""Bug Swarm Coach (SPEC §6, CO-1..CO-10): POST /coach reviews a round, GET /health says it's up.

The game server calls it once per round end with an 8 s timeout and never waits on it.
Run: python -m coach  (or uvicorn coach.app:app --port 5080)
"""
from __future__ import annotations

import asyncio
import hmac
import logging

from fastapi import FastAPI, Header, Response
from fastapi.responses import JSONResponse

from .agent import CallCapError, Coach, Settings
from .dotenv import load_dotenv
from .models import CoachRequest

load_dotenv()  # the repo's .env, same file the game server reads; real env vars win
log = logging.getLogger("coach")


def create_app(settings: Settings | None = None) -> FastAPI:
    s = settings or Settings.from_env()
    coach = Coach(s)
    app = FastAPI(title="Bug Swarm Coach", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.coach = coach

    log.info("Coach ready. Mode: %s, model: %s", s.mode, s.model_label)
    if s.mode == "azure" and not s.azure_ready:
        log.warning("COACH_MODE=azure but COACH_AZURE_ENDPOINT/AZURE_ENDPOINT or COACH_DEPLOYMENT is missing. "
                    "Reviews will fail; the game shows its offline summary.")

    @app.get("/health")
    def health() -> dict:
        return {"ok": True, "mode": s.mode, "model": s.model_label, "ready": s.mode != "azure" or s.azure_ready,
                "calls": coach.calls, "cap": s.call_cap}

    @app.post("/coach")
    async def review(req: CoachRequest, x_coach_key: str = Header(default="")) -> Response:
        if s.key and not hmac.compare_digest(x_coach_key.encode(), s.key.encode()):
            return Response(status_code=401)
        if req.result.round <= 0:
            return JSONResponse({"error": "result.round is required"}, status_code=400)
        try:
            res = await coach.review(req)
        except CallCapError:
            return Response(status_code=429)
        except (asyncio.TimeoutError, TimeoutError):
            log.warning("Coach timed out after %s ms", s.timeout_ms)
            return Response(status_code=504)
        except Exception as e:  # message only: no request body, no credentials in logs
            log.warning("Coach failed: %s: %s", type(e).__name__, e)
            return Response(status_code=502)
        return JSONResponse(res.model_dump(by_alias=True, exclude_none=True))

    return app


app = create_app()
