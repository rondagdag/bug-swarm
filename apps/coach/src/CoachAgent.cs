// The Coach (SPEC §6): a Microsoft Agent Framework agent that reviews one round.
// Harness = ChatClientAgent + function tools + function-invocation middleware + structured output.
using System.ClientModel;
using System.ClientModel.Primitives;
using System.Diagnostics;
using Azure.Identity;
using Microsoft.Agents.AI;
using Microsoft.Extensions.AI;
using OpenAI;

namespace BugSwarm.Coach;

public sealed record CoachSettings
{
    /// <summary>"azure" (a Foundry / Azure OpenAI chat deployment) or "scripted" (offline stand-in, no cost).</summary>
    public string Mode { get; init; } = "scripted";
    /// <summary>Resource root, e.g. https://NAME.services.ai.azure.com or https://NAME.openai.azure.com.</summary>
    public string Endpoint { get; init; } = "";
    public string Deployment { get; init; } = "";
    /// <summary>Optional. Empty = Entra ID (az login on a laptop, managed identity in Azure).</summary>
    public string ApiKey { get; init; } = "";
    public int TimeoutMs { get; init; } = 7000;
    public int MaxOutputTokens { get; init; } = 800;
    /// <summary>Model round-trips per review (each tool batch is one). Caps cost and latency.</summary>
    public int MaxIterations { get; init; } = 4;
    /// <summary>Reviews per process. Past it the Coach answers 429 and the server shows its offline summary.</summary>
    public int CallCap { get; init; } = 300;
    /// <summary>Optional shared secret the game server sends as x-coach-key.</summary>
    public string Key { get; init; } = "";

    public bool AzureReady => Mode == "azure" && Endpoint != "" && Deployment != "";
    public string ModelLabel => Mode == "azure" ? Deployment : ScriptedChatClient.ModelName;

    public static CoachSettings FromEnv(Func<string, string?> env)
    {
        static int Num(string? v, int d) => int.TryParse(v, out var n) && n > 0 ? n : d;
        var endpoint = (env("COACH_AZURE_ENDPOINT") ?? env("AZURE_ENDPOINT") ?? "").Trim();
        var deployment = (env("COACH_DEPLOYMENT") ?? "").Trim();
        var mode = (env("COACH_MODE") ?? "").Trim().ToLowerInvariant();
        if (mode == "") mode = endpoint != "" && deployment != "" ? "azure" : "scripted";
        return new CoachSettings
        {
            Mode = mode,
            Endpoint = endpoint,
            Deployment = deployment,
            ApiKey = env("COACH_API_KEY") ?? "",
            TimeoutMs = Num(env("COACH_TIMEOUT_MS"), 7000),
            MaxOutputTokens = Num(env("COACH_MAX_OUTPUT_TOKENS"), 800),
            MaxIterations = Num(env("COACH_MAX_ITERATIONS"), 4),
            CallCap = Num(env("COACH_CALL_CAP"), 300),
            Key = env("COACH_KEY") ?? "",
        };
    }
}

public sealed class CoachAgent(CoachSettings settings, ILogger<CoachAgent> log)
{
    public const string Instructions = """
        You are the Coach for "the Guardian", an AI boss in a live game on a conference projector.
        A room full of phones plays bugs that steal tokens from three server racks. Each round the Guardian is
        driven by one brain: Random, Rules (hand-written if/else), or Decision (Microsoft Decision, a small fast
        model that scores five fixed actions every 500 ms using the wording in the option set).
        The Guardian wins a round if it keeps 50% or more of the tokens.

        Your job, between rounds:
        1. Call get_round_summary and get_worst_moments. Call get_session_history and get_option_set when useful.
        2. If Decision played and a criterion's wording clearly led it to a bad pick, call propose_wording_change
           ONCE with a clearer criterion. Wording only: you cannot change rules, numbers in the game, or the action list.
           Skip the proposal when the evidence is thin, or when Random or Rules played.
        3. Answer with a tip for the audience: 280 characters at most, plain words, upbeat, one concrete fact
           from the data (a time, a rack, a count). No markdown, no emoji, no hashtags.
        """;

    int calls;
    readonly Lazy<IChatClient?> azure = new(() => settings.AzureReady ? CreateAzureClient(settings) : null);

    public int CallsUsed => calls;

