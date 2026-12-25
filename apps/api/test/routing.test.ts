import type { Route, RouteRequest } from "@hariat/shared";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import {
  buildRequestBody,
  createGoogleRouter,
  FIELD_MASK,
  parseRoutesResponse,
  type GoogleRoutesOptions,
} from "../src/routing/google";
import { decodePolyline, encodePolyline } from "../src/routing/polyline";
import { RoutingError } from "../src/routing/types";

// Google's documented example polyline (polylinealgorithm page).
const EXAMPLE_POLYLINE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";
const EXAMPLE_POINTS = [
  { lat: 38.5, lng: -120.2 },
  { lat: 40.7, lng: -120.95 },
  { lat: 43.252, lng: -126.453 },
];

/**
 * SYNTHETIC: hand-written in the computeRoutes response format for tests only.
 * Not a recorded Google response and never served by the app.
 */
const SYNTHETIC_RESPONSE = {
  routes: [
    {
      distanceMeters: 5210,
      duration: "742s",
      staticDuration: "655s",
      polyline: { encodedPolyline: EXAMPLE_POLYLINE },
      legs: [
        { distanceMeters: 3100, duration: "430s", staticDuration: "380s" },
        { distanceMeters: 2110, duration: "312s", staticDuration: "275s" },
      ],
    },
  ],
};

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

const drive = (...stops: RouteRequest["stops"]): RouteRequest => ({ stops, mode: "drive" });

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function kindOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (err) {
    return err instanceof RoutingError ? err.kind : `not a RoutingError: ${String(err)}`;
  }
}

describe("decodePolyline", () => {
  it("decodes Google's documented example", () => {
    expect(decodePolyline(EXAMPLE_POLYLINE)).toEqual(EXAMPLE_POINTS);
  });

  it("rejects a truncated polyline", () => {
    expect(() => decodePolyline("_p~iF~ps|U_")).toThrow();
  });
});

describe("encodePolyline", () => {
  it("encodes Google's documented example", () => {
    expect(encodePolyline(EXAMPLE_POINTS)).toBe(EXAMPLE_POLYLINE);
  });

  it("round-trips a route at 5 decimal places", () => {
    const path = [
      { lat: 47.56361, lng: -52.71042 },
      { lat: 47.5622, lng: -52.733 },
      { lat: 47.5606, lng: -52.7516 },
    ];
    expect(decodePolyline(encodePolyline(path))).toEqual(path);
    expect(encodePolyline([])).toBe("");
  });
});

