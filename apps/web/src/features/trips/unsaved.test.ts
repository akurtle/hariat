import type { Route } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import type { ShownAlert } from "./disruptions";
import { isUnsaved, takeOffer, unsavedTrip } from "./unsaved";

const place = (name: string, lng: number) => ({ id: name, name, address: "", lat: 0, lng });
const via = [
  { leg: 0, lat: 0, lng: 0.005 },
  { leg: 1, lat: 0, lng: 0.015 },
];
const trip = unsavedTrip(
  [place("A", 0), place("B", 0.01), place("C", 0.02)],
  "walk",
  via,
  new Date(),
);

const line = (...path: { lat: number; lng: number }[]) => ({ path }) as Route;
const offer = (path: { lat: number; lng: number }[]) =>
  ({
    alert: { reroute: { id: "r", route: line(...path) } },
    route: line({ lat: 0, lng: 0.01 }, { lat: 0, lng: 0.02 }),
    stop: 2,
    at: 0,
  }) as unknown as ShownAlert;

describe("a trip that isn't saved", () => {
  it("runs through the chosen places on the chosen route", () => {
    expect(isUnsaved(trip)).toBe(true);
    expect(isUnsaved({ id: "3f0c0c9e-0000-4000-8000-000000000000" })).toBe(false);
    expect(trip).toMatchObject({ title: "To C", mode: "walk", status: "active", via });
    expect(trip.stops.map((s) => s.name)).toEqual(["A", "B", "C"]);
  });

  it("takes an offered way round where it strays furthest, on that leg only", () => {
    const round = [
      { lat: 0, lng: 0.01 },
      { lat: 0.004, lng: 0.015 },
      { lat: 0, lng: 0.02 },
    ];
    expect(takeOffer(trip, offer(round)).via).toEqual([via[0], { leg: 1, lat: 0.004, lng: 0.015 }]);
  });

  it("stays as it is if the offer is the same road", () => {
    expect(takeOffer(trip, offer([{ lat: 0, lng: 0.01 }]))).toBe(trip);
  });
});
