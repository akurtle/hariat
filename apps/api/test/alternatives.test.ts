import { RouteRequest, type LatLng, type Route, type TripSolution } from "@hariat/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { alternativesOf } from "../src/planner/tools";
import { joinRoutes, withAlternatives } from "../src/routing/alternatives";
import {
  buildRequestBody,
  parseRoutesResponse,
  type GoogleRoutesOptions,
} from "../src/routing/google";
import { encodePolyline } from "../src/routing/polyline";
import type { Router } from "../src/routing/types";

const A = { lat: 47.5615, lng: -52.7126 };
const B = { lat: 47.5701, lng: -52.6819 };
const C = { lat: 47.5868, lng: -52.6814 };

const OPTS: GoogleRoutesOptions = {
  url: "https://routes.example.test/v2:computeRoutes",
  apiKey: "test-key",
  timeoutMs: 1_000,
  preference: "TRAFFIC_AWARE",
  languageCode: "en",
  units: "METRIC",
};

/** A point between a and b, pushed north by `north` degrees: a road that bows out. */
const bend = (a: LatLng, b: LatLng, north: number) => ({
  lat: (a.lat + b.lat) / 2 + north,
  lng: (a.lng + b.lng) / 2,
});

/** SYNTHETIC: a route in our shape, through these points, taking these seconds. */
function route(path: LatLng[], seconds: number, meters: number, extra: Partial<Route> = {}): Route {
  return {
    provider: "google",
    mode: "drive",
    trafficAware: true,
    distanceMeters: meters,
    durationSeconds: seconds,
    staticDurationSeconds: seconds,
    legs: [{ distanceMeters: meters, durationSeconds: seconds }],
    path,
    warnings: [],
    ...extra,
  };
}

/** SYNTHETIC: a fake provider answering each leg with its main route and these others. */
function fakeRouter(others: (a: LatLng, b: LatLng) => Route[]): Router & { calls: RouteRequest[] } {
  const calls: RouteRequest[] = [];
  const router = (async (req: RouteRequest) => {
    calls.push(req);
    const [a, b] = [req.stops[0]!, req.stops.at(-1)!];
    const main = route([a, b], 600, 5000);
    if (!req.alternatives || req.stops.length !== 2) return main;
    return {
      ...main,
      alternatives: others(a, b).map((r) => ({ label: "", details: [], via: [], route: r })),
    };
  }) as Router & { calls: RouteRequest[] };
  router.calls = calls;
  return router;
}

describe("Google: alternatives and via points", () => {
  it("asks Google for alternatives only between two stops", () => {
    expect(
      buildRequestBody({ stops: [A, B], mode: "drive", alternatives: true }, OPTS),
    ).toMatchObject({
      computeAlternativeRoutes: true,
    });
    // Google doesn't offer them with stops in between; the caller routes each leg instead.
    expect(
      buildRequestBody({ stops: [A, B, C], mode: "drive", alternatives: true }, OPTS),
    ).toMatchObject({ computeAlternativeRoutes: false });
  });

  it("sends via points as pass-through waypoints, each before the stop that ends its leg", () => {
    const v0 = { leg: 0, ...bend(A, B, 0.01) };
    const v1 = { leg: 1, ...bend(B, C, 0.01) };
    const body = buildRequestBody({ stops: [A, B, C], mode: "drive", via: [v1, v0] }, OPTS);
    const at = (p: LatLng) => ({ latLng: { latitude: p.lat, longitude: p.lng } });
    expect(body.intermediates).toEqual([
      { via: true, location: at(v0) },
      { location: at(B) },
      { via: true, location: at(v1) },
    ]);
    expect(body.computeAlternativeRoutes).toBe(false);
  });

  it("reads Google's other routes as bare alternatives when they were asked for", () => {
    const raw = {
      routes: [
        {
          distanceMeters: 5000,
          duration: "600s",
          polyline: { encodedPolyline: encodePolyline([A, B]) },
        },
        {
          distanceMeters: 5400,
          duration: "700s",
          polyline: { encodedPolyline: encodePolyline([A, C, B]) },
        },
      ],
    };
    const asked = parseRoutesResponse(
      raw,
      { stops: [A, B], mode: "drive", alternatives: true },
      "TRAFFIC_AWARE",
    );
    expect(asked.durationSeconds).toBe(600);
    expect(asked.alternatives?.map((a) => a.route.durationSeconds)).toEqual([700]);
    const notAsked = parseRoutesResponse(raw, { stops: [A, B], mode: "drive" }, "TRAFFIC_AWARE");
    expect(notAsked.alternatives).toBeUndefined();
  });

  it("refuses alternatives and via points together, and a via point past the last leg", () => {
    const via = [{ leg: 0, ...A }];
    expect(RouteRequest.safeParse({ stops: [A, B], alternatives: true, via }).success).toBe(false);
    expect(RouteRequest.safeParse({ stops: [A, B], via: [{ leg: 1, ...A }] }).success).toBe(false);
    expect(RouteRequest.safeParse({ stops: [A, B], via }).success).toBe(true);
  });
});

