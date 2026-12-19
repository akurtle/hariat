import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config";
import { TEST_ENV } from "./helpers";

describe("loadConfig", () => {
  it("parses a minimal valid env and applies safe defaults", () => {
    const c = loadConfig({ ...TEST_ENV });
    expect(c.API_PORT).toBe(3001);
    expect(c.MAPS_PROVIDER).toBe("fixture");
    expect(c.MODEL_PROVIDER).toBe("scripted");
    expect(c.TRACE_CONTENT).toBe(false);
    expect(c.ENABLE_SIM).toBe(false);
  });

  it("coerces strings: port number and booleans", () => {
    const c = loadConfig({
      ...TEST_ENV,
      API_PORT: "4000",
      ENABLE_SIM: "true",
      TRACE_CONTENT: "false",
    });
    expect(c.API_PORT).toBe(4000);
    expect(c.ENABLE_SIM).toBe(true);
    expect(c.TRACE_CONTENT).toBe(false);
  });

  it("reports every missing variable by name", () => {
    expect.assertions(3);
    try {
      loadConfig({ NODE_ENV: "test" });
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      const msg = (err as ConfigError).message;
      expect(msg).toContain("DATABASE_URL");
      expect(msg).toContain("SESSION_SECRET");
    }
  });

  it("never includes secret values in the error message", () => {
    const leaky = "super-secret-but-too-short";
    try {
      loadConfig({ ...TEST_ENV, SESSION_SECRET: leaky });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).toContain("SESSION_SECRET");
      expect((err as Error).message).not.toContain(leaky);
    }
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(() => loadConfig({ ...TEST_ENV, DATABASE_URL: "mysql://x@localhost/db" })).toThrow(
      ConfigError,
    );
  });

  it("requires GOOGLE_SERVER_KEY when MAPS_PROVIDER=google (empty string counts as missing)", () => {
    expect(() =>
      loadConfig({ ...TEST_ENV, MAPS_PROVIDER: "google", GOOGLE_SERVER_KEY: "" }),
    ).toThrow(/GOOGLE_SERVER_KEY/);
    expect(
      loadConfig({ ...TEST_ENV, MAPS_PROVIDER: "google", GOOGLE_SERVER_KEY: "k" }).MAPS_PROVIDER,
    ).toBe("google");
  });

  it.each([
    ["ENABLE_SIM", "true"],
    ["FAULT_INJECT", "compute_route:once"],
    ["TRACE_CONTENT", "true"],
  ])("refuses dev-only %s in production", (key, value) => {
    expect(() => loadConfig({ ...TEST_ENV, NODE_ENV: "production", [key]: value })).toThrow(
      new RegExp(key),
    );
  });
});
