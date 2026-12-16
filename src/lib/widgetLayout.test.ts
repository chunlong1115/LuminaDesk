import { describe, expect, it } from "vitest";
import {
  CAPSULE_H,
  MAX_BOX_SIZE,
  MIN_BOX_H,
  MIN_BOX_W,
  WIDGET_GAP,
  capsuleWidth,
  clampWidgetSize,
  defaultWidgetSize,
  findFreeSpot,
  limitResizeToFree,
  type LayoutRect,
  placeWidgetAt,
  rectsOverlap,
  resolveWidgetOverlaps,
  separateMove,
  widgetOuterSize,
  WIDGET_TITLES,
} from "./widgetLayout";

describe("defaultWidgetSize", () => {
  it("与 Rust 默认尺寸一致", () => {
    expect(defaultWidgetSize("clock")).toEqual({ w: 200, h: 96 });
    expect(defaultWidgetSize("date")).toEqual({ w: 300, h: 360 });
    expect(defaultWidgetSize("cpuMem")).toEqual({ w: 240, h: 160 });
    expect(defaultWidgetSize("notes")).toEqual({ w: 300, h: 240 });
    expect(defaultWidgetSize("todo")).toEqual({ w: 280, h: 360 });
    expect(defaultWidgetSize("music")).toEqual({ w: 280, h: 176 });
    expect(defaultWidgetSize("weather")).toEqual({ w: 280, h: 220 });
  });
});

describe("widgetOuterSize", () => {
  it("展开态使用持久化尺寸", () => {
    expect(widgetOuterSize("todo", 320, 400, false)).toEqual({ w: 320, h: 400 });
  });

  it("折叠态锁高 42 并收敛到胶囊宽", () => {
    expect(widgetOuterSize("todo", 320, 400, true)).toEqual({
      w: capsuleWidth("todo"),
      h: CAPSULE_H,
    });
    expect(widgetOuterSize("clock", 320, 400, true)).toEqual({
      w: capsuleWidth("clock"),
      h: CAPSULE_H,
    });
  });
});

describe("clampWidgetSize", () => {
  it("下限/上限/取整", () => {
    expect(clampWidgetSize(10, 10)).toEqual({ w: MIN_BOX_W, h: MIN_BOX_H });
    expect(clampWidgetSize(99_999, 99_999)).toEqual({
      w: MAX_BOX_SIZE,
      h: MAX_BOX_SIZE,
    });
    expect(clampWidgetSize(220.6, 159.4)).toEqual({ w: 221, h: 159 });
  });
});

