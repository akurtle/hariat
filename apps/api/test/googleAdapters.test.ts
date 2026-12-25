import { describe, expect, it, vi } from "vitest";
import {
  createGooglePlaces,
  PLACES_FIELD_MASK,
  parsePlacesResponse,
  placesFieldMask,
} from "../src/places/google";
import { buildMatrixBody, createGoogleMatrix, parseMatrixResponse } from "../src/routing/matrix";
import { RoutingError } from "../src/routing/types";

// SYNTHETIC responses, shaped like the documented ones.

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Google Route Matrix", () => {
  const A = { lat: 47.56, lng: -52.75 };
  const B = { lat: 47.57, lng: -52.68 };

  it("asks for every pair, with traffic but never the 100-element optimal mode", () => {
    const body = buildMatrixBody([A, B], "drive", "TRAFFIC_AWARE_OPTIMAL");
    expect(body.origins).toHaveLength(2);
    expect(body.destinations).toEqual(body.origins);
    expect(body).toMatchObject({ travelMode: "DRIVE", routingPreference: "TRAFFIC_AWARE" });
    expect(buildMatrixBody([A, B], "walk", "TRAFFIC_AWARE")).not.toHaveProperty(
      "routingPreference",
    );
  });

  it("places elements by index, whatever order they come in, with missing zeros", () => {
    const cells = parseMatrixResponse(
      [
        { originIndex: 1, condition: "ROUTE_EXISTS", distanceMeters: 900, duration: "160s" },
        { destinationIndex: 1, condition: "ROUTE_EXISTS", distanceMeters: 1000, duration: "180s" },
        { originIndex: 1, destinationIndex: 1, condition: "ROUTE_EXISTS", duration: "0s" },
        { status: {} }, // 0 → 0
      ],
      2,
    );
    expect(cells).toEqual([
      [
        { seconds: 0, meters: 0 },
        { seconds: 180, meters: 1000 },
      ],
      [
        { seconds: 160, meters: 900 },
        { seconds: 0, meters: 0 },
      ],
    ]);
  });

  it("marks pairs without a route, or with an error status, as no route", () => {
    const cells = parseMatrixResponse(
      [
        { destinationIndex: 1, condition: "ROUTE_NOT_FOUND" },
        { originIndex: 1, status: { code: 3 }, condition: "ROUTE_EXISTS", duration: "10s" },
      ],
      2,
    );
    expect(cells[0]![1]).toBeNull();
    expect(cells[1]![0]).toBeNull();
  });

  it("sends the key and field mask as headers, and maps HTTP errors", async () => {
    const fetch = vi.fn(async () => json([]));
    const matrix = createGoogleMatrix({
      url: "https://m.test",
      apiKey: "k",
      timeoutMs: 1000,
      preference: "TRAFFIC_AWARE",
      fetch,
    });
    await matrix([A, B], "drive");
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toMatchObject({ "X-Goog-Api-Key": "k" });
    expect((init.headers as Record<string, string>)["X-Goog-FieldMask"]).toContain("status");

    const denied = createGoogleMatrix({
      url: "https://m.test",
      apiKey: "k",
      timeoutMs: 1000,
      preference: "TRAFFIC_AWARE",
      fetch: async () => json({}, 403),
    });
    await expect(denied([A, B], "drive")).rejects.toMatchObject({ kind: "auth" });
    await expect(matrix([A], "drive")).rejects.toBeInstanceOf(RoutingError);
  });
});

