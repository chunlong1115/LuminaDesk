import type { WidgetConfig, WidgetKind } from "../../lib/ipc";
import { findFreeSpot, widgetRects } from "../../lib/widgetLayout";

/** 组件类型中文名（管理面板展示） */
export const WIDGET_KIND_LABELS: Record<WidgetKind, string> = {
  clock: "时钟",
  date: "日期",
  cpuMem: "CPU/内存",
  notes: "便签",
  todo: "待办",
  music: "音乐",
  weather: "天气",
};

/** 新增组件位置：在视口内寻找不与现有组件重叠的空位（优先左上角） */
export function nextWidgetPos(
  existing: WidgetConfig[],
  size: { w: number; h: number } = { w: 280, h: 176 },
  viewport: { vw: number; vh: number } = { vw: 1536, vh: 816 },
): { x: number; y: number } {
  return findFreeSpot(
    widgetRects(existing),
    size.w,
    size.h,
    viewport.vw,
    viewport.vh,
    { x: 100, y: 100 },
  );
}

let nextId = 0;

/** 新增组件 id：kind + 时间戳 + 计数（同 kind 多次添加不冲突） */
export function newWidgetId(kind: WidgetKind): string {
  nextId += 1;
  return `${kind}-${Date.now()}-${nextId}`;
}

/** 位置输入解析：整数转数字；空白/非法 → 回退原值（不打断用户输入） */
export function parsePos(value: string, fallback: number): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return n;
}
