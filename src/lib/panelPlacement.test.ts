import { describe, expect, it } from "vitest";
import { PANEL_MAX_HEIGHT, PANEL_WIDTH, placePanel } from "./panelPlacement";

describe("placePanel", () => {
  it("屏幕中间不偏移、向上展开", () => {
    const p = placePanel(900, 900, 1920);
    expect(p.x).toBe(900);
    expect(p.below).toBe(false);
  });

  it("靠近左边缘时把面板中心往右推，完整显示", () => {
    const p = placePanel(10, 900, 1920);
    expect(p.x).toBe(8 + PANEL_WIDTH / 2);
    expect(p.x - PANEL_WIDTH / 2).toBeGreaterThanOrEqual(8);
  });

  it("靠近右边缘时把面板中心往左推", () => {
    const p = placePanel(1910, 900, 1920);
    expect(p.x + PANEL_WIDTH / 2).toBeLessThanOrEqual(1920 - 8);
  });

  it("上方空间不足时改为向下弹出", () => {
    expect(placePanel(900, 100, 1920).below).toBe(true);
    expect(placePanel(900, PANEL_MAX_HEIGHT + 40, 1920).below).toBe(false);
  });

  it("视口比面板窄时退化为左对齐，中心不越界", () => {
    const p = placePanel(100, 900, 200);
    expect(p.x).toBe(8 + PANEL_WIDTH / 2);
  });
});
