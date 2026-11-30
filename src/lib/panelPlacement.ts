/** 文件夹预览面板的定位计算：锚点水平钳位 + 上方空间不足时改为向下弹出 */

export const PANEL_WIDTH = 280;
export const PANEL_MAX_HEIGHT = 400;
const GAP = 20;
const MARGIN = 8;

export interface PanelPlacement {
  /** 面板中心 x（配合 CSS translate(-50%)） */
  x: number;
  /** 上方放不下时改为在锚点下方展开 */
  below: boolean;
}

/**
 * @param anchorX 锚点（Dock 图标中心）屏幕 x
 * @param anchorY 锚点屏幕 y
 * @param viewportW 视口宽度
 * @param panelW 面板宽度
 * @param panelH 面板预估最大高度
 */
export function placePanel(
  anchorX: number,
  anchorY: number,
  viewportW: number,
  panelW = PANEL_WIDTH,
  panelH = PANEL_MAX_HEIGHT,
): PanelPlacement {
  const half = panelW / 2;
  const minX = MARGIN + half;
  // 视口比面板还窄时退化为左对齐，避免 minX > maxX 造成抖动
  const maxX = Math.max(minX, viewportW - MARGIN - half);
  const x = Math.min(Math.max(anchorX, minX), maxX);
  const below = anchorY - panelH - GAP < MARGIN;
  return { x, below };
}
