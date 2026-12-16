import type { GroupEntry, WidgetConfig } from "./ipc";
import {
  WIDGET_GAP,
  findFreeSpot,
  rectsOverlap,
  widgetRects,
  type LayoutRect,
} from "./widgetLayout";

/** 收纳箱之间的最小间距（与小组件间距一致） */
export const GROUP_GAP = WIDGET_GAP;

/** 分组几何矩形（逻辑像素） */
export function groupRect(g: GroupEntry): LayoutRect {
  return { x: g.x, y: g.y, w: g.w, h: g.h };
}

/** 其它收纳箱占位矩形（排除指定 id） */
export function groupRects(groups: GroupEntry[], excludeId?: string): LayoutRect[] {
  return groups.filter((g) => g.id !== excludeId).map(groupRect);
}

/** 浮层中会与收纳箱互相遮挡的矩形：其它收纳箱 + 非便签小组件 */
export function boxObstacles(
  groups: GroupEntry[],
  widgets: WidgetConfig[],
  excludeGroupId?: string,
): LayoutRect[] {
  return [...groupRects(groups, excludeGroupId), ...widgetRects(widgets)];
}

/**
 * 消除收纳箱布局重叠：锁定分组保持原位，其余按序迁移到最近空位；
 * 同时避开 extraObstacles（通常为小组件占位）。
 */
export function resolveGroupOverlaps(
  groups: GroupEntry[],
  vw: number,
  vh: number,
  extraObstacles: LayoutRect[] = [],
): GroupEntry[] {
  const placed: LayoutRect[] = [...extraObstacles];
  const out: GroupEntry[] = [];
  for (const g of groups) {
    const rect = groupRect(g);
    const collides = placed.some((o) => rectsOverlap(rect, o, GROUP_GAP));
    if (g.locked || !collides) {
      out.push(g);
      placed.push(rect);
      continue;
    }
    const pos = findFreeSpot(placed, g.w, g.h, vw, vh, { x: g.x, y: g.y });
    const moved = pos.x === g.x && pos.y === g.y ? g : { ...g, x: pos.x, y: pos.y };
    out.push(moved);
    placed.push({ x: moved.x, y: moved.y, w: g.w, h: g.h });
  }
  return out;
}
