import { describe, expect, it } from "vitest";
import {
  CAPSULE_H,
  MAX_BOX_SIZE,
  MIN_BOX_H,
  MIN_BOX_W,
  capsuleWidth,
  clampWidgetSize,
  defaultWidgetSize,
  placeWidgetAt,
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
  it("六种组件都有标题", () => {
    expect(Object.keys(WIDGET_TITLES).sort()).toEqual([
      "clock",
      "cpuMem",
      "date",
      "music",
      "notes",
      "todo",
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
