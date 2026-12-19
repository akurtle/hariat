import { Writable } from "node:stream";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createLogger } from "../src/observability/logger";
import { testConfig } from "./helpers";

/** Collects every JSON log line the real logger writes. */
function captureLogs() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _enc, cb) {
      lines.push(...chunk.toString().split("\n").filter(Boolean));
      cb();
    },
  });
  return { lines, destination };
}

describe("request logging (end-to-end through pino-http)", () => {
  it("logs method + path only: no query string, headers, cookies, IP or PII", async () => {
    const config = testConfig();
    const { lines, destination } = captureLogs();
    const logger = createLogger(config, { destination, level: "info" });
    const app = createApp({ config, logger });

    await request(app)
      .get("/api/nope?q=12+Elm+St&email=demo@example.com")
      .set("Cookie", "sid=very-secret-session")
      .set("Authorization", "Bearer abc.def");

    const out = lines.join("\n");
    expect(lines.length).toBeGreaterThan(0);
    expect(out).toContain('"path":"/api/nope"');
    expect(out).toContain('"statusCode":404');
    expect(out).not.toMatch(
      /Elm|demo@example\.com|very-secret-session|abc\.def|user-agent|remoteAddress/i,
    );
  });

  it("applies the redactor to application log calls", async () => {
    const config = testConfig();
    const { lines, destination } = captureLogs();
    const logger = createLogger(config, { destination, level: "info" });

    logger.info(
      { user: { email: "demo@example.com" }, at: { lat: 47.561534, lng: -52.712577 } },
      "event",
    );
    logger.flush?.();

    const entry = JSON.parse(lines.at(-1)!);
    expect(entry.user.email).toMatch(/^h:[0-9a-f]{12}$/);
    expect(entry.at).toEqual({ lat: 47.56, lng: -52.71 });
  });
});
