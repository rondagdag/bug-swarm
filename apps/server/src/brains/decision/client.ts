/**
 * Microsoft Decision client (SPEC AI-6, AI-7, AI-10).
 * One method: send a GuardianView, get a parsed answer or a DecisionError. No retries here:
 * the realtime brain and the breaker decide what a failure means.
 */
import { OPTION_SET_V1, type GuardianView, type OptionSet } from "@bugswarm/shared";
import { parseDecision, ParseError, type DecisionAnswer } from "./parse.ts";

export interface DecisionClientOpts {
  endpoint: string;
  deployment: string;
  /** Local and rehearsal. When empty, Entra ID (managed identity in Azure, az login locally). */
  apiKey?: string;
  /** Derived as 0.9 × brain tick (AI-10). */
  timeoutMs: number;
  optionSet?: OptionSet;
  askThreat?: boolean;
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  tokenProvider?: () => Promise<{ token: string; expiresOnTimestamp: number }>;
}

export type FailureKind = "timeout" | "http" | "network" | "parse" | "auth";
export class DecisionError extends Error {
  constructor(public kind: FailureKind, message: string, public status?: number) {
    super(message); this.name = "DecisionError";
  }
}

export interface DecisionClient {
  readonly optionSetId: string;
  /** `set` overrides the client's option set for this call (Coach-approved wording, CO-5). */
  call(view: GuardianView, set?: OptionSet): Promise<DecisionAnswer & { ms: number }>;
  /**
   * Gets the Entra ID token and opens the HTTPS connection ahead of a round, so the first calls don't
   * spend their 0.9-tick budget (AI-10) on a cold managed-identity fetch or TLS handshake and trip the
   * breaker (AI-11). Never throws. Optional: test doubles and wrappers may leave it out.
   */
  warm?(): Promise<void>;
}

const THREAT_QUESTION = {
  type: "choice",
  instructions: "How dangerous is the situation for the racks right now?",
  criteria: { low: "Racks are safe; few attackers", medium: "Some pressure on one rack", high: "Tokens are leaving fast or a rack is nearly empty" },
};

/** Request body. Only available actions become criteria, so Decision can't pick a blocked move (AI-6). */
export function buildRequest(view: GuardianView, deployment: string, set: OptionSet = OPTION_SET_V1, askThreat = false) {
  const criteria = Object.fromEntries(view.available_actions.map((a) => [a, set.criteria[a]]));
  const questions: Record<string, unknown> = { next_move: { type: "choice", instructions: set.instructions, criteria } };
  if (askThreat) questions.threat_level = THREAT_QUESTION;
  return { model: deployment, state: view, questions };
}

/**
 * Entra ID token, cached until 60 s before expiry (AI-7). One fetch at a time: a call that times out
 * while the credential is still working leaves the fetch running, and the next call joins it.
 */
function entraTokens(provider?: DecisionClientOpts["tokenProvider"]) {
  let cache: { token: string; expiresOnTimestamp: number } | null = null;
  let pending: Promise<{ token: string; expiresOnTimestamp: number }> | null = null;
  const get = provider ?? (async () => {
    const { DefaultAzureCredential } = await import("@azure/identity");
    const t = await new DefaultAzureCredential().getToken("https://cognitiveservices.azure.com/.default");
    if (!t) throw new Error("no token");
    return t;
  });
  const refresh = () => (pending ??= get().then((t) => (cache = t)).finally(() => { pending = null; }));
  return async () => {
    const left = cache ? cache.expiresOnTimestamp - Date.now() : 0;
    if (left < 60_000) return (await refresh()).token;
    // Refresh in the background well before expiry, so a mid-round renewal never blocks a call.
    if (left < 5 * 60_000) refresh().catch(() => {});
    return cache!.token;
  };
}

/** Rejects when the call's deadline passes, so a slow step (e.g. the credential) can't outlive AI-10's timeout. */
function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(new Error("aborted"));
    else signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
}

export function createDecisionClient(o: DecisionClientOpts): DecisionClient {
  const url = `${o.endpoint.replace(/\/+$/, "")}/providers/microsoft/v1/systemone`;
  const doFetch = o.fetchImpl ?? fetch;
  const set = o.optionSet ?? OPTION_SET_V1;
  const token = o.apiKey ? null : entraTokens(o.tokenProvider);

  return {
    optionSetId: set.id,
    async warm() {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      try {
        await Promise.allSettled([
          token ? Promise.race([token(), untilAborted(ctrl.signal)]) : Promise.resolve(),
          // Any answer (even 404) means DNS, TCP and TLS are done and the socket is in the keep-alive pool.
          doFetch(o.endpoint, { method: "HEAD", signal: ctrl.signal }).then((r) => r.body?.cancel().catch(() => {})),
        ]);
      } finally { clearTimeout(timer); }
    },
    async call(view, callSet = set) {
      const t0 = performance.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), o.timeoutMs);
      try {
        let auth: Record<string, string>;
        try {
          // AI-10: the timeout covers the token too. A hung credential would otherwise hold the room's
          // one-call gate forever without a single failure reaching the breaker.
          auth = o.apiKey ? { "api-key": o.apiKey } : { Authorization: `Bearer ${await Promise.race([token!(), untilAborted(ctrl.signal)])}` };
        } catch (e) {
          if (ctrl.signal.aborted) throw new DecisionError("timeout", `no Entra ID token within ${o.timeoutMs} ms`);
          throw new DecisionError("auth", `could not get an Entra ID token: ${(e as Error).message}`);
        }
        let res: Response;
        try {
          res = await doFetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json", ...auth },
            body: JSON.stringify(buildRequest(view, o.deployment, callSet, o.askThreat)),
            signal: ctrl.signal,
          });
        } catch (e) {
          if (ctrl.signal.aborted) throw new DecisionError("timeout", `no answer within ${o.timeoutMs} ms`);
          throw new DecisionError("network", (e as Error).message);
        }
        // Never echo the body into logs: it can carry request details. Status is enough.
        if (!res.ok) {
          // Unread bodies pin the keep-alive socket until GC (undici); drop it.
          res.body?.cancel().catch(() => {});
          throw new DecisionError("http", `HTTP ${res.status}`, res.status);
        }
        let json: unknown;
        try { json = await res.json(); }
        catch { throw new DecisionError(ctrl.signal.aborted ? "timeout" : "parse", ctrl.signal.aborted ? `no answer within ${o.timeoutMs} ms` : "response is not JSON"); }
        try {
          return { ...parseDecision(json, view.available_actions), ms: performance.now() - t0 };
        } catch (e) {
          if (e instanceof ParseError) throw new DecisionError("parse", e.message);
          throw e;
        }
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
