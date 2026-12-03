import { describe, expect, it } from "vitest";
import { clampDropIndex, resolveIconDrop } from "./iconDrag";

describe("clampDropIndex 插入位夹取", () => {
  it("范围内原样返回并取整", () => {
    expect(clampDropIndex(0, 3)).toBe(0);
    expect(clampDropIndex(2.9, 3)).toBe(2);
    expect(clampDropIndex(3, 3)).toBe(3);
  });

  it("越界夹取到 0..count", () => {
    expect(clampDropIndex(-4, 3)).toBe(0);
    expect(clampDropIndex(99, 3)).toBe(3);
    expect(clampDropIndex(1, -2)).toBe(0);
  });

  it("非法值按末尾处理", () => {
    expect(clampDropIndex(Number.NaN, 4)).toBe(4);
    expect(clampDropIndex(Number.POSITIVE_INFINITY, 4)).toBe(4);
  });
});

describe("resolveIconDrop 松手动作", () => {
  const DESKTOP = "desktop";

  it("落在盒子外：自定义组移回桌面末尾", () => {
    expect(resolveIconDrop("g1", null, 2, 0, DESKTOP)).toEqual({
      kind: "move",
      to: DESKTOP,
      index: Number.MAX_SAFE_INTEGER,
    });
  });

  it("落在盒子外：桌面组自身无动作", () => {
    expect(resolveIconDrop(DESKTOP, null, 5, 0, DESKTOP)).toEqual({ kind: "none" });
  });

  it("落在源盒：组内排序并夹取插入位", () => {
    expect(resolveIconDrop("g1", { groupId: "g1", index: 1 }, 3, 3, DESKTOP)).toEqual({
      kind: "reorder",
      index: 1,
    });
    expect(resolveIconDrop("g1", { groupId: "g1", index: 8 }, 3, 3, DESKTOP)).toEqual({
      kind: "reorder",
      index: 3,
    });
  });

  it("落在其它盒：移组并按目标长度夹取", () => {
    expect(resolveIconDrop("g1", { groupId: "g2", index: 5 }, 3, 2, DESKTOP)).toEqual({
      kind: "move",
      to: "g2",
      index: 2,
    });
  });
});
