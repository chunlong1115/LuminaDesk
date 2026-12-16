import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import { DESKTOP_CONTEXTMENU_EVENT } from "./lib/hitRegions";
import { isOverlayRole } from "./lib/windowRole";
import { ControlPage } from "./windows/control/ControlPage";
import { ContainerPage } from "./windows/container/ContainerPage";
import { ChromePage } from "./windows/chrome/ChromePage";
import { WidgetsPage } from "./windows/widgets/WidgetsPage";
import { useAppearance } from "./stores/appearance";
import { useDock } from "./stores/dock";
import { useTopbar } from "./stores/topbar";

/**
 * 角色分发：所有窗口共用同一入口，按 URL 参数加载各自页面
 * （每渲染进程只加载自己角色的 chunk，后续动态 import 分包）
 */
const role = new URLSearchParams(window.location.search).get("role") ?? "control";

/**
 * 浮层窗口（container / widgets）需要 html/body 全屏且禁止滚动，
 * 该重置必须只作用于浮层：控制台是普通文档窗口，若被顺带禁用滚动，
 * 下方内容会被裁掉且没有滚动条。
 */
if (isOverlayRole(role)) {
  document.documentElement.dataset.overlay = "";
  // 屏蔽 WebView2 默认右键菜单；组件未处理的区域转交自绘桌面菜单
  window.addEventListener("contextmenu", (e) => {
    const handled = e.defaultPrevented;
    e.preventDefault();
    if (handled) return;
    const target = e.target as Element | null;
    if (target?.closest("[data-widget-id]")) return;
    window.dispatchEvent(
      new CustomEvent(DESKTOP_CONTEXTMENU_EVENT, {
        detail: { x: e.clientX, y: e.clientY },
      }),
    );
  });
}

// 所有窗口共用同一套外观令牌（主题、强调色、图标透明度/字号/网格）
useAppearance.getState().hydrate();
// Dock 配置由 Rust dock.json 水合；控制台与桌面浮层共用同一份镜像
useDock.getState().hydrate();
// 顶部信息条配置由 Rust topbar.json 水合；chrome 窗口与控制台共用同一份镜像
useTopbar.getState().hydrate();

function route(): React.ReactElement {
  switch (role) {
    case "container":
      return <ContainerPage />;
    case "widgets":
      return <WidgetsPage />;
    case "chrome":
      return <ChromePage />;
    default:
      return <ControlPage />;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{route()}</React.StrictMode>,
);
