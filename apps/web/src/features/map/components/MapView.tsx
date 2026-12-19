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
import { useEffect, useRef, type RefObject } from "react";
import { config } from "@/config/env";
import type { Pin } from "@/features/places/pins";
import { createPinElement } from "../markers";
import { isBottomSheet, measure, viewPadding } from "../padding";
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
}

export function MapView({ mapRef, panelRef, pins, selectedKey, onSelect }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef(new Map<string, { marker: Marker; el: HTMLElement }>());
  const onSelectRef = useRef(onSelect);
  useEffect(() => {
    onSelectRef.current = onSelect;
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
    map.addControl(new AttributionControl({ compact: true }), sheet ? "top-left" : "bottom-right");
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [mapRef, panelRef]);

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

    const padding = viewPadding(...measure(panelRef.current));
    if (pins.length === 1) {
      const { lng, lat } = pins[0]!.place;
      map.flyTo({ center: [lng, lat], zoom: config.map.focusZoom, padding });
    } else if (pins.length > 1) {
      const bounds = new LngLatBounds();
      pins.forEach((p) => bounds.extend([p.place.lng, p.place.lat]));
      map.fitBounds(bounds, { padding, maxZoom: config.map.focusZoom });
    }
  }, [pins, mapRef, panelRef]);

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

  return <div ref={containerRef} className="map" />;
}
