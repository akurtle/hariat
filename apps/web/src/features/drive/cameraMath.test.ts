import { describe, expect, it } from "vitest";
import {
  chasePadding,
  chaseZoom,
  easeInOutCubic,
  easeOutBack,
  ENTER,
  fitOverview,
  phase,
  RETURN,
  tweenCamera,
  zeroInsets,
  type CameraPose,
} from "./cameraMath";
import { mercatorX, mercatorY } from "./geo";

const overview: CameraPose = {
  lng: -52.75,
  lat: 47.55,
  zoom: 12,
  bearing: 0,
  pitch: 0,
  padding: zeroInsets(),
};
const chase: CameraPose = {
  lng: -52.7,
  lat: 47.58,
  zoom: 17.5,
  bearing: 300,
  pitch: 64,
  padding: { top: 400, right: 48, bottom: 48, left: 464 },
};
const frame = (): CameraPose => ({ ...overview, padding: zeroInsets() });

describe("easing", () => {
  it("starts at 0 and ends at 1", () => {
    for (const f of [easeInOutCubic, easeOutBack]) {
      expect(f(0)).toBeCloseTo(0, 9);
      expect(f(1)).toBeCloseTo(1, 9);
    }
  });

  it("phases clamp outside their window", () => {
    expect(phase(0.1, 0.2, 0.6)).toBe(0);
    expect(phase(0.4, 0.2, 0.6)).toBeCloseTo(0.5, 9);
    expect(phase(0.9, 0.2, 0.6)).toBe(1);
  });
});

describe("tweenCamera", () => {
  it("starts exactly at the current camera and ends exactly at the target", () => {
    const start = tweenCamera(overview, chase, 0, ENTER, frame());
    expect(start).toMatchObject({ zoom: 12, bearing: 0, pitch: 0 });
    expect(start.lng).toBeCloseTo(overview.lng, 9);
    const end = tweenCamera(overview, chase, 1, ENTER, frame());
    expect(end.lng).toBeCloseTo(chase.lng, 9);
    expect(end.lat).toBeCloseTo(chase.lat, 9);
    expect(end).toMatchObject({ zoom: 17.5, pitch: 64, padding: chase.padding });
    expect(end.bearing).toBeCloseTo(300, 9);
  });

  it("focuses first: most of the pan is done while still zoomed out", () => {
    const early = tweenCamera(overview, chase, 0.3, ENTER, frame());
    const share =
      (mercatorX(early.lng) - mercatorX(overview.lng)) /
      (mercatorX(chase.lng) - mercatorX(overview.lng));
    const zoomShare = (early.zoom - overview.zoom) / (chase.zoom - overview.zoom);
    expect(zoomShare).toBeLessThan(0.25);
    expect(share).toBeGreaterThan(0.5);
  });

  it("tilts after it starts to zoom, so it's one move, not three", () => {
    const t = 0.25;
    const f = tweenCamera(overview, chase, t, ENTER, frame());
    expect(f.zoom).toBeGreaterThan(overview.zoom);
    expect(f.pitch).toBe(0);
    expect(tweenCamera(overview, chase, 0.6, ENTER, frame()).pitch).toBeGreaterThan(10);
  });

  it("rotates the short way (0° to 300° turns 60° left)", () => {
    const mid = tweenCamera(overview, chase, 0.53, ENTER, frame());
    expect(mid.bearing).toBeGreaterThan(300);
  });

  it("levels out before pulling back on the way back to 2D", () => {
    const f = tweenCamera(chase, overview, 0.62, RETURN, frame());
    expect(f.pitch).toBeCloseTo(0, 6);
    expect(f.zoom).toBeGreaterThan(overview.zoom + 1);
  });

  it("moves smoothly: no frame jumps more than a small step", () => {
    let prev = tweenCamera(overview, chase, 0, ENTER, frame());
    for (let i = 1; i <= 120; i++) {
      const f = tweenCamera(overview, chase, i / 120, ENTER, frame());
      expect(Math.abs(f.zoom - prev.zoom)).toBeLessThan(0.2);
      expect(Math.abs(f.pitch - prev.pitch)).toBeLessThan(2.5);
      prev = f;
    }
  });
});

describe("chasePadding", () => {
  const vp = { width: 1200, height: 800 };

  it("puts the car 70% of the way down the visible map", () => {
    const pad = chasePadding(vp, zeroInsets());
    // MapLibre centres the target in the padded box.
    expect(pad.top + (vp.height - pad.top - pad.bottom) / 2).toBeCloseTo(560, 6);
  });

  it("accounts for the panel: a bottom sheet on phones, a side card on desktop", () => {
    const sheet = { top: 48, right: 48, bottom: 360, left: 48 };
    const pad = chasePadding(vp, sheet);
    const visible = vp.height - sheet.top - sheet.bottom;
    expect(pad.top + (vp.height - pad.top - pad.bottom) / 2).toBeCloseTo(
      sheet.top + 0.7 * visible,
      6,
    );
    expect(chasePadding(vp, { top: 48, right: 48, bottom: 48, left: 464 }).left).toBe(464);
  });
});

describe("fitOverview", () => {
  const bounds = {
    minX: mercatorX(-52.76),
    maxX: mercatorX(-52.7),
    minY: mercatorY(47.6),
    maxY: mercatorY(47.55),
  };

  it("fits the bounds inside the area the panel leaves, flat and north-up, with no padding left", () => {
    const vp = { width: 1200, height: 800 };
    const insets = { top: 48, right: 48, bottom: 48, left: 464 };
    const cam = fitOverview(bounds, vp, insets, 18);
    expect(cam).toMatchObject({ bearing: 0, pitch: 0, padding: zeroInsets() });
    const world = 512 * 2 ** cam.zoom;
    const toScreenX = (x: number) => (x - mercatorX(cam.lng)) * world + vp.width / 2;
    const toScreenY = (y: number) => (y - mercatorY(cam.lat)) * world + vp.height / 2;
    expect(toScreenX(bounds.minX)).toBeGreaterThanOrEqual(insets.left - 0.5);
    expect(toScreenX(bounds.maxX)).toBeLessThanOrEqual(vp.width - insets.right + 0.5);
    expect(toScreenY(bounds.minY)).toBeGreaterThanOrEqual(insets.top - 0.5);
    expect(toScreenY(bounds.maxY)).toBeLessThanOrEqual(vp.height - insets.bottom + 0.5);
  });

  it("never zooms past maxZoom for a tiny route", () => {
    const tiny = { minX: 0.5, maxX: 0.5, minY: 0.5, maxY: 0.5 };
    expect(fitOverview(tiny, { width: 800, height: 600 }, zeroInsets(), 16).zoom).toBe(16);
  });
});

describe("chaseZoom", () => {
  it("pulls back on fast roads, not in town", () => {
    expect(chaseZoom(17.3, 5)).toBe(17.3);
    expect(chaseZoom(17.3, 30)).toBeLessThan(16.6);
    expect(chaseZoom(17.3, 80)).toBeCloseTo(16.4, 6);
  });

  it("pulls back less when asked to (a walker in a fast demo)", () => {
    expect(chaseZoom(18.7, 80, 0.3)).toBeCloseTo(18.4, 6);
    expect(chaseZoom(18.7, 5, 0.3)).toBe(18.7);
  });
});