describe("withAlternatives", () => {
  it("passes a request without alternatives straight through", async () => {
    const router = fakeRouter(() => []);
    const r = await withAlternatives(router)({ stops: [A, B, C], mode: "drive" });
    expect(router.calls).toHaveLength(1);
    expect(r.alternatives).toBeUndefined();
  });

  it("labels each other route from the numbers, and says why the first is recommended", async () => {
    const router = fakeRouter((a, b) => [
      route([a, bend(a, b, 0.01), b], 840, 5400), // +4 min, 400 m longer
      route([a, bend(a, b, -0.01), b], 720, 6200), // +2 min, 1.2 km longer
    ]);
    const r = await withAlternatives(router)({ stops: [A, B], mode: "drive", alternatives: true });
    expect(r.label).toBe("Fastest · 10 min");
    expect(r.why?.[0]).toBe("Fastest of the 3 routes: 2 min sooner than the next.");
    // Fastest first; every number is one the routes themselves give.
    expect(r.alternatives?.map((a) => a.label)).toEqual([
      "+2 min · 1.2 km longer",
      "+4 min · other roads",
    ]);
    expect(r.alternatives?.[0]?.details).toEqual([
      "2 min slower than the recommended route (12 min against 10 min).",
      "1.2 km longer (6.2 km against 5.0 km).",
    ]);
    // Each keeps the point where it strays furthest, to be asked for again.
    expect(r.alternatives?.[0]?.via).toEqual([{ leg: 0, ...bend(A, B, -0.01) }]);
  });

  it("says which route has more traffic, and when the recommended one isn't the fastest", async () => {
    const router = fakeRouter((a, b) => [
      route([a, bend(a, b, 0.01), b], 540, 5600, { staticDurationSeconds: 180 }),
    ]);
    const r = await withAlternatives(router)({ stops: [A, B], mode: "drive", alternatives: true });
    expect(r.label).toBe("Recommended · 10 min");
    expect(r.alternatives?.[0]?.label).toBe("1 min faster · more traffic");
    expect(r.alternatives?.[0]?.details).toContain(
      "6 min traffic delay, against little on the recommended route.",
    );
    expect(r.why?.[0]).toBe("Google's recommended route, though another is 1 min faster.");
  });

  it("drops routes that are much slower or follow the same roads", async () => {
    const router = fakeRouter((a, b) => [
      route([a, bend(a, b, 0.01), b], 1000, 5000), // more than half again as slow
      route([a, bend(a, b, 0.0005), b], 620, 5000), // never 150 m from the first route
      route([a, bend(a, b, -0.01), b], 700, 5000),
      route([a, bend(a, b, -0.0102), b], 710, 5000), // the same road as the one before
    ]);
    const r = await withAlternatives(router)({ stops: [A, B], mode: "drive", alternatives: true });
    expect(r.alternatives?.map((a) => a.route.durationSeconds)).toEqual([700]);
  });

  it("says so when there's no other route", async () => {
    const r = await withAlternatives(fakeRouter(() => []))({
      stops: [A, B],
      mode: "drive",
      alternatives: true,
    });
    expect(r.alternatives).toEqual([]);
    expect(r.why).toEqual(["Google found no other route for these stops."]);
  });

  it("with stops in between, routes each leg and swaps in one leg's alternative at a time", async () => {
    const router = fakeRouter((a, b) => [route([a, bend(a, b, 0.01), b], 660, 5300)]);
    const r = await withAlternatives(router)({
      stops: [A, B, C],
      mode: "drive",
      alternatives: true,
    });
    expect(router.calls.map((c) => c.stops)).toEqual([
      [A, B],
      [B, C],
    ]);
    expect(r.durationSeconds).toBe(1200);
    expect(r.legs).toHaveLength(2);
    expect(r.alternatives?.map((a) => [a.label, a.via[0]?.leg])).toEqual([
      ["+1 min · other roads A–B", 0],
      ["+1 min · other roads B–C", 1],
    ]);
    expect(r.alternatives?.[1]?.details).toContain("Takes other roads between B and C.");
    expect(r.alternatives?.[1]?.route.durationSeconds).toBe(1260);
  });
});

