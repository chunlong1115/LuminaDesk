import { describe, expect, it } from "vitest";
import {
  PREVIEW_MAX_WINDOWS,
  limitPreviewWindows,
  previewPanelWidth,
} from "./windowPreview";

describe("previewPanelWidth", () => {
  it("单张卡片 = 卡片宽 + 左右内边距", () => {
    expect(previewPanelWidth(1)).toBe(240);
  });

  it("多张卡片按间距累加", () => {
    // 2 × 220 + 1 × 10 + 2 × 10
    expect(previewPanelWidth(2)).toBe(470);
    // 3 × 220 + 2 × 10 + 2 × 10
    expect(previewPanelWidth(3)).toBe(700);
  });

  it("超过上限按上限宽度计", () => {
    // 6 × 220 + 5 × 10 + 2 × 10
    expect(previewPanelWidth(PREVIEW_MAX_WINDOWS)).toBe(1390);
    expect(previewPanelWidth(20)).toBe(1390);
  });

  it("0 或负数返回 0", () => {
    expect(previewPanelWidth(0)).toBe(0);
    expect(previewPanelWidth(-3)).toBe(0);
  });
});

describe("limitPreviewWindows", () => {
  const make = (n: number) => Array.from({ length: n }, (_, i) => i);

  it("超过上限截断且保持顺序", () => {
    expect(limitPreviewWindows(make(9))).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("未超过上限时全部保留", () => {
    expect(limitPreviewWindows(make(3))).toEqual([0, 1, 2]);
  });

  it("空列表安全", () => {
    expect(limitPreviewWindows([])).toEqual([]);
  });

  it("不修改入参数组", () => {
    const input = make(8);
    limitPreviewWindows(input);
    expect(input).toHaveLength(8);
  });
});
