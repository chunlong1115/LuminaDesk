import { describe, expect, it } from "vitest";
import type { GroupEntry } from "./ipc";
import { GROUP_GAP, groupRects, resolveGroupOverlaps } from "./groupLayout";
import { rectsOverlap, type LayoutRect } from "./widgetLayout";

function group(id: string, x: number, y: number, extra?: Partial<GroupEntry>): GroupEntry {
  return {
    id,
    name: id,
    x,
    y,
    w: 320,
    h: 380,
    locked: false,
    item_paths: [],
    display_id: "primary",
    ...extra,
  };
}

describe("groupLayout", () => {
  it("groupRects 排除指定分组", () => {
    const groups = [group("a", 0, 0), group("b", 400, 0)];
    expect(groupRects(groups, "a")).toEqual([{ x: 400, y: 0, w: 320, h: 380 }]);
  });

  it("resolveGroupOverlaps 将重叠分组迁移到空位并保持间距", () => {
    const a = group("a", 48, 72);
    const b = group("b", 48, 72);
    const out = resolveGroupOverlaps([a, b], 1536, 816);
    const outA = out[0]!;
    const outB = out[1]!;
    expect(outA).toBe(a);
    expect(rectsOverlap(outA, outB, GROUP_GAP)).toBe(false);
    expect(rectsOverlap(outA, outB, 0)).toBe(false);
    for (const g of out) {
      expect(g.x).toBeGreaterThanOrEqual(0);
      expect(g.y).toBeGreaterThanOrEqual(0);
      expect(g.x + g.w).toBeLessThanOrEqual(1536);
      expect(g.y + g.h).toBeLessThanOrEqual(816);
    }
  });

  it("resolveGroupOverlaps 保持锁定分组不动，其它分组避让", () => {
    const locked = group("a", 48, 72, { locked: true });
    const free = group("b", 100, 100);
    const out = resolveGroupOverlaps([locked, free], 1536, 816);
    expect(out[0]).toEqual(locked);
    expect(rectsOverlap(out[0]!, out[1]!, GROUP_GAP)).toBe(false);
  });

  it("resolveGroupOverlaps 同时避让小组件占位", () => {
    const groups = [group("a", 48, 72)];
    const extras: LayoutRect[] = [{ x: 48, y: 72, w: 300, h: 200 }];
    const out = resolveGroupOverlaps(groups, 1536, 816, extras);
    expect(rectsOverlap(out[0]!, extras[0]!, GROUP_GAP)).toBe(false);
  });

  it("resolveGroupOverlaps 对已合法布局保持原对象", () => {
    const a = group("a", 48, 72);
    const b = group("b", 440, 72);
    const extras: LayoutRect[] = [{ x: 1200, y: 500, w: 200, h: 96 }];
    const out = resolveGroupOverlaps([a, b], 1536, 816, extras);
    expect(out[0]).toBe(a);
    expect(out[1]).toBe(b);
  });
});
