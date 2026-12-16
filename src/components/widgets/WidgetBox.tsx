import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  WIDGETS_WINDOW_LABEL,
  widgetsHitLock,
  type WidgetConfig,
  type WidgetKind,
} from "../../lib/ipc";
import { snapMove, snapTargets } from "../../lib/snap";
import { groupRects } from "../../lib/groupLayout";
import { useGroups } from "../../stores/groups";
import {
  CAPSULE_H,
  MIN_BOX_H,
  MIN_BOX_W,
  WIDGET_TITLES,
  capsuleWidth,
  clampWidgetSize,
  findFreeSpot,
  limitResizeToFree,
  rectsOverlap,
  separateMove,
  widgetOuterSize,
} from "../../lib/widgetLayout";
import { useWidgets } from "../../stores/widgets";
import { widgetMaterial, widgetStyleVars } from "../../lib/widgetStyle";
import { GlassSurface } from "../glass/GlassSurface";
import styles from "./WidgetBox.module.css";

const DRAG_THRESHOLD = 3;

interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface DragState extends Frame {
  mode: "move" | "resize";
  startX: number;
  startY: number;
  moved: boolean;
}

/** 组件类型小图标（14px 线性图标，随前景色） */
function KindIcon({ kind }: { kind: WidgetKind }) {
  const p = {
    width: 14,
    height: 14,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (kind) {
    case "clock":
      return (
        <svg {...p}>
          <circle cx="8" cy="8" r="5.6" />
          <path d="M8 4.8V8l2.2 1.4" />
        </svg>
      );
    case "date":
      return (
        <svg {...p}>
          <rect x="2.6" y="3.4" width="10.8" height="10" rx="1.6" />
          <path d="M2.6 6.4h10.8M5.6 2.2v2.4M10.4 2.2v2.4" />
        </svg>
      );
    case "cpuMem":
      return (
        <svg {...p}>
          <rect x="3.4" y="3.4" width="9.2" height="9.2" rx="1.8" />
          <path d="M6.4 6.4h3.2v3.2H6.4zM6 1.6v1.8M10 1.6v1.8M6 12.6v1.8M10 12.6v1.8M1.6 6h1.8M1.6 10h1.8M12.6 6h1.8M12.6 10h1.8" />
        </svg>
      );
    case "notes":
      return (
        <svg {...p}>
          <path d="M3.6 1.8h6l2.8 2.8v9.6H3.6z" />
          <path d="M9.4 1.8v3h3M5.8 8h4.4M5.8 10.6h3.2" />
        </svg>
      );
    case "todo":
      return (
        <svg {...p}>
          <rect x="2.8" y="2.8" width="10.4" height="10.4" rx="2.2" />
          <path d="M5.6 8.1l1.7 1.7 3.2-3.4" />
        </svg>
      );
    case "music":
      return (
        <svg {...p}>
          <path d="M6.2 12.2V3.8l5.6-1.2v8" />
          <circle cx="4.6" cy="12.2" r="1.7" />
          <circle cx="10.2" cy="10.8" r="1.7" />
        </svg>
      );
    case "weather":
      return (
        <svg {...p}>
          <circle cx="6.4" cy="6.2" r="2.2" />
          <path d="M6.4 1.8v1.2M2 6.2h1.2M9.6 6.2h1.2M3.3 3.1l.9.9" />
          <path d="M5.4 12.6h6a2.4 2.4 0 0 0 .2-4.8 3.4 3.4 0 0 0-6.5.5 2.5 2.5 0 0 0 .3 4.3z" />
        </svg>
      );
  }
}

/** 交互元素不触发拖动（输入框/按钮/显式标记） */
function isInteractive(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("input, textarea, button, [data-no-drag]") !== null;
}

/**
 * 桌面格子：MyDockFinder 风格的无边框毛玻璃卡片。
 * 无标题栏/描边：整卡可拖动（交互控件除外），右下角缩放，双击折叠，
 * 折叠态为胶囊（点击展开），悬停右上角出现极简操作按钮。
 * 拖动期间由 Rust 命中锁保证指针越出命中区仍收鼠标事件。
 */
export function WidgetBox({
  config,
  center,
  children,
}: {
  config: WidgetConfig;
  /** 内容居中（时钟/日期） */
  center?: boolean;
  children: ReactNode;
}) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const latestRef = useRef<Frame | null>(null);

  const shown: Frame = frame ?? { x: config.x, y: config.y, w: config.w, h: config.h };
  const outerW = config.collapsed ? capsuleWidth(config.kind) : shown.w;
  const outerH = config.collapsed ? CAPSULE_H : shown.h;
  const material = widgetMaterial(config.style);
  const styleVars = widgetStyleVars(config.style);

  const toggleCollapsed = () => {
    if (dragRef.current) return;
    setFrame(null);
    latestRef.current = null;
    if (config.collapsed) {
      // 展开后会变大：若原位会遮住其它组件，迁移到最近空位再展开
      const outer = widgetOuterSize(config.kind, config.w, config.h, false);
      const others = [
        ...snapTargets(useWidgets.getState().widgets, config.id),
        ...groupRects(useGroups.getState().groups),
      ];
      if (
        others.some((o) =>
          rectsOverlap({ x: config.x, y: config.y, w: outer.w, h: outer.h }, o),
        )
      ) {
        const pos = findFreeSpot(
          others,
          outer.w,
          outer.h,
          window.innerWidth,
          window.innerHeight,
          { x: config.x, y: config.y },
        );
        useWidgets.getState().update(config.id, {
          collapsed: false,
          x: pos.x,
          y: pos.y,
        });
        return;
      }
    }
    useWidgets.getState().update(config.id, { collapsed: !config.collapsed });
  };

  // 拖动中窗口失焦（切换应用/Alt+Tab）→ 复位，避免命中锁悬挂
  useEffect(() => {
    const abort = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      latestRef.current = null;
      setFrame(null);
      void widgetsHitLock(WIDGETS_WINDOW_LABEL, false);
    };
    window.addEventListener("blur", abort);
    return () => window.removeEventListener("blur", abort);
  }, []);

  const begin = (e: React.PointerEvent, mode: "move" | "resize") => {
    if (config.locked) return;
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      x: config.x,
      y: config.y,
      w: config.w,
      h: config.h,
      moved: false,
    };
    latestRef.current = null;
    void widgetsHitLock(WIDGETS_WINDOW_LABEL, true);
  };

  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;
    d.moved = true;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let next: Frame;
    const prev = latestRef.current ?? { x: d.x, y: d.y, w: d.w, h: d.h };
    const others = [
      ...snapTargets(useWidgets.getState().widgets, config.id),
      ...groupRects(useGroups.getState().groups),
    ];
    if (d.mode === "move") {
      // DeskBox 式吸附：先贴屏幕边缘/其它组件边缘，否则落到 8px 网格；
      // 再避开其它组件，禁止拖动覆盖（重叠时沿单轴滑动或停在上一合法位置）
      const p = snapMove(
        { x: d.x + dx, y: d.y + dy, w: outerW, h: outerH },
        others,
        vw,
        vh,
      );
      const pos = separateMove(
        { x: p.x, y: p.y, w: outerW, h: outerH },
        { x: prev.x, y: prev.y },
        others,
      );
      next = { x: pos.x, y: pos.y, w: d.w, h: d.h };
    } else {
      const s = clampWidgetSize(d.w + dx, d.h + dy);
      const w = Math.min(s.w, Math.max(MIN_BOX_W, vw - d.x));
      const h = Math.min(s.h, Math.max(MIN_BOX_H, vh - d.y));
      const lim = limitResizeToFree(d.x, d.y, w, h, others);
      next =
        lim.w < MIN_BOX_W || lim.h < MIN_BOX_H
          ? prev
          : { x: d.x, y: d.y, w: lim.w, h: lim.h };
    }
    latestRef.current = next;
    setFrame(next);
  };

  const end = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    void widgetsHitLock(WIDGETS_WINDOW_LABEL, false);
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const next = latestRef.current;
    latestRef.current = null;
    setFrame(null);

    // 胶囊上的原地点击 = 展开
    if (!d.moved) {
      if (config.collapsed) toggleCollapsed();
      return;
    }
    if (!next) return;
    if (next.x === d.x && next.y === d.y && next.w === d.w && next.h === d.h) return;
    useWidgets.getState().update(config.id, next);
  };

  return (
    <div
      className={`${styles.box} ${config.collapsed ? styles.collapsedBox : ""}`}
      style={{
        left: shown.x,
        top: shown.y,
        width: outerW,
        height: outerH,
        ...styleVars,
      }}
      data-hit-region=""
      data-widget-id={config.id}
      data-kind={config.kind}
      data-material={material}
      onPointerDown={(e) => {
        if (isInteractive(e.target)) return;
        begin(e, "move");
      }}
      onPointerMove={onMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={(e) => {
        if (config.collapsed || isInteractive(e.target)) return;
        toggleCollapsed();
      }}
    >
      {material === "glass" && (
        <GlassSurface x={shown.x} y={shown.y} w={outerW} h={outerH} />
      )}
      {config.collapsed ? (
        <div className={styles.capsule}>
          <span className={styles.capsuleIcon}>
            <KindIcon kind={config.kind} />
          </span>
          <span className={styles.capsuleTitle}>
            {config.name ?? WIDGET_TITLES[config.kind]}
          </span>
          <svg
            className={styles.capsuleChevron}
            width="12"
            height="12"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden
          >
            <path
              d="M5.6 6.4L8 8.8l2.4-2.4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      ) : (
        <>
          <div className={styles.chrome}>
            <button
              className={styles.chromeBtn}
              title={config.locked ? "解锁位置" : "锁定位置"}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() =>
                useWidgets.getState().update(config.id, { locked: !config.locked })
              }
            >
              {config.locked ? (
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <rect
                    x="3.8"
                    y="7"
                    width="8.4"
                    height="6.2"
                    rx="1.6"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  />
                  <path
                    d="M5.8 7V5.7a2.2 2.2 0 0 1 4.4 0V7"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
              ) : (
                <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden>
                  <rect
                    x="3.8"
                    y="7"
                    width="8.4"
                    height="6.2"
                    rx="1.6"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  />
                  <path
                    d="M5.8 7V5.7a2.2 2.2 0 0 1 4.4 0"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
              )}
            </button>
            <button
              className={styles.chromeBtn}
              title="折叠"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={toggleCollapsed}
            >
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M3.6 8h8.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
            <button
              className={styles.chromeBtn}
              title="从桌面移除"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => useWidgets.getState().remove(config.id)}
            >
              <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path
                  d="M4.8 4.8l6.4 6.4M11.2 4.8l-6.4 6.4"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </div>
          <div className={`${styles.content} ${center ? styles.contentCenter : ""}`}>
            {children}
          </div>
          {!config.locked && (
            <div
              className={styles.resize}
              title="调整大小"
              onPointerDown={(e) => begin(e, "resize")}
              onPointerMove={onMove}
              onPointerUp={end}
              onPointerCancel={end}
            />
          )}
        </>
      )}
    </div>
  );
}
