/**
 * 浮层坐标夹取（纯函数，便于单测）。
 * 小组件/便签位置以逻辑像素持久化，换分辨率或缩放后可能落在视口外；
 * 渲染侧按实际视口把坐标收回，保证元素外框完整可见。
 */

/** 夹取单轴：保持 [0, limit] 内；元素大于视口（limit < 0）时贴齐 0 */
function clampAxis(pos: number, size: number, viewport: number): number {
  return Math.min(Math.max(0, Math.round(pos)), Math.max(0, Math.round(viewport - size)));
}

/** 把 (x, y) 夹取到视口内：元素外框 w×h 完整可见 */
export function clampPosition(
  x: number,
  y: number,
  w: number,
  h: number,
  vw: number,
  vh: number,
): { x: number; y: number } {
  return {
    x: clampAxis(x, w, vw),
    y: clampAxis(y, h, vh),
  };
}

/**
 * 把盒子外框整体夹进视口：先把超出视口的尺寸收缩到视口，再收回坐标。
 * 收纳箱的缩放手柄固定在右下角，尺寸/坐标超出视口时手柄会落到窗口外，
 * 命中区收不到鼠标（表现为「这个箱子无法调整大小」），故需按实际视口自愈。
 */
export function clampBox(
  x: number,
  y: number,
  w: number,
  h: number,
  vw: number,
  vh: number,
): { x: number; y: number; w: number; h: number } {
  const width = Math.min(Math.round(w), Math.max(0, Math.round(vw)));
  const height = Math.min(Math.round(h), Math.max(0, Math.round(vh)));
  const pos = clampPosition(x, y, width, height, vw, vh);
  return { ...pos, w: width, h: height };
}
