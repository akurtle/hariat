import type { SavedTrip } from "@hariat/shared";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { TripStore } from "../src/trips/store";

// SYNTHETIC fixture: a hand-written saved trip.
const TRIP: SavedTrip = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Coffee, then the mall",
  status: "planned",
  mode: "drive",
  avoid: [],
  via: [],
  stops: [
    {
      placeId: null,
      name: "Your location",
      address: "",
      lat: 47.562,
      lng: -52.713,
      dwellMinutes: null,
      isDeviceLocation: true,
    },
    {
      placeId: "g-1",
      name: "Jumping Bean",
      address: "Water Street",
      lat: 47.5658,
      lng: -52.7076,
      dwellMinutes: 15,
      isDeviceLocation: false,
    },
    {
      placeId: "g-2",
      name: "Avalon Mall",
      address: "Thorburn Road",
      lat: 47.5613,
      lng: -52.7539,
      dwellMinutes: null,
      isDeviceLocation: false,
    },
  ],
  planned: { distanceMeters: 4000, durationSeconds: 600, dwellMinutes: 15 },
  deadlineAt: null,
  createdAt: "2026-12-22T12:00:00.000Z",
  keptUntil: "2027-03-22T12:00:00.000Z",
  completedAt: null,
};

function fakeStore(): TripStore & { trips: Map<string, SavedTrip> } {
  const trips = new Map([[TRIP.id, structuredClone(TRIP)]]);
  return {
    trips,
    async list() {
      return [...trips.values()].map(({ id, title, status, mode, stops, createdAt }) => ({
        id,
        title,
        status,
        mode,
        stopNames: stops.map((s) => s.name),
        createdAt,
      }));
    },
    async get(id) {
      return trips.get(id) ?? null;
    },
    async setStatus(id, status) {
      const t = trips.get(id);
      if (!t) return null;
      t.status = status;
      t.completedAt = status === "completed" ? "2026-12-22T13:00:00.000Z" : null;
      return t;
    },
    async reroute(id, change) {
      const t = trips.get(id);
      if (!t) return null;
      if (t.status !== "active") return "mismatch";
      t.via = change.via;
      return t;
    },
    async remove(id) {
      return trips.delete(id);
    },
    async clear() {
      const n = trips.size;
      trips.clear();
      return n;
    },
  };
}

const DEMO = { id: "user-1", email: "demo@hariat.local", demo: true };
const appWith = (store: TripStore) => createApp({ demoUser: async () => DEMO, trips: () => store });

const MISSING = "22222222-2222-4222-8222-222222222222";

describe("saved trips API", () => {
  it("lists saved trips with their stops in order", async () => {
    const app = appWith(fakeStore());
    const res = await request(app).get("/api/trips");
    expect(res.status).toBe(200);
    expect(res.body.trips).toEqual([
      expect.objectContaining({
        id: TRIP.id,
        stopNames: ["Your location", "Jumping Bean", "Avalon Mall"],
      }),
    ]);
  });

  it("returns one trip, or 404 for an unknown id and 400 for a malformed one", async () => {
    const app = appWith(fakeStore());
    expect((await request(app).get(`/api/trips/${TRIP.id}`)).body.title).toBe(TRIP.title);
    expect((await request(app).get(`/api/trips/${MISSING}`)).status).toBe(404);
    expect((await request(app).get("/api/trips/not-a-uuid")).status).toBe(400);
  });

  it("starts and finishes a trip, and accepts no other change", async () => {
    const app = appWith(fakeStore());
    const started = await request(app).patch(`/api/trips/${TRIP.id}`).send({ status: "active" });
    expect(started.body.status).toBe("active");
    const done = await request(app).patch(`/api/trips/${TRIP.id}`).send({ status: "completed" });
    expect(done.body).toMatchObject({ status: "completed", completedAt: expect.any(String) });
    for (const body of [{ status: "cancelled" }, { status: "active", title: "renamed" }, {}]) {
      expect((await request(app).patch(`/api/trips/${TRIP.id}`).send(body)).status).toBe(400);
    }
    expect(
      (await request(app).patch(`/api/trips/${MISSING}`).send({ status: "active" })).status,
    ).toBe(404);
  });

  it("deletes a trip once", async () => {
    const store = fakeStore();
    const app = appWith(store);
    expect((await request(app).delete(`/api/trips/${TRIP.id}`)).status).toBe(204);
    expect(store.trips.size).toBe(0);
    expect((await request(app).delete(`/api/trips/${TRIP.id}`)).status).toBe(404);
  });

  it("says so plainly when the database is down or trips aren't configured", async () => {
    const broken: TripStore = {
      list: () => Promise.reject(new Error("connect ECONNREFUSED")),
      get: () => Promise.reject(new Error("down")),
      setStatus: () => Promise.reject(new Error("down")),
      reroute: () => Promise.reject(new Error("down")),
      remove: () => Promise.reject(new Error("down")),
      clear: () => Promise.reject(new Error("down")),
    };
    const res = await request(appWith(broken)).get("/api/trips");
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/aren't available right now/);
    expect(res.body.error).not.toMatch(/ECONNREFUSED/);
    expect((await request(createApp()).get("/api/trips")).status).toBe(503);
  });
});
