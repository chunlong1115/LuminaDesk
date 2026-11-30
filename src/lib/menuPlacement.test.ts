import { describe, expect, it } from "vitest";
import { MENU_HEIGHT, MENU_WIDTH, placeMenu } from "./menuPlacement";

const VW = 1920;
const VH = 1080;

describe("placeMenu", () => {
  it("空间充足时以指针为左上角", () => {
    const p = placeMenu(800, 500, VW, VH);
    expect(p).toEqual({ left: 800, top: 500, above: false });
  });

  it("靠近右缘时左移，保证菜单完整可见", () => {
    const p = placeMenu(1900, 500, VW, VH);
    expect(p.left).toBe(VW - MENU_WIDTH - 8);
    expect(p.left + MENU_WIDTH).toBeLessThanOrEqual(VW);
  });

  it("下方空间不足时翻转到指针上方", () => {
    const p = placeMenu(800, 1000, VW, VH);
    expect(p.above).toBe(true);
    expect(p.top).toBe(1000 - MENU_HEIGHT);
    expect(p.top + MENU_HEIGHT).toBeLessThanOrEqual(1000);
  });

  it("翻转后仍不越过屏幕顶部", () => {
    const p = placeMenu(800, 100, VW, VH);
    // 100 + 162 + 8 <= 1080：空间足够，不翻转
    expect(p.above).toBe(false);
    // 视口很矮且指针靠下：向上展开，但仍留出上边距
    const tiny = placeMenu(800, 200, VW, 300);
    expect(tiny.above).toBe(true);
    expect(tiny.top).toBeGreaterThanOrEqual(8);
  });

  it("视口比菜单还窄时退化到左边距，不产生负坐标", () => {
    const p = placeMenu(500, 500, 120, 300);
    expect(p.left).toBe(8);
  });
});
