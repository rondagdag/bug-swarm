/** Server configuration from env (SPEC §12). */
const num = (v: string | undefined, d: number) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : d);

export const config = {
  port: num(process.env.PORT, 2567),
  presenterKey: process.env.ADMIN_KEY ?? "",
  joinSecret: process.env.JOIN_SECRET ?? "",
  /** Where phones open the game. Empty = same origin as the server (cloud mode). */
  phoneUrl: (process.env.PHONE_URL ?? "").replace(/\/+$/, ""),
  maxClients: num(process.env.MAX_CLIENTS, 400),
};

export function checkConfig(log: (m: string) => void = console.warn) {
  if (!config.presenterKey || config.presenterKey === "change-me")
    log("ADMIN_KEY is not set (or still 'change-me'). Set a real presenter key before any public room.");
  if (!config.joinSecret) log("JOIN_SECRET is not set. Join links will be rejected until it is.");
}
