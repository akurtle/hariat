import type { TripProposal } from "@hariat/shared";
import { describe, expect, it } from "vitest";
import { chosenOf, clampChoice, mapRoutesOf, proposalOptions } from "./options";

const A = { lat: 47.56, lng: -52.71 };
const M = { lat: 47.565, lng: -52.7 };
const B = { lat: 47.57, lng: -52.68 };
const V = { leg: 0, lat: 47.58, lng: -52.69 };

/** SYNTHETIC: a proposal with one other route, as the server sends it. */
const route = (seconds: number, path = [A, M, B]) => ({
  distanceMeters: 3000,
  durationSeconds: seconds,
  trafficAware: true,
  legs: [{ distanceMeters: 3000, durationSeconds: seconds }],
  path,
  warnings: [],
});
const proposal = {
  route: { ...route(600), label: "Fastest · 10 min", why: ["Fastest of the 2 routes."] },
  avoidChecks: [],
  alternatives: [
    {
      label: "+2 min · other roads",
      details: ["2 min slower than the recommended route (12 min against 10 min)."],
      via: [V],
      route: route(720, [A, V, B]),
      avoidChecks: [
        { label: "Avoid tolls", strength: "prefer", status: "met", detail: "no tolls" },
      ],
    },
  ],
} as unknown as TripProposal;

describe("route options", () => {
  it("lists the recommended route first, each with what to say about it", () => {
    const options = proposalOptions(proposal);
    expect(options.map((o) => o.label)).toEqual(["Fastest · 10 min", "+2 min · other roads"]);
    expect(options[0]!.why).toEqual(["Fastest of the 2 routes."]);
    expect(options[1]!.why[0]).toMatch(/^2 min slower/);
  });

  it("draws the chosen route bold, and labels another where it strays from the first", () => {
    const routes = mapRoutesOf(proposalOptions(proposal), 1);
    expect(routes.map((r) => r.selected)).toEqual([false, true]);
    expect(routes[1]!.labelAt).toEqual({ lat: V.lat, lng: V.lng });
    expect(routes[0]!.labelAt).toEqual(M);
  });

  it("shows the chosen route's own numbers and checks", () => {
    expect(chosenOf(proposal, 1).route.durationSeconds).toBe(720);
    expect(chosenOf(proposal, 1).avoidChecks).toHaveLength(1);
    expect(chosenOf(proposal, 0).route.durationSeconds).toBe(600);
  });

  it("falls back to the recommended route for a choice that no longer exists", () => {
    expect(clampChoice(2, 2)).toBe(0);
    expect(clampChoice(1, 2)).toBe(1);
  });
});
