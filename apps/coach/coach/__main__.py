"""python -m coach: serve on COACH_PORT (default 5080). Not PORT: the shared .env sets PORT for the game server."""
import logging
import os

import uvicorn

from .dotenv import load_dotenv

load_dotenv()
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
for noisy in ("agent_framework", "httpx", "azure"):
    logging.getLogger(noisy).setLevel(logging.WARNING)
uvicorn.run("coach.app:app", host=os.environ.get("COACH_HOST", "0.0.0.0"), port=int(os.environ.get("COACH_PORT") or 5080), log_level="warning")
