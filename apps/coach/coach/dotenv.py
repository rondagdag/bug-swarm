"""Loads the nearest .env (this folder or up to four parents) so the Coach shares the game's .env.

Existing env vars win. Tiny on purpose: KEY=value lines, # comments, optional quotes.
"""
from __future__ import annotations

import os
from pathlib import Path


def load_dotenv(start: str | os.PathLike[str] | None = None) -> Path | None:
    d = Path(start or os.getcwd()).resolve()
    for _ in range(5):
        f = d / ".env"
        if f.is_file():
            for raw in f.read_text(encoding="utf-8").splitlines():
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                key = key.strip()
                if key and key not in os.environ:
                    os.environ[key] = value.strip().strip("\"'")
            return f
        if d.parent == d:
            break
        d = d.parent
    return None
