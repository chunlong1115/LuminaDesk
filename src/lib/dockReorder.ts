/**
 * Dock 图标拖动重排：根据拖动项与悬停项的下标，算出 moveBefore 的目标。
 * - undefined：无需移动（同位置或越界）
 * - null：追加到末尾
 * - string：插到该 path 之前
 */
export function dockMoveTarget(
  paths: readonly string[],
  fromIndex: number,
  toIndex: number,
): string | null | undefined {
  if (fromIndex < 0 || toIndex < 0) return undefined;
  if (fromIndex >= paths.length || toIndex >= paths.length) return undefined;
  if (fromIndex === toIndex) return undefined;
  // 向右拖：放到悬停项之后（其下一项之前）；已在末尾则追加
  return toIndex > fromIndex ? (paths[toIndex + 1] ?? null) : paths[toIndex];
}
