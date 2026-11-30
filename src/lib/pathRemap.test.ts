import { describe, expect, it } from "vitest";
import { hasPath, missingPaths, prunePathList, remapPathList } from "./pathRemap";

describe("remapPathList", () => {
  it("精确匹配时替换为新路径", () => {
    expect(
      remapPathList(["C:\\a\\x.lnk", "C:\\b\\y.lnk"], "C:\\a\\x.lnk", "C:\\c\\x.lnk"),
    ).toEqual(["C:\\c\\x.lnk", "C:\\b\\y.lnk"]);
  });

  it("文件夹内部的子项替换前缀", () => {
    expect(
      remapPathList(["C:\\old\\sub\\a.lnk", "C:\\other\\b.lnk"], "C:\\old", "D:\\new"),
    ).toEqual(["D:\\new\\sub\\a.lnk", "C:\\other\\b.lnk"]);
  });

  it("大小写不敏感，但保留原有路径其余部分", () => {
    expect(remapPathList(["c:\\OLD\\Sub\\A.LNK"], "C:\\old", "C:\\new")).toEqual([
      "C:\\new\\Sub\\A.LNK",
    ]);
  });

  it("前缀相似但不在目录内不误伤", () => {
    const items = ["C:\\oldies\\a.lnk"];
    expect(remapPathList(items, "C:\\old", "C:\\new")).toBe(items);
  });

  it("无匹配时返回原引用", () => {
    const items = ["C:\\x\\a.lnk"];
    expect(remapPathList(items, "C:\\y", "C:\\z")).toBe(items);
  });

  it("替换后与已有项重复时去重", () => {
    expect(
      remapPathList(["C:\\a\\x.lnk", "C:\\b\\x.lnk"], "C:\\a\\x.lnk", "C:\\b\\x.lnk"),
    ).toEqual(["C:\\b\\x.lnk"]);
  });

  it("新旧路径相同（仅尾分隔符差异）时不动", () => {
    const items = ["C:\\a\\x.lnk"];
    expect(remapPathList(items, "C:\\a\\x.lnk\\", "C:\\a\\x.lnk")).toBe(items);
  });

  it("支持正斜杠分隔", () => {
    expect(remapPathList(["C:/old/a.lnk"], "C:/old", "C:/new")).toEqual(["C:/new/a.lnk"]);
  });
});

describe("prunePathList", () => {
  it("剔除被删除的项本身", () => {
    expect(prunePathList(["C:\\a\\x.lnk", "C:\\a\\y.lnk"], "C:\\a\\x.lnk")).toEqual([
      "C:\\a\\y.lnk",
    ]);
  });

  it("剔除被删除文件夹内部的子项", () => {
    expect(prunePathList(["C:\\dir\\sub\\a.lnk", "C:\\dir2\\b.lnk"], "C:\\dir")).toEqual([
      "C:\\dir2\\b.lnk",
    ]);
  });

  it("大小写不敏感", () => {
    expect(prunePathList(["c:\\A\\X.LNK"], "C:\\a\\x.lnk")).toEqual([]);
  });

  it("前缀相似不误伤", () => {
    const items = ["C:\\dir2\\b.lnk"];
    expect(prunePathList(items, "C:\\dir")).toBe(items);
  });

  it("无匹配返回原引用", () => {
    const items = ["C:\\x\\a.lnk"];
    expect(prunePathList(items, "C:\\y")).toBe(items);
  });
});

describe("missingPaths", () => {
  it("挑出存在性为 false 的路径，保持原顺序", () => {
    expect(
      missingPaths(
        ["C:\\a.lnk", "C:\\b.lnk", "C:\\c.lnk"],
        [true, false, false],
      ),
    ).toEqual(["C:\\b.lnk", "C:\\c.lnk"]);
  });

  it("全部存在时返回空数组", () => {
    expect(missingPaths(["C:\\a.lnk"], [true])).toEqual([]);
  });

  it("空列表返回空数组", () => {
    expect(missingPaths([], [])).toEqual([]);
  });

  it("回包长度不足时按存在处理，不误删", () => {
    expect(missingPaths(["C:\\a.lnk", "C:\\b.lnk"], [false])).toEqual(["C:\\a.lnk"]);
  });

  it("回包为空时全部视为存在", () => {
    expect(missingPaths(["C:\\a.lnk"], [])).toEqual([]);
  });
});

describe("hasPath", () => {
  it("大小写不同视为同一路径", () => {
    expect(hasPath(["C:\\Users\\App.lnk"], "c:\\users\\app.lnk")).toBe(true);
  });

  it("忽略尾部分隔符差异", () => {
    expect(hasPath(["C:\\Tools\\"], "C:\\Tools")).toBe(true);
    expect(hasPath(["C:\\Tools"], "C:\\Tools\\")).toBe(true);
  });

  it("前缀相似但不是同一路径", () => {
    expect(hasPath(["C:\\Tools"], "C:\\ToolsExtra")).toBe(false);
  });

  it("空列表或空路径返回 false", () => {
    expect(hasPath([], "C:\\a.lnk")).toBe(false);
    expect(hasPath(["C:\\a.lnk"], "")).toBe(false);
  });
});
