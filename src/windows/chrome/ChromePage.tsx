import { useEffect } from "react";
import { Dock } from "../../components/dock/Dock";
import { TopBar } from "../../components/topbar/TopBar";
import {
  CHROME_WINDOW_LABEL,
  hitTestSetRegions,
  type HitRegion,
} from "../../lib/ipc";
import { regionsFromRects, sameRegions } from "../../lib/hitRegions";
import { useDock } from "../../stores/dock";
import { useGroups } from "../../stores/groups";
import { useTopbar } from "../../stores/topbar";

/** 上报去抖：配置变更连续触发时合并为一次 IPC */
const REPORT_DEBOUNCE_MS = 50;

/**
 * chrome-0 窗口页面：渲染顶部信息条与/或悬浮 Dock，其余区域保持透明。
 * 收集 [data-hit-region] 矩形上报 Rust 命中区（按 chrome-0 label 隔离），
 * 非组件区域点击透传给下方应用；组件本身免激活接收点击。
 */
export function ChromePage() {
  const hydrated = useTopbar((s) => s.hydrated);
  const enabled = useTopbar((s) => s.enabled);
  const position = useTopbar((s) => s.position);
  const height = useTopbar((s) => s.height);
  const displayId = useTopbar((s) => s.display_id);
  const modules = useTopbar((s) => s.modules);
  const autoHide = useTopbar((s) => s.auto_hide_fullscreen);

  const dockHydrated = useDock((s) => s.hydrated);
  const dockEnabled = useDock((s) => s.enabled);
  const dockFloating = useDock((s) => s.floating);

  const modulesKey = modules.join(",");
  const showBar = hydrated && enabled;
  const showDock = dockHydrated && dockEnabled && dockFloating;

  // 悬浮 Dock 依赖收纳箱数据（运行/文件夹预览、播种），chrome 窗口需自行水合
  useEffect(() => {
    useGroups.getState().hydrate();
    // 兜底重试：入口处的水合若因 IPC 未就绪失败，挂载后再拉一次（幂等）
    useTopbar.getState().hydrate();
  }, []);

  useEffect(() => {
    let lastRegions: HitRegion[] | null = null;
    let timer: number | undefined;

    const report = () => {
      const nodes = document.querySelectorAll("[data-hit-region]");
      const rects = Array.from(nodes).map((n) => n.getBoundingClientRect());
      // 水合完成前不报空区域：Rust 建窗时已按 topbar.json 预留信息条区域，
      // 过早上报空列表会把窗口整窗裁掉，信息条在首帧前完全不可见。
      if (!hydrated && rects.length === 0) return;
      const regions = regionsFromRects(rects, window.devicePixelRatio);
      if (lastRegions !== null && sameRegions(lastRegions, regions)) return;
      lastRegions = regions;
      void hitTestSetRegions(CHROME_WINDOW_LABEL, regions);
    };

    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(report, REPORT_DEBOUNCE_MS);
    };

    // 高度/位置/模块/Dock 变化改 style 或 class → mutation；窗口几何变化 → resize
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    window.addEventListener("resize", schedule);
    report();

    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [position, height, displayId, autoHide, modulesKey, showBar, showDock, hydrated]);

  if (!showBar && !showDock) return null;

  return (
    <>
      {showBar && (
        <TopBar
          config={{
            enabled,
            position,
            display_id: displayId,
            height,
            modules,
            auto_hide_fullscreen: autoHide,
          }}
        />
      )}
      {showDock && <Dock />}
    </>
  );
}
