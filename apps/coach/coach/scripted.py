"""A stand-in chat model for COACH_MODE=scripted: no Azure, no cost, same agent harness.

It plays the model's side of the tool loop (ask for data, maybe propose, answer), so the Agent Framework
run, tool calls, middleware and structured output all run for real offline. Used by tests, CI and as the
on-stage backup when the venue Wi-Fi dies.
"""
from __future__ import annotations

import itertools
import json
from collections import Counter
from typing import Any

from agent_framework import BaseChatClient, ChatMiddlewareLayer, ChatResponse, Content, FunctionInvocationLayer, Message

from .models import CoachRequest, Moment

MODEL_NAME = "scripted (offline)"

#: A sensible extra sentence per action. Wording only, like the real model's proposals.
ADDITION = {
    "hunt": "Never while any rack has 8 or more attackers.",
    "guard": "Go to the rack with the most attackers first, even if it is far away.",
    "shockwave": "Only worth it when 6 or more bugs are in range.",
    "firewall": "Prefer this when the attacked rack is far from the Guardian.",
    "reboot": "Never while any rack has 8 or more attackers.",
}

_ids = itertools.count(1)


def scene(m: Moment) -> str:
    """"at 12s while rack 2 had 14 attackers", or carriers when no rack was busy."""
    if m.attackers > 0:
        rack = (m.hottest_rack or "a rack").replace("_", " ")
        return f"at {m.at:.0f}s while {rack} had {m.attackers} attacker{'' if m.attackers == 1 else 's'}"
    if m.carriers > 0:
        return f"at {m.at:.0f}s while {m.carriers} bugs carried tokens to the exit"
    return f"at {m.at:.0f}s"


class _RawScripted(BaseChatClient):
    def __init__(self, *, req: CoachRequest, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self.req = req

    def _inner_get_response(self, *, messages, stream, options, **kwargs):  # type: ignore[override]
        if stream:
            raise NotImplementedError("the scripted model does not stream")
        called = {c.name for m in messages for c in (m.contents or []) if getattr(c, "type", None) == "function_call"}
        has_tools = bool(options and options.get("tools"))

        if has_tools and "get_round_summary" not in called:
            reply = self._calls(("get_round_summary", {}), ("get_worst_moments", {}), ("get_option_set", {}))
        elif has_tools and "propose_wording_change" not in called and (p := self._suggest()):
            reply = self._calls(("propose_wording_change", p))
        else:
            reply = Message(role="assistant", contents=[json.dumps({"text": self._tip()})])

        async def _done() -> ChatResponse:
            return ChatResponse(messages=[reply], model=MODEL_NAME)
        return _done()

    @staticmethod
    def _calls(*calls: tuple[str, dict[str, Any]]) -> Message:
        return Message(role="assistant", contents=[
            Content.from_function_call(f"call_{next(_ids)}", name, arguments=args) for name, args in calls
        ])

    def _worst_pick(self) -> str | None:
        picks = Counter(m.pick for m in self.req.log.worst_moments)
        return picks.most_common(1)[0][0] if picks else None

    def _suggest(self) -> dict[str, Any] | None:
        # Only coach Decision's wording (Random and Rules don't read it), and only with a loss to point at.
        # Always proposing after a Decision round keeps the on-stage A/X beat when this is the backup.
        if self.req.result.brain != "decision" or not self.req.log.worst_moments:
            return None
        pick = self._worst_pick()
        before = self.req.option_set.criteria.get(pick or "")
        add = ADDITION.get(pick or "")
        if not before or not add or add in before:
            return None
        b = before.rstrip()
        first = next(m for m in self.req.log.worst_moments if m.pick == pick)
        return {
            "kind": "criteria", "action": pick,
            "new_wording": f"{b}{'' if b.endswith('.') else '.'} {add}",
            "why": f"It picked {pick} {scene(first)}.",
        }

    def _tip(self) -> str:
        r = self.req.result
        verdict = "held the line" if r.guardian_won else "got swarmed"
        w = self.req.log.worst_moments[0] if self.req.log.worst_moments else None
        worst = "" if w is None else f" Worst moment: it chose {w.pick} {scene(w)}, and lost {w.kept_pct_before - w.kept_pct_after:.3g}% of the tokens."
        text = f"Round {r.round} ({r.brain}): the Guardian {verdict} and kept {r.kept_pct:.0f}%.{worst}"
        return text if len(text) <= 280 else text[:277] + "..."


class ScriptedChatClient(FunctionInvocationLayer, ChatMiddlewareLayer, _RawScripted):
    """The scripted model with Agent Framework's standard tool loop and middleware layers on top."""
