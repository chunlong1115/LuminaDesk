import { beforeEach, describe, expect, it, vi } from "vitest";

// Dock 动作会异步落盘；单测里用可解析的 mock 替代真实 Tauri IPC
vi.mock("../lib/ipc", () => ({
  dockGet: vi.fn(async () => null),
  dockSave: vi.fn(async (config: unknown) => config),
  onEvent: vi.fn(async () => () => {}),
  EVENTS: { dockChanged: "lumina://dock-changed" },
}));

import { useDock } from "./dock";

function reset(items: string[]) {
  useDock.setState({
    items,
    initialized: true,
    enabled: true,
    auto_hide: false,
    icon_size: 44,
    magnification: true,
    floating: false,
    hydrated: true,
  });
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

describe("useDock.setFloating", () => {
  beforeEach(() => reset([]));

  it("切换悬浮模式并落盘；重复设置同一值不改动", () => {
    expect(useDock.getState().floating).toBe(false);
    useDock.getState().setFloating(true);
    expect(useDock.getState().floating).toBe(true);
    const before = useDock.getState().floating;
    useDock.getState().setFloating(true);
    expect(useDock.getState().floating).toBe(before);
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

describe("useDock 外观字段", () => {
  beforeEach(() => reset([]));

  it("图标尺寸归一到 40/44/48", () => {
    useDock.getState().setIconSize(41);
    expect(useDock.getState().icon_size).toBe(40);
    useDock.getState().setIconSize(44);
    expect(useDock.getState().icon_size).toBe(44);
    useDock.getState().setIconSize(999);
    expect(useDock.getState().icon_size).toBe(48);
  });

  it("切换放大开关", () => {
    useDock.getState().setMagnification(false);
    expect(useDock.getState().magnification).toBe(false);
  });
});

describe("useDock.seedOnce 水合门控", () => {
  it("远端水合完成前不播种", () => {
    useDock.setState({
      items: [],
      initialized: false,
      enabled: true,
      hydrated: false,
    });
    useDock.getState().seedOnce(["C:\\a.lnk"]);
    expect(useDock.getState().items).toEqual([]);
    expect(useDock.getState().initialized).toBe(false);
  });

  it("水合完成后按上限播种一次", () => {
    const paths = Array.from({ length: 20 }, (_, i) => `C:\\App${i}.lnk`);
    useDock.setState({
      items: [],
      initialized: false,
      enabled: true,
      hydrated: true,
    });
    useDock.getState().seedOnce(paths);
    expect(useDock.getState().items).toHaveLength(12);
    expect(useDock.getState().initialized).toBe(true);
  });
});
