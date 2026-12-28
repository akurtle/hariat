import { describe, expect, it } from "vitest";
import { EDGE_GAP_PX, TOP_GAP_PX, isBottomSheet, viewPadding } from "./padding";

const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

describe("viewPadding", () => {
  it("clears a side panel on wide screens", () => {
    const panel = { top: 16, right: 416, width: 400 };
    expect(isBottomSheet(panel, desktop)).toBe(false);
    expect(viewPadding(panel, desktop)).toEqual({
      top: TOP_GAP_PX,
      right: EDGE_GAP_PX,
      bottom: EDGE_GAP_PX,
      left: 416 + EDGE_GAP_PX,
    });
  });

  it("clears a bottom sheet on phones", () => {
    const sheet = { top: 380, right: 382, width: 374 };
    expect(isBottomSheet(sheet, phone)).toBe(true);
    expect(viewPadding(sheet, phone).bottom).toBe(844 - 380 + EDGE_GAP_PX);
    expect(viewPadding(sheet, phone).left).toBe(EDGE_GAP_PX);
  });

  it("pads only the edges before the panel has rendered", () => {
    expect(viewPadding(null, desktop)).toEqual({
      top: TOP_GAP_PX,
      right: EDGE_GAP_PX,
      bottom: EDGE_GAP_PX,
      left: EDGE_GAP_PX,
    });
  });
});
