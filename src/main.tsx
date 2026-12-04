import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tokens.css";
import { isOverlayRole } from "./lib/windowRole";
import { ControlPage } from "./windows/control/ControlPage";
import { ContainerPage } from "./windows/container/ContainerPage";
import { WidgetsPage } from "./windows/widgets/WidgetsPage";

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
}

function route(): React.ReactElement {
  switch (role) {
    case "container":
      return <ContainerPage />;
    case "widgets":
      return <WidgetsPage />;
    default:
      return <ControlPage />;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{route()}</React.StrictMode>,
);
