"""The Coach (SPEC §6): a Microsoft Agent Framework agent that reviews one round.

Harness = Agent + function tools + function middleware + tool-loop cap + structured output.
"""
from __future__ import annotations

import asyncio
import logging
import os
import threading
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from typing import Any

from agent_framework import Agent, FunctionInvocationContext, function_middleware

from .models import CoachReply, CoachRequest, CoachResponse, TraceStep
from .scripted import MODEL_NAME as SCRIPTED_MODEL, ScriptedChatClient
from .tools import CoachTools, clean

log = logging.getLogger("coach")

INSTRUCTIONS = """\
You are the Coach for "the Guardian", an AI boss in a live game on a conference projector.
A room full of phones plays bugs that steal tokens from three server racks. Each round the Guardian is
driven by one brain: Random, Rules (hand-written if/else), or Decision (Microsoft Decision, a small fast
model that scores five fixed actions every 500 ms using the wording in the option set).
The Guardian wins a round if it keeps 60% or more of the tokens (the bugs win by stealing over 40%).

Your job, between rounds:
1. Call get_round_summary and get_worst_moments. Call get_session_history and get_option_set when useful.
2. If Decision played and a criterion's wording clearly led it to a bad pick, call propose_wording_change
   ONCE with a clearer criterion. Wording only: you cannot change rules, numbers in the game, or the action list.
   Skip the proposal when the evidence is thin, or when Random or Rules played.
3. Answer with a tip for the audience: 280 characters at most, plain words, upbeat, one concrete fact
   from the data (a time, a rack, a count). No markdown, no emoji, no hashtags.
"""


class CallCapError(Exception):
    """Past COACH_CALL_CAP reviews: the server shows its offline summary instead."""


@dataclass(frozen=True)
class Settings:
    #: "azure" (a Foundry / Azure OpenAI chat deployment) or "scripted" (offline stand-in, no cost).
    mode: str = "scripted"
    #: Resource root, e.g. https://NAME.services.ai.azure.com or https://NAME.openai.azure.com.
    endpoint: str = ""
    deployment: str = ""
    #: Optional. Empty = Entra ID (az login on a laptop, managed identity in Azure).
    api_key: str = ""
    timeout_ms: int = 7000
    max_output_tokens: int = 800
    #: Model round-trips per review (each tool batch is one). Caps cost and latency.
    max_iterations: int = 4
    #: Reviews per process. Past it the Coach answers 429 and the server shows its offline summary.
    call_cap: int = 300
    #: Optional shared secret the game server sends as x-coach-key.
    key: str = ""
    #: Reasoning models only (gpt-5 family, o-series): "minimal" | "low" | "medium" | "high". Empty = not sent,
    #: which non-reasoning models (gpt-4.1-mini) need. Low effort keeps a review inside the game's wait.
    reasoning_effort: str = ""

    @property
    def azure_ready(self) -> bool:
        return self.mode == "azure" and bool(self.endpoint and self.deployment)

    @property
    def model_label(self) -> str:
        return self.deployment if self.mode == "azure" else SCRIPTED_MODEL

    @staticmethod
    def from_env(env: Mapping[str, str] = os.environ) -> Settings:
        def num(name: str, d: int) -> int:
            try:
                v = int(env.get(name, ""))
                return v if v > 0 else d
            except ValueError:
                return d
        endpoint = (env.get("COACH_AZURE_ENDPOINT") or env.get("AZURE_ENDPOINT") or "").strip()
        deployment = (env.get("COACH_DEPLOYMENT") or "").strip()
        mode = (env.get("COACH_MODE") or "").strip().lower() or ("azure" if endpoint and deployment else "scripted")
        return Settings(
            mode=mode, endpoint=endpoint, deployment=deployment, api_key=env.get("COACH_API_KEY", ""),
            timeout_ms=num("COACH_TIMEOUT_MS", 7000), max_output_tokens=num("COACH_MAX_OUTPUT_TOKENS", 800),
            max_iterations=num("COACH_MAX_ITERATIONS", 4), call_cap=num("COACH_CALL_CAP", 300), key=env.get("COACH_KEY", ""),
            reasoning_effort=(env.get("COACH_REASONING_EFFORT") or "").strip().lower(),
        )


