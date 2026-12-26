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
import { setRouteLine } from "../routeLine";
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
  /** A route to draw, as the routing provider's path; null draws none. */
  route: LatLng[] | null;
  /** The device's position once the user has shared it. */
  userLocation: LatLng | null;
  /** Extra buttons, stacked with the map's own controls. */
  controls?: ReactNode;
  /**
   * Trip mode: keep the view on the moving position instead of re-framing the
   * pins and route each time they change.
   */
  follow?: boolean;
  /**
   * The 3D drive is moving the camera: no flyTo or fitBounds from here at all
   * (pins, the route and the position still draw), so the two never fight.
   */
  cameraLocked?: boolean;
}

export function MapView(props: Props) {
  const { mapRef, panelRef, pins, route, selectedKey, onSelect, userLocation, controls } = props;
  const follow = props.follow ?? false;
  const locked = props.cameraLocked ?? false;
  const containerRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef(new Map<string, { marker: Marker; el: HTMLElement }>());
  const youAreHereRef = useRef<Marker | null>(null);
  const [slot] = useState(() => new ControlSlot());
  // Sources and layers can only be added once the style has loaded.
  const [styleLoaded, setStyleLoaded] = useState(false);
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
    if (locked) return;
    map.flyTo({
      center: at,
      zoom: Math.max(map.getZoom(), config.map.focusZoom),
      padding: viewPadding(...measure(panelRef.current)),
    });
  }, [userLocation, mapRef, panelRef, locked]);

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

    if (follow || locked) return;
    const padding = viewPadding(...measure(panelRef.current));
    if (pins.length === 1) {
      const { lng, lat } = pins[0]!.place;
      map.flyTo({ center: [lng, lat], zoom: config.map.focusZoom, padding });
    } else if (pins.length > 1) {
      const bounds = new LngLatBounds();
      pins.forEach((p) => bounds.extend([p.place.lng, p.place.lat]));
      map.fitBounds(bounds, { padding, maxZoom: config.map.focusZoom });
    }
  }, [pins, mapRef, panelRef, follow, locked]);

  // Draw the route and frame all of it (after the pins effect, so this framing wins).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleLoaded) return;
    setRouteLine(map, route);
    if (follow || locked || !route || route.length < 2) return;
    const bounds = new LngLatBounds();
    route.forEach((p) => bounds.extend([p.lng, p.lat]));
    map.fitBounds(bounds, { padding: viewPadding(...measure(panelRef.current)) });
  }, [route, styleLoaded, mapRef, panelRef, follow, locked]);

  // Highlight and fly to the selected pin.
  useEffect(() => {
    markersRef.current.forEach(({ el }, key) => {
      el.classList.toggle("is-selected", key === selectedKey);
    });
    const selected = selectedKey ? markersRef.current.get(selectedKey) : undefined;
    const map = mapRef.current;
    if (!selected || !map || locked) return;
    map.flyTo({
      center: selected.marker.getLngLat(),
      zoom: Math.max(map.getZoom(), config.map.focusZoom),
      padding: viewPadding(...measure(panelRef.current)),
    });
  }, [selectedKey, pins, mapRef, panelRef, locked]);

  return (
    <>
      <div ref={containerRef} className="map" />
      {controls && createPortal(controls, slot.element)}
    </>
  );
}
