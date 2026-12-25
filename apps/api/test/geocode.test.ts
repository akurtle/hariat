import { afterEach, describe, expect, it, vi } from "vitest";
import { createGeocoder } from "../src/chat/geocode";

// SYNTHETIC Photon responses, shaped like the real ones.
const feature = (id: number, name: string, lat: number, lng: number) => ({
  geometry: { coordinates: [lng, lat] },
  properties: { osm_type: "N", osm_id: id, name },
});

const OPTS = {
  url: "https://photon.test/api",
  userAgent: "test",
  lang: "en",
  timeoutMs: 1000,
  radiusKm: 5,
  duplicateRadiusM: 50,
  limit: 5,
};

afterEach(() => vi.unstubAllGlobals());

describe("Photon geocoder along a route", () => {
  it("looks around the route's midpoint and puts places closest to the route first", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            features: [
              feature(1, "Behind the start", 47.5629, -52.7079),
              feature(2, "Off to the side", 47.575, -52.73),
              feature(3, "On the way", 47.5622, -52.733),
            ],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const route = [
      { lat: 47.5636, lng: -52.7104 },
      { lat: 47.5606, lng: -52.7516 },
    ];
    const places = await createGeocoder(OPTS)("coffee", { lat: 0, lng: 0 }, { along: route });

    expect(places.map((p) => p.name)).toEqual([
      "On the way",
      "Behind the start",
      "Off to the side",
    ]);
    // Biased to the middle of the route, not to the point it was given.
    const url = new URL(String((fetch.mock.calls[0] as unknown as [string])[0]));
    expect(url.searchParams.get("lat")).toBe("47.562");
    expect(url.searchParams.get("lon")).toBe("-52.731");
  });
});
