import { beforeEach, describe, expect, it, vi } from "vitest";

// 写操作异步落盘：单测用可解析的 mock 替代真实 Tauri IPC
vi.mock("../lib/ipc", () => ({
  topbarGet: vi.fn(async () => null),
  topbarSave: vi.fn(async (config: unknown) => config),
  onEvent: vi.fn(async () => () => {}),
  EVENTS: { topbarChanged: "lumina://topbar-changed" },
}));

import { createDefaultTopbar, useTopbar } from "./topbar";

function reset() {
  useTopbar.setState({ ...createDefaultTopbar(), hydrated: true });
}

describe("useTopbar 配置动作", () => {
  beforeEach(() => reset());

  it("切换模块保持用户顺序：启用追加到末尾，关闭移除", () => {
    useTopbar.getState().toggleModule("clock", false);
    expect(useTopbar.getState().modules).toEqual(["media", "stats", "quick"]);
    useTopbar.getState().toggleModule("clock", true);
    expect(useTopbar.getState().modules).toEqual(["media", "stats", "quick", "clock"]);
  });

  it("重复关闭已关闭模块不产生新数组（避免多余落盘）", () => {
    useTopbar.getState().toggleModule("clock", false);
    const before = useTopbar.getState().modules;
    useTopbar.getState().toggleModule("clock", false);
    expect(useTopbar.getState().modules).toBe(before);
  });

  it("模块上移/下移不越界", () => {
    useTopbar.getState().moveModule("media", -1);
    expect(useTopbar.getState().modules).toEqual(["media", "clock", "stats", "quick"]);
    useTopbar.getState().moveModule("media", -1);
    expect(useTopbar.getState().modules).toEqual(["media", "clock", "stats", "quick"]);
    useTopbar.getState().moveModule("quick", 1);
    expect(useTopbar.getState().modules).toEqual(["media", "clock", "stats", "quick"]);
  });

  it("高度钳位到 28–72", () => {
    useTopbar.getState().setHeight(500);
    expect(useTopbar.getState().height).toBe(72);
    useTopbar.getState().setHeight(1);
    expect(useTopbar.getState().height).toBe(28);
    useTopbar.getState().setHeight(44.6);
    expect(useTopbar.getState().height).toBe(45);
  });

  it("位置只允许顶部/底部，显示器空白回退主屏", () => {
    useTopbar.getState().setPosition("bottom");
    expect(useTopbar.getState().position).toBe("bottom");
    useTopbar.getState().setDisplayId("   ");
    expect(useTopbar.getState().display_id).toBe("primary");
  });
});
