import { useEffect, useRef } from "react";
import { Dock } from "../../components/dock/Dock";
import { IconBoxes } from "../../components/icons/IconBoxes";
import { DynamicIsland } from "../../components/island/DynamicIsland";
import { WidgetsLayer } from "../../components/widgets/WidgetsLayer";
import { ContainerPage } from "../container/ContainerPage";
import { clampPosition } from "../../lib/clamp";
import {
  EVENTS,
  hitTestSetRegions,
  onEvent,
  widgetsUpsert,
  type DesktopQuickHidePayload,
  type HitRegion,
  WIDGETS_WINDOW_LABEL,
} from "../../lib/ipc";
import { isHitLocked, onHitLockChange } from "../../lib/hitLock";
import {
  HIT_REGIONS_DIRTY_EVENT,
  regionsFromRects,
  sameRegions,
} from "../../lib/hitRegions";
import { resolveWidgetOverlaps, widgetOuterSize } from "../../lib/widgetLayout";
import { groupRects } from "../../lib/groupLayout";
import { useDesktopHidden } from "../../stores/desktopHidden";
import { useDock } from "../../stores/dock";
import { useGlass } from "../../stores/glass";
import { useGroups } from "../../stores/groups";
import { useNotes } from "../../stores/notes";
import { useWidgets } from "../../stores/widgets";
import styles from "./WidgetsPage.module.css";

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
  // 毛玻璃共享纹理：读取设置 + 订阅 settings/glass 事件（幂等）
  useEffect(() => {
    useGlass.getState().hydrate();
  }, []);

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
      void hitTestSetRegions(WIDGETS_WINDOW_LABEL, regions);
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
    // 过渡动画结束后由组件主动触发：mutation 只上报到动画中间态尺寸
    window.addEventListener(HIT_REGIONS_DIRTY_EVENT, schedule);
    report(); // 首帧立即上报

    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      offHitLock();
      window.removeEventListener("resize", schedule);
      window.removeEventListener(HIT_REGIONS_DIRTY_EVENT, schedule);
    };
  }, []);

  // 坐标夹取：位置/尺寸按逻辑像素持久化，换分辨率或缩放后可能落在视口外。
  // 格子外框由配置推导（折叠态为胶囊尺寸，见 widgetLayout），不依赖 DOM 测量。
  // 每次窗口会话每个 id 只校正一次：widgetsUpsert 会广播回本窗口，无此闸门
  // 会形成「校正 → 广播 → 再校正」的循环
  const widgets = useWidgets((s) => s.widgets);
  const notes = useNotes((s) => s.notes);
  const takeoverEnabled = useGroups((s) => s.enabled);
  const groups = useGroups((s) => s.groups);
  const desktopHidden = useDesktopHidden((s) => s.hidden);
  const dockFloating = useDock((s) => s.floating);
  const clamped = useRef(new Set<string>());

  // 双击桌面空白处（鼠标钩子事件）切换隐藏/显示：
  // 后端已精准区分「桌面空白」（WorkerW/Progman）和「图标区域」（SysListView32），
  // 只有真正双击空白才 emit 事件，无需前端再做接管模式门槛判定。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void onEvent<DesktopQuickHidePayload>(EVENTS.desktopQuickHide, () => {
      useDesktopHidden.getState().toggle();
    }).then((f) => {
      unlisten = f;
    });
    return () => unlisten?.();
  }, []);

  // 取消接管时强制恢复显示：否则内容被隐藏且系统图标也回来了，用户会找不到入口
  useEffect(() => {
    if (!takeoverEnabled) useDesktopHidden.getState().setHidden(false);
  }, [takeoverEnabled]);

  useEffect(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw <= 0 || vh <= 0) return;

    // 先夹取进视口，再消除历史布局重叠（锁定组件保持原位）
    const clampedList = widgets.map((w) => {
      if (w.kind === "notes" || clamped.current.has(w.id)) return w;
      const outer = widgetOuterSize(w.kind, w.w, w.h, w.collapsed);
      const p = clampPosition(w.x, w.y, outer.w, outer.h, vw, vh);
      return p.x === w.x && p.y === w.y ? w : { ...w, ...p };
    });
    const resolved = resolveWidgetOverlaps(clampedList, vw, vh, groupRects(groups));

    for (const w of resolved) {
      if (w.kind === "notes" || clamped.current.has(w.id)) continue;
      const orig = widgets.find((o) => o.id === w.id);
      if (!orig) continue;
      if (orig.x === w.x && orig.y === w.y && orig.w === w.w && orig.h === w.h) continue;
      clamped.current.add(w.id);
      logClamp(w.id, orig, w);
      void widgetsUpsert(w).catch((e) => {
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
  }, [widgets, notes, groups]);

  return (
    <div style={{ background: "transparent" }}>
      {/* 快速隐藏（Fences Quick-hide）：display:none 让命中区归零，
          空白双击才能继续落到系统桌面触发钩子恢复；Dock 保留便于导航 */}
      <div style={desktopHidden ? { display: "none" } : undefined}>
        {/* 桌面快捷方式层：壁纸层窗口位于 SHELLDLL_DefView 之下收不到鼠标，
            接管桌面后改由本浮层渲染，经命中区机制获得真实交互 */}
        <ContainerPage surface="overlay" />
        <IconBoxes />
        <WidgetsLayer />
      </div>

      {/* 隐藏态的显式恢复入口：从托盘等入口隐藏（未开启快捷隐藏）时，
          双击手势不可用，顶部胶囊保证用户一定能找回桌面内容 */}
      {desktopHidden && (
        <button
          type="button"
          className={styles.restoreHint}
          data-hit-region=""
          title="恢复桌面内容（开启「双击隐藏」后也可双击桌面空白处恢复）"
          onClick={() => useDesktopHidden.getState().setHidden(false)}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path
              d="M1.8 8s2.3-4 6.2-4 6.2 4 6.2 4-2.3 4-6.2 4S1.8 8 1.8 8z"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="8" cy="8" r="1.7" stroke="currentColor" strokeWidth="1.3" />
          </svg>
          <span>桌面内容已隐藏</span>
          <em>点击恢复</em>
        </button>
      )}

      {/* 悬浮模式下 Dock 由 chrome-0 渲染，桌面带不再重复渲染 */}
      {!dockFloating && <Dock />}
      {/* 顶部灵动岛：有媒体会话时显示，桌面内容隐藏时同步隐藏（避免遮挡恢复入口） */}
      <DynamicIsland />
    </div>
  );
}
