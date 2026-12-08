import { describe, expect, it } from "vitest";
import {
  DOCK_DEFAULT_ICON,
  DOCK_GAP,
  DOCK_PAD,
  dockActiveIndex,
  dockMagnify,
  dockSlotIndex,
} from "./dockMagnify";

describe("dockMagnify", () => {
  it("returns identity when disabled or pointer is outside", () => {
    expect(dockMagnify(null, 0)).toEqual({ scale: 1, dx: 0, lift: 0 });
    expect(dockMagnify(100, 0, DOCK_DEFAULT_ICON, false)).toEqual({
      scale: 1,
      dx: 0,
      lift: 0,
    });
  });

  it("peaks when pointer is at the icon center", () => {
    const icon = 44;
    const center = DOCK_PAD + 2 * (icon + DOCK_GAP) + icon / 2;
    const atCenter = dockMagnify(center, 2, icon);
    const offset = dockMagnify(center + 120, 2, icon);
    expect(atCenter.scale).toBeGreaterThan(1.5);
    expect(atCenter.dx).toBeCloseTo(0, 5);
    expect(offset.scale).toBeLessThan(atCenter.scale);
  });

  it("keeps center math aligned across icon sizes", () => {
    for (const icon of [40, 44, 48]) {
      const center = DOCK_PAD + 1 * (icon + DOCK_GAP) + icon / 2;
      expect(dockMagnify(center, 1, icon).scale).toBeGreaterThan(1.5);
    }
  });
});

describe("dockActiveIndex", () => {
  it("maps pointer to nearest icon for each size", () => {
    for (const icon of [40, 44, 48]) {
      const center = DOCK_PAD + 3 * (icon + DOCK_GAP) + icon / 2;
      expect(dockActiveIndex(center, 6, icon)).toBe(3);
    }
  });

  it("clamps to valid range and handles empty list", () => {
    expect(dockActiveIndex(0, 0)).toBeNull();
    expect(dockActiveIndex(null, 6)).toBeNull();
    expect(dockActiveIndex(-999, 6)).toBe(0);
    expect(dockActiveIndex(99999, 6)).toBe(5);
  });
});

describe("dockSlotIndex", () => {
  it("maps drop position for each size", () => {
    for (const icon of [40, 44, 48]) {
      const x = 100 + DOCK_PAD + 4 * (icon + DOCK_GAP) + 1;
      expect(dockSlotIndex(x, 100, 8, icon)).toBe(4);
    }
  });

  it("clamps to 0..count-1", () => {
    expect(dockSlotIndex(-999, 0, 5)).toBe(0);
    expect(dockSlotIndex(99999, 0, 5)).toBe(4);
    expect(dockSlotIndex(10, 0, 0)).toBe(0);
  });
});
