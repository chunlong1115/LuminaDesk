import { useEffect, useRef } from "react";
import { Dock } from "../../components/dock/Dock";
import { IconBoxes } from "../../components/icons/IconBoxes";
import { WidgetsLayer } from "../../components/widgets/WidgetsLayer";
import { ContainerPage } from "../container/ContainerPage";
import { clampPosition } from "../../lib/clamp";
import { hitTestSetRegions, widgetsUpsert, type HitRegion } from "../../lib/ipc";
import { isHitLocked, onHitLockChange } from "../../lib/hitLock";
import { regionsFromRects, sameRegions } from "../../lib/hitRegions";
import { widgetOuterSize } from "../../lib/widgetLayout";
import { useNotes } from "../../stores/notes";
import { useWidgets } from "../../stores/widgets";

/** 上报去抖（拖拽/缩放连续 mutation 合并） */
const REPORT_DEBOUNCE_MS = 50;

/** 夹取留痕（排查换分辨率/缩放后的布局问题） */
function logClamp(id: string, from: { x: number; y: number }, to: { x: number; y: number }) {
  console.info(`[lumina] clamp ${id}: (${from.x},${from.y}) -> (${to.x},${to.y})`);
}

/**
 * 小组件层窗口（widgets-0）：组件唯一的渲染与交互载体。
 * 全窗透明，渲染 WidgetsLayer；收集 [data-hit-region] 元素矩形
 * （CSS px × devicePixelRatio → 物理 px）上报 Rust 命中区，
 * WM_NCHITTEST 据此透传非组件区点击（桌面图标）、组件区正常接收。
 */
export function WidgetsPage() {
  useEffect(() => {
    let lastRegions: HitRegion[] | null = null;
    let timer: number | undefined;

    const report = () => {
      // 拖拽/缩放命中锁期间整窗已接收鼠标，无需测温上报（避免每帧布局与 IPC）
      if (isHitLocked()) return;
      const nodes = document.querySelectorAll("[data-hit-region]");
      const rects = Array.from(nodes).map((n) => n.getBoundingClientRect());
      const regions = regionsFromRects(rects, window.devicePixelRatio);
      if (lastRegions !== null && sameRegions(lastRegions, regions)) return;
      lastRegions = regions;
      void hitTestSetRegions(regions);
    };

    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(report, REPORT_DEBOUNCE_MS);
    };

    // 命中锁释放后补报一次，恢复精确命中区
    const offHitLock = onHitLockChange((locked) => {
      if (!locked) schedule();
    });

    // 拖拽/缩放改 style、增删改 class → mutation；窗口尺寸变化 → resize
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "class"],
    });
    window.addEventListener("resize", schedule);
    report(); // 首帧立即上报

    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      offHitLock();
      window.removeEventListener("resize", schedule);
    };
  }, []);

  // 坐标夹取：位置/尺寸按逻辑像素持久化，换分辨率或缩放后可能落在视口外。
  // 格子外框由配置推导（折叠态为胶囊尺寸，见 widgetLayout），不依赖 DOM 测量。
  // 每次窗口会话每个 id 只校正一次：widgetsUpsert 会广播回本窗口，无此闸门
  // 会形成「校正 → 广播 → 再校正」的循环
  const widgets = useWidgets((s) => s.widgets);
  const notes = useNotes((s) => s.notes);
  const clamped = useRef(new Set<string>());

  useEffect(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw <= 0 || vh <= 0) return;

    for (const w of widgets) {
      if (w.kind === "notes" || clamped.current.has(w.id)) continue;
      const outer = widgetOuterSize(w.kind, w.w, w.h, w.collapsed);
      const p = clampPosition(w.x, w.y, outer.w, outer.h, vw, vh);
      if (p.x === w.x && p.y === w.y) continue;
      clamped.current.add(w.id);
      logClamp(w.id, w, p);
      void widgetsUpsert({ ...w, ...p }).catch((e) => {
        console.error("widget clamp persist failed", e);
      });
    }

    for (const n of notes) {
      if (clamped.current.has(n.id)) continue;
      const p = clampPosition(n.x, n.y, n.w, n.h, vw, vh);
      if (p.x === n.x && p.y === n.y) continue;
      clamped.current.add(n.id);
      logClamp(n.id, n, p);
      useNotes.getState().update(n.id, p);
    }
  }, [widgets, notes]);

  return (
    <div style={{ background: "transparent" }}>
      {/* 桌面快捷方式层：壁纸层窗口位于 SHELLDLL_DefView 之下收不到鼠标，
          接管桌面后改由本浮层渲染，经命中区机制获得真实交互 */}
      <ContainerPage surface="overlay" />
      <IconBoxes />
      <Dock />
      <WidgetsLayer />
    </div>
  );
}
