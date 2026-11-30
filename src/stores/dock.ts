import { create } from "zustand";
import { hasPath, prunePathList, remapPathList } from "../lib/pathRemap";

/**
 * 底部 Dock 配置：localStorage 持久化 + BroadcastChannel 跨窗口同步
 * （控制窗口开关 Dock 时，桌面浮层立即生效，无需重启）。
 */
const KEY = "lumina.dock.v1";
const CHANNEL = "lumina-dock";

interface Persisted {
  enabled: boolean;
  items: string[];
  /** 是否已用桌面图标初始化过（只自动播种一次） */
  initialized: boolean;
  /** 鼠标离开后自动隐藏，靠近底边再唤出 */
  autoHide: boolean;
}

interface DockState extends Persisted {
  add: (path: string) => void;
  remove: (path: string) => void;
  setEnabled: (on: boolean) => void;
  setAutoHide: (on: boolean) => void;
  /** 把 path 移到 beforePath 之前（beforePath 为空则追加到末尾） */
  moveBefore: (path: string, beforePath: string | null) => void;
  /** 文件被移动/重命名后，把固定项里 from 及其子项改成 to */
  remapPath: (from: string, to: string) => void;
  /** 文件/文件夹被删除后，移除指向它及其内部的固定项 */
  prunePath: (removed: string) => void;
  /** 首次展示时用桌面图标播种，避免空 Dock */
  seedOnce: (paths: string[]) => void;
}

function load(): Persisted {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Persisted>;
      return {
        enabled: p.enabled !== false,
        items: Array.isArray(p.items)
          ? p.items.filter((x): x is string => typeof x === "string")
          : [],
        initialized: p.initialized === true,
        autoHide: p.autoHide === true,
      };
    }
  } catch {
    /* 损坏数据回退默认值 */
  }
  return { enabled: true, items: [], initialized: false, autoHide: false };
}

const channel =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL) : null;

function save(state: Persisted) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
}

function snapshot(s: Persisted): Persisted {
  return {
    enabled: s.enabled,
    items: s.items,
    initialized: s.initialized,
    autoHide: s.autoHide,
  };
}

export const useDock = create<DockState>((set, get) => ({
  ...load(),

  add: (path) => {
    // Windows 路径大小写不敏感：同一快捷方式以不同大小写/尾分隔符加入时视为重复
    if (hasPath(get().items, path)) return;
    const items = [...get().items, path];
    const next = { ...snapshot(get()), items, initialized: true };
    set(next);
    save(next);
    channel?.postMessage(next);
  },

  remove: (path) => {
    const items = get().items.filter((p) => p !== path);
    const next = { ...snapshot(get()), items, initialized: true };
    set(next);
    save(next);
    channel?.postMessage(next);
  },

  setEnabled: (on) => {
    const next = { ...snapshot(get()), enabled: on };
    set(next);
    save(next);
    channel?.postMessage(next);
  },

  setAutoHide: (on) => {
    const next = { ...snapshot(get()), autoHide: on };
    set(next);
    save(next);
    channel?.postMessage(next);
  },

  moveBefore: (path, beforePath) => {
    if (path === beforePath) return;
    if (!get().items.includes(path)) return;
    const rest = get().items.filter((p) => p !== path);
    const at = beforePath ? rest.indexOf(beforePath) : rest.length;
    rest.splice(at < 0 ? rest.length : at, 0, path);
    const next = { ...snapshot(get()), items: rest, initialized: true };
    set(next);
    save(next);
    channel?.postMessage(next);
  },

  remapPath: (from, to) => {
    const prev = get().items;
    const items = remapPathList(prev, from, to);
    if (items === prev) return;
    const next = { ...snapshot(get()), items, initialized: true };
    set(next);
    save(next);
    channel?.postMessage(next);
  },

  prunePath: (removed) => {
    const prev = get().items;
    const items = prunePathList(prev, removed);
    if (items === prev) return;
    const next = { ...snapshot(get()), items, initialized: true };
    set(next);
    save(next);
    channel?.postMessage(next);
  },

  seedOnce: (paths) => {
    if (get().initialized || get().items.length > 0 || paths.length === 0) return;
    const next = { ...snapshot(get()), items: paths.slice(0, 12), initialized: true };
    set(next);
    save(next);
    channel?.postMessage(next);
  },
}));

// 其它窗口（控制面板/桌面浮层）的变更 → 同步到本窗口
channel?.addEventListener("message", (e: MessageEvent<Persisted>) => {
  const p = e.data;
  if (!p || typeof p !== "object" || !Array.isArray(p.items)) return;
  useDock.setState({
    enabled: p.enabled !== false,
    items: p.items.filter((x): x is string => typeof x === "string"),
    initialized: p.initialized === true,
    autoHide: p.autoHide === true,
  });
});
