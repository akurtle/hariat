import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { errorForLog } from "../src/http/security";
import { createMemoryPreferenceStore } from "../src/preferences/store";

const WEB = "http://localhost:5173";
const app = () =>
  createApp({
    webOrigin: WEB,
    demoUser: async () => ({ id: "user-1", email: "demo@hariat.local", demo: true }),
    preferences: () => createMemoryPreferenceStore([]),
  });

describe("security headers", () => {
  it("are on every answer, errors included, and allow a page nothing", async () => {
    for (const path of ["/api/health", "/api/nope"]) {
      const res = await request(app()).get(path);
      expect(res.headers["content-security-policy"]).toBe(
        "default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'",
      );
      expect(res.headers).toMatchObject({
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "no-referrer",
      });
      expect(res.headers["x-powered-by"]).toBeUndefined();
      expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    }
  });
});

describe("writes from other sites", () => {
  const write = () => request(app()).delete("/api/preferences");

  it("are refused, whichever header gives them away", async () => {
    for (const headers of [
      { Origin: "https://evil.example" },
      { Origin: "null" },
      // Same host, another port: another site as far as this app goes.
      { Origin: "http://localhost:8080" },
      { "Sec-Fetch-Site": "cross-site" },
      { "Sec-Fetch-Site": "same-site" },
    ]) {
      const res = await write().set(headers);
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(res.body.error).toMatch(/another site/);
    }
  });

  it("don't stop the web app, or a client that isn't a browser", async () => {
    expect((await write().set("Origin", WEB)).status).toBe(200);
    expect((await write().set("Sec-Fetch-Site", "same-origin")).status).toBe(200);
    expect((await write()).status).toBe(200);
  });

  it("are the only thing refused: reads carry no change", async () => {
    const res = await request(app()).get("/api/preferences").set("Origin", "https://evil.example");
    expect(res.status).toBe(200);
  });
});

describe("unexpected errors", () => {
  it("are logged without their message, which can hold a query's values", async () => {
    const cause = Object.assign(new Error("Key (name)=(12 Home Street) exists"), { code: "23505" });
    const err = new Error("Failed query: insert … params: 12 Home Street", { cause });
    expect(errorForLog(err)).toMatch(/^Error · 23505 · caused by Error · at /);
    expect(errorForLog(err)).not.toMatch(/Home Street/);
    expect(errorForLog("oops")).toBe("non-error thrown (string)");
  });

  it("reach the client as a bare 500", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = createApp({
      chat: () => Promise.reject(new Error("secret detail")),
    });
    const res = await request(broken).post("/api/chat").send({ message: "hi" });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "Internal error" });
    expect(log.mock.calls.flat().join()).not.toMatch(/secret detail/);
    log.mockRestore();
  });
});
