"""The Coach's tools. Each review gets its own instance, bound to one round's data.

Read tools let the agent pull only what it needs; the one write tool is the guardrail (CO-6):
the model can only change wording, through a validated call, never game rules.
"""
from __future__ import annotations

import json
import re
from typing import Annotated

from agent_framework import FunctionTool, tool
from pydantic import Field

from .models import ACTIONS, CoachProposal, CoachRequest

MAX_WORDING = 300
_CTRL = re.compile(r"[\x00-\x1f\x7f]+")


def clean(s: str | None, limit: int | None = None) -> str:
    """One line of plain text: no control characters, collapsed spaces, capped."""
    if not s:
        return ""
    one = " ".join(_CTRL.sub(" ", s).split())
    return one if limit is None or len(one) <= limit else one[:limit].rstrip()


class CoachTools:
    def __init__(self, req: CoachRequest) -> None:
        self.req = req
        #: The proposal the agent made, if one passed validation.
        self.proposal: CoachProposal | None = None

    def as_tools(self) -> list[FunctionTool]:
        return [
            tool(self.get_round_summary, name="get_round_summary"),
            tool(self.get_session_history, name="get_session_history"),
            tool(self.get_worst_moments, name="get_worst_moments"),
            tool(self.get_option_set, name="get_option_set"),
            tool(self.propose_wording_change, name="propose_wording_change"),
        ]

    def get_round_summary(self) -> str:
        """Score, brain, zaps, how often each action was picked, and Decision health for the round that just ended."""
        r = self.req.result
        return json.dumps({
            "round": r.round, "brain": r.brain, "optionSet": r.option_set, "bugs": r.n, "bots": r.bots,
            "keptPct": r.kept_pct, "guardianWon": r.guardian_won, "zaps": r.zaps,
            "actionCounts": r.action_counts, "picksPerTick": self.req.log.pick_counts,
            "decision": {
                "calls": r.decision_calls, "failures": r.decision_failures, "p95Ms": r.decision_p95_ms,
                "fallbackShare": r.fallback_share, "valid": r.valid,
            } if r.brain == "decision" else None,
        })

    def get_session_history(self) -> str:
        """Earlier rounds this session: brain, option set, tokens kept and who won. Use it to compare Decision with Rules or Random."""
        if not self.req.history:
            return "No earlier rounds this session."
        return json.dumps([
            {"round": h.round, "brain": h.brain, "optionSet": h.option_set, "keptPct": h.kept_pct, "guardianWon": h.guardian_won, "zaps": h.zaps}
            for h in self.req.history[-10:]
        ])

    def get_worst_moments(self) -> str:
        """Up to five moments where the Guardian lost the most tokens: when, what it picked, and what the racks and bugs looked like."""
        if not self.req.log.worst_moments:
            return "No big losses were logged this round."
        return json.dumps([m.model_dump(by_alias=True) for m in self.req.log.worst_moments[:5]])

    def get_option_set(self) -> str:
        """The wording Decision scores the Guardian's options with: the instructions and one criterion per action."""
        return self.req.option_set.model_dump_json(by_alias=True)

    def propose_wording_change(
        self,
        kind: Annotated[str, Field(description='"criteria" to reword one action\'s criterion, or "instructions" to reword the instructions')],
        new_wording: Annotated[str, Field(description="The new wording, one or two plain sentences")],
        why: Annotated[str, Field(description="One short line on why, citing what you saw")],
        action: Annotated[str | None, Field(description="For kind=criteria: hunt, guard, shockwave, firewall or reboot")] = None,
    ) -> str:
        """Propose ONE wording change to the option set. The presenter approves or rejects it on stage.
        You can only reword the instructions or one action's criterion; you cannot add actions or change game rules."""
        if self.proposal is not None:
            return "Rejected: you already proposed a change this round. Only one is allowed."
        after = clean(new_wording)
        if not after:
            return "Rejected: the new wording is empty."
        if len(after) > MAX_WORDING:
            return f"Rejected: keep the new wording under {MAX_WORDING} characters."

        k = (kind or "").strip().lower()
        act: str | None = None
        if k == "criteria":
            act = (action or "").strip().lower()
            if act not in ACTIONS:
                return f"Rejected: action must be one of {', '.join(ACTIONS)}."
            if act not in self.req.option_set.criteria:
                return f"Rejected: the option set has no criterion for {act}."
            before = self.req.option_set.criteria[act]
        elif k == "instructions":
            before = self.req.option_set.instructions
        else:
            return 'Rejected: kind must be "criteria" or "instructions".'
        if before.strip() == after:
            return "Rejected: that is the same wording as now."

        self.proposal = CoachProposal(kind=k, action=act, before=before, after=after, why=clean(why, 160))
        return "Accepted. The presenter will see the before/after diff."
