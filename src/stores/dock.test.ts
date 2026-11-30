import { beforeEach, describe, expect, it } from "vitest";
import { useDock } from "./dock";

function reset(items: string[]) {
  useDock.setState({ items, initialized: true, enabled: true, autoHide: false });
}

describe("useDock.remapPath", () => {
  beforeEach(() => reset([]));

  it("精确路径替换为新路径", () => {
    reset(["C:\\a\\x.lnk", "C:\\b\\y.lnk"]);
    useDock.getState().remapPath("C:\\a\\x.lnk", "C:\\c\\x.lnk");
    expect(useDock.getState().items).toEqual(["C:\\c\\x.lnk", "C:\\b\\y.lnk"]);
  });

  it("被移动文件夹内部的固定项同步前缀", () => {
    reset(["C:\\old\\sub\\a.lnk"]);
    useDock.getState().remapPath("C:\\old", "D:\\new");
    expect(useDock.getState().items).toEqual(["D:\\new\\sub\\a.lnk"]);
  });

  it("无匹配时不改动数组引用（避免多余落盘）", () => {
    reset(["C:\\x\\a.lnk"]);
    const before = useDock.getState().items;
    useDock.getState().remapPath("C:\\y", "C:\\z");
    expect(useDock.getState().items).toBe(before);
  });
});

describe("useDock.add", () => {
  beforeEach(() => reset([]));

  it("同一路径再次加入不产生重复项", () => {
    reset(["C:\\a\\x.lnk"]);
    const before = useDock.getState().items;
    useDock.getState().add("C:\\a\\x.lnk");
    expect(useDock.getState().items).toBe(before);
  });

  it("大小写或尾分隔符不同也视为重复（Windows 路径语义）", () => {
    reset(["C:\\Tools\\"]);
    const before = useDock.getState().items;
    useDock.getState().add("c:\\tools");
    expect(useDock.getState().items).toBe(before);
  });

  it("新路径追加到末尾", () => {
    reset(["C:\\a\\x.lnk"]);
    useDock.getState().add("C:\\b\\y.lnk");
    expect(useDock.getState().items).toEqual(["C:\\a\\x.lnk", "C:\\b\\y.lnk"]);
  });
});

describe("useDock.prunePath", () => {
  beforeEach(() => reset([]));

  it("移除被删除项自身", () => {
    reset(["C:\\a\\x.lnk", "C:\\a\\y.lnk"]);
    useDock.getState().prunePath("C:\\a\\x.lnk");
    expect(useDock.getState().items).toEqual(["C:\\a\\y.lnk"]);
  });

  it("移除被删文件夹内部的所有项", () => {
    reset(["C:\\dir\\a.lnk", "C:\\dir\\sub\\b.lnk", "C:\\dir2\\c.lnk"]);
    useDock.getState().prunePath("C:\\dir");
    expect(useDock.getState().items).toEqual(["C:\\dir2\\c.lnk"]);
  });

  it("无匹配时不改动数组引用", () => {
    reset(["C:\\x\\a.lnk"]);
    const before = useDock.getState().items;
    useDock.getState().prunePath("C:\\y");
    expect(useDock.getState().items).toBe(before);
  });
});
