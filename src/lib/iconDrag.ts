/** 收纳箱图标拖放意图：指针拖拽与 HTML5 拖放共用的纯逻辑 */

export interface IconDropTarget {
  /** 目标盒子 id */
  groupId: string;
  /** 目标列表插入位（0..targetCount） */
  index: number;
}

/** 拖拽中的共享状态（IconBoxes 持有，源/目标盒子共同渲染反馈） */
export interface IconDragState {
  /** 被拖拽图标路径 */
  path: string;
  /** 源盒子 id */
  from: string;
  /** 当前悬停的目标盒子 id；null = 盒子之外的桌面 */
  over: string | null;
  /** 目标盒子内的插入位；null = 尚未计算 */
  index: number | null;
}

export type IconDropAction =
  | { kind: "none" }
  | { kind: "reorder"; index: number }
  | { kind: "move"; to: string; index: number };

/** 插入位夹取到 0..count（非法值按末尾处理） */
export function clampDropIndex(index: number, count: number): number {
  const max = Math.max(0, count);
  if (!Number.isFinite(index)) return max;
  return Math.min(Math.max(0, Math.trunc(index)), max);
}

/**
 * 松手动作解析：
 * - 未落在任何盒子：非桌面组移回桌面（追加末尾），桌面组自身无动作；
 * - 落在源盒：组内排序；
 * - 落在其它盒：移组并插入到目标插入位。
 */
export function resolveIconDrop(
  from: string,
  target: IconDropTarget | null,
  sourceCount: number,
  targetCount: number,
  desktopId: string,
): IconDropAction {
  if (!target) {
    if (from === desktopId) return { kind: "none" };
    return { kind: "move", to: desktopId, index: Number.MAX_SAFE_INTEGER };
  }
  if (target.groupId === from) {
    return { kind: "reorder", index: clampDropIndex(target.index, sourceCount) };
  }
  return {
    kind: "move",
    to: target.groupId,
    index: clampDropIndex(target.index, targetCount),
  };
}
