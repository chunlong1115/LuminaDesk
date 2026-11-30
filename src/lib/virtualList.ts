/** 定高列表的虚拟滚动计算（与 DOM 解耦，便于单测） */

export const LIST_ROW_HEIGHT = 34;
const OVERSCAN = 4;

export interface VisibleRange {
  /** 首个渲染索引（含） */
  start: number;
  /** 末个渲染索引（不含） */
  end: number;
  /** 内容总高度（px），用于撑开滚动区 */
  totalHeight: number;
}

/** 计算可见范围：上下各多渲染 overscan 行，避免快速滚动露白 */
export function visibleRange(
  scrollTop: number,
  viewportH: number,
  rowH: number,
  total: number,
  overscan = OVERSCAN,
): VisibleRange {
  const totalHeight = Math.max(0, total * rowH);
  if (total <= 0 || rowH <= 0) return { start: 0, end: 0, totalHeight };
  const first = Math.floor(Math.max(0, scrollTop) / rowH);
  const visibleCount = Math.ceil(Math.max(0, viewportH) / rowH) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(total, first + visibleCount + overscan);
  return { start, end: Math.max(start, end), totalHeight };
}

/** 让索引 i 完整可见所需的 scrollTop（已包含上下边界判断） */
export function scrollIndexIntoView(
  index: number,
  scrollTop: number,
  viewportH: number,
  rowH: number,
): number {
  if (index < 0 || rowH <= 0) return Math.max(0, scrollTop);
  const top = index * rowH;
  const bottom = top + rowH;
  if (top < scrollTop) return top;
  if (bottom > scrollTop + viewportH) return Math.max(0, bottom - viewportH);
  return scrollTop;
}
