using BugSwarm.Coach;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

public class CoachTests
{
    static CoachRequest Round(string brain = "decision", double kept = 40) => new()
    {
        Result = new RoundResult { Round = 2, Brain = brain, KeptPct = kept, GuardianWon = kept >= 50, Zaps = 55 },
        History = [new RoundResult { Round = 1, Brain = "rules", KeptPct = 55, GuardianWon = true }],
        Log = new TickSummary
        {
            Ticks = 180,
            WorstMoments = [new Moment { At = 41.5, Pick = "reboot", Source = "decision", KeptPctBefore = 70, KeptPctAfter = 61, HottestRack = "rack_2", Attackers = 14 }],
        },
        OptionSet = new OptionSet
        {
            Id = "v1", Instructions = "Pick the best action.",
            Criteria = Actions.All.ToDictionary(a => a, a => $"Best for {a}."),
        },
    };

    static CoachAgent Agent(int cap = 300) => new(new CoachSettings { Mode = "scripted", CallCap = cap }, NullLogger<CoachAgent>.Instance);

    [Fact]
    public async Task Decision_loss_runs_the_tool_loop_and_proposes_one_wording_change()
    {
        var res = await Agent().ReviewAsync(Round(), CancellationToken.None);
        Assert.Contains("kept 40%", res.Text);
        Assert.True(res.Text.Length <= 280);
        Assert.Equal(["get_round_summary", "get_worst_moments", "get_option_set", "propose_wording_change"], res.Trace.Select(t => t.Tool));
        Assert.NotNull(res.Proposal);
        Assert.Equal("criteria", res.Proposal!.Kind);
        Assert.Equal("reboot", res.Proposal.Action);
        Assert.Equal("Best for reboot.", res.Proposal.Before);
        Assert.Equal("Best for reboot. Never while any rack has 8 or more attackers.", res.Proposal.After);
        Assert.Contains("rack 2 had 14 attackers", res.Text);
        Assert.NotEqual(res.Proposal.Before, res.Proposal.After);
    }

    [Theory]
    [InlineData("rules", false)]
    [InlineData("decision", true)]
    public async Task No_proposal_when_Decision_did_not_play_or_nothing_went_wrong(string brain, bool clean)
    {
        var req = Round(brain);
        if (clean) req = req with { Log = req.Log with { WorstMoments = [] } };
        var res = await Agent().ReviewAsync(req, CancellationToken.None);
        Assert.Null(res.Proposal);
        Assert.DoesNotContain(res.Trace, t => t.Tool == "propose_wording_change");
    }

    [Fact]
    public async Task Call_cap_stops_reviews()
    {
        var a = Agent(cap: 1);
        await a.ReviewAsync(Round(), CancellationToken.None);
        await Assert.ThrowsAsync<CallCapException>(() => a.ReviewAsync(Round(), CancellationToken.None));
    }

    [Fact]
    public void Guardrail_allows_wording_only()
    {
        var t = new CoachTools(Round());
        Assert.StartsWith("Rejected", t.ProposeWordingChange("rules", "x", "y"));
        Assert.StartsWith("Rejected", t.ProposeWordingChange("criteria", "x", "y", action: "teleport"));
        Assert.StartsWith("Rejected", t.ProposeWordingChange("criteria", "Best for hunt.", "y", action: "hunt"));
        Assert.StartsWith("Rejected", t.ProposeWordingChange("criteria", new string('a', CoachTools.MaxWording + 1), "y", action: "hunt"));
        Assert.StartsWith("Rejected", t.ProposeWordingChange("instructions", "   ", "y"));
        Assert.Null(t.Proposal);

        Assert.StartsWith("Accepted", t.ProposeWordingChange("instructions", "Protect the emptiest rack\nfirst.", "why"));
        Assert.Equal("Protect the emptiest rack first.", t.Proposal!.After);
        Assert.Null(t.Proposal.Action);
        Assert.StartsWith("Rejected", t.ProposeWordingChange("criteria", "Other.", "y", action: "guard"));
    }

    [Fact]
    public void Settings_pick_azure_only_when_endpoint_and_deployment_are_set()
    {
        var env = new Dictionary<string, string?> { ["AZURE_ENDPOINT"] = "https://x.services.ai.azure.com" };
        Assert.Equal("scripted", CoachSettings.FromEnv(k => env.GetValueOrDefault(k)).Mode);
        env["COACH_DEPLOYMENT"] = "gpt-4.1-mini";
        var s = CoachSettings.FromEnv(k => env.GetValueOrDefault(k));
        Assert.Equal("azure", s.Mode);
        Assert.True(s.AzureReady);
        env["COACH_MODE"] = "scripted";
        Assert.Equal("scripted", CoachSettings.FromEnv(k => env.GetValueOrDefault(k)).Mode);
    }
}

public class DotEnvTests
{
    [Fact]
    public void Loads_the_nearest_env_without_overriding_real_vars()
    {
        var root = Directory.CreateTempSubdirectory();
        var deep = Directory.CreateDirectory(Path.Combine(root.FullName, "apps", "coach", "src"));
        File.WriteAllLines(Path.Combine(root.FullName, ".env"), ["# comment", "BS_TEST_A=from-file", "BS_TEST_B=\"quoted\"", "BS_TEST_C=from-file"]);
        Environment.SetEnvironmentVariable("BS_TEST_C", "real");
        Assert.Equal(Path.Combine(root.FullName, ".env"), DotEnv.Load(deep.FullName));
        Assert.Equal("from-file", Environment.GetEnvironmentVariable("BS_TEST_A"));
        Assert.Equal("quoted", Environment.GetEnvironmentVariable("BS_TEST_B"));
        Assert.Equal("real", Environment.GetEnvironmentVariable("BS_TEST_C"));
    }
}
