import type { LayoutEntry } from "../../lib/ipc";

export interface Pos {
  x: number;
  y: number;
}

export interface DragParams {
  cellW: number;
  cellH: number;
  cols: number;
  originX: number;
  originY: number;
  snap: number;
}

/** 默认网格位（未持久化过时按列表序摆放） */
export function gridPosOf(index: number, p: DragParams): Pos {
  return {
    x: p.originX + (index % p.cols) * p.cellW,
    y: p.originY + Math.floor(index / p.cols) * p.cellH,
  };
}

/** 实际渲染位：已存布局优先，否则默认网格位 */
export function resolvePos(
  saved: Pos | undefined,
  index: number,
  p: DragParams,
): Pos {
  return saved ?? gridPosOf(index, p);
}

/** 吸附到网格（8px 步进，防微小抖动导致布局脏数据） */
export function snapPos(pos: Pos, p: DragParams): Pos {
  return {
    x: Math.round(pos.x / p.snap) * p.snap,
    y: Math.round(pos.y / p.snap) * p.snap,
  };
}

export interface Cell {
  col: number;
  row: number;
}

/** 位置 → 最近格子（列不小于 0，行不小于 0） */
export function cellOf(pos: Pos, p: DragParams): Cell {
  return {
    col: Math.max(0, Math.round((pos.x - p.originX) / p.cellW)),
    row: Math.max(0, Math.round((pos.y - p.originY) / p.cellH)),
  };
}

/** 格子 → 左上角位置 */
export function cellPos(cell: Cell, p: DragParams): Pos {
  return { x: p.originX + cell.col * p.cellW, y: p.originY + cell.row * p.cellH };
}

export function cellKey(cell: Cell): string {
  return `${cell.col},${cell.row}`;
}

/**
 * 自动对齐：把落点吸附到最近的空闲格子。
 * occupied 为其它图标已占格；目标格被占时按环形由近到远搜索空位，
 * 列数受 maxCol 限制（列内换行），保证不会把图标甩到视口外。
 */
export function snapToCell(
  pos: Pos,
  p: DragParams,
  occupied: Set<string>,
  maxCol: number = p.cols - 1,
): Pos {
  const clampedCol = Math.max(0, Math.min(maxCol, Math.round((pos.x - p.originX) / p.cellW)));
  const base: Cell = {
    col: clampedCol,
    row: Math.max(0, Math.round((pos.y - p.originY) / p.cellH)),
  };
  const free = (c: Cell) => !occupied.has(cellKey(c));
  if (free(base)) return cellPos(base, p);

  for (let radius = 1; radius <= 32; radius += 1) {
    let best: Cell | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let dc = -radius; dc <= radius; dc += 1) {
      for (let dr = -radius; dr <= radius; dr += 1) {
        // 只检查当前环
        if (Math.max(Math.abs(dc), Math.abs(dr)) !== radius) continue;
        const c = { col: base.col + dc, row: base.row + dr };
        if (c.col < 0 || c.col > maxCol || c.row < 0) continue;
        if (!free(c)) continue;
        const d = dc * dc + dr * dr;
        if (d < bestDist) {
          bestDist = d;
          best = c;
        }
      }
    }
    if (best) return cellPos(best, p);
  }
  return cellPos(base, p);
}

/** 按顺序铺满网格（自动排列图标） */
export function autoArrange(paths: string[], p: DragParams): { path: string; x: number; y: number }[] {
  return paths.map((path, i) => ({ path, ...gridPosOf(i, p) }));
}

/**
 * 拖拽落点 → 全部选中项的批量布局条目：
 * 被拖项落在吸附后的 (nx,ny)，其余选中项保持与它的相对偏移。
 * 未存盘项用其默认网格位作为基准（修复：曾用索引 0 导致起点跳位）。
 */
export function dropEntries(
  selected: { path: string; origin: Pos }[],
  draggedPath: string,
  nx: number,
  ny: number,
): LayoutEntry[] {
  const dragged = selected.find((s) => s.path === draggedPath);
  if (!dragged) return [];
  const dx = nx - dragged.origin.x;
  const dy = ny - dragged.origin.y;
  return selected.map((s) => ({
    path: s.path,
    x: s.origin.x + dx,
    y: s.origin.y + dy,
  }));
}
