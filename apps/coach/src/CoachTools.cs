// The Coach's tools. Each run gets its own instance, bound to one round's data.
// Read tools let the agent pull only what it needs; the one write tool is the guardrail (CO-6):
// the model can only change wording, through a validated call, never game rules.
using System.ComponentModel;
using System.Text.Json;
using Microsoft.Extensions.AI;

namespace BugSwarm.Coach;

public sealed class CoachTools(CoachRequest req)
{
    public const int MaxWording = 300;
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>The proposal the agent made, if one passed validation.</summary>
    public CoachProposal? Proposal { get; private set; }

    public IList<AITool> AsTools() =>
    [
        AIFunctionFactory.Create(GetRoundSummary, "get_round_summary"),
        AIFunctionFactory.Create(GetSessionHistory, "get_session_history"),
        AIFunctionFactory.Create(GetWorstMoments, "get_worst_moments"),
        AIFunctionFactory.Create(GetOptionSet, "get_option_set"),
        AIFunctionFactory.Create(ProposeWordingChange, "propose_wording_change"),
    ];

    [Description("Score, brain, zaps, how often each action was picked, and Decision health for the round that just ended.")]
    public string GetRoundSummary()
    {
        var r = req.Result;
        return JsonSerializer.Serialize(new
        {
            r.Round, r.Brain, r.OptionSet, bugs = r.N, r.Bots,
            keptPct = r.KeptPct, guardianWon = r.GuardianWon, r.Zaps,
            actionCounts = r.ActionCounts,
            picksPerTick = req.Log.PickCounts,
            decision = r.Brain == "decision"
                ? new { calls = r.DecisionCalls, failures = r.DecisionFailures, p95Ms = r.DecisionP95Ms, fallbackShare = r.FallbackShare, r.Valid }
                : null,
        }, Json);
    }

    [Description("Earlier rounds this session: brain, option set, tokens kept and who won. Use it to compare Decision with Rules or Random.")]
    public string GetSessionHistory() =>
        req.History.Length == 0
            ? "No earlier rounds this session."
            : JsonSerializer.Serialize(req.History.TakeLast(10).Select(h => new { h.Round, h.Brain, h.OptionSet, keptPct = h.KeptPct, guardianWon = h.GuardianWon, h.Zaps }), Json);

    [Description("Up to five moments where the Guardian lost the most tokens: when, what it picked, and what the racks and bugs looked like.")]
    public string GetWorstMoments() =>
        req.Log.WorstMoments.Length == 0
            ? "No big losses were logged this round."
            : JsonSerializer.Serialize(req.Log.WorstMoments.Take(5), Json);

    [Description("The wording Decision scores the Guardian's options with: the instructions and one criterion per action.")]
    public string GetOptionSet() => JsonSerializer.Serialize(req.OptionSet, Json);

    [Description("Propose ONE wording change to the option set. The presenter approves or rejects it on stage. " +
                 "You can only reword the instructions or one action's criterion; you cannot add actions or change game rules.")]
    public string ProposeWordingChange(
        [Description("\"criteria\" to reword one action's criterion, or \"instructions\" to reword the instructions")] string kind,
        [Description("The new wording, one or two plain sentences")] string newWording,
        [Description("One short line on why, citing what you saw")] string why,
        [Description("For kind=criteria: hunt, guard, shockwave, firewall or reboot")] string? action = null)
    {
        if (Proposal is not null) return "Rejected: you already proposed a change this round. Only one is allowed.";
        var after = Clean(newWording);
        if (after.Length == 0) return "Rejected: the new wording is empty.";
        if (after.Length > MaxWording) return $"Rejected: keep the new wording under {MaxWording} characters.";

        string before;
        string? act = null;
        switch (kind?.Trim().ToLowerInvariant())
        {
            case "criteria":
                act = action?.Trim().ToLowerInvariant();
                if (act is null || !Actions.All.Contains(act))
                    return $"Rejected: action must be one of {string.Join(", ", Actions.All)}.";
                if (!req.OptionSet.Criteria.TryGetValue(act, out var b)) return $"Rejected: the option set has no criterion for {act}.";
                before = b;
                break;
            case "instructions":
                before = req.OptionSet.Instructions;
                break;
            default:
                return "Rejected: kind must be \"criteria\" or \"instructions\".";
        }
        if (string.Equals(before.Trim(), after, StringComparison.Ordinal)) return "Rejected: that is the same wording as now.";

        Proposal = new CoachProposal { Kind = kind!.Trim().ToLowerInvariant(), Action = act, Before = before, After = after, Why = Clean(why, 160) };
        return "Accepted. The presenter will see the before/after diff.";
    }

    /// <summary>One line of plain text: no control characters, collapsed spaces, capped.</summary>
    internal static string Clean(string? s, int max = int.MaxValue)
    {
        if (string.IsNullOrWhiteSpace(s)) return "";
        var chars = s.Select(c => char.IsControl(c) ? ' ' : c).ToArray();
        var one = string.Join(' ', new string(chars).Split(' ', StringSplitOptions.RemoveEmptyEntries));
        return one.Length <= max ? one : one[..max].TrimEnd();
    }
}
