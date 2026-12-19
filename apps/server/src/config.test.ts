import { describe, expect, it } from "vitest";
import { checkConfig, config } from "./config.ts";

const STRONG = "0123456789abcdef0123456789abcdef";

describe("checkConfig", () => {
  it("warns in dev and refuses to start in production without real secrets", () => {
    Object.assign(config, { presenterKey: "change-me", joinSecret: "", azureEndpoint: "", deployment: "" });
    const logs: string[] = [];
    checkConfig((m) => logs.push(m), false);
    expect(logs.filter((m) => /ADMIN_KEY|JOIN_SECRET/.test(m))).toHaveLength(2);
    expect(logs.some((m) => m.includes("Decision is not configured"))).toBe(true); // only a warning, never fatal
    expect(() => checkConfig(() => {}, true)).toThrow(/ADMIN_KEY/);
    Object.assign(config, { presenterKey: STRONG, joinSecret: STRONG });
    expect(() => checkConfig(() => {}, true)).not.toThrow();
  });

  it("refuses short secrets in production (security review), warns in dev", () => {
    Object.assign(config, { presenterKey: "short-key", joinSecret: STRONG });
    expect(() => checkConfig(() => {}, true)).toThrow(/ADMIN_KEY is shorter/);
    Object.assign(config, { presenterKey: STRONG, joinSecret: "s" });
    expect(() => checkConfig(() => {}, true)).toThrow(/JOIN_SECRET is shorter/);
    const logs: string[] = [];
    checkConfig((m) => logs.push(m), false);
    expect(logs.some((m) => m.includes("JOIN_SECRET is shorter"))).toBe(true);
  });
});

describe("Decision config", () => {
  it("missing Decision settings never stop the server, even in production", () => {
    Object.assign(config, { presenterKey: STRONG, joinSecret: STRONG, azureEndpoint: "", deployment: "" });
    expect(() => checkConfig(() => {}, true)).not.toThrow();
  });
});
