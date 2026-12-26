import type {
  CustomLayerInterface,
  ExpressionSpecification,
  GeoJSONSource,
  LayerSpecification,
  MapLibreMap,
} from "maplibre-gl";
import { VEHICLE_LAYER_ID } from "./vehicleLayer";

/**
 * The drive's own map layers: the route split into the part already driven
 * and the part ahead (with direction arrows on it), the 3D buildings, and the
 * car on top. All are idempotent to add, because MapLibre can drop them (a
 * WebGL context restore rebuilds the style without custom layers).
 */
const DONE = "drive-done";
const AHEAD = "drive-ahead";
const IDS = {
  buildings: "drive-buildings",
  casing: "drive-ahead-casing",
  done: "drive-done-line",
  ahead: "drive-ahead-line",
  arrows: "drive-ahead-arrows",
} as const;
const ARROW_IMAGE = "drive-arrow";

type Coords = [number, number][];
const line = (coordinates: Coords) => ({
  type: "Feature" as const,
  properties: {},
  geometry: { type: "LineString" as const, coordinates },
});

function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Wider lines as the map zooms in, so the route reads as a road in 3D. */
const width = (atZ10: number, atZ18: number): ExpressionSpecification => [
  "interpolate",
  ["exponential", 1.6],
  ["zoom"],
  10,
  atZ10,
  18,
  atZ18,
];

/** A white chevron for the direction arrows, drawn once on a canvas. */
function arrowImage(): ImageData | null {
  const size = 48;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.strokeStyle = "rgba(255,255,255,0.95)";
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Points along +x: symbol-placement "line" lays it along the line's direction.
  ctx.beginPath();
  ctx.moveTo(15, 10);
  ctx.lineTo(31, 24);
  ctx.lineTo(15, 38);
  ctx.stroke();
  return ctx.getImageData(0, 0, size, size);
}

/** The first label layer, so the route and buildings go under the map's text. */
function firstSymbolLayer(map: MapLibreMap): string | undefined {
  return map.getStyle().layers.find((l) => l.type === "symbol" && !l.id.startsWith("drive-"))?.id;
}

/**
 * The vector source and layer that hold building footprints in the current
 * style, if any. OpenFreeMap's styles use OpenMapTiles' `building` layer,
 * which carries `render_height` and `render_min_height`.
 */
export function buildingSource(map: MapLibreMap): { source: string; sourceLayer: string } | null {
  for (const l of map.getStyle().layers) {
    if ("source-layer" in l && l["source-layer"] === "building" && typeof l.source === "string") {
      return { source: l.source, sourceLayer: "building" };
    }
  }
  return null;
}

export interface DriveLayerOptions {
  buildings: boolean;
}

/** Adds whatever is missing. Call once the style has loaded; safe to call again. */
export function ensureDriveLayers(
  map: MapLibreMap,
  vehicle: CustomLayerInterface,
  { buildings }: DriveLayerOptions,
): void {
  const before = firstSymbolLayer(map);
  const add = (layer: LayerSpecification, beforeId = before) => {
    if (!map.getLayer(layer.id)) map.addLayer(layer, beforeId);
  };

  if (!map.getSource(DONE)) map.addSource(DONE, { type: "geojson", data: line([]) });
  if (!map.getSource(AHEAD)) map.addSource(AHEAD, { type: "geojson", data: line([]) });
  if (!map.hasImage(ARROW_IMAGE)) {
    const img = arrowImage();
    if (img) map.addImage(ARROW_IMAGE, img, { pixelRatio: 2 });
  }

  const b = buildings ? buildingSource(map) : null;
  if (b) {
    add({
      id: IDS.buildings,
      type: "fill-extrusion",
      source: b.source,
      "source-layer": b.sourceLayer,
      minzoom: 14,
      // Only buildings the tiles give a height for: nothing is invented.
      filter: ["has", "render_height"],
      paint: {
        "fill-extrusion-color": "#e4e8e8",
        "fill-extrusion-height": ["get", "render_height"],
        "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
        "fill-extrusion-opacity": 0,
        "fill-extrusion-opacity-transition": { duration: 900, delay: 0 },
        "fill-extrusion-vertical-gradient": true,
      },
    });
  }

  const round = { "line-join": "round", "line-cap": "round" } as const;
  add({
    id: IDS.done,
    type: "line",
    source: DONE,
    layout: round,
    paint: { "line-color": "#a9b4b9", "line-width": width(3, 12), "line-opacity": 0.9 },
  });
  add({
    id: IDS.casing,
    type: "line",
    source: AHEAD,
    layout: round,
    paint: { "line-color": token("--paper", "#ffffff"), "line-width": width(7, 24) },
  });
  add({
    id: IDS.ahead,
    type: "line",
    source: AHEAD,
    layout: round,
    paint: { "line-color": token("--cobalt", "#2e5aa7"), "line-width": width(4, 16) },
  });
  if (map.hasImage(ARROW_IMAGE)) {
    add({
      id: IDS.arrows,
      type: "symbol",
      source: AHEAD,
      minzoom: 13,
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": ["interpolate", ["linear"], ["zoom"], 13, 60, 18, 110],
        "icon-image": ARROW_IMAGE,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 13, 0.45, 18, 1],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "icon-rotation-alignment": "map",
        "icon-pitch-alignment": "map",
      },
      paint: { "icon-opacity": 0.85 },
    });
  }
  // The car goes on top of everything.
  if (!map.getLayer(VEHICLE_LAYER_ID)) map.addLayer(vehicle);
}

/** Splits the route at the car: driven (grey) and ahead (blue, with arrows). */
export function setDriveRoute(map: MapLibreMap, done: Coords, ahead: Coords): void {
  map.getSource<GeoJSONSource>(DONE)?.setData(line(done));
  map.getSource<GeoJSONSource>(AHEAD)?.setData(line(ahead));
}

/** Fades the 3D buildings in (3D) or out (2D). */
export function setBuildingsVisible(map: MapLibreMap, visible: boolean): void {
  if (map.getLayer(IDS.buildings)) {
    map.setPaintProperty(IDS.buildings, "fill-extrusion-opacity", visible ? 0.82 : 0);
  }
}

/**
 * Whether the tiles in view actually carry building heights: some features,
 * but none with `render_height`, means the style's data can't do 3D here.
 * Returns null when there are no buildings in view to judge by.
 */
export function buildingsHaveHeights(map: MapLibreMap): boolean | null {
  const b = buildingSource(map);
  if (!b) return false;
  const features = map.querySourceFeatures(b.source, { sourceLayer: b.sourceLayer });
  if (features.length === 0) return null;
  return features.some((f) => f.properties?.render_height != null);
}

export function removeDriveLayers(map: MapLibreMap): void {
  if (!map.style) return;
  for (const id of [VEHICLE_LAYER_ID, IDS.arrows, IDS.ahead, IDS.casing, IDS.done, IDS.buildings]) {
    if (map.getLayer(id)) map.removeLayer(id);
  }
  for (const id of [DONE, AHEAD]) if (map.getSource(id)) map.removeSource(id);
  if (map.hasImage(ARROW_IMAGE)) map.removeImage(ARROW_IMAGE);
}
