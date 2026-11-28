/** Server configuration from env (SPEC §12). */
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
};

/** Warns in dev; refuses to start in production without real secrets. */
export function checkConfig(log: (m: string) => void = console.warn, production = process.env.NODE_ENV === "production") {
  const problems: string[] = [];
  if (!config.presenterKey || config.presenterKey === "change-me")
    problems.push("ADMIN_KEY is not set (or still 'change-me'). Set a real presenter key before any public room.");
  if (!config.joinSecret) problems.push("JOIN_SECRET is not set. Join links will be rejected until it is.");
  if (production && problems.length) throw new Error(problems.join(" "));
  problems.forEach((m) => log(m));
}
