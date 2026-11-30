import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activateWindow,
  windowList,
  windowThumbnail,
  type WindowInfo,
} from "../../lib/ipc";
import { WindowPreview } from "./WindowPreview";

vi.mock("../../lib/ipc", () => ({
  activateWindow: vi.fn(),
  windowList: vi.fn(),
  windowThumbnail: vi.fn(),
}));

// React 18：显式声明测试环境，允许使用 act
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const list = vi.mocked(windowList);
const thumb = vi.mocked(windowThumbnail);
const activate = vi.mocked(activateWindow);

function makeWindows(n: number): WindowInfo[] {
  return Array.from({ length: n }, (_, i) => ({
    hwnd: 100 + i,
    title: `窗口 ${i + 1}`,
  }));
}

let container: HTMLDivElement;
let root: Root | null = null;
let onClose: ReturnType<typeof vi.fn>;

function renderPreview(aumid: string | null = null) {
  root = createRoot(container);
  act(() => {
    root!.render(
      <WindowPreview
        exeName="chrome"
        aumid={aumid}
        anchorX={500}
        anchorY={800}
        onPointerEnter={() => {}}
        onPointerLeave={() => {}}
        onClose={onClose}
      />,
    );
  });
}

/** 等待 effect 内的 Promise 链（窗口列表 → 并发缩略图）全部结算 */
async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  onClose = vi.fn();
});

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  container.remove();
});

describe("WindowPreview", () => {
  it("加载窗口并渲染缩略图卡片", async () => {
    list.mockResolvedValue(makeWindows(2));
    thumb.mockResolvedValue({ width: 320, height: 180, png: "QUJD" });
    renderPreview();
    await flush();

    expect(container.querySelectorAll("button")).toHaveLength(2);
    expect(container.textContent).toContain("窗口 1");
    expect(container.textContent).toContain("窗口 2");
    const imgs = container.querySelectorAll("img");
    expect(imgs).toHaveLength(2);
    expect(imgs[0]!.getAttribute("src")).toBe("data:image/png;base64,QUJD");
    expect(list).toHaveBeenCalledWith("chrome", null);
    expect(thumb).toHaveBeenCalledWith(100);
    expect(thumb).toHaveBeenCalledWith(101);
  });

  it("无窗口时请求关闭且不渲染卡片", async () => {
    list.mockResolvedValue([]);
    renderPreview();
    await flush();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("窗口列表查询失败时请求关闭", async () => {
    list.mockRejectedValue(new Error("boom"));
    renderPreview();
    await flush();

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("缩略图抓取失败显示占位文案", async () => {
    list.mockResolvedValue(makeWindows(1));
    thumb.mockRejectedValue(new Error("capture failed"));
    renderPreview();
    await flush();

    expect(container.textContent).toContain("无法预览");
  });

  it("缩略图返回前显示加载中", async () => {
    list.mockResolvedValue(makeWindows(1));
    thumb.mockImplementation(() => new Promise<never>(() => {}));
    renderPreview();
    await flush();

    expect(container.textContent).toContain("加载中…");
  });

  it("最多渲染 6 张卡片并只抓取 6 张缩略图", async () => {
    list.mockResolvedValue(makeWindows(8));
    thumb.mockResolvedValue({ width: 1, height: 1, png: "QQ==" });
    renderPreview();
    await flush();

    expect(container.querySelectorAll("button")).toHaveLength(6);
    expect(thumb).toHaveBeenCalledTimes(6);
  });

  it("点击卡片激活对应窗口并关闭面板", async () => {
    list.mockResolvedValue(makeWindows(1));
    thumb.mockResolvedValue({ width: 1, height: 1, png: "QQ==" });
    activate.mockResolvedValue(undefined);
    renderPreview();
    await flush();

    const btn = container.querySelector("button");
    expect(btn).not.toBeNull();
    act(() => btn!.click());

    expect(activate).toHaveBeenCalledWith(100);
    expect(onClose).toHaveBeenCalled();
  });

  it("把 AUMID 透传给窗口列表查询", async () => {
    list.mockResolvedValue([]);
    renderPreview("Chrome.App.123");
    await flush();

    expect(list).toHaveBeenCalledWith("chrome", "Chrome.App.123");
  });
});
