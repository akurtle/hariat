import {
  AttributionControl,
  LngLatBounds,
  MapLibreMap,
  Marker,
  NavigationControl,
  setWorkerUrl,
  type PaddingOptions,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { useEffect, useRef, type RefObject } from "react";
import { config } from "./config";
import type { Pin } from "./pins";

// MapLibre finds its worker relative to its own file, which Vite's dependency
// bundling moves. Point it at the real file instead.
setWorkerUrl(workerUrl);

/** Breathing room between pins and the edges of the visible map. */
const EDGE_GAP_PX = 48;

/** The panel is a bottom sheet when it spans most of the screen width (phones). */
function isBottomSheet(panel: HTMLElement | null): boolean {
  if (!panel) return false;
  return panel.getBoundingClientRect().width > window.innerWidth / 2;
}

/** Keep pins clear of the chat panel, wherever the stylesheet puts it. */
function viewPadding(panel: HTMLElement | null): PaddingOptions {
  const pad = { top: EDGE_GAP_PX, right: EDGE_GAP_PX, bottom: EDGE_GAP_PX, left: EDGE_GAP_PX };
  if (!panel) return pad;
  const r = panel.getBoundingClientRect();
  return isBottomSheet(panel)
    ? { ...pad, bottom: window.innerHeight - r.top + EDGE_GAP_PX }
    : { ...pad, left: r.right + EDGE_GAP_PX };
}

interface Props {
  mapRef: RefObject<MapLibreMap | null>;
  panelRef: RefObject<HTMLElement | null>;
  pins: Pin[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
}

export function MapView({ mapRef, panelRef, pins, selectedKey, onSelect }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef(new Map<string, { marker: Marker; el: HTMLElement }>());
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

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
    const sheet = isBottomSheet(panelRef.current);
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
      const el = document.createElement("button");
      el.type = "button";
      el.className = "pin";
      el.style.setProperty("--pin", pin.color);
      el.setAttribute("aria-label", `${pin.letter}: ${pin.place.name}`);
      el.innerHTML = `<span class="pin__head"><span class="pin__letter"></span></span><span class="pin__label"></span>`;
      el.querySelector(".pin__letter")!.textContent = pin.letter;
      el.querySelector(".pin__label")!.textContent = pin.place.name;
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        onSelectRef.current(pin.key);
      });
      const marker = new Marker({ element: el, anchor: "bottom" })
        .setLngLat([pin.place.lng, pin.place.lat])
        .addTo(map);
      markers.set(pin.key, { marker, el });
    }

    const padding = viewPadding(panelRef.current);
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
      padding: viewPadding(panelRef.current),
    });
  }, [selectedKey, pins, mapRef, panelRef]);

  return <div ref={containerRef} className="map" />;
}
