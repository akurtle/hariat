import type { PaddingOptions } from "maplibre-gl";

/** Breathing room between pins and the edges of the visible map. */
export const EDGE_GAP_PX = 48;
/** More at the top: a pin stands above its point, and must clear the top bar too. */
export const TOP_GAP_PX = 100;

interface Box {
  top: number;
  right: number;
  width: number;
}
interface Viewport {
  width: number;
  height: number;
}

/** The panel is a bottom sheet when it spans most of the screen width (phones). */
export function isBottomSheet(panel: Box | null, viewport: Viewport): boolean {
  return panel !== null && panel.width > viewport.width / 2;
}

/** Map padding that keeps pins clear of the chat panel, wherever the stylesheet puts it. */
export function viewPadding(panel: Box | null, viewport: Viewport): PaddingOptions {
  const pad = { top: TOP_GAP_PX, right: EDGE_GAP_PX, bottom: EDGE_GAP_PX, left: EDGE_GAP_PX };
  if (!panel) return pad;
  return isBottomSheet(panel, viewport)
    ? { ...pad, bottom: viewport.height - panel.top + EDGE_GAP_PX }
    : { ...pad, left: panel.right + EDGE_GAP_PX };
}

/** Reads the live layout for the functions above. */
export function measure(panel: HTMLElement | null): [Box | null, Viewport] {
  return [
    panel?.getBoundingClientRect() ?? null,
    { width: window.innerWidth, height: window.innerHeight },
  ];
}
