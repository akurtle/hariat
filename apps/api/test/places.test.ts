import type { Place } from "@hariat/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";

/** SYNTHETIC: a hand-written place for tests, not a geocoder response. */
const PLACE: Place = {
  id: "W123",
  name: "Avalon Mall",
  address: "Kenmount Road, St. John's",
  lat: 47.5615,
  lng: -52.7517,
};
const NEAR = { lat: 47.561, lng: -52.713 };

describe("POST /api/places/search", () => {
  it("returns the geocoder's places, biased toward the map centre", async () => {
    const geocode = vi.fn(async () => [PLACE]);
    const res = await request(createApp({ geocode }))
      .post("/api/places/search")
      .send({ query: "  avalon mall ", near: NEAR });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ places: [PLACE] });
    expect(geocode).toHaveBeenCalledWith("avalon mall", NEAR);
  });

  it.each([
    ["a query that's too short", { query: "av" }],
    ["a query that's too long", { query: "a".repeat(201) }],
    ["no query", { near: NEAR }],
    ["an out-of-range centre", { query: "mall", near: { lat: 0, lng: 200 } }],
    ["unexpected fields", { query: "mall", limit: 50 }],
  ])("rejects %s", async (_label, body) => {
    const geocode = vi.fn(async () => [PLACE]);
    const res = await request(createApp({ geocode })).post("/api/places/search").send(body);
    expect(res.status).toBe(400);
    expect(geocode).not.toHaveBeenCalled();
  });

  it("says when place search is not configured", async () => {
    const res = await request(createApp()).post("/api/places/search").send({ query: "mall" });
    expect(res.status).toBe(503);
  });

  it("turns a geocoder failure into a 502 without leaking its message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const geocode = vi.fn(async () => {
      throw new Error("photon.internal: secret detail");
    });
    const res = await request(createApp({ geocode }))
      .post("/api/places/search")
      .send({ query: "mall" });
    expect(res.status).toBe(502);
    expect(JSON.stringify(res.body)).not.toContain("secret");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("secret");
    warn.mockRestore();
  });

  it("is rate-limited", async () => {
    const geocode = vi.fn(async () => [PLACE]);
    const app = createApp({ geocode, placesRateLimit: { windowMs: 60_000, limit: 1 } });
    const search = () => request(app).post("/api/places/search").send({ query: "mall" });
    expect((await search()).status).toBe(200);
    expect((await search()).status).toBe(429);
  });
});
