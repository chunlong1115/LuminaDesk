import { create } from "zustand";
import { EVENTS, onEvent, topbarGet, topbarSave, type TopBarConfig } from "../lib/ipc";

/**
 * 顶部信息条配置：topbar.json 为唯一数据源。
 *
 * 各窗口只持有镜像缓存：写操作先即时更新本地，再串行 `topbar_save`；
 * Rust 落盘后通过 `lumina://topbar-changed` 广播，其它窗口据此收敛。
 */

/** 模块标识（与 Rust topbar::KNOWN_MODULES 对齐） */
export const TOPBAR_MODULES = ["clock", "media", "stats", "quick"] as const;
export type TopBarModule = (typeof TOPBAR_MODULES)[number];

export const TOPBAR_MODULE_LABELS: Record<TopBarModule, string> = {
  clock: "时钟",
  media: "媒体",
  stats: "性能",
  quick: "快捷入口",
};

/** 高度范围（与 Rust topbar 归一化保持一致） */
export const TOPBAR_MIN_HEIGHT = 28;
export const TOPBAR_MAX_HEIGHT = 72;

export function createDefaultTopbar(): TopBarConfig {
  return {
    enabled: false,
    position: "top",
    display_id: "primary",
    height: 36,
    modules: [...TOPBAR_MODULES],
    auto_hide_fullscreen: true,
  };
}

interface TopBarState extends TopBarConfig {
  hydrated: boolean;
  hydrate: () => void;
  setEnabled: (on: boolean) => void;
  setPosition: (position: "top" | "bottom") => void;
  setDisplayId: (id: string) => void;
  setHeight: (height: number) => void;
  toggleModule: (module: TopBarModule, on: boolean) => void;
  /** 模块上移/下移（保持用户自定义顺序） */
  moveModule: (module: TopBarModule, dir: -1 | 1) => void;
  setAutoHide: (on: boolean) => void;
}

let hydrated = false;
let writeChain: Promise<void> = Promise.resolve();
let unlisten: (() => void) | null = null;

/** 仅测试用：重置水合、写链与状态 */
export function _resetTopbarForTest(): void {
  hydrated = false;
  writeChain = Promise.resolve();
  unlisten?.();
  unlisten = null;
  useTopbar.setState({ ...createDefaultTopbar(), hydrated: false });
}

function snapshot(s: TopBarConfig): TopBarConfig {
  return {
    enabled: s.enabled,
    position: s.position,
    display_id: s.display_id,
    height: s.height,
    modules: [...s.modules],
    auto_hide_fullscreen: s.auto_hide_fullscreen,
  };
}

/**
 * 保存并回滚：
 * - 成功时不回写响应，避免旧快照覆盖后续本地操作；
 * - 失败（含只读模式）时重新拉取远端，撤销本地乐观状态。
 */
function persist(set: (state: Partial<TopBarState>) => void, next: TopBarConfig): void {
  writeChain = writeChain
    .then(async () => {
      try {
        await topbarSave(next);
      } catch (e) {
        console.error("topbar save failed", e);
        const remote = await topbarGet().catch(() => null);
        set({ ...(remote ?? createDefaultTopbar()), hydrated: true });
      }
    })
    .catch((e) => console.error("topbar persist failed", e));
}

export const useTopbar = create<TopBarState>((set, get) => ({
  ...createDefaultTopbar(),
  hydrated: false,

  hydrate: () => {
    if (hydrated) return;
    hydrated = true;
    void (async () => {
      try {
        const remote = await topbarGet();
        set({ ...remote, hydrated: true });

        unlisten?.();
        unlisten = await onEvent<TopBarConfig>(EVENTS.topbarChanged, (payload) => {
          set({ ...payload, hydrated: true });
        });
      } catch (e) {
        console.error("topbar hydrate failed", e);
        hydrated = false; // 允许重试
      }
    })();
  },

  setEnabled: (on) => {
    if (get().enabled === on) return;
    const next = { ...snapshot(get()), enabled: on };
    set(next);
    persist(set, next);
  },

  setPosition: (position) => {
    if (get().position === position) return;
    const next = { ...snapshot(get()), position };
    set(next);
    persist(set, next);
  },

  setDisplayId: (display_id) => {
    const id = display_id.trim() || "primary";
    if (get().display_id === id) return;
    const next = { ...snapshot(get()), display_id: id };
    set(next);
    persist(set, next);
  },

  setHeight: (height) => {
    const clamped = Math.min(
      TOPBAR_MAX_HEIGHT,
      Math.max(TOPBAR_MIN_HEIGHT, Math.round(height)),
    );
    if (get().height === clamped) return;
    const next = { ...snapshot(get()), height: clamped };
    set(next);
    persist(set, next);
  },

  toggleModule: (module, on) => {
    const current = get().modules;
    if (on === current.includes(module)) return;
    const modules = on
      ? [...current, module]
      : current.filter((m) => m !== module);
    const next = { ...snapshot(get()), modules };
    set(next);
    persist(set, next);
  },

  moveModule: (module, dir) => {
    const modules = [...get().modules];
    const at = modules.indexOf(module);
    const to = at + dir;
    if (at < 0 || to < 0 || to >= modules.length) return;
    modules.splice(at, 1);
    modules.splice(to, 0, module);
    const next = { ...snapshot(get()), modules };
    set(next);
    persist(set, next);
  },

  setAutoHide: (on) => {
    if (get().auto_hide_fullscreen === on) return;
    const next = { ...snapshot(get()), auto_hide_fullscreen: on };
    set(next);
    persist(set, next);
  },
}));
