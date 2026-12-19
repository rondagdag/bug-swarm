/** Server configuration from env (SPEC §12). */
import { BOT_TARGET_DEFAULT, BOT_TARGET_MAX } from "@bugswarm/shared";
const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.PORT, 2567),
  presenterKey: process.env.ADMIN_KEY ?? "",
  joinSecret: process.env.JOIN_SECRET ?? "",
  /** Where phones open the game. Empty = same origin as the server (cloud mode). */
  phoneUrl: (process.env.PHONE_URL ?? "").replace(/\/+$/, ""),
  maxClients: num(process.env.MAX_CLIENTS, 400),
  /** Round length; shorter only for rehearsals and the bench (BOT-4). */
  roundSeconds: num(process.env.ROUND_SECONDS, 90),
  /** How often the brain picks the Guardian's next action (AI-3). */
  brainTickMs: num(process.env.BRAIN_TICK_MS, 500),
  /** Express "trust proxy" hop count, so req.ip is the phone's address behind a load balancer. 0 = direct. */
  trustProxy: num(process.env.TRUST_PROXY, 0),

  // ---------- Microsoft Decision (AI-6..AI-13) ----------
  /** Resource endpoint, no path. Decision is "configured" when this and the deployment are set. */
  azureEndpoint: (process.env.AZURE_ENDPOINT ?? "").trim(),
  deployment: (process.env.DEPLOYMENT_NAME ?? "").trim(),
  /** Optional. Empty = Entra ID (managed identity in Azure, az login locally). */
  azureApiKey: process.env.AZURE_API_KEY ?? "",
  askThreat: process.env.DECISION_ASK_THREAT === "true",
  eventCallCap: num(process.env.EVENT_CALL_CAP, 5000),
  /** Bot teammates fill the room up to this many bugs (SOLO-1). 0 = no bots. */
  botTarget: Math.min(BOT_TARGET_MAX, Math.max(0, num(process.env.BOT_TARGET, BOT_TARGET_DEFAULT))),
  dailyCallCap: num(process.env.DAILY_CALL_CAP, 20000),
  // ---------- Coach (SPEC §6) ----------
  /** Base URL of the Python Coach (apps/coach). Empty = no Coach; round ends show the offline summary. */
  coachUrl: (process.env.COACH_URL ?? "").trim().replace(/\/+$/, ""),
  /** Optional shared secret, sent as x-coach-key. Must match the Coach's COACH_KEY. */
  coachKey: process.env.COACH_KEY ?? "",
  /** CO-1: the server waits this long, then shows its own summary. */
  coachTimeoutMs: num(process.env.COACH_TIMEOUT_MS, 8000),
  /** CO-5b: seconds to press A or X before the old wording is kept. 0 = wait until A, X or the next round. */
  coachDecideMs: Math.max(0, num(process.env.COACH_DECIDE_SECONDS, 30)) * 1000,

  /** Where tick logs go (TEL-1/2). Empty = no logs. */
  logDir: process.env.LOG_DIR ?? "logs",
};

/** Presenter key and join secret are guessed offline or online if short; deploy.sh makes 32 and 64 hex characters. */
export const MIN_SECRET_LENGTH = 16;

/** Warns in dev; refuses to start in production without real secrets. */
export function checkConfig(log: (m: string) => void = console.warn, production = process.env.NODE_ENV === "production") {
  const problems: string[] = [];
  if (!config.presenterKey || config.presenterKey === "change-me")
    problems.push("ADMIN_KEY is not set (or still 'change-me'). Set a real presenter key before any public room.");
  else if (config.presenterKey.length < MIN_SECRET_LENGTH)
    problems.push(`ADMIN_KEY is shorter than ${MIN_SECRET_LENGTH} characters. Use a random one (infra/deploy.sh --rotate makes 32 hex characters).`);
  if (!config.joinSecret) problems.push("JOIN_SECRET is not set. Join links will be rejected until it is.");
  else if (config.joinSecret.length < MIN_SECRET_LENGTH)
    problems.push(`JOIN_SECRET is shorter than ${MIN_SECRET_LENGTH} characters, so join tokens could be forged offline. Use a long random one.`);
  if (production && problems.length) throw new Error(problems.join(" "));
  if (!config.azureEndpoint || !config.deployment)
    log("Decision is not configured (AZURE_ENDPOINT / DEPLOYMENT_NAME). Key 3 will play Rules and show FALLBACK.");
  problems.forEach((m) => log(m));
}
