import { describe, expect, it } from "vitest";
import { checkConfig, config } from "./config.ts";

describe("checkConfig", () => {
  it("warns in dev and refuses to start in production without real secrets", () => {
    Object.assign(config, { presenterKey: "change-me", joinSecret: "", azureEndpoint: "", deployment: "" });
    const logs: string[] = [];
    checkConfig((m) => logs.push(m), false);
    expect(logs.filter((m) => /ADMIN_KEY|JOIN_SECRET/.test(m))).toHaveLength(2);
    expect(logs.some((m) => m.includes("Decision is not configured"))).toBe(true); // only a warning, never fatal
    expect(() => checkConfig(() => {}, true)).toThrow(/ADMIN_KEY/);
    Object.assign(config, { presenterKey: "real-key", joinSecret: "s" });
    expect(() => checkConfig(() => {}, true)).not.toThrow();
  });
});

describe("Decision config", () => {
  it("missing Decision settings never stop the server, even in production", () => {
    Object.assign(config, { presenterKey: "real-key", joinSecret: "s", azureEndpoint: "", deployment: "" });
    expect(() => checkConfig(() => {}, true)).not.toThrow();
  });
});
