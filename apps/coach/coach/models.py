"""Wire types for POST /coach (SPEC CO-2, CO-3). Mirrors packages/shared (RoundResult, OptionSet, CoachProposal).

The server sends camelCase JSON; models accept and emit camelCase.
"""
from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

#: The Guardian's five fixed actions. The Coach may reword them, never add or remove one (CO-6).
ACTIONS = ("hunt", "guard", "shockwave", "firewall", "reboot")


class Wire(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="ignore")


class RoundResult(Wire):
    round: int = 0
    brain: str = ""
    option_set: str = "v1"
    n: int = 0
    bots: int = 0
    tokens_total: int = 0
    tokens_kept: int = 0
    kept_pct: float = 0  # 0..100
    guardian_won: bool = False
    zaps: int = 0
    action_counts: dict[str, int] = Field(default_factory=dict)
    decision_calls: int = 0
    decision_failures: int = 0
    decision_p95_ms: float | None = None
    fallback_share: float = 0
    valid: bool = True


class Moment(Wire):
    """One stretch of the round where the Guardian lost the most tokens (from the server's tick log)."""

    at: float = 0  # seconds since the round started
    pick: str = ""
    source: str = ""
    kept_pct_before: float = 0
    kept_pct_after: float = 0
    hottest_rack: str | None = None
    attackers: int = 0
    carriers: int = 0
    bugs_near_guardian: int = 0
    available: list[str] = Field(default_factory=list)


class TickSummary(Wire):
    ticks: int = 0
    pick_counts: dict[str, int] = Field(default_factory=dict)
    fallback_share: float = 0
    worst_moments: list[Moment] = Field(default_factory=list)


class OptionSet(Wire):
    id: str = "v1"
    instructions: str = ""
    criteria: dict[str, str] = Field(default_factory=dict)


class CoachRequest(Wire):
    result: RoundResult = Field(default_factory=RoundResult)
    history: list[RoundResult] = Field(default_factory=list)
    log: TickSummary = Field(default_factory=TickSummary)
    option_set: OptionSet = Field(default_factory=OptionSet)


class CoachProposal(Wire):
    kind: str  # "criteria" | "instructions"
    action: str | None = None
    before: str
    after: str
    why: str = ""  # one line, shown under the diff


class TraceStep(Wire):
    """One tool call the agent made, for the projector's "what the Coach looked at" strip."""

    tool: str
    note: str


class CoachResponse(Wire):
    text: str
    proposal: CoachProposal | None = None
    trace: list[TraceStep] = Field(default_factory=list)
    model: str = ""
    ms: int = 0


class CoachReply(BaseModel):
    """The agent's final, structured answer (Agent Framework structured output)."""

    text: str = Field(description="The tip shown on the projector. 280 characters at most.")
