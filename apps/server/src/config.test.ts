import { describe, expect, it } from "vitest";
import { checkConfig, config } from "./config.ts";

describe("checkConfig", () => {
  it("warns in dev and refuses to start in production without real secrets", () => {
    Object.assign(config, { presenterKey: "change-me", joinSecret: "" });
    const logs: string[] = [];
    checkConfig((m) => logs.push(m), false);
    expect(logs).toHaveLength(2);
    expect(() => checkConfig(() => {}, true)).toThrow(/ADMIN_KEY/);
    Object.assign(config, { presenterKey: "real-key", joinSecret: "s" });
    expect(() => checkConfig(() => {}, true)).not.toThrow();
  });
});
