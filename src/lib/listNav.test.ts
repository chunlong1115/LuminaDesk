import { describe, expect, it } from "vitest";
import {
  TYPE_AHEAD_WINDOW_MS,
  appendTypePrefix,
  clampIndex,
  findByPrefix,
  moveIndex,
} from "./listNav";

describe("clampIndex", () => {
  it("空列表返回 null", () => {
    expect(clampIndex(0, 0)).toBeNull();
    expect(clampIndex(null, 0)).toBeNull();
  });

  it("未选中视为第一项", () => {
    expect(clampIndex(null, 5)).toBe(0);
  });

  it("越界钳位", () => {
    expect(clampIndex(-3, 5)).toBe(0);
    expect(clampIndex(9, 5)).toBe(4);
    expect(clampIndex(2, 5)).toBe(2);
  });
});

describe("moveIndex", () => {
  it("空列表返回 null", () => {
    expect(moveIndex(0, 0, 1)).toBeNull();
  });

  it("首项向上不越界", () => {
    expect(moveIndex(0, 5, -1)).toBe(0);
  });

  it("末项向下不越界", () => {
    expect(moveIndex(4, 5, 1)).toBe(4);
  });

  it("翻页跨 10 项并钳位", () => {
    expect(moveIndex(2, 30, 10)).toBe(12);
    expect(moveIndex(25, 30, 10)).toBe(29);
    expect(moveIndex(3, 30, -10)).toBe(0);
  });

  it("未选中时从头开始", () => {
    expect(moveIndex(null, 5, 10)).toBe(0);
  });
});

describe("appendTypePrefix", () => {
  it("窗口内累积", () => {
    const first = appendTypePrefix(null, "a", 1000);
    const second = appendTypePrefix(first, "b", 1100);
    expect(second.text).toBe("ab");
  });

  it("超时后重新开始", () => {
    const first = appendTypePrefix(null, "a", 1000);
    const later = appendTypePrefix(first, "b", 1000 + TYPE_AHEAD_WINDOW_MS + 1);
    expect(later.text).toBe("b");
  });

  it("统一转小写", () => {
    expect(appendTypePrefix(null, "R", 0).text).toBe("r");
  });

  it("记录最新时间戳", () => {
    expect(appendTypePrefix(null, "x", 42).at).toBe(42);
  });
});

describe("findByPrefix", () => {
  const names = ["Documents", "downloads", "Pictures"];

  it("大小写不敏感前缀匹配", () => {
    expect(findByPrefix(names, "do")).toBe(0);
    expect(findByPrefix(names, "dow")).toBe(1);
  });

  it("无匹配返回 null", () => {
    expect(findByPrefix(names, "zz")).toBeNull();
  });

  it("空前缀返回 null", () => {
    expect(findByPrefix(names, "")).toBeNull();
  });
});
