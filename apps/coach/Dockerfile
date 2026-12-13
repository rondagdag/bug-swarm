# Coach container (Phase 6 task 5). Build from apps/coach: docker build -t bugswarm-coach .
FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy COACH_PORT=8080
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev
COPY coach/ coach/
RUN useradd --uid 1000 app
USER app
EXPOSE 8080
CMD ["/app/.venv/bin/python", "-m", "coach"]
