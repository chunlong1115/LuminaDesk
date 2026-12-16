import { create } from "zustand";
import { hasPath, prunePathList, remapPathList } from "../lib/pathRemap";
import {
  dockGet,
  dockSave,
  EVENTS,
  onEvent,
  type DockConfig,
} from "../lib/ipc";
import {
  createDefaultDock,
  normalizeDockIconSize,
  parseLegacyDock,
} from "../lib/dockConfig";

/**
 * 底部 Dock 配置：dock.json 为唯一数据源。
 *
 * 各窗口只持有镜像缓存：写操作先即时更新本地，再串行 `dock_save`；
 * Rust 落盘后通过 `lumina://dock-changed` 广播，其它窗口据此收敛。
 */

/** 旧版 localStorage 键：仅用于一次性迁移，成功写入 dock.json 后删除 */
const LEGACY_KEY = "lumina.dock.v1";

/** 与 Rust MAX_DOCK_ITEMS 对齐 */
const MAX_DOCK_ITEMS = 64;

interface DockState extends DockConfig {
  /** 是否完成远端水合；播种逻辑必须等待该标记，避免覆盖已有 Dock */
  hydrated: boolean;
  hydrate: () => void;
  add: (path: string) => void;
  remove: (path: string) => void;
  setEnabled: (on: boolean) => void;
  setAutoHide: (on: boolean) => void;
  setIconSize: (size: number) => void;
  setMagnification: (on: boolean) => void;
  /** 悬浮模式：浮于普通窗口之上；false = 桌面带模式 */
  setFloating: (on: boolean) => void;
  /** 把 path 移到 beforePath 之前（beforePath 为空则追加到末尾） */
  moveBefore: (path: string, beforePath: string | null) => void;
  /** 文件被移动/重命名后，把固定项里 from 及其子项改成 to */
  remapPath: (from: string, to: string) => void;
  /** 文件/文件夹被删除后，移除指向它及其内部的固定项 */
  prunePath: (removed: string) => void;
  /** 首次展示时用桌面图标播种，避免空 Dock */
  seedOnce: (paths: string[]) => void;
}

/** 水合幂等标记（与 state.hydrated 分离：失败时允许重试） */
let hydrated = false;
let writeChain: Promise<void> = Promise.resolve();
let unlisten: (() => void) | null = null;

/** 仅测试用：重置水合、写链与状态 */
export function _resetDockForTest(): void {
  hydrated = false;
  writeChain = Promise.resolve();
  unlisten?.();
  unlisten = null;
  useDock.setState({ ...createDefaultDock(), hydrated: false });
}

function enqueue(task: () => Promise<void>): void {
  writeChain = writeChain.then(task).catch((e) => {
    console.error("dock persist failed", e);
  });
}

function snapshot(s: DockConfig): DockConfig {
  return {
    enabled: s.enabled,
    items: [...s.items],
    initialized: s.initialized,
    auto_hide: s.auto_hide,
    icon_size: s.icon_size,
    magnification: s.magnification,
    floating: s.floating,
  };
}

function readLegacy(): string | null {
  try {
    return localStorage.getItem(LEGACY_KEY);
  } catch {
    return null;
  }
}

function clearLegacy(): void {
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* 存储不可用时忽略：下次启动会再次尝试迁移 */
  }
}

/**
 * 保存并回滚：
 * - 成功时不回写响应，避免旧快照覆盖后续本地操作；
 * - 失败（含只读模式）时重新拉取远端，撤销本地乐观状态。
 */
function persist(set: (state: Partial<DockState>) => void, next: DockConfig): void {
  enqueue(async () => {
    try {
      await dockSave(next);
    } catch (e) {
      console.error("dock save failed", e);
      const remote = await dockGet().catch(() => null);
      // 回滚到磁盘状态；远端也不存在时回到默认值，避免留下未持久化的幻影配置
      set({ ...(remote ?? createDefaultDock()), hydrated: true });
    }
  });
}

