// A stand-in chat model for COACH_MODE=scripted: no Azure, no cost, same agent harness.
// It plays the model's side of the tool loop (ask for data, maybe propose, answer), so the
// Agent Framework run, tool calls, middleware and structured output all run for real offline.
// Used by tests, CI and as the on-stage backup when the venue Wi-Fi dies.
using System.Runtime.CompilerServices;
using System.Text.Json;
using Microsoft.Extensions.AI;

namespace BugSwarm.Coach;

public sealed class ScriptedChatClient(CoachRequest req) : IChatClient
{
    public const string ModelName = "scripted (offline)";

    public Task<ChatResponse> GetResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, CancellationToken ct = default)
    {
        var list = messages.ToList();
        var called = list.SelectMany(m => m.Contents).OfType<FunctionCallContent>().Select(c => c.Name).ToHashSet();
        var hasTools = options?.Tools is { Count: > 0 };

        ChatMessage reply;
        if (hasTools && !called.Contains("get_round_summary"))
            reply = Calls(("get_round_summary", null), ("get_worst_moments", null), ("get_option_set", null));
        else if (hasTools && !called.Contains("propose_wording_change") && Suggest() is { } p)
            reply = Calls(("propose_wording_change", p));
        else
            reply = new ChatMessage(ChatRole.Assistant, JsonSerializer.Serialize(new { text = Tip() }));

        return Task.FromResult(new ChatResponse(reply) { ModelId = ModelName });
    }

    public async IAsyncEnumerable<ChatResponseUpdate> GetStreamingResponseAsync(IEnumerable<ChatMessage> messages, ChatOptions? options = null, [EnumeratorCancellation] CancellationToken ct = default)
    {
        var r = await GetResponseAsync(messages, options, ct);
        foreach (var u in r.ToChatResponseUpdates()) yield return u;
    }

    public object? GetService(Type serviceType, object? serviceKey = null) =>
        serviceType == typeof(ChatClientMetadata) ? new ChatClientMetadata("scripted", null, ModelName) : null;

    public void Dispose() { }

    static int seq;
    static ChatMessage Calls(params (string name, Dictionary<string, object?>? args)[] calls) =>
        new(ChatRole.Assistant, calls.Select(c => (AIContent)new FunctionCallContent($"call_{Interlocked.Increment(ref seq)}", c.name, c.args)).ToList());

    /// <summary>The action the Guardian picked most while it was losing tokens.</summary>
    string? WorstPick() => req.Log.WorstMoments.GroupBy(m => m.Pick).OrderByDescending(g => g.Count()).FirstOrDefault()?.Key;

    /// <summary>A sensible extra sentence per action. Wording only, like the real model's proposals.</summary>
    static readonly Dictionary<string, string> Addition = new()
    {
        ["hunt"] = "Never while any rack has 8 or more attackers.",
        ["guard"] = "Go to the rack with the most attackers first, even if it is far away.",
        ["shockwave"] = "Only worth it when 6 or more bugs are in range.",
        ["firewall"] = "Prefer this when the attacked rack is far from the Guardian.",
        ["reboot"] = "Never while any rack has 8 or more attackers.",
    };

    Dictionary<string, object?>? Suggest()
    {
        // Only coach Decision's wording (Random and Rules don't read it), and only with a loss to point at.
        // Always proposing after a Decision round keeps the on-stage A/X beat when this is the backup.
        if (req.Result.Brain != "decision" || req.Log.WorstMoments.Length == 0) return null;
        var pick = WorstPick();
        if (pick is null || !req.OptionSet.Criteria.TryGetValue(pick, out var before) || !Addition.TryGetValue(pick, out var add)) return null;
        if (before.Contains(add, StringComparison.Ordinal)) return null; // already approved once
        var b = before.TrimEnd();
        return new()
        {
            ["kind"] = "criteria",
            ["action"] = pick,
            ["newWording"] = $"{b}{(b.EndsWith('.') ? "" : ".")} {add}",
            ["why"] = $"It picked {pick} {Scene(req.Log.WorstMoments.First(m => m.Pick == pick))}.",
        };
    }

    /// <summary>"at 12s while rack B had 14 attackers", or carriers when no rack was busy.</summary>
    static string Scene(Moment m) =>
        m.Attackers > 0 ? $"at {m.At:0}s while {m.HottestRack?.Replace('_', ' ') ?? "a rack"} had {m.Attackers} attacker{(m.Attackers == 1 ? "" : "s")}"
        : m.Carriers > 0 ? $"at {m.At:0}s while {m.Carriers} bugs carried tokens to the exit"
        : $"at {m.At:0}s";

    string Tip()
    {
        var r = req.Result;
        var verdict = r.GuardianWon ? "held the line" : "got swarmed";
        var w = req.Log.WorstMoments.FirstOrDefault();
        var worst = w is null ? "" : $" Worst moment: it chose {w.Pick} {Scene(w)}, and lost {w.KeptPctBefore - w.KeptPctAfter:0.#}% of the tokens.";
        var text = $"Round {r.Round} ({r.Brain}): the Guardian {verdict} and kept {r.KeptPct:0}%.{worst}";
        return text.Length <= 280 ? text : text[..277] + "...";
    }
}
