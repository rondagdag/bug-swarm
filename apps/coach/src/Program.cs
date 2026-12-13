// Bug Swarm Coach (SPEC §6, CO-1..CO-7): POST /coach reviews a round, GET /health says it's up.
// The game server calls it once per round end with an 8 s timeout and never waits on it.
using System.Security.Cryptography;
using System.Text;
using BugSwarm.Coach;

var builder = WebApplication.CreateBuilder(args);
DotEnv.Load(); // the repo's .env, same file the game server reads; real env vars win
var settings = CoachSettings.FromEnv(Environment.GetEnvironmentVariable);
// COACH_PORT, not PORT: the shared .env sets PORT for the game server.
var port = Environment.GetEnvironmentVariable("COACH_PORT") is { Length: > 0 } p ? p : "5080";
builder.WebHost.UseUrls($"http://0.0.0.0:{port}");
builder.Services.AddSingleton(settings);
builder.Services.AddSingleton<CoachAgent>();
builder.Services.ConfigureHttpJsonOptions(o => o.SerializerOptions.PropertyNamingPolicy = System.Text.Json.JsonNamingPolicy.CamelCase);

var app = builder.Build();
app.Logger.LogInformation("Coach listening on :{Port}. Mode: {Mode}, model: {Model}", port, settings.Mode, settings.ModelLabel);
if (settings.Mode == "azure" && !settings.AzureReady)
    app.Logger.LogWarning("COACH_MODE=azure but COACH_AZURE_ENDPOINT/AZURE_ENDPOINT or COACH_DEPLOYMENT is missing. Reviews will fail; the game shows its offline summary.");

app.MapGet("/health", (CoachAgent coach) => Results.Ok(new
{
    ok = true, mode = settings.Mode, model = settings.ModelLabel, ready = settings.Mode != "azure" || settings.AzureReady,
    calls = coach.CallsUsed, cap = settings.CallCap,
}));

app.MapPost("/coach", async (HttpRequest http, CoachRequest req, CoachAgent coach, ILogger<Program> log, CancellationToken ct) =>
{
    if (settings.Key != "" && !SameKey(http.Headers["x-coach-key"].ToString(), settings.Key)) return Results.Unauthorized();
    if (req.Result.Round <= 0) return Results.BadRequest(new { error = "result.round is required" });
    try
    {
        return Results.Ok(await coach.ReviewAsync(req, ct));
    }
    catch (CallCapException)
    {
        return Results.StatusCode(StatusCodes.Status429TooManyRequests);
    }
    catch (OperationCanceledException) when (!ct.IsCancellationRequested)
    {
        log.LogWarning("Coach timed out after {Ms} ms", settings.TimeoutMs);
        return Results.StatusCode(StatusCodes.Status504GatewayTimeout);
    }
    catch (Exception e)
    {
        // Message only: no request body, no credentials in logs.
        log.LogWarning("Coach failed: {Type}: {Message}", e.GetType().Name, e.Message);
        return Results.StatusCode(StatusCodes.Status502BadGateway);
    }
});

app.Run();

static bool SameKey(string a, string b) =>
    CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(a), Encoding.UTF8.GetBytes(b));

public partial class Program;
