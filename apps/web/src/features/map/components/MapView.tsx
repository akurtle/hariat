import {
  AttributionControl,
  LngLatBounds,
  MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { LatLng } from "@hariat/shared";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { config } from "@/config/env";
import type { Pin } from "@/features/places/pins";
import { ControlSlot, createYouAreHereElement } from "../controlSlot";
import { createPinElement } from "../markers";
import { isBottomSheet, measure, viewPadding } from "../padding";
import { createRouteLabel, setRouteLines, type MapRoute } from "../routeLine";
import "../map.css";

// MapLibre finds its worker relative to its own file, which Vite's dependency
// bundling moves. Point it at the real file instead.
setWorkerUrl(workerUrl);

interface Props {
  mapRef: RefObject<MapLibreMap | null>;
  /** The chat panel, measured so pins never sit underneath it. */
  panelRef: RefObject<HTMLElement | null>;
  pins: Pin[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  /** Routes to draw, as the routing provider's paths: the chosen one first in weight. */
  routes: MapRoute[];
  /** A route that was tapped (its index in routes); without it, routes can't be chosen. */
  onSelectRoute?: (index: number) => void;
  /** The device's position once the user has shared it. */
  userLocation: LatLng | null;
  /** Extra buttons, stacked with the map's own controls. */
  controls?: ReactNode;
  /**
   * Trip mode: keep the view on the moving position instead of re-framing the
   * pins and route each time they change.
   */
  follow?: boolean;
}

export function MapView(props: Props) {
  const { mapRef, panelRef, pins, routes, selectedKey, onSelect, userLocation, controls } = props;
  const follow = props.follow ?? false;
  const containerRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef(new Map<string, { marker: Marker; el: HTMLElement }>());
  const youAreHereRef = useRef<Marker | null>(null);
  const [slot] = useState(() => new ControlSlot());
  // Sources and layers can only be added once the style has loaded.
  const [styleLoaded, setStyleLoaded] = useState(false);
  const onSelectRef = useRef(onSelect);
  const onSelectRouteRef = useRef(props.onSelectRoute);
  const routeLabelsRef = useRef<Marker[]>([]);
  useEffect(() => {
    onSelectRef.current = onSelect;
    onSelectRouteRef.current = props.onSelectRoute;
  });

  // Create the map once.
  useEffect(() => {
    const map = new MapLibreMap({
      container: containerRef.current!,
      style: config.map.styleUrl,
      center: config.map.center,
      zoom: config.map.zoom,
      attributionControl: false,
    });
    // A bottom sheet covers the bottom edge, so the map credit (which must stay
    // visible) moves to the top, and pinch-zoom replaces the zoom buttons.
    const sheet = isBottomSheet(...measure(panelRef.current));
    if (!sheet) map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    map.addControl(slot, "top-right");
    map.addControl(new AttributionControl({ compact: true }), sheet ? "top-left" : "bottom-right");
    map.on("load", () => setStyleLoaded(true));
    mapRef.current = map;
    return () => {
      map.remove();
      setStyleLoaded(false);
      mapRef.current = null;
      youAreHereRef.current = null;
    };
  }, [mapRef, panelRef, slot]);

  // Show the device's position and bring it into view.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !userLocation) return;
    const at: [number, number] = [userLocation.lng, userLocation.lat];
    youAreHereRef.current ??= new Marker({ element: createYouAreHereElement() })
      .setLngLat(at)
      .addTo(map);
    youAreHereRef.current.setLngLat(at);
    map.flyTo({
      center: at,
      zoom: Math.max(map.getZoom(), config.map.focusZoom),
      padding: viewPadding(...measure(panelRef.current)),
    });
  }, [userLocation, mapRef, panelRef]);

  // Replace markers whenever the result set changes, then frame them.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = markersRef.current;
    markers.forEach(({ marker }) => marker.remove());
    markers.clear();

    for (const pin of pins) {
      const el = createPinElement(pin, () => onSelectRef.current(pin.key));
      const marker = new Marker({ element: el, anchor: "bottom" })
        .setLngLat([pin.place.lng, pin.place.lat])
        .addTo(map);
      markers.set(pin.key, { marker, el });
    }

    if (follow) return;
    const padding = viewPadding(...measure(panelRef.current));
    if (pins.length === 1) {
      const { lng, lat } = pins[0]!.place;
      map.flyTo({ center: [lng, lat], zoom: config.map.focusZoom, padding });
    } else if (pins.length > 1) {
      const bounds = new LngLatBounds();
      pins.forEach((p) => bounds.extend([p.place.lng, p.place.lat]));
      map.fitBounds(bounds, { padding, maxZoom: config.map.focusZoom });
    }
  }, [pins, mapRef, panelRef, follow]);

  // Draw the routes, label them, and frame all of them (after the pins effect, so this
  // framing wins). Choosing another route redraws without moving the map.
  const framedRef = useRef<LatLng[][]>([]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    const paths = routes.map((r) => r.path);
    setRouteLines(map, routes, (i) => onSelectRouteRef.current?.(i));
    routeLabelsRef.current.forEach((m) => m.remove());
    routeLabelsRef.current = routes.flatMap((r, i) => {
      if (!r.label || !r.labelAt || routes.length < 2) return [];
      const el = createRouteLabel(r, () => onSelectRouteRef.current?.(i));
      return [new Marker({ element: el }).setLngLat([r.labelAt.lng, r.labelAt.lat]).addTo(map)];
    });
    const samePaths =
      framedRef.current.length === paths.length &&
      framedRef.current.every((p, i) => p === paths[i]);
    framedRef.current = paths;
    if (follow || samePaths || paths.every((p) => p.length < 2)) return;
    const bounds = new LngLatBounds();
    paths.forEach((path) => path.forEach((p) => bounds.extend([p.lng, p.lat])));
    map.fitBounds(bounds, { padding: viewPadding(...measure(panelRef.current)) });
  }, [routes, styleLoaded, mapRef, panelRef, follow]);

  // Highlight and fly to the selected pin.
  useEffect(() => {
    markersRef.current.forEach(({ el }, key) => {
      el.classList.toggle("is-selected", key === selectedKey);
    });
    const selected = selectedKey ? markersRef.current.get(selectedKey) : undefined;
    const map = mapRef.current;
    if (!selected || !map) return;
    map.flyTo({
      center: selected.marker.getLngLat(),
      zoom: Math.max(map.getZoom(), config.map.focusZoom),
      padding: viewPadding(...measure(panelRef.current)),
    });
  }, [selectedKey, pins, mapRef, panelRef]);

  return (
    <>
      <div ref={containerRef} className="map" />
      {controls && createPortal(controls, slot.element)}
    </>
  );
}