export const useDock = create<DockState>((set, get) => ({
  ...createDefaultDock(),
  hydrated: false,

  hydrate: () => {
    if (hydrated) return;
    hydrated = true;
    void (async () => {
      try {
        let remote = await dockGet();

        // 只有 dock.json 不存在时才导入旧 localStorage，避免覆盖已有配置
        if (!remote) {
          const legacy = parseLegacyDock(readLegacy());
          if (legacy) {
            set({ ...legacy });
            try {
              const saved = await dockSave(legacy);
              remote = saved;
              clearLegacy();
            } catch (e) {
              // 只读或写入失败：保留旧键与内存配置，不丢用户数据
              console.error("dock legacy import failed", e);
            }
          }
        }

        set({ ...(remote ?? createDefaultDock()), hydrated: true });

        unlisten?.();
        unlisten = await onEvent<DockConfig>(EVENTS.dockChanged, (payload) => {
          set({ ...payload, hydrated: true });
        });
      } catch (e) {
        console.error("dock hydrate failed", e);
        hydrated = false; // 允许重试
      }
    })();
  },

  add: (path) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    const prev = get().items;
    if (hasPath(prev, trimmed) || prev.length >= MAX_DOCK_ITEMS) return;
    const next = { ...snapshot(get()), items: [...prev, trimmed], initialized: true };
    set(next);
    persist(set, next);
  },

  remove: (path) => {
    const items = get().items.filter((p) => p !== path);
    if (items.length === get().items.length) return;
    const next = { ...snapshot(get()), items, initialized: true };
    set(next);
    persist(set, next);
  },

  setEnabled: (on) => {
    if (get().enabled === on) return;
    const next = { ...snapshot(get()), enabled: on };
    set(next);
    persist(set, next);
  },

  setAutoHide: (on) => {
    if (get().auto_hide === on) return;
    const next = { ...snapshot(get()), auto_hide: on };
    set(next);
    persist(set, next);
  },

  setIconSize: (size) => {
    const nextSize = normalizeDockIconSize(size);
    if (get().icon_size === nextSize) return;
    const next = { ...snapshot(get()), icon_size: nextSize };
    set(next);
    persist(set, next);
  },

  setMagnification: (on) => {
    if (get().magnification === on) return;
    const next = { ...snapshot(get()), magnification: on };
    set(next);
    persist(set, next);
  },

  setFloating: (on) => {
    if (get().floating === on) return;
    const next = { ...snapshot(get()), floating: on };
    set(next);
    persist(set, next);
  },

  moveBefore: (path, beforePath) => {
    if (path === beforePath) return;
    if (!get().items.includes(path)) return;
    const rest = get().items.filter((p) => p !== path);
    const at = beforePath ? rest.indexOf(beforePath) : rest.length;
    rest.splice(at < 0 ? rest.length : at, 0, path);
    const next = { ...snapshot(get()), items: rest, initialized: true };
    set(next);
    persist(set, next);
  },

  remapPath: (from, to) => {
    const prev = get().items;
    const items = remapPathList(prev, from, to);
    if (items === prev) return;
    const next = { ...snapshot(get()), items, initialized: true };
    set(next);
    persist(set, next);
  },

  prunePath: (removed) => {
    const prev = get().items;
    const items = prunePathList(prev, removed);
    if (items === prev) return;
    const next = { ...snapshot(get()), items, initialized: true };
    set(next);
    persist(set, next);
  },

  seedOnce: (paths) => {
    // 远端水合完成前禁止播种，避免异步配置到达后覆盖用户已有 Dock
    if (!get().hydrated) return;
    if (get().initialized || get().items.length > 0 || paths.length === 0) return;
    const next = {
      ...snapshot(get()),
      items: paths.filter((p) => p.trim() !== "").slice(0, 12),
      initialized: true,
    };
    set(next);
    persist(set, next);
  },
}));
