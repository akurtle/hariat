import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { testConfig, testLogger } from "./helpers";

const config = testConfig();
const logger = testLogger(config);
const app = createApp({ config, logger, db: { ping: async () => {} } });

describe("app: baseline HTTP behaviour", () => {
  it("GET /api/health is 200 with security headers and a request id", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });

  it("echoes a well-formed incoming X-Request-Id and replaces a malformed one", async () => {
    const ok = await request(app).get("/api/health").set("X-Request-Id", "trace-abc-12345");
    expect(ok.headers["x-request-id"]).toBe("trace-abc-12345");
    const bad = await request(app).get("/api/health").set("X-Request-Id", "<script>");
    expect(bad.headers["x-request-id"]).not.toBe("<script>");
  });

  it("unknown routes return the error envelope", async () => {
    const res = await request(app).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      error: {
        code: "NOT_FOUND",
        message: "Route not found.",
        retryable: false,
        requestId: res.headers["x-request-id"],
      },
    });
  });

  it("malformed JSON is a 400 VALIDATION_FAILED, not a 500", async () => {
    const res = await request(app)
      .post("/api/anything")
      .set("Content-Type", "application/json")
      .send('{"oops":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
  });

  it("bodies over 32 kb are rejected with 413", async () => {
    const res = await request(app)
      .post("/api/anything")
      .send({ blob: "x".repeat(33 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("rejects requests from a foreign Origin (CSRF/CORS guard)", async () => {
    const res = await request(app).post("/api/anything").set("Origin", "https://evil.example");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("allows the web origin with credentialed CORS", async () => {
    const res = await request(app).get("/api/health").set("Origin", "http://localhost:5173");
    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });
});

describe("app: readiness", () => {
  it("is 200 when the database answers", async () => {
    const res = await request(app).get("/api/health/ready");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, db: "up" });
  });

  it("is 503 when the database is down, without leaking the cause", async () => {
    const down = createApp({
      config,
      logger,
      db: {
        ping: async () => {
          throw new Error("connect ECONNREFUSED 127.0.0.1:5432 password=hunter2");
        },
      },
    });
    const res = await request(down).get("/api/health/ready");
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe("SERVICE_UNAVAILABLE");
    expect(res.body.error.retryable).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain("hunter2");
  });
});