describe("WIDGET_TITLES", () => {
  it("七种组件都有标题", () => {
    expect(Object.keys(WIDGET_TITLES).sort()).toEqual([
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

describe("placeWidgetAt", () => {
  it("正常落点按指针位置取整", () => {
    expect(placeWidgetAt(120.4, 88.6, 200, 96, 1920, 1032)).toEqual({ x: 120, y: 89 });
  });

  it("右下越界时收回视口内（保留 8px 边距）", () => {
    expect(placeWidgetAt(1900, 1020, 200, 96, 1920, 1032)).toEqual({
      x: 1712,
      y: 928,
    });
  });

  it("负坐标夹到边距", () => {
    expect(placeWidgetAt(-40, -10, 200, 96, 1920, 1032)).toEqual({ x: 8, y: 8 });
  });

  it("视口比组件还小时不产生负坐标", () => {
    const p = placeWidgetAt(10, 10, 400, 400, 300, 300);
    expect(p).toEqual({ x: 8, y: 8 });
  });
});

describe("rectsOverlap", () => {
  it("相交/分离判定", () => {
    expect(rectsOverlap({ x: 0, y: 0, w: 100, h: 100 }, { x: 90, y: 90, w: 100, h: 100 })).toBe(true);
    expect(rectsOverlap({ x: 0, y: 0, w: 100, h: 100 }, { x: 100, y: 0, w: 100, h: 100 })).toBe(false);
    expect(
      rectsOverlap({ x: 0, y: 0, w: 100, h: 100 }, { x: 104, y: 0, w: 100, h: 100 }, WIDGET_GAP),
    ).toBe(true);
  });
});

describe("findFreeSpot", () => {
  it("优先位置空闲时直接返回", () => {
    expect(findFreeSpot([], 200, 96, 1536, 816, { x: 100, y: 100 })).toEqual({ x: 100, y: 100 });
  });

  it("优先位置被占用时寻找最近空位且不重叠", () => {
    const first: LayoutRect = { x: 100, y: 100, w: 280, h: 176 };
    const occupied: LayoutRect[] = [first];
    const pos = findFreeSpot(occupied, 280, 176, 1536, 816, { x: 100, y: 100 });
    expect(rectsOverlap({ ...pos, w: 280, h: 176 }, first, WIDGET_GAP)).toBe(false);
    expect(pos.x + 280).toBeLessThanOrEqual(1536);
    expect(pos.y + 176).toBeLessThanOrEqual(816);
  });
});

describe("separateMove", () => {
  const others = [{ x: 300, y: 300, w: 200, h: 100 }];

  it("不重叠时保持候选位置", () => {
    expect(separateMove({ x: 20, y: 20, w: 100, h: 80 }, { x: 0, y: 0 }, others)).toEqual({
      x: 20,
      y: 20,
    });
  });

  it("重叠时沿单轴滑动避让", () => {
    expect(separateMove({ x: 280, y: 320, w: 100, h: 80 }, { x: 100, y: 320 }, others)).toEqual({
      x: 100,
      y: 320,
    });
    expect(separateMove({ x: 320, y: 280, w: 100, h: 80 }, { x: 320, y: 100 }, others)).toEqual({
      x: 320,
      y: 100,
    });
  });

  it("两轴都被挡住时停在上一合法位置", () => {
    const blocked = [
      ...others,
      { x: 320, y: 120, w: 100, h: 100 },
      { x: 100, y: 320, w: 100, h: 100 },
    ];
    expect(separateMove({ x: 320, y: 320, w: 100, h: 80 }, { x: 100, y: 100 }, blocked)).toEqual({
      x: 100,
      y: 100,
    });
  });
});

describe("limitResizeToFree", () => {
  it("按右侧/下方障碍物截断尺寸", () => {
    const others = [{ x: 400, y: 100, w: 200, h: 200 }];
    const lim = limitResizeToFree(100, 100, 500, 500, others);
    expect(lim.w).toBe(400 - 100 - WIDGET_GAP);
  });

  it("无遮挡时保持请求尺寸", () => {
    expect(limitResizeToFree(0, 0, 200, 120, [])).toEqual({ w: 200, h: 120 });
  });
});

describe("resolveWidgetOverlaps", () => {
  const base = { collapsed: false, locked: false };

  it("重叠组件迁移到空位，无重叠时原样返回", () => {
    const widgets = [
      { ...base, id: "a", kind: "date" as const, x: 100, y: 100, w: 300, h: 360 },
      { ...base, id: "b", kind: "weather" as const, x: 120, y: 120, w: 280, h: 220 },
    ];
    const out = resolveWidgetOverlaps(widgets, 1536, 816);
    const a = out.find((w) => w.id === "a")!;
    const b = out.find((w) => w.id === "b")!;
    expect(rectsOverlap(a, b, WIDGET_GAP)).toBe(false);
    expect(a.x).toBe(100);
    expect(a.y).toBe(100);
  });

  it("锁定组件优先保持原位", () => {
    const widgets = [
      { ...base, id: "a", kind: "date" as const, x: 100, y: 100, w: 300, h: 360 },
      { ...base, id: "b", kind: "weather" as const, x: 120, y: 120, w: 280, h: 220, locked: true },
    ];
    const out = resolveWidgetOverlaps(widgets, 1536, 816);
    const a = out.find((w) => w.id === "a")!;
    const b = out.find((w) => w.id === "b")!;
    expect(b.x).toBe(120);
    expect(b.y).toBe(120);
    expect(rectsOverlap(a, b, WIDGET_GAP)).toBe(false);
  });
});
