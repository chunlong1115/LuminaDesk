import { create } from "zustand";
import {
  accentPalette,
  clampFontSize,
  clampGridSize,
  clampOpacity,
  fontStack,
  resolveTheme,
  type ResolvedTheme,
} from "../lib/appearance";
import { EVENTS, onEvent, settingsGet, type AppSettings } from "../lib/ipc";

interface AppearanceState {
  /** 设置镜像（Rust 为唯一数据源；用于浮层读取网格/文件名等非 CSS 字段） */
  settings: AppSettings | null;
  /** 当前实际生效的主题 */
  resolvedTheme: ResolvedTheme;
  hydrate: () => void;
}

let hydrated = false;
let media: MediaQueryList | null = null;

function prefersDark(): boolean {
  return media?.matches ?? true;
}

/**
 * 把设置映射为根元素上的 CSS 变量与 data 属性：
 * - data-theme 驱动 tokens.css 的浅/深色令牌；
 * - accent 三件套供控制台、Dock、桌面选中态共用；
 * - 图标/文字不透明度、字号、网格、发光给浮层 CSS 读取；
 * - selected_icon_background / selected_glass 给桌面选中态样式。
 * 返回解析后的主题，供 store 记录。
 */
function applySettings(s: AppSettings): ResolvedTheme {
  if (typeof document === "undefined") return "dark";
  const root = document.documentElement;
  const theme = resolveTheme(s.theme_mode, prefersDark());

  root.dataset.theme = theme;
  root.style.colorScheme = theme;

  const palette = accentPalette(s.accent_color);
  root.style.setProperty("--ld-color-accent", palette.accent);
  root.style.setProperty("--ld-color-accent-strong", palette.accentStrong);
  root.style.setProperty("--ld-color-accent-soft", palette.accentSoft);

  root.style.setProperty("--ld-font-sans", fontStack(s.font_family));
  root.style.setProperty("--ld-icon-opacity", String(clampOpacity(s.icon_opacity)));
  root.style.setProperty("--ld-label-opacity", String(clampOpacity(s.label_opacity)));
  root.style.setProperty(
    "--ld-label-size",
    `${clampFontSize(s.font_size)}px`,
  );
  root.style.setProperty("--ld-grid-w", `${clampGridSize(s.grid_width, 104)}px`);
  root.style.setProperty("--ld-grid-h", `${clampGridSize(s.grid_height, 96)}px`);

  if (s.icon_glow) root.dataset.iconGlow = "true";
  else delete root.dataset.iconGlow;

  root.dataset.selectedBg = s.selected_icon_background === "light" ? "light" : "dark";
  if (s.selected_glass) root.dataset.selectedGlass = "true";
  else delete root.dataset.selectedGlass;

  return theme;
}

/** 外观设置：启动时水合一次，随后跟随 settings-changed 广播即时生效 */
export const useAppearance = create<AppearanceState>((set, get) => ({
  settings: null,
  resolvedTheme: "dark",

  hydrate: () => {
    if (hydrated) return;
    hydrated = true;
    if (typeof window === "undefined") return;

    // 跟随系统：OS 主题变化即时重解析（matchMedia change 通常 < 100ms）
    if (!media && typeof window.matchMedia === "function") {
      media = window.matchMedia("(prefers-color-scheme: dark)");
      const onSystemThemeChange = () => {
        const current = get().settings;
        if (!current) return;
        if (current.theme_mode !== "system") return;
        const theme = applySettings(current);
        set({ resolvedTheme: theme });
      };
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", onSystemThemeChange);
      } else {
        // 旧版 WebView2 回退
        media.addListener?.(onSystemThemeChange);
      }
    }

    void (async () => {
      try {
        const s = await settingsGet();
        set({ settings: s, resolvedTheme: applySettings(s) });
        await onEvent<AppSettings>(EVENTS.settingsChanged, (next) => {
          set({ settings: next, resolvedTheme: applySettings(next) });
        });
      } catch (e) {
        console.error("appearance hydrate failed", e);
        hydrated = false; // 允许重试
      }
    })();
  },
}));
