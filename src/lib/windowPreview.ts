/** Dock 窗口预览面板的卡片布局常量与纯计算（与 WindowPreview.module.css 保持一致） */

/** 单张卡片宽度（px） */
export const PREVIEW_CARD_WIDTH = 220;
/** 卡片间距（px） */
export const PREVIEW_CARD_GAP = 10;
/** 面板左右/上下内边距（px） */
export const PREVIEW_PANEL_PADDING = 10;
/** 单次最多展示的窗口数 */
export const PREVIEW_MAX_WINDOWS = 6;

/** 面板宽度：卡片数 × 卡片宽 + 间距 + 内边距；超过上限按上限计，无卡片时为 0 */
export function previewPanelWidth(count: number): number {
  const n = Math.min(Math.max(Math.trunc(count), 0), PREVIEW_MAX_WINDOWS);
  if (n === 0) return 0;
  return n * PREVIEW_CARD_WIDTH + (n - 1) * PREVIEW_CARD_GAP + PREVIEW_PANEL_PADDING * 2;
}

/** 截取最多 PREVIEW_MAX_WINDOWS 个窗口（保持原顺序，不修改入参） */
export function limitPreviewWindows<T>(windows: readonly T[]): T[] {
  return windows.slice(0, PREVIEW_MAX_WINDOWS);
}
