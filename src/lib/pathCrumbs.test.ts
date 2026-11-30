import { describe, expect, it } from "vitest";
import { buildCrumbs } from "./pathCrumbs";

describe("buildCrumbs", () => {
  it("盘符 + 普通目录", () => {
    expect(buildCrumbs("C:\\Users\\me")).toEqual([
      { path: "C:\\", label: "C:" },
      { path: "C:\\Users", label: "Users" },
      { path: "C:\\Users\\me", label: "me" },
    ]);
  });

  it("盘符根保留末尾反斜杠", () => {
    expect(buildCrumbs("D:\\")).toEqual([{ path: "D:\\", label: "D:" }]);
  });

  it("尾部分隔符不影响结果", () => {
    expect(buildCrumbs("C:\\Users\\")).toEqual([
      { path: "C:\\", label: "C:" },
      { path: "C:\\Users", label: "Users" },
    ]);
  });

  it("正反斜杠混用", () => {
    expect(buildCrumbs("C:/Users\\me/Documents")).toEqual([
      { path: "C:\\", label: "C:" },
      { path: "C:\\Users", label: "Users" },
      { path: "C:\\Users\\me", label: "me" },
      { path: "C:\\Users\\me\\Documents", label: "Documents" },
    ]);
  });

  it("UNC 路径", () => {
    expect(buildCrumbs("\\\\server\\share\\dir")).toEqual([
      { path: "\\\\server", label: "server" },
      { path: "\\\\server\\share", label: "share" },
      { path: "\\\\server\\share\\dir", label: "dir" },
    ]);
  });

  it("无法切分时原样返回", () => {
    expect(buildCrumbs("")).toEqual([{ path: "", label: "" }]);
  });

  it("相对路径逐级拼接", () => {
    expect(buildCrumbs("a\\b")).toEqual([
      { path: "a", label: "a" },
      { path: "a\\b", label: "b" },
    ]);
  });
});
