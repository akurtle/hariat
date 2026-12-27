import type { TraceSummary } from "@hariat/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import type { InspectStore } from "../src/inspect/store";

const ID = "0d3a7f12-4e7c-4e60-afc9-197240e20494";
const store = (over: Partial<InspectStore> = {}): InspectStore => ({
  traces: async () => [{ traceId: ID } as TraceSummary],
  trace: async () => null,
  evalRuns: async () => [],
  evalRun: async () => null,
  ...over,
});

describe("trace viewer API", () => {
  it("doesn't exist unless it's turned on", async () => {
    expect((await request(createApp()).get("/api/inspect/traces")).status).toBe(404);
    const on = createApp({ inspect: store() });
    expect((await request(on).get("/api/inspect/traces")).body).toEqual([{ traceId: ID }]);
  });

  it("answers 400 for a bad id, 404 for an unknown one, 503 when the database is down", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const down = () => Promise.reject(new Error("connection refused"));
    const app = createApp({ inspect: store({ evalRuns: down }) });
    expect((await request(app).get("/api/inspect/traces/1;drop")).status).toBe(400);
    expect((await request(app).get(`/api/inspect/evals/${ID}`)).status).toBe(404);
    const res = await request(app).get("/api/inspect/evals");
    expect(res.status).toBe(503);
    expect(res.body.error).not.toMatch(/refused/);
    warn.mockRestore();
  });

  it("can't be on in production", () => {
    const env = { DATABASE_URL: "postgres://app:x@localhost:5432/hariat", TRACE_VIEWER: "on" };
    expect(loadConfig(env).TRACE_VIEWER).toBe("on");
    expect(() => loadConfig({ ...env, NODE_ENV: "production" })).toThrow(/TRACE_VIEWER/);
  });
});
