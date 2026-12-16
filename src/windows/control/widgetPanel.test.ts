import { describe, expect, it } from "vitest";
import { newWidgetId, nextWidgetPos, parsePos, WIDGET_KIND_LABELS } from "./widgetPanel";

describe("WIDGET_KIND_LABELS 类型覆盖", () => {
  it("七种组件齐备（独立频谱组件已移除）", () => {
    expect(Object.keys(WIDGET_KIND_LABELS).sort()).toEqual([
      "clock",
      "cpuMem",
      "date",
      "music",
      "notes",
      "todo",
      "weather",
    ]);
  });
});

describe("nextWidgetPos 新增位置", () => {
  it("空列表从原点开始", () => {
    expect(nextWidgetPos([])).toEqual({ x: 100, y: 100 });
  });

  it("避开已有组件，返回不重叠落点", () => {
    const list = Array.from({ length: 7 }, (_, i) => ({
      id: `w${i}`,
      kind: "clock" as const,
      x: 0,
      y: 0,
      w: 200,
      h: 96,
      collapsed: false,
      locked: false,
    }));
    const pos = nextWidgetPos(list, { w: 280, h: 176 }, { vw: 1536, vh: 816 });
    // 不能落在已有组件包围盒（含 8px 间距）内
    const overlaps = list.some(
      (w) =>
        pos.x < w.x + w.w + 8 &&
        w.x < pos.x + 280 + 8 &&
        pos.y < w.y + w.h + 8 &&
        w.y < pos.y + 176 + 8,
    );
    expect(overlaps).toBe(false);
    expect(pos.x).toBeGreaterThanOrEqual(8);
    expect(pos.y).toBeGreaterThanOrEqual(8);
  });
});

describe("newWidgetId 唯一性", () => {
  it("含 kind 前缀且连续调用不冲突", () => {
    const a = newWidgetId("clock");
    const b = newWidgetId("clock");
    expect(a.startsWith("clock-")).toBe(true);
    expect(a).not.toBe(b);
  });
});

describe("parsePos 位置解析", () => {
  it("整数通过（含负数）", () => {
    expect(parsePos("300", 10)).toBe(300);
    expect(parsePos("-20", 10)).toBe(-20);
  });

  it("空白/非法/小数回退原值", () => {
    expect(parsePos("", 10)).toBe(10);
    expect(parsePos("  ", 10)).toBe(10);
    expect(parsePos("abc", 10)).toBe(10);
    expect(parsePos("3.5", 10)).toBe(10);
  });
});
