import { create } from "zustand";
import {
  EVENTS,
  onEvent,
  widgetsList,
  widgetsRemove,
  widgetsUpsert,
  type WidgetConfig,
  type WidgetKind,
} from "../lib/ipc";

export type { WidgetConfig, WidgetKind };

/** 默认组件布局：Rust widgets.json 落地前的水合前兜底（与 commands::widgets::default_widgets 对齐） */
export const DEFAULT_WIDGETS: WidgetConfig[] = [
  { id: "clock", kind: "clock", x: 1696, y: 24, w: 200, h: 96, collapsed: false, locked: false },
  { id: "date", kind: "date", x: 1604, y: 128, w: 300, h: 360, collapsed: false, locked: false },
  { id: "cpuMem", kind: "cpuMem", x: 1624, y: 496, w: 240, h: 160, collapsed: false, locked: false },
  { id: "notes", kind: "notes", x: 1300, y: 340, w: 300, h: 240, collapsed: false, locked: false },
  { id: "todo", kind: "todo", x: 1616, y: 664, w: 280, h: 360, collapsed: false, locked: false },
  { id: "music", kind: "music", x: 1300, y: 592, w: 280, h: 176, collapsed: false, locked: false },
];

interface WidgetsState {
  widgets: WidgetConfig[];
  setWidgets: (widgets: WidgetConfig[]) => void;
  /** 本地即时更新并落盘（拖动/缩放/折叠结束时调用） */
  update: (id: string, patch: Partial<Omit<WidgetConfig, "id" | "kind">>) => void;
  /** 从桌面移除组件并落盘 */
  remove: (id: string) => void;
  /** 从 Rust 加载配置并订阅 widgets-changed 广播（幂等） */
  hydrate: () => void;
}

let hydrated = false;

/** 写链：布局变更按调用序串行落盘，避免并发 upsert 互相覆盖 */
let writeChain: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<unknown>): void {
  writeChain = writeChain
    .then(() => task())
    .then(() => undefined)
    .catch((e) => {
      console.error("widget persist failed", e);
    });
}

/** 仅测试用：重置水合与写链状态 */
export function _resetForTest(): void {
  hydrated = false;
  writeChain = Promise.resolve();
}

/** 组件配置状态（Rust widgets.json 为唯一数据源，本 store 是各窗口的镜像缓存：
 *  管理页写 → Rust 落盘 → emit 广播 → 浮层窗口经监听更新） */
export const useWidgets = create<WidgetsState>((set) => ({
  widgets: DEFAULT_WIDGETS,
  setWidgets: (widgets) => set({ widgets }),
  update: (id, patch) => {
    set((s) => ({
      widgets: s.widgets.map((w) => (w.id === id ? { ...w, ...patch } : w)),
    }));
    // 执行时读最新值：连续拖动合并为一次落盘
    enqueue(async () => {
      const w = useWidgets.getState().widgets.find((x) => x.id === id);
      if (w) await widgetsUpsert(w);
    });
  },
  remove: (id) => {
    set((s) => ({ widgets: s.widgets.filter((w) => w.id !== id) }));
    enqueue(() => widgetsRemove(id));
  },
  hydrate: () => {
    if (hydrated) return;
    hydrated = true;
    void (async () => {
      try {
        const list = await widgetsList();
        // 旧版日期组件（220×96 占位尺寸）一次性升级为整月日历；保持 x/y 不动，
        // 宽度取 250 以避免与右侧音乐组件重叠，高度 360 容纳 6 行日期。
        const upgraded = list.map((w) =>
          w.kind === "date" && w.w === 220 && w.h === 96
            ? { ...w, w: 250, h: 360, collapsed: false }
            : w,
        );
        set({ widgets: upgraded });
        for (const w of upgraded) {
          const old = list.find((x) => x.id === w.id);
          if (old && (old.w !== w.w || old.h !== w.h || old.collapsed !== w.collapsed)) {
            enqueue(() => widgetsUpsert(w));
          }
        }
        await onEvent<WidgetConfig[]>(EVENTS.widgetsChanged, (payload) => {
          set({ widgets: payload });
        });
      } catch (e) {
        console.error("widgets hydrate failed", e);
        hydrated = false; // 失败允许重试
      }
    })();
  },
}));
