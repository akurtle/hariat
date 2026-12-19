import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AppError, createErrorHandler } from "../src/http/errors";
import { limiter } from "../src/http/security";
import { validate } from "../src/http/validate";
import { testLogger } from "./helpers";

function miniApp(mount: (app: express.Express) => void) {
  const app = express();
  app.use(express.json());
  mount(app);
  app.use(createErrorHandler(testLogger()));
  return app;
}

describe("validate()", () => {
  let handlerRuns = 0;
  const app = miniApp((a) => {
    a.post(
      "/double/:id",
      validate(
        {
          params: z.object({ id: z.uuid() }),
          query: z.object({ verbose: z.stringbool().optional() }),
          body: z.object({ n: z.number().int().max(1000) }).strict(),
        },
        ({ body, params, query }) => {
          handlerRuns++;
          return { id: params.id, doubled: body.n * 2, verbose: query.verbose ?? false };
        },
      ),
    );
  });
  const id = "6f1c1f7e-8a8e-4f5e-9a51-2a3b4c5d6e7f";

  it("passes typed, parsed input to the handler and returns its value as JSON", async () => {
    const res = await request(app).post(`/double/${id}?verbose=true`).send({ n: 21 });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id, doubled: 42, verbose: true });
  });

  it("returns 400 with per-field details and never runs the handler", async () => {
    const before = handlerRuns;
    const res = await request(app).post("/double/not-a-uuid").send({ n: "21", extra: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("VALIDATION_FAILED");
    const locations = res.body.error.details.map((d: { location: string }) => d.location);
    expect(locations).toContain("params");
    expect(locations).toContain("body");
    expect(handlerRuns).toBe(before);
  });

  it("rejects unknown keys on strict schemas (no mass assignment)", async () => {
    const res = await request(app).post(`/double/${id}`).send({ n: 1, userId: "someone-else" });
    expect(res.status).toBe(400);
  });
});

describe("error handler", () => {
  const app = miniApp((a) => {
    a.get("/app-error", () => {
      throw new AppError("ROUTING_UNAVAILABLE", "Routing is temporarily unavailable.");
    });
    a.get("/crash", () => {
      throw new Error("db password=hunter2 at /srv/app/secret.ts:12");
    });
  });

  it("renders AppError with its status, code and retryable flag", async () => {
    const res = await request(app).get("/app-error");
    expect(res.status).toBe(502);
    expect(res.body.error).toMatchObject({ code: "ROUTING_UNAVAILABLE", retryable: true });
  });

  it("hides unknown errors behind a generic 500", async () => {
    const res = await request(app).get("/crash");
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe("INTERNAL");
    expect(JSON.stringify(res.body)).not.toMatch(/hunter2|secret\.ts|stack/);
  });
});

describe("limiter()", () => {
  it("answers 429 RATE_LIMITED with the error envelope once the limit is hit", async () => {
    const app = miniApp((a) => {
      a.use(limiter({ windowMs: 60_000, limit: 2, keyPrefix: "test" }));
      a.get("/x", (_req, res) => void res.json({ ok: true }));
    });
    await request(app).get("/x").expect(200);
    await request(app).get("/x").expect(200);
    const res = await request(app).get("/x");
    expect(res.status).toBe(429);
    expect(res.body.error).toMatchObject({ code: "RATE_LIMITED", retryable: true });
    expect(res.headers["ratelimit-policy"]).toBeDefined();
  });
});
