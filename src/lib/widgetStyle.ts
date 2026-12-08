import type { CSSProperties } from "react";
import type { WidgetStyle } from "./ipc";

/** 单卡材质：未设置或非法值都回退到 glass（跟随全局毛玻璃） */
export type WidgetMaterial = "glass" | "solid" | "none";

/**
 * `#RRGGBB` → `r, g, b` 三元组。
 * WidgetBox 的强调色沿用既有 `rgba(var(--accent), a)` 写法，因此这里输出三元组。
 */
export function hexToRgbTriplet(hex: string): string | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1] ?? "", 16);
  if (!Number.isFinite(n)) return null;
  return `${(n >> 16) & 0xff}, ${(n >> 8) & 0xff}, ${n & 0xff}`;
}

export function widgetMaterial(style?: WidgetStyle): WidgetMaterial {
  return style?.material === "solid" || style?.material === "none"
    ? style.material
    : "glass";
}

/** 单卡外观 → CSS 自定义属性（未设置的字段不输出，由 CSS 默认值跟随全局） */
export function widgetStyleVars(style?: WidgetStyle): CSSProperties {
  const vars: Record<string, string> = {};

  const accent = style?.accent_color ? hexToRgbTriplet(style.accent_color) : null;
  if (accent) vars["--accent"] = accent;

  if (style?.text_color && hexToRgbTriplet(style.text_color)) {
    vars["--widget-text"] = style.text_color.trim();
  }
  const font = style?.font_family?.trim();
  if (font) vars["--widget-font"] = font;
  if (typeof style?.radius === "number") {
    vars["--widget-radius"] = `${Math.max(0, Math.min(32, style.radius))}px`;
  }
  if (typeof style?.opacity === "number") {
    vars["--widget-opacity"] = String(
      Math.max(0, Math.min(100, style.opacity)) / 100,
    );
  }
  return vars as CSSProperties;
}

/** 是否配置了任意单卡外观（用于控制台显示「恢复跟随全局」） */
export function hasWidgetStyle(style?: WidgetStyle): boolean {
  if (!style) return false;
  return (
    Boolean(style.accent_color) ||
    Boolean(style.text_color) ||
    Boolean(style.font_family?.trim()) ||
    Boolean(style.material) ||
    typeof style.radius === "number" ||
    typeof style.opacity === "number"
  );
}
