import { describe, expect, it } from "vitest";
import { visibleRange, scrollIndexIntoView } from "./virtualList";

describe("visibleRange", () => {
  it("空列表", () => {
    expect(visibleRange(0, 340, 34, 0)).toEqual({ start: 0, end: 0, totalHeight: 0 });
  });

  it("顶部：从 0 开始并带 overscan", () => {
    const r = visibleRange(0, 340, 34, 1000);
    expect(r.start).toBe(0);
    // 可见 11 行 + 4 行 overscan
    expect(r.end).toBe(15);
    expect(r.totalHeight).toBe(34000);
  });

  it("中部：上下各多渲染 overscan 行", () => {
    const r = visibleRange(34 * 100, 340, 34, 1000);
    expect(r.start).toBe(96); // 100 - 4
    expect(r.end).toBe(115); // 100 + 11 + 4
  });

  it("底部：end 不超过总数", () => {
    const r = visibleRange(34 * 995, 340, 34, 1000);
    expect(r.end).toBe(1000);
    expect(r.start).toBe(991);
  });

  it("负滚动值按 0 处理", () => {
    expect(visibleRange(-50, 340, 34, 10).start).toBe(0);
  });

  it("自定义 overscan=0", () => {
    const r = visibleRange(34 * 10, 340, 34, 1000, 0);
    expect(r.start).toBe(10);
    expect(r.end).toBe(21);
  });
});

describe("scrollIndexIntoView", () => {
  it("已在视口内不动", () => {
    expect(scrollIndexIntoView(5, 0, 340, 34)).toBe(0);
  });

  it("目标在视口上方 → 顶到视口首行", () => {
    expect(scrollIndexIntoView(3, 340, 340, 34)).toBe(102);
  });

  it("目标在视口下方 → 底对齐视口末行", () => {
    expect(scrollIndexIntoView(15, 0, 340, 34)).toBe(34 * 16 - 340);
  });

  it("非法索引返回原滚动值", () => {
    expect(scrollIndexIntoView(-1, 100, 340, 34)).toBe(100);
  });
});
