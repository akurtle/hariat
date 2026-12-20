import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";

const BASE = { DATABASE_URL: "postgres://hariat_app:secret-db-pass@localhost:5432/hariat" };

describe("loadConfig", () => {
  it("leaves routing off by default, so no key is needed", () => {
    expect(loadConfig(BASE).ROUTING_PROVIDER).toBe("none");
  });

  it("requires a Routes key when Google routing is on", () => {
    expect(() => loadConfig({ ...BASE, ROUTING_PROVIDER: "google" })).toThrow(
      /GOOGLE_ROUTES_API_KEY: required when ROUTING_PROVIDER=google/,
    );
    const config = loadConfig({ ...BASE, ROUTING_PROVIDER: "google", GOOGLE_ROUTES_API_KEY: "k" });
    expect(config.ROUTES_PREFERENCE).toBe("TRAFFIC_AWARE");
  });

  it("names bad variables without printing any values", () => {
    let message = "";
    try {
      loadConfig({ ...BASE, GOOGLE_ROUTES_API_KEY: "super-secret-key", ROUTES_UNITS: "furlongs" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("ROUTES_UNITS");
    expect(message).not.toContain("super-secret-key");
    expect(message).not.toContain("secret-db-pass");
    expect(message).not.toContain("furlongs");
  });
});
