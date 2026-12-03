import { describe, expect, it } from "vitest";
import { dockMoveTarget } from "./dockReorder";

const paths = ["a", "b", "c", "d"];

describe("dockMoveTarget", () => {
  it("向右拖动：放到目标之后", () => {
    // a 拖到 c 的位置 → 插到 d 之前
    expect(dockMoveTarget(paths, 0, 2)).toBe("d");
  });

  it("向右拖到末位：追加到末尾", () => {
    expect(dockMoveTarget(paths, 0, 3)).toBeNull();
  });

  it("向左拖动：放到目标之前", () => {
    expect(dockMoveTarget(paths, 3, 1)).toBe("b");
  });

  it("同位置或越界：无需移动", () => {
    expect(dockMoveTarget(paths, 1, 1)).toBeUndefined();
    expect(dockMoveTarget(paths, -1, 2)).toBeUndefined();
    expect(dockMoveTarget(paths, 0, 4)).toBeUndefined();
  });
});
