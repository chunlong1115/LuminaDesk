/**
 * 外观纯函数：主题解析、强调色令牌、边界钳位、字体回退、文件名展示。
 * 不读写 DOM 与设置，便于单测；实际应用见 stores/appearance.ts。
 */

export const DEFAULT_ACCENT = "#4cc2ff";
export const DEFAULT_FONT_STACK =
  '"Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", sans-serif';

export const FONT_SIZE_MIN = 10;
export const FONT_SIZE_MAX = 32;
export const GRID_MIN = 40;
export const GRID_MAX = 160;
/** 桌面自由网格的单元格最小宽度（图标 40 + 内边距） */
export const GRID_CELL_MIN_W = 64;
/** 图标容器 + 上下内边距的固定高度（与 ContainerPage.module.css 对齐） */
export const ICON_AREA_H = 52;

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

/** 强调色预设（clean-room 自选色板，不取自参考产品） */
export const ACCENT_PRESETS = [
  { name: "天青", value: "#4cc2ff" },
  { name: "靛蓝", value: "#5b7cff" },
  { name: "紫罗兰", value: "#8b5cf6" },
  { name: "翡翠", value: "#10b981" },
  { name: "琥珀", value: "#f59e0b" },
  { name: "樱粉", value: "#ec4899" },
] as const;

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface AccentPalette {
  /** 主强调色（#RRGGBB） */
  accent: string;
  /** 按下/渐变深色端 */
  accentStrong: string;
  /** 选中底色（带透明度） */
  accentSoft: string;
}

export function parseHexColor(input: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(input.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1]!, 16);
  return { r: (n >> 16) & 0xff, g: (n >> 8) & 0xff, b: n & 0xff };
}

export function toHexColor({ r, g, b }: Rgb): string {
  const clamp = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
  return `#${[clamp(r), clamp(g), clamp(b)]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("")}`;
}

/** 强调色 → 三个 CSS 令牌；非法输入回退默认天青 */
export function accentPalette(hex: string): AccentPalette {
  const rgb = parseHexColor(hex) ?? parseHexColor(DEFAULT_ACCENT)!;
  const dark = (v: number) => v * 0.82;
  return {
    accent: toHexColor(rgb),
    accentStrong: toHexColor({ r: dark(rgb.r), g: dark(rgb.g), b: dark(rgb.b) }),
    accentSoft: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.16)`,
  };
}

/** 主题模式 + 系统偏好 → 实际主题 */
export function resolveTheme(mode: string, prefersDark: boolean): ResolvedTheme {
  if (mode === "light") return "light";
  if (mode === "dark") return "dark";
  return prefersDark ? "dark" : "light";
}

/** 不透明度钳位；非有限值回退 1 */
export function clampOpacity(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.min(1, Math.max(0, v));
}

/** 图标文字字号钳位（逻辑像素） */
export function clampFontSize(v: number): number {
  if (!Number.isFinite(v)) return 12;
  return Math.round(Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, v)));
}

/** 网格尺寸钳位；非有限值回退指定默认 */
export function clampGridSize(v: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.round(Math.min(GRID_MAX, Math.max(GRID_MIN, v)));
}

/**
 * 字体族 → 可用的 CSS font-family：
 * 用户字体始终排在系统栈前面，缺失时自动回退，绝不会变成浏览器默认衬线字体。
 */
export function fontStack(family: string): string {
  const name = family.trim().replace(/["']/g, "").slice(0, 128);
  if (!name) return DEFAULT_FONT_STACK;
  return `"${name}", ${DEFAULT_FONT_STACK}`;
}

/**
 * 字体是否可用：用同一段文本分别测量「自定义字体优先栈」与「系统栈」，
 * 宽度相同说明浏览器没有命中自定义字体（已静默回退）。仅用于 UI 提示。
 */
export function fontLooksAvailable(
  family: string,
  measure: (cssFont: string) => number,
): boolean {
  const name = family.trim();
  if (!name) return true;
  const fallbackWidth = measure(`16px ${DEFAULT_FONT_STACK}`);
  const customWidth = measure(`16px "${name.replace(/["']/g, "")}", ${DEFAULT_FONT_STACK}`);
  return Math.abs(customWidth - fallbackWidth) > 0.01;
}

/**
 * 桌面自由网格单元格尺寸。
 * 高度至少容纳图标区 + 两行文字，避免把网格调小后图标/文字与下一行重叠。
 */
export function gridCellSize(
  gridWidth: number,
  gridHeight: number,
  fontSize: number,
): { w: number; h: number } {
  const w = Math.max(GRID_CELL_MIN_W, clampGridSize(gridWidth, 104));
  const font = clampFontSize(fontSize);
  const minH = Math.ceil(ICON_AREA_H + font * 1.4 * 2 + 8);
  const h = Math.max(minH, clampGridSize(gridHeight, 96));
  return { w, h };
}

/**
 * 桌面图标显示名：
 * - 文件夹保持原名；
 * - 快捷方式（.lnk / .url）始终隐藏扩展名（与资源管理器一致）；
 * - 开启「隐藏扩展名」时，其余文件只去掉最后一个扩展名。
 */
export function displayFileName(
  name: string,
  isDir: boolean,
  hideExtension: boolean,
): string {
  if (isDir) return name;
  if (/\.(lnk|url)$/i.test(name)) return name.slice(0, name.length - 4);
  if (!hideExtension) return name;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
