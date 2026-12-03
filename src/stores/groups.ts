import { create } from "zustand";
import { orderItems, moveTo } from "../lib/iconOrder";
import {
  containerIcon,
  containerListItems,
  containerOpenItem,
  containerRevealItem,
  desktopIconsGet,
  desktopIconsSet,
  EVENTS,
  groupCreate,
  groupList,
  groupRemove,
  groupUpdate,
  onEvent,
  type ContainerItem,
  type GroupEntry,
} from "../lib/ipc";

/** 内置「桌面」分组 id（展示未归组项，与 Rust DESKTOP_GROUP_ID 对齐） */
export const DESKTOP_GROUP_ID = "desktop";

interface GroupsState {
  /** 是否接管桌面（隐藏系统桌面图标） */
  enabled: boolean;
  groups: GroupEntry[];
  items: ContainerItem[];
  /** 图标 base64（按路径缓存，懒加载） */
  icons: Record<string, string>;
  hydrate: () => void;
  refreshItems: () => Promise<void>;
  ensureIcons: () => void;
  setEnabled: (on: boolean) => Promise<void>;
  /** 本地即时更新几何/锁定并串行落盘 */
  updateGroup: (g: GroupEntry) => void;
  /** 新建收纳箱，返回新建分组（失败/未识别返回 undefined） */
  createGroup: (name: string) => Promise<GroupEntry | undefined>;
  removeGroup: (id: string) => Promise<void>;
  /** 图标移组（默认组不存成员，移入/移出自动生效；index 为插入位） */
  moveItem: (path: string, from: string, to: string, index?: number) => void;
  /** 组内拖拽排序（index 为插入位，0..n） */
  reorderItem: (groupId: string, path: string, index: number) => void;
  openItem: (path: string) => void;
  revealItem: (path: string) => void;
}

let hydrated = false;
let writeChain: Promise<void> = Promise.resolve();
const pendingIcons = new Set<string>();

/** 图标批量提交缓冲：逐个到达的图标先入队，32ms 内合并成一次 set，
 *  避免 N 个图标触发 N 次整个浮层重渲染 */
const iconBuffer: Record<string, string> = {};
let iconFlushTimer: number | null = null;

function scheduleIconFlush(): void {
  if (iconFlushTimer !== null) return;
  iconFlushTimer = window.setTimeout(() => {
    iconFlushTimer = null;
    const batch = { ...iconBuffer };
    for (const key of Object.keys(iconBuffer)) delete iconBuffer[key];
    if (Object.keys(batch).length === 0) return;
    useGroups.setState((s) => ({ icons: { ...s.icons, ...batch } }));
  }, 32);
}

function enqueue(task: () => Promise<unknown>): void {
  writeChain = writeChain
    .then(() => task())
    .then(() => undefined)
    .catch((e) => console.error("group persist failed", e));
}

/** 仅测试用：重置水合与写链状态 */
export function _resetGroupsForTest(): void {
  hydrated = false;
  writeChain = Promise.resolve();
  pendingIcons.clear();
  for (const key of Object.keys(iconBuffer)) delete iconBuffer[key];
  if (iconFlushTimer !== null) {
    window.clearTimeout(iconFlushTimer);
    iconFlushTimer = null;
  }
}

/** 桌面组的展示顺序 = 未归组项按显式 order 排序，未列出的按名称追加 */
function desktopOrderOf(groups: GroupEntry[], items: ContainerItem[]): string[] {
  const dg = groups.find((g) => g.id === DESKTOP_GROUP_ID);
  const assigned = new Set(
    groups.filter((g) => g.id !== DESKTOP_GROUP_ID).flatMap((g) => g.item_paths),
  );
  return orderItems(
    items.filter((i) => !assigned.has(i.path)),
    dg?.item_paths ?? [],
  ).map((i) => i.path);
}

