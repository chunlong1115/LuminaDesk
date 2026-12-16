import type { DockConfig } from "./ipc";

/** 默认 Dock 配置：与 Rust `DockStore::default()` 对齐 */
export function createDefaultDock(): DockConfig {
  return {
    enabled: true,
    items: [],
    initialized: false,
    auto_hide: false,
    icon_size: 44,
    magnification: true,
    floating: false,
  };
}

/** 图标尺寸只接受三档；异常值就近归一（与 Rust normalize_icon_size 对齐） */
export function normalizeDockIconSize(size: number): 40 | 44 | 48 {
  if (size <= 41) return 40;
  if (size <= 45) return 44;
  return 48;
}

/**
 * 解析旧版 localStorage 配置（`lumina.dock.v1`）。
 *
 * 仅在 Rust `dock.json` 不存在时调用一次；解析失败返回 null，
 * 由调用方保留旧键，避免迁移异常导致用户配置丢失。
 */
export function parseLegacyDock(raw: string | null): DockConfig | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const p = parsed as {
      enabled?: unknown;
      items?: unknown;
      initialized?: unknown;
      autoHide?: unknown;
      auto_hide?: unknown;
      icon_size?: unknown;
      iconSize?: unknown;
      magnification?: unknown;
      floating?: unknown;
      mode?: unknown;
    };
    const items = Array.isArray(p.items)
      ? p.items.filter((x): x is string => typeof x === "string" && x.trim() !== "")
      : [];
    const iconSizeRaw =
      typeof p.icon_size === "number"
        ? p.icon_size
        : typeof p.iconSize === "number"
          ? p.iconSize
          : 44;
    return {
      enabled: p.enabled !== false,
      items,
      initialized: p.initialized === true,
      auto_hide: p.autoHide === true || p.auto_hide === true,
      icon_size: normalizeDockIconSize(iconSizeRaw),
      magnification: p.magnification !== false,
      floating: p.floating === true || p.mode === "floating",
    };
  } catch {
    return null;
  }
}
