/**
 * 毛玻璃纯函数：档位 → 模糊半径、面板背景几何。
 *
 * 核心思路（与 Rust `glass.rs` 对齐）：每台显示器只有一张共享壁纸纹理，
 * 所有玻璃面板按「虚拟桌面坐标」从同一张纹理取区域；模糊交给 WebView2 合成器
 * （CSS filter），不做逐容器 CPU 裁剪。
 */

export interface RectPx {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 与 Rust `glass::GlassTexture` 对齐 */
export interface GlassTexture {
  available: boolean;
  generation: number;
  tier: string;
  downsample: number;
  data_url: string | null;
  texture_width: number;
  texture_height: number;
  virtual_bounds: RectPx | null;
  work_area: RectPx | null;
  scale_factor: number;
  source: string;
  reason: string | null;
}

/** 档位 → 模糊半径（CSS 像素）；兜底/未知返回 0（不模糊） */
export function blurForTier(tier: string): number {
  switch (tier) {
    case "high":
      return 26;
    case "balanced":
      return 18;
    case "performance":
      return 8;
    default:
      return 0;
  }
}

/** 模糊外扩：过滤会让边缘透明渗出，模糊层需比面板四周多出约 2 倍半径 */
export function padForBlur(blur: number): number {
  return blur <= 0 ? 0 : Math.ceil(blur * 2);
}

export interface GlassGeometryInput {
  /** 面板在窗口内的逻辑坐标/尺寸（窗口坐标即主屏工作区原点） */
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  /** 主屏缩放因子（逻辑 → 物理） */
  scale: number;
  /** 主屏工作区（物理像素） */
  workArea: RectPx;
  /** 纹理覆盖的虚拟桌面范围（物理像素） */
  virtualBounds: RectPx;
  /** 纹理像素尺寸 */
  textureWidth: number;
  textureHeight: number;
  /** 纹理降采样倍数 */
  downsample: number;
  /** 模糊外扩（CSS 像素） */
  pad: number;
}

export interface GlassGeometry {
  /** 模糊层尺寸（面板 + 四周外扩） */
  width: number;
  height: number;
  backgroundSize: string;
  backgroundPosition: string;
}

/**
 * 计算模糊层几何：把共享纹理按虚拟桌面坐标铺到面板上。
 * 纹理在窗口内逻辑尺寸 = 纹理像素 × 降采样 / 缩放；
 * 虚拟桌面原点在窗口内的逻辑位置 = (virtual.x - workArea.x) / 缩放。
 */
export function glassGeometry(input: GlassGeometryInput): GlassGeometry {
  const scale = input.scale > 0 ? input.scale : 1;
  const downsample = Math.max(1, input.downsample);
  const renderedW = (input.textureWidth * downsample) / scale;
  const renderedH = (input.textureHeight * downsample) / scale;

  const virtualOriginX = (input.virtualBounds.x - input.workArea.x) / scale;
  const virtualOriginY = (input.virtualBounds.y - input.workArea.y) / scale;

  // 模糊层相对窗口的位置（面板左上角外扩 pad）
  const layerLeft = input.boxX - input.pad;
  const layerTop = input.boxY - input.pad;

  return {
    width: input.boxW + input.pad * 2,
    height: input.boxH + input.pad * 2,
    backgroundSize: `${renderedW}px ${renderedH}px`,
    backgroundPosition: `${virtualOriginX - layerLeft}px ${virtualOriginY - layerTop}px`,
  };
}

/** 是否可以使用共享纹理（关闭玻璃、拖动中、自动降档、纹理不可用 → 使用纯色兜底） */
export function glassUsable(
  texture: GlassTexture | null,
  enabled: boolean,
  dragging: boolean,
  degraded: boolean,
): texture is GlassTexture {
  return (
    enabled &&
    !dragging &&
    !degraded &&
    texture !== null &&
    texture.available &&
    typeof texture.data_url === "string" &&
    texture.data_url.length > 0 &&
    texture.virtual_bounds !== null &&
    texture.work_area !== null &&
    texture.texture_width > 0 &&
    texture.texture_height > 0 &&
    texture.downsample > 0
  );
}

/**
 * 启动 3 秒帧时间是否超出预算（规范 2.3：平均 > 20ms 或掉帧率 > 10% 自动降档）。
 * 仅作为会话内单向降档判据；不会自动回升。
 */
export function isFrameBudgetExceeded(avgMs: number, droppedRatio: number): boolean {
  if (!Number.isFinite(avgMs) || !Number.isFinite(droppedRatio)) return false;
  return avgMs > 20 || droppedRatio > 0.1;
}
