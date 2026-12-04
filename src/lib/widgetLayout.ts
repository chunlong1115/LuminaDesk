import type { WidgetKind } from "./ipc";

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

/** 组件标题（标题栏 / 胶囊展示） */
export const WIDGET_TITLES: Record<WidgetKind, string> = {
  clock: "时钟",
  date: "日期",
  cpuMem: "性能",
  notes: "便签",
  todo: "待办",
  music: "音乐",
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
