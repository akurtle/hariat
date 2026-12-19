import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { basicParse } from "../src/chat/parse";
import { createChatHandler } from "../src/chat/service";

const LIMITS = { maxSearches: 3 };

describe("basicParse", () => {
  it("strips filler and 'near me'", () => {
    expect(basicParse("Can you find me a coffee near me?", LIMITS).queries).toEqual(["coffee"]);
  });

  it("splits multi-stop requests in order", () => {
    expect(basicParse("Take me to The Rooms then Quidi Vidi Brewery", LIMITS).queries).toEqual([
      "The Rooms",
      "Quidi Vidi Brewery",
    ]);
  });

  it("asks for a place when there is none", () => {
    const parsed = basicParse("hi", LIMITS);
    expect(parsed.queries).toEqual([]);
    expect(parsed.reply).toMatch(/tell me a place/i);
  });
});

describe("POST /api/chat", () => {
  const place = { id: "N1", name: "Signal Hill", address: "St. John's", lat: 47.57, lng: -52.68 };

  it("returns the reply and geocoded places for each query", async () => {
    const geocode = vi.fn(async () => [place]);
    const chat = createChatHandler({ parse: async (m) => basicParse(m, LIMITS), geocode });
    const res = await request(createApp({ chat }))
      .post("/api/chat")
      .send({ message: "Take me to Signal Hill", center: { lat: 47.56, lng: -52.71 } });

    expect(res.status).toBe(200);
    expect(res.body.source).toBe("basic");
    expect(res.body.groups).toEqual([{ query: "Signal Hill", places: [place] }]);
    expect(geocode).toHaveBeenCalledWith("Signal Hill", { lat: 47.56, lng: -52.71 });
  });

  it("marks a group as failed when the geocoder is down", async () => {
    const chat = createChatHandler({
      parse: async (m) => basicParse(m, LIMITS),
      geocode: async () => {
        throw new Error("network");
      },
    });
    const res = await request(createApp({ chat })).post("/api/chat").send({ message: "coffee" });
    expect(res.body.groups).toEqual([{ query: "coffee", places: [], failed: true }]);
  });

  it("rejects empty or unexpected input", async () => {
    const chat = createChatHandler({
      parse: async (m) => basicParse(m, LIMITS),
      geocode: async () => [],
    });
    const app = createApp({ chat });
    expect((await request(app).post("/api/chat").send({ message: "  " })).status).toBe(400);
    expect((await request(app).post("/api/chat").send({ message: "hi", lat: 1 })).status).toBe(400);
  });
});

describe("POST /api/chat rate limit", () => {
  it("returns 429 with a readable error once a client exceeds the limit", async () => {
    const chat = createChatHandler({
      parse: async (m) => basicParse(m, LIMITS),
      geocode: async () => [],
    });
    const app = createApp({ chat, chatRateLimit: { windowMs: 60_000, limit: 2 } });
    const send = () => request(app).post("/api/chat").send({ message: "coffee" });

    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(limited.body.error).toMatch(/too many requests/i);
    expect(limited.headers["ratelimit-policy"]).toBeDefined();
  });

  it("does not limit health checks", async () => {
    const app = createApp({ chatRateLimit: { windowMs: 60_000, limit: 1 } });
    for (let i = 0; i < 3; i++) expect((await request(app).get("/api/health")).status).toBe(200);
  });
});
