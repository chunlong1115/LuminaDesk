import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DEFAULT_WIDGETS, _resetForTest, useWidgets } from "./widgets";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const invokeMock = invoke as unknown as ReturnType<typeof vi.fn>;
const listenMock = listen as unknown as ReturnType<typeof vi.fn>;

/** 测试配置兜底尺寸（与 WidgetConfig 必填字段对齐） */
const SIZE = { w: 200, h: 96, collapsed: false, locked: false };

describe("DEFAULT_WIDGETS 默认配置", () => {
  it("六组件齐备且 id 唯一", () => {
    const kinds = DEFAULT_WIDGETS.map((w) => w.kind).sort();
    expect(kinds).toEqual(["clock", "cpuMem", "date", "music", "notes", "todo"]);
    expect(new Set(DEFAULT_WIDGETS.map((w) => w.id)).size).toBe(6);
  });

  it("坐标与尺寸在合理范围内", () => {
    for (const w of DEFAULT_WIDGETS) {
      expect(w.x).toBeGreaterThanOrEqual(0);
      expect(w.y).toBeGreaterThanOrEqual(0);
      expect(w.w).toBeGreaterThan(0);
      expect(w.h).toBeGreaterThan(0);
      expect(w.collapsed).toBe(false);
    }
  });
});

describe("useWidgets 配置状态", () => {
  beforeEach(() => {
    useWidgets.setState({ widgets: DEFAULT_WIDGETS });
  });

  it("setWidgets 整体替换", () => {
    const only = { id: "only", kind: "clock" as const, x: 0, y: 0, ...SIZE };
    useWidgets.getState().setWidgets([only]);
    expect(useWidgets.getState().widgets).toEqual([only]);
  });
});

describe("useWidgets Rust 持久化接线", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeMock.mockImplementation(() => Promise.resolve([]));
    listenMock.mockResolvedValue(() => {});
    useWidgets.setState({ widgets: DEFAULT_WIDGETS });
    _resetForTest();
  });

  it("hydrate 加载 Rust 配置并订阅 widgets-changed 广播", async () => {
    const rustList = [{ id: "clock", kind: "clock" as const, x: 10, y: 20, ...SIZE }];
    invokeMock.mockImplementation((cmd: string) => {
      if (cmd === "widgets_list") return Promise.resolve(rustList);
      return Promise.resolve(undefined);
    });
    useWidgets.getState().hydrate();
    await vi.waitFor(() => {
      expect(useWidgets.getState().widgets).toEqual(rustList);
    });
    expect(invokeMock).toHaveBeenCalledWith("widgets_list");
    expect(listenMock).toHaveBeenCalledWith("lumina://widgets-changed", expect.any(Function));
  });

  it("widgets-changed 广播到达后镜像更新", async () => {
    useWidgets.getState().hydrate();
    await vi.waitFor(() => {
      expect(listenMock).toHaveBeenCalled();
    });
    const handler = listenMock.mock.calls[0]![1] as (e: { payload: unknown }) => void;
    const broadcast = [{ id: "todo", kind: "todo" as const, x: 999, y: 888, ...SIZE }];
    handler({ payload: broadcast });
    expect(useWidgets.getState().widgets).toEqual(broadcast);
  });

  it("hydrate 幂等：重复调用配置只 invoke 一次", async () => {
    useWidgets.getState().hydrate();
    useWidgets.getState().hydrate();
    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalled();
    });
    expect(invokeMock.mock.calls.filter((c) => c[0] === "widgets_list")).toHaveLength(1);
  });

  it("update 本地即时生效并按写链落盘", async () => {
    useWidgets.getState().update("clock", { x: 42, y: 24 });
    expect(useWidgets.getState().widgets.find((w) => w.id === "clock")).toMatchObject({
      x: 42,
      y: 24,
    });
    await vi.waitFor(() => {
      expect(invokeMock.mock.calls.some((c) => c[0] === "widgets_upsert")).toBe(true);
    });
  });

  it("remove 从本地列表移除并调用删除命令", async () => {
    useWidgets.getState().remove("date");
    expect(useWidgets.getState().widgets.some((w) => w.id === "date")).toBe(false);
    await vi.waitFor(() => {
      expect(invokeMock.mock.calls.some((c) => c[0] === "widgets_remove")).toBe(true);
    });
  });
});