describe("buildRequestBody", () => {
  it("sends stops in order, middle ones as intermediates, with live traffic for driving", () => {
    const body = buildRequestBody(drive(A, B, C), OPTS);
    expect(body.origin).toEqual({ location: { latLng: { latitude: A.lat, longitude: A.lng } } });
    expect(body.intermediates).toEqual([
      { location: { latLng: { latitude: B.lat, longitude: B.lng } } },
    ]);
    expect(body.destination).toEqual({
      location: { latLng: { latitude: C.lat, longitude: C.lng } },
    });
    expect(body).toMatchObject({ travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE" });
  });

  it("leaves out the routing preference for walking (Google rejects it)", () => {
    const body = buildRequestBody({ stops: [A, B], mode: "walk" }, OPTS);
    expect(body.travelMode).toBe("WALK");
    expect(body).not.toHaveProperty("routingPreference");
    expect(body).not.toHaveProperty("intermediates");
  });
});

describe("parseRoutesResponse", () => {
  it("maps distances, durations, legs and the path", () => {
    const route = parseRoutesResponse(SYNTHETIC_RESPONSE, drive(A, B, C), "TRAFFIC_AWARE");
    expect(route).toEqual<Route>({
      provider: "google",
      mode: "drive",
      trafficAware: true,
      distanceMeters: 5210,
      durationSeconds: 742,
      staticDurationSeconds: 655,
      legs: [
        { distanceMeters: 3100, durationSeconds: 430, staticDurationSeconds: 380 },
        { distanceMeters: 2110, durationSeconds: 312, staticDurationSeconds: 275 },
      ],
      path: EXAMPLE_POINTS,
      warnings: [],
    });
  });

  it("claims traffic only when the request asked for it", () => {
    const unaware = parseRoutesResponse(SYNTHETIC_RESPONSE, drive(A, C), "TRAFFIC_UNAWARE");
    expect(unaware.trafficAware).toBe(false);
    const walk = parseRoutesResponse(
      SYNTHETIC_RESPONSE,
      { stops: [A, C], mode: "walk" },
      "TRAFFIC_AWARE",
    );
    expect(walk.trafficAware).toBe(false);
    expect(walk.warnings[0]).toMatch(/beta/);
  });

  it("treats an empty response as no route", () => {
    expect(() => parseRoutesResponse({}, drive(A, B), "TRAFFIC_AWARE")).toThrow(
      expect.objectContaining({ kind: "no_route" }),
    );
  });

  it("rejects a response it doesn't understand instead of guessing", () => {
    const bad = { routes: [{ duration: "soon", polyline: { encodedPolyline: "" } }] };
    expect(() => parseRoutesResponse(bad, drive(A, B), "TRAFFIC_AWARE")).toThrow(
      expect.objectContaining({ kind: "upstream" }),
    );
  });
});

describe("createGoogleRouter", () => {
  it("posts to computeRoutes with the key and field mask in headers", async () => {
    const fetch = vi.fn(async () => jsonResponse(SYNTHETIC_RESPONSE));
    const route = await createGoogleRouter({ ...OPTS, fetch })(drive(A, B, C));

    expect(route.durationSeconds).toBe(742);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(OPTS.url);
    expect(url).not.toContain("test-key");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "X-Goog-Api-Key": "test-key",
      "X-Goog-FieldMask": FIELD_MASK,
    });
  });

  it.each([
    [400, "bad_request"],
    [403, "auth"],
    [429, "quota"],
    [500, "upstream"],
  ])("maps HTTP %i to %s without logging the key or stops", async (status, kind) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.fn(async () => jsonResponse({ error: { code: status } }, status));
    expect(await kindOf(createGoogleRouter({ ...OPTS, fetch })(drive(A, B)))).toBe(kind);
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toContain("test-key");
    expect(logged).not.toContain(String(A.lat));
    warn.mockRestore();
  });

  it("reports a timeout", async () => {
    const fetch = vi.fn(async () => {
      throw new DOMException("timed out", "TimeoutError");
    });
    expect(await kindOf(createGoogleRouter({ ...OPTS, fetch })(drive(A, B)))).toBe("timeout");
  });

  it("reports a network failure as upstream", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await kindOf(createGoogleRouter({ ...OPTS, fetch })(drive(A, B)))).toBe("upstream");
  });
});

describe("POST /api/route", () => {
  const sample = parseRoutesResponse(SYNTHETIC_RESPONSE, drive(A, B, C), "TRAFFIC_AWARE");

  it("returns the route for valid stops", async () => {
    const route = vi.fn(async () => sample);
    const res = await request(createApp({ route }))
      .post("/api/route")
      .send({ stops: [A, B, C] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(sample);
    expect(route).toHaveBeenCalledWith({ stops: [A, B, C], mode: "drive" });
  });

  it.each([
    ["one stop", { stops: [A] }],
    ["too many stops", { stops: Array(11).fill(A) }],
    ["an unknown mode", { stops: [A, B], mode: "teleport" }],
    ["an out-of-range coordinate", { stops: [A, { lat: 91, lng: 0 }] }],
    ["unexpected fields", { stops: [A, B], avoid: "tolls" }],
  ])("rejects %s", async (_label, body) => {
    const route = vi.fn(async () => sample);
    const res = await request(createApp({ route })).post("/api/route").send(body);
    expect(res.status).toBe(400);
    expect(route).not.toHaveBeenCalled();
  });

  it("says when routing is not configured", async () => {
    const res = await request(createApp())
      .post("/api/route")
      .send({ stops: [A, B] });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("Routing is not configured.");
  });

  it.each([
    ["no_route", 422],
    ["timeout", 504],
    ["quota", 503],
    ["auth", 503],
    ["upstream", 502],
  ] as const)("turns %s into HTTP %i with a readable message", async (kind, status) => {
    const route = vi.fn(async () => {
      throw new RoutingError(kind);
    });
    const res = await request(createApp({ route }))
      .post("/api/route")
      .send({ stops: [A, B] });
    expect(res.status).toBe(status);
    expect(res.body.error).toMatch(/\w+ \w+/);
  });

  it("is rate-limited separately from chat", async () => {
    const route = vi.fn(async () => sample);
    const app = createApp({ route, routeRateLimit: { windowMs: 60_000, limit: 1 } });
    expect(
      (
        await request(app)
          .post("/api/route")
          .send({ stops: [A, B] })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .post("/api/route")
          .send({ stops: [A, B] })
      ).status,
    ).toBe(429);
  });
});
