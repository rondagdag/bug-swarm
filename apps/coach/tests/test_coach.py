import os

import pytest
from fastapi.testclient import TestClient

from coach.agent import CallCapError, Coach, Settings
from coach.app import create_app
from coach.dotenv import load_dotenv
from coach.models import ACTIONS, CoachRequest, Moment, OptionSet, RoundResult, TickSummary
from coach.tools import MAX_WORDING, CoachTools


def round_req(brain: str = "decision", moments: bool = True) -> CoachRequest:
    return CoachRequest(
        result=RoundResult(round=2, brain=brain, kept_pct=40, guardian_won=False, zaps=55),
        history=[RoundResult(round=1, brain="rules", kept_pct=55, guardian_won=True)],
        log=TickSummary(ticks=180, worst_moments=[
            Moment(at=41.5, pick="reboot", source="decision", kept_pct_before=70, kept_pct_after=61, hottest_rack="rack_2", attackers=14),
        ] if moments else []),
        option_set=OptionSet(id="v1", instructions="Pick the best action.", criteria={a: f"Best for {a}." for a in ACTIONS}),
    )


async def test_decision_loss_runs_the_tool_loop_and_proposes_one_wording_change():
    res = await Coach(Settings()).review(round_req())
    assert "kept 40%" in res.text and "rack 2 had 14 attackers" in res.text
    assert len(res.text) <= 280
    assert [t.tool for t in res.trace] == ["get_round_summary", "get_worst_moments", "get_option_set", "propose_wording_change"]
    assert res.trace[-1].note == "proposal ready"
    p = res.proposal
    assert p and p.kind == "criteria" and p.action == "reboot"
    assert p.before == "Best for reboot."
    assert p.after == "Best for reboot. Never while any rack has 8 or more attackers."


@pytest.mark.parametrize("brain,moments", [("rules", True), ("decision", False)])
async def test_no_proposal_when_decision_did_not_play_or_nothing_went_wrong(brain, moments):
    res = await Coach(Settings()).review(round_req(brain, moments))
    assert res.proposal is None
    assert all(t.tool != "propose_wording_change" for t in res.trace)


async def test_call_cap_stops_reviews():
    c = Coach(Settings(call_cap=1))
    await c.review(round_req())
    with pytest.raises(CallCapError):
        await c.review(round_req())


def test_guardrail_allows_wording_only():
    t = CoachTools(round_req())
    assert t.propose_wording_change("rules", "x", "y").startswith("Rejected")
    assert t.propose_wording_change("criteria", "x", "y", action="teleport").startswith("Rejected")
    assert t.propose_wording_change("criteria", "Best for hunt.", "y", action="hunt").startswith("Rejected")
    assert t.propose_wording_change("criteria", "a" * (MAX_WORDING + 1), "y", action="hunt").startswith("Rejected")
    assert t.propose_wording_change("instructions", "   ", "y").startswith("Rejected")
    assert t.proposal is None
    assert t.propose_wording_change("instructions", "Protect the emptiest rack\nfirst.", "why").startswith("Accepted")
    assert t.proposal.after == "Protect the emptiest rack first." and t.proposal.action is None
    assert t.propose_wording_change("criteria", "Other.", "y", action="guard").startswith("Rejected")


def test_settings_pick_azure_only_when_endpoint_and_deployment_are_set():
    env = {"AZURE_ENDPOINT": "https://x.services.ai.azure.com"}
    assert Settings.from_env(env).mode == "scripted"
    env["COACH_DEPLOYMENT"] = "gpt-4.1-mini"
    s = Settings.from_env(env)
    assert s.mode == "azure" and s.azure_ready and s.model_label == "gpt-4.1-mini"
    env["COACH_MODE"] = "scripted"
    assert Settings.from_env(env).mode == "scripted"


def test_reasoning_effort_is_opt_in():
    assert Settings.from_env({}).reasoning_effort == ""  # gpt-4.1-mini rejects the parameter
    assert Settings.from_env({"COACH_REASONING_EFFORT": " Low "}).reasoning_effort == "low"


def test_dotenv_loads_the_nearest_file_without_overriding_real_vars(tmp_path, monkeypatch):
    deep = tmp_path / "apps" / "coach"
    deep.mkdir(parents=True)
    (tmp_path / ".env").write_text('# c\nBS_TEST_A=from-file\nBS_TEST_B="quoted"\nBS_TEST_C=from-file\n')
    monkeypatch.setenv("BS_TEST_C", "real")
    for k in ("BS_TEST_A", "BS_TEST_B"):
        monkeypatch.delenv(k, raising=False)
    assert load_dotenv(deep) == tmp_path / ".env"
    assert os.environ["BS_TEST_A"] == "from-file" and os.environ["BS_TEST_B"] == "quoted" and os.environ["BS_TEST_C"] == "real"
    for k in ("BS_TEST_A", "BS_TEST_B"):
        monkeypatch.delenv(k)


def test_http_contract():
    body = round_req().model_dump(by_alias=True)
    with TestClient(create_app(Settings(key="secret", call_cap=2))) as http:
        assert http.get("/health").json()["mode"] == "scripted"
        assert http.post("/coach", json=body).status_code == 401
        h = {"x-coach-key": "secret"}
        assert http.post("/coach", json={**body, "result": {"round": 0}}, headers=h).status_code == 400
        ok = http.post("/coach", json=body, headers=h)
        assert ok.status_code == 200
        j = ok.json()
        assert j["proposal"]["action"] == "reboot" and j["trace"][0] == {"tool": "get_round_summary", "note": "kept 40%, 55 zaps"}
        assert j["model"] == "scripted (offline)"
        assert http.post("/coach", json=body, headers=h).status_code == 200
        assert http.post("/coach", json=body, headers=h).status_code == 429
