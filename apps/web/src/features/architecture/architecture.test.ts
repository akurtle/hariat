import { describe, expect, it } from "vitest";
import { EDGES, FLOWS, LANES, NODES, VIEW, nodeById } from "./data";
import { EDGE_GEOMETRY, actorsOf, routeStep, ticksOf } from "./layout";
import { simulateTripMode } from "./tripTimeline";

describe("architecture data", () => {
  it("has unique node and edge ids, and edges between real nodes", () => {
    expect(new Set(NODES.map((n) => n.id)).size).toBe(NODES.length);
    expect(new Set(EDGES.map((e) => e.id)).size).toBe(EDGES.length);
    for (const e of EDGES) {
      expect(nodeById.has(e.from), e.id).toBe(true);
      expect(nodeById.has(e.to), e.id).toBe(true);
    }
  });

  it("keeps every node inside its lane, and every lane inside the drawing", () => {
    for (const lane of LANES) {
      expect(lane.x + lane.w).toBeLessThanOrEqual(VIEW.w);
      expect(lane.y + lane.h).toBeLessThanOrEqual(VIEW.h);
    }
    for (const n of NODES) {
      const lane = LANES.find((l) => l.id === n.lane)!;
      expect(n.x, n.id).toBeGreaterThanOrEqual(lane.x);
      expect(n.y, n.id).toBeGreaterThanOrEqual(lane.y);
      expect(n.x + n.w, n.id).toBeLessThanOrEqual(lane.x + lane.w);
      expect(n.y + n.h, n.id).toBeLessThanOrEqual(lane.y + lane.h);
    }
  });

  it("doesn't let boxes overlap, except a part inside its box", () => {
    for (const a of NODES) {
      for (const b of NODES) {
        if (a.id >= b.id || a.parent === b.id || b.parent === a.id) continue;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart, `${a.id} and ${b.id}`).toBe(true);
      }
    }
  });

  it("draws a path for every edge", () => {
    expect(EDGE_GEOMETRY).toHaveLength(EDGES.length);
    for (const g of EDGE_GEOMETRY) expect(g.d).not.toMatch(/NaN/);
  });
});

describe("flows", () => {
  it("can route every step along the map", () => {
    for (const flow of FLOWS) {
      for (const step of flow.steps) {
        expect(() => routeStep(step), `${flow.id}: ${step.text}`).not.toThrow();
      }
    }
  });

  it("sends a browser-to-planner step through the gatekeeper", () => {
    const r = routeStep({ from: "loop", to: "ui", text: "stream" });
    expect(r.edges.map((e) => e.id)).toEqual(["gate-planner", "ui-gate"]);
    expect(r.d).toMatch(/^M.* L/);
  });

  it("treats a step between planner parts as internal", () => {
    expect(routeStep({ from: "tools", to: "sessions", text: "refs" }).internal).toBe(true);
    expect(routeStep({ from: "gate", to: "gate", text: "checks" }).internal).toBe(true);
  });

  it("groups steps that happen together", () => {
    const ticks = ticksOf({
      id: "t",
      title: "t",
      summary: "",
      steps: [
        { from: "ui", to: "gate", text: "a" },
        { from: "gate", to: "gate", text: "b", with: true },
        { from: "gate", to: "loop", text: "c" },
      ],
    });
    expect(ticks.map((t) => t.map((s) => s.text))).toEqual([["a", "b"], ["c"]]);
  });

  it("only shows the lanes a flow uses, browser and API always", () => {
    const directions = FLOWS.find((f) => f.id === "directions")!;
    expect(actorsOf(directions)).toEqual(["browser", "api", "google", "osm"]);
  });
});

describe("trip mode timeline", () => {
  const rules = { rerouteS: 60, minGapS: 15, fixesNeeded: 3 };
  const script = { durationS: 180, fixEveryS: 3, strayS: 81, rejoinS: 90, stopS: 130 };

  it("re-routes at the start, on the timer, off the route and at the stop", () => {
    const t = simulateTripMode(rules, script);
    expect(t.offRouteAt).toEqual([87]);
    expect(t.reroutes.map((r) => [r.t, r.why])).toEqual([
      [0, "start"],
      [60, "timer"],
      [87, "off-route"],
      [130, "stop"],
    ]);
    // The stop restarted the timer, so the next one (190 s) is past the end.
  });

  it("holds an off-route re-route back to the least gap", () => {
    const t = simulateTripMode(rules, { ...script, strayS: 60, rejoinS: 70 });
    // Off route at 66 s, 6 s after the 60 s timer: waits until 75 s.
    expect(t.reroutes.find((r) => r.why === "off-route")).toEqual({
      t: 75,
      why: "off-route",
      sinceLastS: 15,
    });
  });

  it("doesn't call one stray fix a detour", () => {
    const t = simulateTripMode(rules, { ...script, strayS: 81, rejoinS: 84 });
    expect(t.offRouteAt).toEqual([]);
  });
});