describe("joinRoutes", () => {
  it("adds up legs, keeps one point where they meet, and adds toll prices per currency", () => {
    const cad = (amount: number) => [{ currency: "CAD", amount }];
    const joined = joinRoutes([
      route([A, B], 300, 2000, { tolls: true, tollPrice: cad(2.5) }),
      route([B, C], 400, 3000, { tolls: true, tollPrice: cad(1) }),
    ]);
    expect(joined).toMatchObject({ durationSeconds: 700, distanceMeters: 5000, tolls: true });
    expect(joined.path).toEqual([A, B, C]);
    expect(joined.tollPrice).toEqual(cad(3.5));
  });

  it("leaves the price out when a leg with tolls has none", () => {
    const joined = joinRoutes([
      route([A, B], 300, 2000, { tolls: true }),
      route([B, C], 400, 3000, { tolls: false }),
    ]);
    expect(joined.tolls).toBe(true);
    expect(joined.tollPrice).toBeUndefined();
  });
});

describe("POST /api/route with alternatives", () => {
  it("passes the request on, and refuses alternatives with via points", async () => {
    const router = vi.fn(async (req: RouteRequest) => route(req.stops, 600, 5000));
    const app = createApp({ route: router });
    const ok = await request(app)
      .post("/api/route")
      .send({ stops: [A, B], alternatives: true });
    expect(ok.status).toBe(200);
    expect(router).toHaveBeenCalledWith({ stops: [A, B], mode: "drive", alternatives: true });
    const bad = await request(app)
      .post("/api/route")
      .send({ stops: [A, B], alternatives: true, via: [{ leg: 0, ...A }] });
    expect(bad.status).toBe(400);
  });
});

describe("alternatives on a proposal", () => {
  it("marks one that misses a must the recommended route meets, and says so in the reasons", () => {
    const main = route([A, B], 600, 5000, {
      why: ["Fastest of the 2 routes: 2 min sooner than the next."],
      alternatives: [
        {
          label: "+2 min · other roads",
          details: ["2 min slower."],
          via: [],
          route: route([A, C, B], 720, 5600),
        },
      ],
    });
    const deadline = (status: "met" | "missed") => ({
      label: "Arrive by 5:00 pm",
      strength: "must" as const,
      status,
      detail: status === "met" ? "arrives 4:58 pm" : "arrives 5:01 pm",
    });
    const solution = (status: "met" | "missed") =>
      ({ checks: [deadline(status)] }) as unknown as TripSolution;
    const { alternatives, why } = alternativesOf(main, solution("met"), [], (r) => ({
      solution: solution(r.durationSeconds > 600 ? "missed" : "met"),
      avoidChecks: [],
    }));
    expect(alternatives[0]!.label).toBe("+2 min · other roads · misses a must");
    expect(alternatives[0]!.details[0]).toBe("Misses a must: Arrive by 5:00 pm (arrives 5:01 pm).");
    expect(why).toContain(`Meets "Arrive by 5:00 pm", which the other route doesn't.`);
  });
});
