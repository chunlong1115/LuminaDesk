import type { WidgetConfig, WidgetKind } from "./ipc";

/**
 * 桌面格子（WidgetBox）布局常量与纯函数。
 * 视觉规格：无标题栏毛玻璃卡片、18px 圆角；折叠态为 42px 药丸。
 * 数值与 Rust commands::widgets 的默认尺寸/上下限保持一致。
 */

/** 折叠胶囊高度 */
export const CAPSULE_H = 42;

/** 盒子最小尺寸（与 Rust MIN_WIDGET_W/MIN_WIDGET_H 对齐） */
export const MIN_BOX_W = 160;
export const MIN_BOX_H = 96;

/** 盒子最大尺寸（与 Rust MAX_WIDGET_SIZE 对齐） */
export const MAX_BOX_SIZE = 4000;

/** 组件间最小留白（放置/缩放时保留，避免卡片贴边看不清内容） */
export const WIDGET_GAP = 8;

/** 占位矩形（逻辑像素） */
export interface LayoutRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 组件标题（标题栏 / 胶囊展示） */
export const WIDGET_TITLES: Record<WidgetKind, string> = {
  clock: "时钟",
  date: "日期",
  cpuMem: "性能",
  notes: "便签",
  todo: "待办",
  music: "音乐",
  weather: "天气",
};

/** 各类型默认盒子尺寸（与 Rust default_size 对齐） */
export function defaultWidgetSize(kind: WidgetKind): { w: number; h: number } {
  switch (kind) {
    case "clock":
      return { w: 200, h: 96 };
    case "date":
      return { w: 300, h: 360 };
    case "cpuMem":
      return { w: 240, h: 160 };
    case "notes":
      return { w: 300, h: 240 };
    case "todo":
      return { w: 280, h: 360 };
    case "music":
      return { w: 280, h: 176 };
    case "weather":
      return { w: 280, h: 220 };
  }
}

/** 折叠胶囊宽度：按内容密度收敛（摘要 172 / 性能 200 / 待办 272） */
export function capsuleWidth(kind: WidgetKind): number {
  switch (kind) {
    case "cpuMem":
      return 200;
    case "todo":
      return 272;
    case "music":
      return 200;
    default:
      return 172;
  }
}

/** 渲染外框尺寸：折叠时锁高 42、宽度收敛到胶囊宽 */
export function widgetOuterSize(
  kind: WidgetKind,
  w: number,
  h: number,
  collapsed: boolean,
): { w: number; h: number } {
  if (collapsed) return { w: capsuleWidth(kind), h: CAPSULE_H };
  return { w, h };
}

/** 缩放尺寸钳位：四舍五入 + 上下限 */
export function clampWidgetSize(w: number, h: number): { w: number; h: number } {
  return {
    w: Math.min(MAX_BOX_SIZE, Math.max(MIN_BOX_W, Math.round(w))),
    h: Math.min(MAX_BOX_SIZE, Math.max(MIN_BOX_H, Math.round(h))),
  };
}

/** 新建组件的非吸附落点：以指针为锚点，越界时收回视口内（保留 8px 边距） */
export function placeWidgetAt(
  x: number,
  y: number,
  w: number,
  h: number,
  vw: number,
  vh: number,
): { x: number; y: number } {
  const margin = 8;
  const maxX = Math.max(margin, vw - w - margin);
  const maxY = Math.max(margin, vh - h - margin);
  return {
    x: Math.min(maxX, Math.max(margin, Math.round(x))),
    y: Math.min(maxY, Math.max(margin, Math.round(y))),
  };
}

/** 矩形是否重叠（gap > 0 时要求至少留出 gap 像素间距） */
export function rectsOverlap(a: LayoutRect, b: LayoutRect, gap = 0): boolean {
  return (
    a.x < b.x + b.w + gap &&
    b.x < a.x + a.w + gap &&
    a.y < b.y + b.h + gap &&
    b.y < a.y + a.h + gap
  );
}

/** 现有组件的外框矩形（便签由独立笔记层渲染，不参与盒子碰撞） */
export function widgetRects(widgets: WidgetConfig[], excludeId?: string): LayoutRect[] {
  return widgets
    .filter((w) => w.kind !== "notes" && w.id !== excludeId)
    .map((w) => {
      const s = widgetOuterSize(w.kind, w.w, w.h, w.collapsed);
      return { x: w.x, y: w.y, w: s.w, h: s.h };
    });
}

/**
 * 在视口内为尺寸 w×h 的组件寻找不与 others 重叠的落点：
 * 优先 preferred（钳位进视口）；否则按 16px 网格扫描，取距 preferred 最近的空位。
 */