def _note(tool: str, tools: CoachTools, req: CoachRequest) -> str:
    """A few words per tool call for the projector strip."""
    r = req.result
    match tool:
        case "get_round_summary": return f"kept {r.kept_pct:.0f}%, {r.zaps} zaps"
        case "get_worst_moments": return f"{min(5, len(req.log.worst_moments))} big losses"
        case "get_session_history": return f"{len(req.history)} earlier rounds"
        case "get_option_set": return f"option set {req.option_set.id}"
        case "propose_wording_change": return "proposal ready" if tools.proposal else "proposal rejected by guardrail"
    return ""


class Coach:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.calls = 0
        self._lock = threading.Lock()
        self._azure: Any = None

    def _azure_client(self) -> Any:
        """Azure OpenAI / Foundry chat deployment through Agent Framework's OpenAI chat-completions client."""
        if self._azure is None:
            from agent_framework.openai import OpenAIChatCompletionClient
            s = self.settings
            auth: dict[str, Any]
            if s.api_key:
                auth = {"api_key": s.api_key}
            else:
                from azure.identity.aio import DefaultAzureCredential
                auth = {"credential": DefaultAzureCredential()}
            self._azure = OpenAIChatCompletionClient(
                model=s.deployment, azure_endpoint=s.endpoint.rstrip("/"),
                function_invocation_configuration={"max_iterations": s.max_iterations}, **auth,
            )
        return self._azure

    def _model(self, req: CoachRequest) -> Any:
        if self.settings.mode == "azure":
            if not self.settings.azure_ready:
                raise RuntimeError("COACH_MODE=azure needs COACH_AZURE_ENDPOINT (or AZURE_ENDPOINT) and COACH_DEPLOYMENT.")
            return self._azure_client()
        return ScriptedChatClient(req=req, function_invocation_configuration={"max_iterations": self.settings.max_iterations})

    async def review(self, req: CoachRequest) -> CoachResponse:
        with self._lock:
            self.calls += 1
            if self.calls > self.settings.call_cap:
                raise CallCapError()
        t0 = time.perf_counter()
        tools = CoachTools(req)
        trace: list[TraceStep] = []

        # Function middleware: every tool call is logged and lands in the projector's trace.
        @function_middleware
        async def trace_tools(ctx: FunctionInvocationContext, call_next: Callable[[], Awaitable[None]]) -> None:
            name = ctx.function.name
            args = {k: v for k, v in (ctx.arguments.model_dump() if hasattr(ctx.arguments, "model_dump") else dict(ctx.arguments or {})).items() if k != "why"}
            log.info("Coach -> %s(%s)", name, ", ".join(f"{k}={v}" for k, v in args.items() if v is not None))
            i = len(trace)  # keep call order: tools in one batch run concurrently
            trace.append(TraceStep(tool=name, note=""))
            try:
                await call_next()
                trace[i] = TraceStep(tool=name, note=_note(name, tools, req))
            except Exception:
                trace[i] = TraceStep(tool=name, note="tool error")
                raise

        agent = Agent(
            client=self._model(req),
            name="GuardianCoach",
            description="Reviews a Bug Swarm round and proposes one wording change for Decision.",
            instructions=INSTRUCTIONS,
            tools=tools.as_tools(),
            middleware=[trace_tools],
        )
        options: dict[str, Any] = {"response_format": CoachReply, "max_tokens": self.settings.max_output_tokens}
        if self.settings.mode == "azure" and self.settings.reasoning_effort:
            options["reasoning_effort"] = self.settings.reasoning_effort  # passed through to Chat Completions as-is
        prompt = f"Round {req.result.round} just ended ({req.result.brain} brain, option set {req.option_set.id}). Review it."
        res = await asyncio.wait_for(
            agent.run(prompt, options=options),
            timeout=self.settings.timeout_ms / 1000,
        )
        reply = res.value if isinstance(res.value, CoachReply) else None
        text = clean(reply.text if reply else res.text, 280) or f"Round {req.result.round}: the Guardian kept {req.result.kept_pct:.0f}%."
        ms = round((time.perf_counter() - t0) * 1000)
        log.info("Coach reviewed round %s in %s ms with %s tool calls; proposal: %s", req.result.round, ms, len(trace), tools.proposal is not None)
        return CoachResponse(text=text, proposal=tools.proposal, trace=trace, model=self.settings.model_label, ms=ms)
