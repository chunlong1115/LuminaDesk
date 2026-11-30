/** 图标排序纯函数（MyDockFinder 式拖拽重排：显式顺序 + 插入位计算） */

export interface Orderable {
  path: string;
  name: string;
}

/**
 * 按显式顺序排列；顺序表中未出现的项按名称追加到末尾（新文件不会打乱已有排序）。
 */
export function orderItems<T extends Orderable>(items: T[], order: string[]): T[] {
  const rank = new Map(order.map((p, i) => [p, i]));
  return items.slice().sort((a, b) => {
    const ra = rank.get(a.path) ?? Number.MAX_SAFE_INTEGER;
    const rb = rank.get(b.path) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
}

/** 按路径顺序映射为数据项（路径失效的跳过），用于分组内展示 */
export function itemsInOrder<T extends { path: string }>(items: T[], order: string[]): T[] {
  const byPath = new Map(items.map((i) => [i.path, i]));
  return order.map((p) => byPath.get(p)).filter((x): x is T => x !== undefined);
}

/**
 * 拖拽插入：dropIndex 是「拖动前列表」中的插入位（0..n）。
 * 先把源元素取出，再按取出后的索引插入（源在目标之前时索引 -1）。
 */
export function moveTo<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return list.slice();
  const out = list.slice();
  const [item] = out.splice(from, 1);
  const at = Math.min(Math.max(0, to > from ? to - 1 : to), out.length);
  out.splice(at, 0, item as T);
  return out;
}

export interface GridCellRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * 计算网格中的拖拽插入位。rects 必须保持当前展示顺序，返回拖动前列表的 0..n。
 * 行间空白对应两行边界，首行上方和末行下方分别对应首尾。
 */
export function gridDropIndex(rects: readonly GridCellRect[], x: number, y: number): number {
  if (rects.length === 0) return 0;

  interface Row {
    top: number;
    bottom: number;
    start: number;
    end: number;
    cells: { index: number; rect: GridCellRect }[];
  }

  const rows: Row[] = [];
  rects.forEach((rect, index) => {
    const row = rows.find((candidate) => Math.abs(candidate.top - rect.top) <= 1);
    if (row) {
      row.cells.push({ index, rect });
      row.end = index + 1;
    } else {
      rows.push({
        top: rect.top,
        bottom: rect.top + rect.height,
        start: index,
        end: index + 1,
        cells: [{ index, rect }],
      });
    }
  });
  rows.sort((a, b) => a.top - b.top);

  const first = rows[0];
  if (!first || y < first.top) return 0;

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row) continue;
    if (y > row.bottom) {
      const next = rows[rowIndex + 1];
      if (next && y < next.top) return next.start;
      continue;
    }

    const before = row.cells.find((cell) => x < cell.rect.left + cell.rect.width / 2);
    return before?.index ?? row.end;
  }

  return rects.length;
}
