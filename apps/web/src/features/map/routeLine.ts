import type { LatLng } from "@hariat/shared";
import type { GeoJSONSource, MapLibreMap } from "maplibre-gl";

const SOURCE = "route";
const CASING = "route-casing";
const LINE = "route-line";

/** Reads a colour from the design tokens (styles/tokens.css), so the line matches the UI. */
function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function toGeoJSON(path: LatLng[] | null) {
  return {
    type: "Feature" as const,
    properties: {},
    geometry: { type: "LineString" as const, coordinates: (path ?? []).map((p) => [p.lng, p.lat]) },
  };
}

/**
 * Draws the route as a line with a white casing, or clears it when path is null.
 * Every point comes from the routing provider's polyline. Call only once the
 * map's style has loaded.
 */
export function setRouteLine(map: MapLibreMap, path: LatLng[] | null): void {
  const data = toGeoJSON(path);
  const source = map.getSource<GeoJSONSource>(SOURCE);
  if (source) {
    source.setData(data);
    return;
  }
  map.addSource(SOURCE, { type: "geojson", data });
  const round = { "line-join": "round", "line-cap": "round" } as const;
  map.addLayer({
    id: CASING,
    type: "line",
    source: SOURCE,
    layout: round,
    paint: { "line-color": token("--paper", "#ffffff"), "line-width": 9 },
  });
  map.addLayer({
    id: LINE,
    type: "line",
    source: SOURCE,
    layout: round,
    paint: { "line-color": token("--cobalt", "#2e5aa7"), "line-width": 5 },
  });
}
