import type { CSSProperties } from "react";
import { blurForTier, glassGeometry, glassUsable, padForBlur } from "../../lib/glass";
import { useGlass } from "../../stores/glass";
import styles from "./GlassSurface.module.css";

/**
 * 毛玻璃面板背景：从每屏共享壁纸纹理按虚拟桌面坐标取区域，交给合成器模糊。
 * - 关闭玻璃 → 不渲染，保持原有纯色观感；
 * - 开启但采样失败/拖动中/自动降档 → 只渲染半透明纯色 + 轻噪点兜底；
 * - 正常 → 纹理层（外扩 pad 防边缘渗出）+ 纯色 tint + 噪点。
 */
export function GlassSurface({
  x,
  y,
  w,
  h,
}: {
  /** 面板在窗口内的逻辑几何（窗口坐标 = 主屏工作区原点） */
  x: number;
  y: number;
  w: number;
  h: number;
}) {
  const texture = useGlass((s) => s.texture);
  const enabled = useGlass((s) => s.enabled);
  const dragging = useGlass((s) => s.dragging);
  const degraded = useGlass((s) => s.degraded);

  if (!enabled) return null;

  let blurStyle: CSSProperties | null = null;
  const workArea = texture?.work_area ?? null;
  const virtualBounds = texture?.virtual_bounds ?? null;
  if (glassUsable(texture, enabled, dragging, degraded) && workArea && virtualBounds) {
    const blur = blurForTier(texture.tier);
    const pad = padForBlur(blur);
    const geo = glassGeometry({
      boxX: x,
      boxY: y,
      boxW: w,
      boxH: h,
      scale: texture.scale_factor,
      workArea,
      virtualBounds,
      textureWidth: texture.texture_width,
      textureHeight: texture.texture_height,
      downsample: texture.downsample,
      pad,
    });
    blurStyle = {
      width: geo.width,
      height: geo.height,
      left: -pad,
      top: -pad,
      backgroundImage: `url("${texture.data_url}")`,
      backgroundSize: geo.backgroundSize,
      backgroundPosition: geo.backgroundPosition,
      filter: blur > 0 ? `blur(${blur}px)` : undefined,
    };
  }

  return (
    <div className={styles.surface} aria-hidden>
      {blurStyle && <div className={styles.blur} style={blurStyle} />}
      <div className={styles.tint} />
      <div className={styles.noise} />
    </div>
  );
}