describe("Google Places text search", () => {
  const near = { lat: 47.56, lng: -52.71 };
  const cafe = (id: string, lat: number, extra: object = {}) => ({
    id,
    displayName: { text: `Cafe ${id}` },
    formattedAddress: `${id} Water St`,
    location: { latitude: lat, longitude: -52.71 },
    businessStatus: "OPERATIONAL",
    utcOffsetMinutes: -210,
    ...extra,
  });

  it("returns places nearest first, with hours in the place's offset", () => {
    const places = parsePlacesResponse(
      {
        places: [
          cafe("far", 47.6, {
            regularOpeningHours: {
              periods: [{ open: { day: 1, hour: 7 }, close: { day: 1, hour: 18 } }],
            },
          }),
          cafe("near", 47.561, {
            currentOpeningHours: { periods: [{ open: { day: 0 } }] },
            regularOpeningHours: { periods: [] },
          }),
        ],
      },
      near,
    );
    expect(places.map((p) => p.id)).toEqual(["near", "far"]);
    expect(places[0]).toMatchObject({ provider: "google", name: "Cafe near" });
    // This week's hours win over the usual ones; missing numbers are zero.
    expect(places[0]!.hours).toEqual({
      periods: [{ open: { day: 0, hour: 0, minute: 0 } }],
      utcOffsetMinutes: -210,
    });
    expect(places[1]!.hours!.periods[0]).toEqual({
      open: { day: 1, hour: 7, minute: 0 },
      close: { day: 1, hour: 18, minute: 0 },
    });
  });

  it("reads wheelchair-accessible parking, and leaves it out when Google doesn't say", () => {
    const places = parsePlacesResponse({
      places: [
        cafe("yes", 47.56, { accessibilityOptions: { wheelchairAccessibleParking: true } }),
        cafe("no", 47.561, { accessibilityOptions: { wheelchairAccessibleParking: false } }),
        cafe("entrance-only", 47.562, {
          accessibilityOptions: { wheelchairAccessibleEntrance: true },
        }),
        cafe("none", 47.563),
      ],
    });
    expect(places.map((p) => [p.id, p.wheelchairParking])).toEqual([
      ["yes", true],
      ["no", false],
      ["entrance-only", undefined],
      ["none", undefined],
    ]);
    expect(places[3]).not.toHaveProperty("wheelchairParking");
    expect(PLACES_FIELD_MASK).toContain("places.accessibilityOptions");
  });

  it("reads price ranges in whole units, free places, and leaves out what it can't read", () => {
    const money = (units: string, nanos = 0, currencyCode = "CAD") => ({
      currencyCode,
      units,
      nanos,
    });
    const places = parsePlacesResponse({
      places: [
        cafe("range", 47.56, { priceRange: { startPrice: money("10"), endPrice: money("20") } }),
        cafe("open-top", 47.561, { priceRange: { startPrice: money("100") } }),
        cafe("cents", 47.562, {
          priceRange: { startPrice: money("4", 500000000), endPrice: money("9") },
        }),
        cafe("free", 47.563, { priceLevel: "PRICE_LEVEL_FREE" }),
        cafe("level-only", 47.564, { priceLevel: "PRICE_LEVEL_MODERATE" }),
        cafe("two-currencies", 47.565, {
          priceRange: { startPrice: money("10"), endPrice: money("20", 0, "USD") },
        }),
        cafe("garbled", 47.566, { priceRange: { startPrice: { currencyCode: 5 } } }),
      ],
    });
    expect(places.map((p) => [p.id, p.price])).toEqual([
      ["range", { low: 10, high: 20, currency: "CAD" }],
      ["open-top", { low: 100, high: null, currency: "CAD" }],
      ["cents", { low: 4.5, high: 9, currency: "CAD" }],
      ["free", { low: 0, high: 0, currency: null }],
      // A price level alone has no amounts.
      ["level-only", undefined],
      ["two-currencies", undefined],
      // A bad range costs the place its price, not its place in the results.
      ["garbled", undefined],
    ]);
    expect(PLACES_FIELD_MASK).toContain("places.priceRange");
    expect(PLACES_FIELD_MASK).toContain("places.priceLevel");
  });

  it("leaves out closed businesses and malformed results, and has no hours without an offset", () => {
    const places = parsePlacesResponse({
      places: [
        cafe("gone", 47.56, { businessStatus: "CLOSED_PERMANENTLY" }),
        cafe("shut", 47.56, { businessStatus: "CLOSED_TEMPORARILY" }),
        { id: "nowhere" },
        cafe("ok", 47.56, { utcOffsetMinutes: undefined, regularOpeningHours: { periods: [] } }),
      ],
    });
    expect(places.map((p) => p.id)).toEqual(["ok"]);
    expect(places[0]!.hours).toBeUndefined();
    expect(parsePlacesResponse({})).toEqual([]);
  });

  it("reads fuel types and EV plugs, folding Google's names and leaving out the rest", () => {
    const places = parsePlacesResponse({
      places: [
        cafe("gas", 47.56, {
          fuelOptions: {
            fuelPrices: [
              { type: "REGULAR_UNLEADED" },
              { type: "DIESEL" },
              { type: "DIESEL_PLUS" },
              { type: "SP95_E10" },
            ],
          },
        }),
        cafe("ev", 47.561, {
          evChargeOptions: {
            connectorAggregation: [
              { type: "EV_CONNECTOR_TYPE_TESLA" },
              { type: "EV_CONNECTOR_TYPE_CCS_COMBO_1" },
              { type: "EV_CONNECTOR_TYPE_OTHER" },
            ],
          },
        }),
        cafe("none", 47.562),
      ],
    });
    expect(places[0]!.fuelTypes).toEqual(["diesel", "regular"]);
    expect(places[1]!.evConnectors).toEqual(["ccs1", "nacs"]);
    // No fuel data at all is unknown, not "sells nothing".
    expect(places[2]).not.toHaveProperty("fuelTypes");
    expect(places[2]).not.toHaveProperty("evConnectors");
  });

  it("asks for fuel or EV data only when the search needs it (top-tier fields)", async () => {
    expect(PLACES_FIELD_MASK).not.toContain("fuelOptions");
    expect(placesFieldMask(["fuel"])).toBe(`${PLACES_FIELD_MASK},places.fuelOptions`);
    expect(placesFieldMask(["ev", "ev"])).toBe(`${PLACES_FIELD_MASK},places.evChargeOptions`);
    const fetch = vi.fn(async () => json({ places: [] }));
    const search = createGooglePlaces({
      url: "https://p.test",
      apiKey: "k",
      timeoutMs: 1000,
      radiusM: 1000,
      limit: 5,
      languageCode: "en",
      fetch,
    });
    await search("gas station", near, { extras: ["fuel"] });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.headers).toMatchObject({ "X-Goog-FieldMask": placesFieldMask(["fuel"]) });
  });

  it("biases the search around the point and keeps the key in a header", async () => {
    const fetch = vi.fn(async () => json({ places: [cafe("a", 47.56)] }));
    const search = createGooglePlaces({
      url: "https://p.test",
      apiKey: "k",
      timeoutMs: 1000,
      radiusM: 90_000,
      limit: 5,
      languageCode: "en",
      fetch,
    });
    await search("coffee", near);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://p.test");
    expect(init.headers).toMatchObject({
      "X-Goog-Api-Key": "k",
      "X-Goog-FieldMask": PLACES_FIELD_MASK,
    });
    expect(JSON.parse(String(init.body))).toEqual({
      textQuery: "coffee",
      pageSize: 5,
      languageCode: "en",
      locationBias: { circle: { center: { latitude: 47.56, longitude: -52.71 }, radius: 50_000 } },
    });
    const failing = createGooglePlaces({
      url: "https://p.test",
      apiKey: "k",
      timeoutMs: 1000,
      radiusM: 1000,
      limit: 5,
      languageCode: "en",
      fetch: async () => json({}, 403),
    });
    await expect(failing("coffee")).rejects.toThrow("places HTTP 403");
  });

  it("searches along a route instead of around a point, and keeps Google's detour order", async () => {
    // Google returns the far café first: fewer minutes out of the way on this route.
    const fetch = vi.fn(async () => json({ places: [cafe("far", 47.5), cafe("close", 47.56)] }));
    const search = createGooglePlaces({
      url: "https://p.test",
      apiKey: "k",
      timeoutMs: 1000,
      radiusM: 1000,
      limit: 5,
      languageCode: "en",
      fetch,
    });
    const route = [
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ];
    const places = await search("coffee", near, { along: route });
    const body = JSON.parse(
      String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body),
    );
    expect(body.searchAlongRouteParameters).toEqual({
      polyline: { encodedPolyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@" },
    });
    expect(body).not.toHaveProperty("locationBias");
    expect(places.map((p) => p.id)).toEqual(["far", "close"]);
  });
});
