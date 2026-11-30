/**
 * Dock 右键菜单定位（纯函数，便于单测）。
 * 菜单以指针为锚点弹出；靠近屏幕右缘时左移收回，靠近底边（Dock 在屏幕下方）
 * 时翻转到指针上方展开，保证菜单完整可见。
 */

/** 菜单最小占位（与 Dock.module.css 的 min-width / 5 项高度对齐） */
export const MENU_WIDTH = 186;
export const MENU_HEIGHT = 162;
const MARGIN = 8;

export interface MenuPlacement {
  left: number;
  top: number;
  /** 是否向上翻转展开 */
  above: boolean;
}

export function placeMenu(
  x: number,
  y: number,
  viewportW: number,
  viewportH: number,
  menuW = MENU_WIDTH,
  menuH = MENU_HEIGHT,
): MenuPlacement {
  const maxLeft = Math.max(MARGIN, viewportW - menuW - MARGIN);
  const left = Math.min(Math.max(MARGIN, Math.round(x)), maxLeft);
  const above = y + menuH + MARGIN > viewportH;
  const top = above ? Math.max(MARGIN, Math.round(y) - menuH) : Math.round(y);
  return { left, top, above };
}
