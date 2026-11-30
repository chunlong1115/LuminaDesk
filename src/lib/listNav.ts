/** 列表键盘导航的纯计算逻辑（与 DOM 解耦，便于单测） */

export interface TypeAheadState {
  text: string;
  at: number;
}

/** 首字母跳转的输入累积窗口 */
export const TYPE_AHEAD_WINDOW_MS = 700;

/** 把索引限制在 [0, len-1]；空列表返回 null，null 视为第一项 */
export function clampIndex(index: number | null, len: number): number | null {
  if (len <= 0) return null;
  if (index === null) return 0;
  return Math.min(Math.max(index, 0), len - 1);
}

/** 相对移动选中项（delta 可正可负），越界钳位；当前无选中视为从头开始 */
export function moveIndex(
  current: number | null,
  len: number,
  delta: number,
): number | null {
  if (len <= 0) return null;
  if (current === null) return clampIndex(0, len);
  return clampIndex(current + delta, len);
}

/** 累积首字母前缀：超过窗口期则重新开始 */
export function appendTypePrefix(
  prev: TypeAheadState | null,
  key: string,
  now: number,
  windowMs = TYPE_AHEAD_WINDOW_MS,
): TypeAheadState {
  const base = prev && now - prev.at <= windowMs ? prev.text : "";
  return { text: `${base}${key}`.toLowerCase(), at: now };
}

/** 按名称前缀查找首个匹配项（大小写不敏感），无匹配返回 null */
export function findByPrefix(names: string[], prefix: string): number | null {
  if (!prefix) return null;
  const p = prefix.toLowerCase();
  const idx = names.findIndex((n) => n.toLowerCase().startsWith(p));
  return idx < 0 ? null : idx;
}