    /// <summary>Azure OpenAI v1 route via the OpenAI SDK, Entra ID by default.</summary>
    static IChatClient CreateAzureClient(CoachSettings s)
    {
        var root = s.Endpoint.TrimEnd('/');
        var v1 = root.EndsWith("/openai/v1", StringComparison.OrdinalIgnoreCase) ? root : root + "/openai/v1";
        var opts = new OpenAIClientOptions { Endpoint = new Uri(v1 + "/") };
        var client = s.ApiKey != ""
            ? new OpenAIClient(new ApiKeyCredential(s.ApiKey), opts)
            : new OpenAIClient(new BearerTokenPolicy(new DefaultAzureCredential(), "https://cognitiveservices.azure.com/.default"), opts);
        return client.GetChatClient(s.Deployment).AsIChatClient();
    }

    public async Task<CoachResponse> ReviewAsync(CoachRequest req, CancellationToken ct)
    {
        if (Interlocked.Increment(ref calls) > settings.CallCap) throw new CallCapException();
        var sw = Stopwatch.StartNew();
        var tools = new CoachTools(req);
        var trace = new List<TraceStep>();

        IChatClient model = settings.Mode == "azure"
            ? azure.Value ?? throw new InvalidOperationException("COACH_MODE=azure needs COACH_AZURE_ENDPOINT (or AZURE_ENDPOINT) and COACH_DEPLOYMENT.")
            : new ScriptedChatClient(req);

        // The tool loop, capped so a chatty model can't run up cost or blow the 8 s window.
        var chat = model.AsBuilder()
            .UseFunctionInvocation(configure: f => { f.MaximumIterationsPerRequest = settings.MaxIterations; })
            .Build();

        AIAgent agent = new ChatClientAgent(chat, new ChatClientAgentOptions
        {
            Name = "GuardianCoach",
            Description = "Reviews a Bug Swarm round and proposes one wording change for Decision.",
            ChatOptions = new ChatOptions
            {
                Instructions = Instructions,
                Tools = tools.AsTools(),
                MaxOutputTokens = settings.MaxOutputTokens,
            },
        })
        .AsBuilder()
        // Function-invocation middleware: every tool call is logged and lands in the projector's trace.
        .Use(async (_, ctx, next, token) =>
        {
            var name = ctx.Function.Name;
            log.LogInformation("Coach -> {Tool}({Args})", name, string.Join(", ", ctx.Arguments.Where(a => a.Key != "why").Select(a => $"{a.Key}={a.Value}")));
            var result = await next(ctx, token);
            trace.Add(new TraceStep(name, Note(name, result, req)));
            return result;
        })
        .Build();

        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(settings.TimeoutMs);
        var prompt = $"Round {req.Result.Round} just ended ({req.Result.Brain} brain, option set {req.OptionSet.Id}). Review it.";
        AgentResponse<CoachReply> res = await agent.RunAsync<CoachReply>(prompt, cancellationToken: timeout.Token);

        var text = CoachTools.Clean(res.Result?.Text, 280);
        if (text == "") text = $"Round {req.Result.Round}: the Guardian kept {req.Result.KeptPct:0}%.";
        log.LogInformation("Coach reviewed round {Round} in {Ms} ms with {Tools} tool calls; proposal: {Has}", req.Result.Round, sw.ElapsedMilliseconds, trace.Count, tools.Proposal is not null);
        return new CoachResponse { Text = text, Proposal = tools.Proposal, Trace = [.. trace], Model = settings.ModelLabel, Ms = sw.ElapsedMilliseconds };
    }

    /// <summary>A few words per tool call for the projector strip.</summary>
    static string Note(string tool, object? result, CoachRequest req) => tool switch
    {
        "get_round_summary" => $"kept {req.Result.KeptPct:0}%, {req.Result.Zaps} zaps",
        "get_worst_moments" => $"{Math.Min(5, req.Log.WorstMoments.Length)} big losses",
        "get_session_history" => $"{req.History.Length} earlier rounds",
        "get_option_set" => $"option set {req.OptionSet.Id}",
        "propose_wording_change" => (result?.ToString() ?? "").StartsWith("Accepted") ? "proposal ready" : "proposal rejected by guardrail",
        _ => "",
    };
}

public sealed class CallCapException() : Exception("Coach call cap reached");
