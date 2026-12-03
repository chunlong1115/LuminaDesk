import { describe, expect, it } from "vitest";
import { GROUP_NAME_MAX, sanitizeGroupName } from "./groupName";

describe("sanitizeGroupName 名称规范化", () => {
  it("去首尾空白并折叠连续空白", () => {
    expect(sanitizeGroupName("  工作   资料  ", "兜底")).toBe("工作 资料");
  });

  it("空白输入回退 fallback", () => {
    expect(sanitizeGroupName("", "兜底")).toBe("兜底");
    expect(sanitizeGroupName("   \t\n ", "兜底")).toBe("兜底");
  });

  it("超长按上限截断", () => {
    const raw = "长".repeat(GROUP_NAME_MAX + 6);
    expect(sanitizeGroupName(raw, "兜底")).toBe("长".repeat(GROUP_NAME_MAX));
    expect(sanitizeGroupName("abcdef", "兜底", 3)).toBe("abc");
  });
});
