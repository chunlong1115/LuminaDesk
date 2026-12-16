import { describe, expect, it } from "vitest";
import { clampBox, clampPosition } from "./clamp";

describe("clampPosition", () => {
  it("视口内位置保持不变", () => {
    expect(clampPosition(1200, 340, 264, 320, 1536, 864)).toEqual({ x: 1200, y: 340 });
  });

  it("超出右/下缘 → 收回视口（贴边）", () => {
    expect(clampPosition(1400, 700, 264, 320, 1536, 864)).toEqual({ x: 1272, y: 544 });
  });

  it("负坐标 → 归零", () => {
    expect(clampPosition(-40, -8, 200, 160, 1536, 864)).toEqual({ x: 0, y: 0 });
  });

  it("元素大于视口 → 贴齐左上", () => {
    expect(clampPosition(300, 200, 2000, 1000, 1536, 864)).toEqual({ x: 0, y: 0 });
  });

  it("非整数坐标四舍五入后夹取", () => {
    expect(clampPosition(1520.6, 340.4, 264, 320, 1536, 864)).toEqual({ x: 1272, y: 340 });
  });
});

describe("clampBox", () => {
  it("完全在视口内时不做改动", () => {
    expect(clampBox(232, 40, 441, 176, 1536, 864)).toEqual({ x: 232, y: 40, w: 441, h: 176 });
  });

  it("高度超过工作区（整屏高收纳箱）→ 收缩到视口高度，右下角手柄回到窗口内", () => {
    expect(clampBox(0, 0, 220, 1080, 1920, 1040)).toEqual({ x: 0, y: 0, w: 220, h: 1040 });
  });

  it("尺寸与坐标同时越界 → 先收缩尺寸再收回坐标", () => {
    expect(clampBox(1400, 700, 400, 500, 1536, 864)).toEqual({
      x: 1136,
      y: 364,
      w: 400,
      h: 500,
    });
  });

  it("负坐标 → 归零，尺寸四舍五入", () => {
    expect(clampBox(-12.4, -8.6, 320.6, 380.4, 1536, 864)).toEqual({
      x: 0,
      y: 0,
      w: 321,
      h: 380,
    });
  });
});
