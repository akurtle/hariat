import type { SavedTripStop } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { googleMapsUrl } from "./googleMaps";

// SYNTHETIC stops.
const stop = (name: string, lat: number, lng: number, isDeviceLocation = false): SavedTripStop => ({
  placeId: null,
  name,
  address: "",
  lat,
  lng,
  dwellMinutes: null,
  isDeviceLocation,
});

const params = (url: string) => Object.fromEntries(new URL(url).searchParams);

describe("googleMapsUrl", () => {
  it("lists every stop in order, with the travel mode", () => {
    const url = googleMapsUrl(
      [
        stop("A", 47.5613, -52.7539),
        stop("B", 47.5658, -52.7076),
        stop("C", 47.5701, -52.6819),
        stop("D", 47.57, -52.68),
      ],
      "drive",
    );
    expect(url.startsWith("https://www.google.com/maps/dir/?")).toBe(true);
    expect(params(url)).toEqual({
      api: "1",
      origin: "47.5613,-52.7539",
      destination: "47.57,-52.68",
      waypoints: "47.5658,-52.7076|47.5701,-52.6819",
      travelmode: "driving",
    });
  });

  it('starts from the phone\'s position when the trip began at "Your location"', () => {
    const p = params(
      googleMapsUrl([stop("You", 47.562, -52.713, true), stop("B", 47.57, -52.68)], "walk"),
    );
    expect(p.origin).toBeUndefined();
    expect(p.waypoints).toBeUndefined();
    expect(p).toMatchObject({ destination: "47.57,-52.68", travelmode: "walking" });
  });

  it("maps cycling to Google's name for it", () => {
    expect(params(googleMapsUrl([stop("A", 1, 2), stop("B", 3, 4)], "bicycle")).travelmode).toBe(
      "bicycling",
    );
  });
});
