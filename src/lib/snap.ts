import type { WidgetConfig } from "./ipc";
import { widgetOuterSize } from "./widgetLayout";

/** 对齐网格步长（DeskBox 式的整齐排布） */
export const SNAP_GRID = 8;
/** 磁吸距离阈值（逻辑像素） */
export const SNAP_DIST = 6;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 网格取整 */
export function toGrid(v: number): number {
  return Math.round(v / SNAP_GRID) * SNAP_GRID;
}

/** 阈值内取最近候选，否则 null（交给网格兜底） */
function nearest(value: number, candidates: number[]): number | null {
  let best: number | null = null;
  let bestDist = SNAP_DIST + 1;
  for (const c of candidates) {
    const d = Math.abs(value - c);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/**
 * 拖动吸附：阈值内优先贴屏幕边缘或其它组件边缘（左/右、上/下对齐与相邻），
 * 否则落到 8px 网格；结果夹取在视口内，保证不拖出屏幕。
 */
export function snapMove(rect: Box, others: Box[], vw: number, vh: number): { x: number; y: number } {
  const xs = [0, vw - rect.w];
  const ys = [0, vh - rect.h];
  for (const o of others) {
    xs.push(o.x, o.x + o.w - rect.w, o.x + o.w, o.x - rect.w);
    ys.push(o.y, o.y + o.h - rect.h, o.y + o.h, o.y - rect.h);
  }
  const x = nearest(rect.x, xs) ?? toGrid(rect.x);
  const y = nearest(rect.y, ys) ?? toGrid(rect.y);
  return {
    x: Math.min(Math.max(0, Math.round(x)), Math.max(0, Math.round(vw - rect.w))),
    y: Math.min(Math.max(0, Math.round(y)), Math.max(0, Math.round(vh - rect.h))),
  };
}

/** 当前可吸附目标（排除便签与自身），按外框尺寸计算 */
export function snapTargets(widgets: WidgetConfig[], excludeId: string): Box[] {
  return widgets
    .filter((w) => w.kind !== "notes" && w.id !== excludeId)
    .map((w) => {
      const s = widgetOuterSize(w.kind, w.w, w.h, w.collapsed);
      return { x: w.x, y: w.y, w: s.w, h: s.h };
    });
}
