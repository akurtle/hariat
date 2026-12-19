import type { IControl } from "maplibre-gl";

/**
 * An empty MapLibre control. React renders into `element` through a portal, so
 * custom buttons stack with the built-in controls instead of being positioned by hand.
 */
export class ControlSlot implements IControl {
  readonly element = document.createElement("div");

  constructor() {
    this.element.className = "maplibregl-ctrl maplibregl-ctrl-group";
  }

  onAdd(): HTMLElement {
    return this.element;
  }

  onRemove(): void {
    this.element.remove();
  }
}

/** Marker element for the device's position. */
export function createYouAreHereElement(): HTMLElement {
  const el = document.createElement("div");
  el.className = "you-are-here";
  el.setAttribute("role", "img");
  el.setAttribute("aria-label", "Your location");
  return el;
}