export function findFreeSpot(
  others: LayoutRect[],
  w: number,
  h: number,
  vw: number,
  vh: number,
  preferred: { x: number; y: number } = { x: 100, y: 100 },
): { x: number; y: number } {
  const margin = 8;
  const step = 16;
  const pref = placeWidgetAt(preferred.x, preferred.y, w, h, vw, vh);
  const fits = (x: number, y: number) =>
    !others.some((o) => rectsOverlap({ x, y, w, h }, o, WIDGET_GAP));
  if (fits(pref.x, pref.y)) return pref;

  const maxX = Math.max(margin, vw - w - margin);
  const maxY = Math.max(margin, vh - h - margin);
  let best: { x: number; y: number } | null = null;
  let bestDist = Infinity;
  for (let y = margin; y <= maxY; y += step) {
    for (let x = margin; x <= maxX; x += step) {
      if (!fits(x, y)) continue;
      const d = (x - pref.x) ** 2 + (y - pref.y) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = { x, y };
      }
    }
  }
  return best ?? pref;
}

/**
 * 拖动避让：候选位置与其它组件重叠时，先尝试仅沿 X 或仅沿 Y 滑动，
 * 都不可行则留在上一个合法位置，保证拖动过程中不会遮住其它组件。
 */
export function separateMove(
  candidate: LayoutRect,
  prev: { x: number; y: number },
  others: LayoutRect[],
): { x: number; y: number } {
  if (!others.some((o) => rectsOverlap(candidate, o))) {
    return { x: candidate.x, y: candidate.y };
  }
  const onlyX: LayoutRect = { ...candidate, y: prev.y };
  if (!others.some((o) => rectsOverlap(onlyX, o))) return { x: onlyX.x, y: onlyX.y };
  const onlyY: LayoutRect = { ...candidate, x: prev.x };
  if (!others.some((o) => rectsOverlap(onlyY, o))) return { x: onlyY.x, y: onlyY.y };
  return { x: prev.x, y: prev.y };
}

/**
 * 缩放避让：以左上角 (x, y) 为锚点向右/下扩展时，按右侧与下方障碍物
 * 截断可扩展尺寸（保留 gap 间距）。返回值可能小于最小尺寸，由调用方回退。
 */
export function limitResizeToFree(
  x: number,
  y: number,
  w: number,
  h: number,
  others: LayoutRect[],
  gap = WIDGET_GAP,
): { w: number; h: number } {
  let maxW = w;
  let maxH = h;
  for (const o of others) {
    if (o.y < y + h + gap && y < o.y + o.h + gap && o.x >= x) {
      maxW = Math.min(maxW, o.x - x - gap);
    }
    if (o.x < x + w + gap && x < o.x + o.w + gap && o.y >= y) {
      maxH = Math.min(maxH, o.y - y - gap);
    }
  }
  return { w: Math.max(0, Math.floor(maxW)), h: Math.max(0, Math.floor(maxH)) };
}

/**
 * 启动时消除历史布局重叠：锁定组件保持原位，其余组件按顺序放置；
 * 与已放置组件重叠者迁移到最近空位。返回修正后的列表（无变化时原样返回）。
 */
export function resolveWidgetOverlaps(
  widgets: WidgetConfig[],
  vw: number,
  vh: number,
  extraObstacles: LayoutRect[] = [],
): WidgetConfig[] {
  const rectOf = (w: WidgetConfig): LayoutRect => {
    const s = widgetOuterSize(w.kind, w.w, w.h, w.collapsed);
    return { x: w.x, y: w.y, w: s.w, h: s.h };
  };
  const placed: LayoutRect[] = [
    ...widgets.filter((w) => w.kind !== "notes" && w.locked).map(rectOf),
    ...extraObstacles,
  ];
  const moved = new Map<string, { x: number; y: number }>();

  for (const w of widgets) {
    if (w.kind === "notes" || w.locked) continue;
    let rect = rectOf(w);
    if (placed.some((p) => rectsOverlap(rect, p, WIDGET_GAP))) {
      const pos = findFreeSpot(placed, rect.w, rect.h, vw, vh, { x: w.x, y: w.y });
      if (pos.x !== w.x || pos.y !== w.y) {
        moved.set(w.id, pos);
        rect = { ...rect, ...pos };
      }
    }
    placed.push(rect);
  }

  if (moved.size === 0) return widgets;
  return widgets.map((w) => {
    const p = moved.get(w.id);
    return p ? { ...w, ...p } : w;
  });
}
