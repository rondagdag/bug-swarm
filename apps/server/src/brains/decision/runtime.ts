/** Server-side Decision wiring: one client and one daily budget per process (AI-12). */
import { config } from "../../config.ts";
import { createDecisionClient, type DecisionClient } from "./client.ts";
import { DailyBudget } from "./breaker.ts";

export const decisionConfigured = () => !!(config.azureEndpoint && config.deployment);

let client: DecisionClient | null = null;
/** Null when Decision isn't configured: key 3 then plays the Rules stand-in labelled FALLBACK. */
export function decisionClient(): DecisionClient | null {
  if (!decisionConfigured()) return null;
  client ??= createDecisionClient({
    endpoint: config.azureEndpoint,
    deployment: config.deployment,
    apiKey: config.azureApiKey || undefined,
    timeoutMs: Math.round(0.9 * config.brainTickMs), // AI-10: derived, not configured
    askThreat: config.askThreat,
  });
  return client;
}

/** Per process, shared by every room (AI-12). */
export const dailyBudget = new DailyBudget(config.dailyCallCap);
