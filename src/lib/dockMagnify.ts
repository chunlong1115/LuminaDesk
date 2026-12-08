/** Dock 图标几何常量：与 Dock.module.css 的默认值保持一致 */
export const DOCK_GAP = 6;
export const DOCK_PAD = 12;
export const DOCK_DEFAULT_ICON = 44;

export interface DockMagnifyResult {
  scale: number;
  dx: number;
  lift: number;
}

const IDENTITY: DockMagnifyResult = { scale: 1, dx: 0, lift: 0 };

/**
 * 悬停磁吸放大：距离指针越近放得越大，相邻图标向两侧让位。
 *
 * 参数化图标尺寸，保证 40/44/48 三档下中心距与命中计算一致；
 * 关闭放大时直接返回恒等结果，避免无意义的指针重算。
 */
export function dockMagnify(
  pointerX: number | null,
  index: number,
  icon: number = DOCK_DEFAULT_ICON,
  enabled = true,
  gap: number = DOCK_GAP,
  pad: number = DOCK_PAD,
): DockMagnifyResult {
  if (!enabled || pointerX === null) return IDENTITY;
  const center = pad + index * (icon + gap) + icon / 2;
  const d = pointerX - center;
  const near = Math.exp(-(d * d) / (2 * 55 * 55));
  const spread = Math.exp(-(d * d) / (2 * 80 * 80));
  const scale = 1 + 0.55 * near;
  // 相邻图标向两侧让位，形成磁吸扩散
  const dx = Math.max(-18, Math.min(18, -d * 0.22 * spread));
  return { scale, dx, lift: -(scale - 1) * 16 };
}

/** 指针位置对应的最近图标下标（图标尺寸变化时命中计算同步变化） */
export function dockActiveIndex(
  pointerX: number | null,
  count: number,
  icon: number = DOCK_DEFAULT_ICON,
  gap: number = DOCK_GAP,
  pad: number = DOCK_PAD,
): number | null {
  if (pointerX === null || count <= 0) return null;
  return Math.max(
    0,
    Math.min(count - 1, Math.round((pointerX - pad - icon / 2) / (icon + gap))),
  );
}

/** 拖动落位时指针对应的插入槽位（0..count） */
export function dockSlotIndex(
  clientX: number,
  barLeft: number,
  count: number,
  icon: number = DOCK_DEFAULT_ICON,
  gap: number = DOCK_GAP,
  pad: number = DOCK_PAD,
): number {
  if (count <= 0) return 0;
  return Math.max(
    0,
    Math.min(count - 1, Math.floor((clientX - barLeft - pad) / (icon + gap))),
  );
}
