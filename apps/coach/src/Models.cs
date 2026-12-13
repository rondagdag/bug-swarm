// Wire types for POST /coach (SPEC CO-2, CO-3). Mirrors packages/shared (RoundResult, OptionSet, CoachProposal).
using System.Text.Json.Serialization;

namespace BugSwarm.Coach;

/// <summary>The Guardian's five fixed actions. The Coach may reword them, never add or remove one (CO-6).</summary>
public static class Actions
{
    public static readonly string[] All = ["hunt", "guard", "shockwave", "firewall", "reboot"];
}

public sealed record RoundResult
{
    public int Round { get; init; }
    public string Brain { get; init; } = "";
    public string OptionSet { get; init; } = "v1";
    public int N { get; init; }
    public int Bots { get; init; }
    public int TokensTotal { get; init; }
    public int TokensKept { get; init; }
    /// <summary>0..100.</summary>
    public double KeptPct { get; init; }
    public bool GuardianWon { get; init; }
    public int Zaps { get; init; }
    public Dictionary<string, int> ActionCounts { get; init; } = [];
    public int DecisionCalls { get; init; }
    public int DecisionFailures { get; init; }
    public double? DecisionP95Ms { get; init; }
    public double FallbackShare { get; init; }
    public bool Valid { get; init; } = true;
}

/// <summary>One stretch of the round where the Guardian lost the most tokens (from the server's tick log).</summary>
public sealed record Moment
{
    /// <summary>Seconds since the round started.</summary>
    public double At { get; init; }
    public string Pick { get; init; } = "";
    public string Source { get; init; } = "";
    public double KeptPctBefore { get; init; }
    public double KeptPctAfter { get; init; }
    public string? HottestRack { get; init; }
    public int Attackers { get; init; }
    public int Carriers { get; init; }
    public int BugsNearGuardian { get; init; }
    public string[] Available { get; init; } = [];
}

public sealed record TickSummary
{
    public int Ticks { get; init; }
    public Dictionary<string, int> PickCounts { get; init; } = [];
    public double FallbackShare { get; init; }
    public Moment[] WorstMoments { get; init; } = [];
}

public sealed record OptionSet
{
    public string Id { get; init; } = "v1";
    public string Instructions { get; init; } = "";
    public Dictionary<string, string> Criteria { get; init; } = [];
}

public sealed record CoachRequest
{
    public RoundResult Result { get; init; } = new();
    public RoundResult[] History { get; init; } = [];
    public TickSummary Log { get; init; } = new();
    public OptionSet OptionSet { get; init; } = new();
}

public sealed record CoachProposal
{
    /// <summary>"criteria" or "instructions".</summary>
    public string Kind { get; init; } = "criteria";
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? Action { get; init; }
    public string Before { get; init; } = "";
    public string After { get; init; } = "";
    /// <summary>One line on why, shown under the diff.</summary>
    public string Why { get; init; } = "";
}

/// <summary>One tool call the agent made, for the projector's "what the Coach looked at" strip.</summary>
public sealed record TraceStep(string Tool, string Note);

public sealed record CoachResponse
{
    public string Text { get; init; } = "";
    public CoachProposal? Proposal { get; init; }
    public TraceStep[] Trace { get; init; } = [];
    public string Model { get; init; } = "";
    public long Ms { get; init; }
}

/// <summary>The agent's final, structured answer (Agent Framework structured output).</summary>
public sealed record CoachReply
{
    /// <summary>The tip shown on the projector. 280 characters at most.</summary>
    public string Text { get; init; } = "";
}
