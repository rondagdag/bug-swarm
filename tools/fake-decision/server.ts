/**
 * Fake Microsoft Decision for local tests and the e2e run. Same path and request shape as the real API (SPEC AI-6).
 * It answers like Rules would, with made-up probabilities, so a Decision round plays sensibly offline.
 *
 * The real response's probability field is unconfirmed (issue #4); this fake uses `probabilities: { action: p }`,
 * one of the shapes the parser accepts. Don't read anything into its choices: it's plumbing, not a model.
 *
 *   npx tsx tools/fake-decision/server.ts            # :7071, 150 ms latency
 *   curl -XPOST localhost:7071/_control -d '{"failRate":1}'   # every call fails (breaker demo)
 */
import { createServer, type Server } from "node:http";
import { ACTIONS, type Action, type GuardianView } from "@bugswarm/shared";
import { rulesPick } from "../../apps/server/src/brains/brain.ts";

export interface FakeOpts { latencyMs: number; failRate: number; mode: "probs" | "pickOnly"; apiKey?: string; invalidPick?: boolean;
  /** Chooses the move instead of Rules, from the view and the offered wording (the Coach test's stand-in reads the text). */
  choose?: (view: GuardianView, criteria: Record<string, string>) => Action;
}

export function startFakeDecision(port: number, init: Partial<FakeOpts> = {}): Promise<{ server: Server; opts: FakeOpts; calls: () => number }> {
  const opts: FakeOpts = { latencyMs: 150, failRate: 0, mode: "probs", ...init };
  let calls = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 64_000) req.destroy(); });
    req.on("end", () => {
      const send = (status: number, o: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.method === "POST" && req.url === "/_control") {
        try { Object.assign(opts, JSON.parse(body || "{}")); send(200, opts); } catch { send(400, { error: "bad json" }); }
        return;
      }
      if (req.method !== "POST" || req.url !== "/providers/microsoft/v1/systemone") return send(404, { error: "not found" });
      if (opts.apiKey && req.headers["api-key"] !== opts.apiKey) return send(401, { error: "bad key" });
      calls++;
      setTimeout(() => {
        if (Math.random() < opts.failRate) return send(503, { error: "fake failure" });
        let parsed: { state: GuardianView; questions: { next_move: { criteria: Record<string, string> } } };
        try { parsed = JSON.parse(body); } catch { return send(400, { error: "bad json" }); }
        const criteria = parsed.questions?.next_move?.criteria ?? {}, offered = Object.keys(criteria) as Action[];
        if (!offered.length) return send(400, { error: "no criteria" });
        const view = { ...parsed.state, available_actions: offered };
        const pick = opts.invalidPick ? (ACTIONS.find((a) => !offered.includes(a)) ?? "reboot") : opts.choose ? opts.choose(view, criteria) : rulesPick(view).pick;
        const next_move: Record<string, unknown> = { choice: pick };
        if (opts.mode === "probs") {
          const rest = (1 - 0.55) / Math.max(1, offered.length - 1);
          next_move.probabilities = Object.fromEntries(offered.map((a) => [a, a === pick ? 0.55 : rest]));
        }
        // Roughly four characters a token, so callers can test their token counting.
        send(200, { answers: { next_move }, usage: { input_tokens: Math.round(body.length / 4), output_tokens: 1 } });
      }, opts.latencyMs);
    });
  });
  // Loopback only: /_control changes settings and echoes them, including apiKey.
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ server, opts, calls: () => calls })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.FAKE_PORT ?? 7071);
  startFakeDecision(port, { latencyMs: Number(process.env.FAKE_LATENCY_MS ?? 150), apiKey: process.env.FAKE_API_KEY || undefined })
    .then(() => console.log(`fake Decision on :${port} (not a model: Rules with made-up probabilities)`));
}
