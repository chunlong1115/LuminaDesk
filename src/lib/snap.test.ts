import { describe, expect, it } from "vitest";
import { SNAP_GRID, snapMove, snapTargets, toGrid, type Box } from "./snap";
import type { WidgetConfig } from "./ipc";

const box = (x: number, y: number, w = 100, h = 50): Box => ({ x, y, w, h });

describe("toGrid 网格取整", () => {
  it("就近到 8 的倍数", () => {
    expect(SNAP_GRID).toBe(8);
    expect(toGrid(11)).toBe(8);
    expect(toGrid(13)).toBe(16);
    expect(toGrid(0)).toBe(0);
  });
});

describe("snapMove 屏幕边缘吸附", () => {
  it("靠近左/上边缘吸附为 0", () => {
    expect(snapMove(box(3, 4), [], 500, 300)).toEqual({ x: 0, y: 0 });
  });

  it("靠近右/下边缘吸附为视口减尺寸", () => {
    expect(snapMove(box(397, 247), [], 500, 300)).toEqual({ x: 400, y: 250 });
  });

  it("超出视口被夹回", () => {
    expect(snapMove(box(600, -30), [], 500, 300)).toEqual({ x: 400, y: 0 });
  });
});

describe("snapMove 组件间吸附", () => {
  const other = box(100, 40, 160, 100);

  it("左边缘对齐", () => {
    expect(snapMove(box(96, 200), [other], 600, 400).x).toBe(100);
  });

  it("右边缘对齐（与其它组件同宽对齐）", () => {
    expect(snapMove(box(157, 200), [other], 600, 400).x).toBe(160);
  });

  it("相邻贴合（贴到右外侧）", () => {
    expect(snapMove(box(264, 200), [other], 600, 400).x).toBe(260);
  });

  it("上边缘对齐", () => {
    expect(snapMove(box(300, 37), [other], 600, 400).y).toBe(40);
  });
});

describe("snapMove 网格兜底", () => {
  it("无邻近目标时落到 8px 网格", () => {
    expect(snapMove(box(47, 103), [], 600, 400)).toEqual({ x: 48, y: 104 });
  });

  it("超出阈值不吸附（仍走网格）", () => {
    // 距左侧 0 有 3px？不：x=3 会吸附；用 x=20 验证不贴其它组件
    expect(snapMove(box(20, 200), [box(100, 40, 160, 100)], 600, 400).x).toBe(24);
  });
});

describe("snapTargets 目标收集", () => {
  const cfg = (id: string, kind: WidgetConfig["kind"], x: number, y: number): WidgetConfig => ({
    id,
    kind,
    x,
    y,
    w: 200,
    h: 100,
    collapsed: false,
    locked: false,
  });

  it("排除自身与便签，折叠组件用胶囊尺寸", () => {
    const list = [
      cfg("clock", "clock", 10, 20),
      cfg("todo", "todo", 300, 20),
      cfg("notes", "notes", 500, 20),
    ];
    list[1]!.collapsed = true;
    const out = snapTargets(list, "clock");
    expect(out).toHaveLength(1);
    expect(out[0]!.x).toBe(300);
    expect(out[0]!.w).toBe(272); // 待办胶囊宽度
    expect(out[0]!.h).toBe(42);
  });
});
