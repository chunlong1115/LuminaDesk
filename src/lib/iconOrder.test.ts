import { describe, expect, it } from "vitest";
import { gridDropIndex, itemsInOrder, moveTo, orderItems } from "./iconOrder";

const it1 = (path: string, name: string) => ({ path, name });

describe("orderItems 显式顺序优先", () => {
  it("按顺序表排序，未列出的按名称追加", () => {
    const list = [it1("c", "c.txt"), it1("a", "a.txt"), it1("b", "b.txt"), it1("d", "d.txt")];
    const out = orderItems(list, ["b", "a"]);
    expect(out.map((x) => x.path)).toEqual(["b", "a", "c", "d"]);
  });

  it("空顺序表回退为名称排序", () => {
    const list = [it1("b", "B"), it1("a", "a")];
    expect(orderItems(list, []).map((x) => x.path)).toEqual(["a", "b"]);
  });
});

describe("itemsInOrder 分组顺序映射", () => {
  it("按路径顺序输出并跳过失效路径", () => {
    const list = [it1("a", "a"), it1("b", "b")];
    expect(itemsInOrder(list, ["b", "gone", "a"]).map((x) => x.path)).toEqual(["b", "a"]);
    expect(itemsInOrder(list, [])).toEqual([]);
  });
});

describe("moveTo 插入位计算", () => {
  it("向后移动（源在目标之前索引 -1）", () => {
    expect(moveTo(["a", "b", "c", "d"], 0, 3)).toEqual(["b", "c", "a", "d"]);
  });

  it("向前移动", () => {
    expect(moveTo(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
  });

  it("移到末尾", () => {
    expect(moveTo(["a", "b", "c"], 0, 3)).toEqual(["b", "c", "a"]);
  });

  it("原位置无变化", () => {
    expect(moveTo(["a", "b", "c"], 1, 1)).toEqual(["a", "b", "c"]);
  });

  it("非法源索引返回拷贝", () => {
    expect(moveTo(["a"], 5, 0)).toEqual(["a"]);
  });

  it("负索引按行首处理", () => {
    expect(moveTo(["a", "b", "c"], 2, -10)).toEqual(["c", "a", "b"]);
  });

  it("越界索引按末尾处理", () => {
    expect(moveTo(["a", "b", "c"], 0, 99)).toEqual(["b", "c", "a"]);
  });
});

describe("gridDropIndex 多行网格插入位", () => {
  const cell = (left: number, top: number) => ({ left, top, width: 80, height: 84 });
  const rects = [
    cell(0, 0),
    cell(84, 0),
    cell(168, 0),
    cell(0, 90),
    cell(84, 90),
  ];

  it("空分组插入到首位", () => {
    expect(gridDropIndex([], 20, 20)).toBe(0);
  });

  it("按左右半区计算行首和行中", () => {
    expect(gridDropIndex(rects, 20, 20)).toBe(0);
    expect(gridDropIndex(rects, 60, 20)).toBe(1);
    expect(gridDropIndex(rects, 190, 20)).toBe(2);
  });

  it("行尾和右侧空白插入到该行末尾", () => {
    expect(gridDropIndex(rects, 230, 20)).toBe(3);
    expect(gridDropIndex(rects, 400, 20)).toBe(3);
    expect(gridDropIndex(rects, 150, 110)).toBe(5);
    expect(gridDropIndex(rects, 400, 110)).toBe(5);
  });

  it("首行上方和末行下方分别插入首尾", () => {
    expect(gridDropIndex(rects, 100, -20)).toBe(0);
    expect(gridDropIndex(rects, 100, 300)).toBe(5);
  });

  it("行间空白插入到两行边界", () => {
    expect(gridDropIndex(rects, 10, 87)).toBe(3);
    expect(gridDropIndex(rects, 230, 87)).toBe(3);
  });

  it("支持跨行向前向后移动", () => {
    expect(gridDropIndex(rects, 20, 110)).toBe(3);
    expect(gridDropIndex(rects, 150, 20)).toBe(2);
  });
});