/** 桌面图标分组状态（Rust containers.json 为唯一数据源，本 store 为浮层镜像） */
export const useGroups = create<GroupsState>((set, get) => ({
  enabled: false,
  groups: [],
  items: [],
  icons: {},

  hydrate: () => {
    if (hydrated) return;
    hydrated = true;
    void (async () => {
      try {
        const [enabled, groups, items] = await Promise.all([
          desktopIconsGet(),
          groupList(),
          containerListItems(),
        ]);
        set({ enabled, groups, items });
        if (enabled) get().ensureIcons();
        await onEvent<GroupEntry[]>(EVENTS.groupsChanged, (payload) => set({ groups: payload }));
        await onEvent<boolean>(EVENTS.desktopIconsChanged, (v) => {
          set({ enabled: v });
          if (v) get().ensureIcons();
        });
        await onEvent(EVENTS.fsChanged, () => {
          void get().refreshItems();
        });
      } catch (e) {
        console.error("groups hydrate failed", e);
        hydrated = false; // 失败允许重试
      }
    })();
  },

  refreshItems: async () => {
    try {
      set({ items: await containerListItems() });
      if (get().enabled) get().ensureIcons();
    } catch (e) {
      console.error("desktop items refresh failed", e);
    }
  },

  ensureIcons: () => {
    const { items, icons } = get();
    for (const it of items) {
      if (icons[it.path] || pendingIcons.has(it.path)) continue;
      pendingIcons.add(it.path);
      void containerIcon(it.path)
        .then((b64) => {
          if (!b64 || b64.length < 32) return;
          iconBuffer[it.path] = b64;
          scheduleIconFlush();
        })
        .catch((e) => console.error("icon failed", it.path, e))
        .finally(() => pendingIcons.delete(it.path));
    }
  },

  setEnabled: async (on) => {
    set({ enabled: await desktopIconsSet(on) });
    if (get().enabled) get().ensureIcons();
  },

  updateGroup: (g) => {
    set((s) => ({ groups: s.groups.map((x) => (x.id === g.id ? g : x)) }));
    enqueue(() => groupUpdate(g));
  },

  createGroup: async (name) => {
    const before = new Set(get().groups.map((g) => g.id));
    const groups = await groupCreate(name);
    set({ groups });
    return groups.find((g) => !before.has(g.id));
  },

  removeGroup: async (id) => {
    set({ groups: await groupRemove(id) });
  },

  moveItem: (path, from, to, index) => {
    if (from === to) return;
    const { groups, items } = get();
    const src = groups.find((g) => g.id === from);
    const dst = groups.find((g) => g.id === to);
    if (!src || !dst) return;

    const sourceOrder = from === DESKTOP_GROUP_ID ? desktopOrderOf(groups, items) : src.item_paths;
    if (!sourceOrder.includes(path)) return;

    // 目标顺序：桌面组按「未归组 + 显式排序」计算，自定义组直接用成员表
    const targetOrder = (
      to === DESKTOP_GROUP_ID ? desktopOrderOf(groups, items) : dst.item_paths
    ).filter((p) => p !== path);
    const at = Math.min(Math.max(0, index ?? targetOrder.length), targetOrder.length);
    const inserted = [...targetOrder.slice(0, at), path, ...targetOrder.slice(at)];

    const next = groups.map((g) => {
      if (g.id === from) return { ...g, item_paths: g.item_paths.filter((p) => p !== path) };
      if (g.id === to) return { ...g, item_paths: inserted };
      return g;
    });
    set({ groups: next });

    const srcNext = next.find((g) => g.id === from);
    const dstNext = next.find((g) => g.id === to);
    enqueue(async () => {
      if (srcNext) await groupUpdate(srcNext);
      if (dstNext) await groupUpdate(dstNext);
    });
  },

  reorderItem: (groupId, path, index) => {
    const { groups, items } = get();
    const g = groups.find((x) => x.id === groupId);
    if (!g) return;
    const order = groupId === DESKTOP_GROUP_ID ? desktopOrderOf(groups, items) : g.item_paths;
    const from = order.indexOf(path);
    if (from < 0) return;
    const nextOrder = moveTo(order, from, index);
    if (nextOrder.every((p, i) => p === order[i])) return;
    get().updateGroup({ ...g, item_paths: nextOrder });
  },

  openItem: (path) => {
    void containerOpenItem(path).catch((e) => console.error("open failed", path, e));
  },

  revealItem: (path) => {
    void containerRevealItem(path).catch((e) => console.error("reveal failed", path, e));
  },
}));
