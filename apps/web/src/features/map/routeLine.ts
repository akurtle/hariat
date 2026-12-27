import type { LatLng } from "@hariat/shared";
import type {
  FilterSpecification,
  GeoJSONSource,
  MapLayerMouseEvent,
  MapLibreMap,
} from "maplibre-gl";

/** One route to draw: the chosen one bold, the others lighter and tappable. */
export interface MapRoute {
  path: LatLng[];
  selected: boolean;
  /** "+4 min · more traffic", shown on the map where the route is easiest to tell apart. */
  label?: string;
  labelAt?: LatLng;
}

const SOURCE = "route";
const ALT_CASING = "route-alt-casing";
const ALT_LINE = "route-alt-line";
/** Wide and invisible over the other routes, so they're easy to tap. */
const ALT_HIT = "route-alt-hit";
const CASING = "route-casing";
const LINE = "route-line";

/** Reads a colour from the design tokens (styles/tokens.css), so the line matches the UI. */
function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

export function toGeoJSON(routes: MapRoute[]) {
  return {
    type: "FeatureCollection" as const,
    features: routes.map((r, index) => ({
      type: "Feature" as const,
      properties: { index, selected: r.selected },
      geometry: { type: "LineString" as const, coordinates: r.path.map((p) => [p.lng, p.lat]) },
    })),
  };
}

const isSelected: FilterSpecification = ["==", ["get", "selected"], true];
const isOther: FilterSpecification = ["==", ["get", "selected"], false];

/**
 * Draws the routes with a white casing, the chosen one on top, or clears them when the
 * list is empty. Every point comes from the routing provider's polyline. onSelect hears
 * the index of a route that was tapped. Call only once the map's style has loaded.
 */
export function setRouteLines(
  map: MapLibreMap,
  routes: MapRoute[],
  onSelect: (index: number) => void,
): void {
  const data = toGeoJSON(routes);
  const source = map.getSource<GeoJSONSource>(SOURCE);
  if (source) {
    source.setData(data);
    return;
  }
  map.addSource(SOURCE, { type: "geojson", data });
  const round = { "line-join": "round", "line-cap": "round" } as const;
  const paper = token("--paper", "#ffffff");
  map.addLayer({
    id: ALT_CASING,
    type: "line",
    source: SOURCE,
    filter: isOther,
    layout: round,
    paint: { "line-color": paper, "line-width": 8 },
  });
  map.addLayer({
    id: ALT_LINE,
    type: "line",
    source: SOURCE,
    filter: isOther,
    layout: round,
    paint: { "line-color": token("--route-alt", "#8aa0c6"), "line-width": 4.5 },
  });
  map.addLayer({
    id: ALT_HIT,
    type: "line",
    source: SOURCE,
    filter: isOther,
    layout: round,
    paint: { "line-color": paper, "line-width": 22, "line-opacity": 0 },
  });
  map.addLayer({
    id: CASING,
    type: "line",
    source: SOURCE,
    filter: isSelected,
    layout: round,
    paint: { "line-color": paper, "line-width": 9 },
  });
  map.addLayer({
    id: LINE,
    type: "line",
    source: SOURCE,
    filter: isSelected,
    layout: round,
    paint: { "line-color": token("--cobalt", "#2e5aa7"), "line-width": 5.5 },
  });
  map.on("click", ALT_HIT, (e: MapLayerMouseEvent) => {
    // Where routes share a road, a tap is on the chosen one: keep it.
    if (map.queryRenderedFeatures(e.point, { layers: [LINE] }).length > 0) return;
    const index = e.features?.[0]?.properties?.index;
    if (typeof index === "number") onSelect(index);
  });
  map.on("mouseenter", ALT_HIT, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", ALT_HIT, () => (map.getCanvas().style.cursor = ""));
}

/** The label of a route on the map, as a button: tapping it chooses the route. */
export function createRouteLabel(route: MapRoute, onClick: () => void): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = `route-label${route.selected ? " is-selected" : ""}`;
  el.textContent = route.label ?? "";
  el.setAttribute(
    "aria-label",
    `${route.selected ? "Chosen route" : "Choose route"}: ${route.label}`,
  );
  el.setAttribute("aria-pressed", String(route.selected));
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return el;
}
