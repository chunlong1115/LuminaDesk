import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  containerIcon,
  containerListItems,
  containerLoadLayout,
  containerOpenItem,
  containerRevealItem,
  containerSaveLayout,
  desktopIconsGet,
  EVENTS,
  groupAddItem,
  groupCreate,
  groupList,
  groupUpdate,
  onEvent,
  openControl,
  widgetsList,
  widgetsUpsert,
  type ContainerItem,
  type GroupEntry,
  type WidgetKind,
} from "../../lib/ipc";
import { diagTick, shouldEnableDiag } from "../../lib/diag";
import { setHitLock } from "../../lib/hitLock";
import {
  defaultWidgetSize,
  findFreeSpot,
  widgetRects,
  WIDGET_TITLES,
} from "../../lib/widgetLayout";
import { displayFileName, gridCellSize } from "../../lib/appearance";
import { DESKTOP_CONTEXTMENU_EVENT } from "../../lib/hitRegions";
import { placeMenu } from "../../lib/menuPlacement";
import { tidyPlan } from "../../lib/tidy";
import { newWidgetId } from "../control/widgetPanel";
import { useAppearance } from "../../stores/appearance";
import { useDock } from "../../stores/dock";
import { useGroupRename } from "../../stores/renameGroup";
import {
  autoArrange,
  cellKey,
  cellOf,
  dropEntries,
  resolvePos,
  snapToCell,
  type DragParams,
  type Pos,
} from "./dragMath";
import styles from "./ContainerPage.module.css";

/** 内置「桌面」分组 id（仅作排序容器，不展示为盒子） */
const DESKTOP_GROUP_ID = "desktop";

const DRAG: DragParams = {
  cellW: 104,
  cellH: 96,
  cols: 8,
  originX: 16,
  originY: 16,
  snap: 8,
};

interface MenuState {
  x: number;
  y: number;
  path: string | null; // null = 空白区菜单（新建分组）
}

/** 自绘桌面菜单宽度（与 CSS min-width 对齐，用于边缘定位） */
const MENU_W = 232;

type MenuIconName =
  | "open"
  | "reveal"
  | "dock"
  | "box"
  | "widget"
  | "grid"
  | "sort"
  | "refresh"
  | "settings";

/** 菜单行图标：统一 16px 线性图标，颜色跟随强调色 */
function MenuIcon({ name }: { name: MenuIconName }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (name) {
    case "open":
      return (
        <svg {...common}>
          <path d="M14 4h6v6M20 4l-9 9" />
          <path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
        </svg>
      );
    case "reveal":
      return (
        <svg {...common}>
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v3" />
          <circle cx="16" cy="16" r="3" />
          <path d="m18.5 18.5 2 2" />
        </svg>
      );
    case "dock":
      return (
        <svg {...common}>
          <rect x="3" y="14" width="18" height="6" rx="3" />
          <path d="M7 17h.01M12 17h.01M17 17h.01" />
        </svg>
      );
    case "box":
      return (
        <svg {...common}>
          <path d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
          <path d="M12 11v5M9.5 13.5h5" />
        </svg>
      );
    case "widget":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="7" height="7" rx="1.5" />
          <rect x="13" y="4" width="7" height="7" rx="1.5" />
          <rect x="4" y="13" width="7" height="7" rx="1.5" />
          <rect x="13" y="13" width="7" height="7" rx="1.5" />
        </svg>
      );
    case "grid":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="16" height="16" rx="2" />
          <path d="M4 10h16M4 15h16M10 4v16M15 4v16" />
        </svg>
      );
    case "sort":
      return (
        <svg {...common}>
          <path d="M7 5v14M4 16l3 3 3-3M17 19V5M14 8l3-3 3 3" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 5v6h-6" />
        </svg>
      );
  }
}

/**
 * 桌面图标层（只在浮层窗口渲染）：
 * 只读虚拟列表 + 拖拽摆放 + 虚拟分组。
 * 壁纸层容器窗口位于系统 SHELLDLL_DefView 之下，收不到任何鼠标事件，
 * 因此该窗口不再绘制图标（仅保留诊断滴答），交互统一放到 widgets-0 浮层：
 * 每个图标上报命中区（data-hit-region），可点可选可拖。
 */
export function ContainerPage({ surface = "container" }: { surface?: "container" | "overlay" }) {
  const active = surface === "overlay";
  const dockEnabled = useDock((s) => s.enabled);
  // 外观设置：网格尺寸限制图标/文字不重叠；隐藏扩展名只影响展示名
  const gridW = useAppearance((s) => s.settings?.grid_width ?? 104);
  const gridH = useAppearance((s) => s.settings?.grid_height ?? 96);
  const fontSize = useAppearance((s) => s.settings?.font_size ?? 12);
  const hideExtension = useAppearance((s) => s.settings?.hide_extension ?? false);
  const cell = useMemo(() => gridCellSize(gridW, gridH, fontSize), [gridW, gridH, fontSize]);

  const [items, setItems] = useState<ContainerItem[]>([]);
  const [positions, setPositions] = useState<Map<string, Pos>>(new Map());
  const [icons, setIcons] = useState<Map<string, string>>(new Map());
  const [iconErrors, setIconErrors] = useState<Map<string, string>>(new Map());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [groups, setGroups] = useState<GroupEntry[]>([]);
  /** 接管桌面（系统图标已隐藏）：自由图标全部收进「桌面」盒子 */
  const [takeover, setTakeover] = useState(false);
  const [vw, setVw] = useState(() => window.innerWidth);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const menuElRef = useRef<HTMLDivElement>(null);
  const [groupSubmenu, setGroupSubmenu] = useState(false);
  /** 空白处右键 → 「新建小组件」二级菜单是否展开 */
  const [widgetSubmenu, setWidgetSubmenu] = useState(false);

  const dragRef = useRef<{
    startX: number;
    startY: number;
    path: string;
    origin: Pos;
    cur: Pos;
    moved: boolean;
  } | null>(null);
  const bandRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(
    null,
  );
  const pageRef = useRef<HTMLDivElement>(null);
  /** 拖拽中的图标 DOM：位移走 transform（合成层），不触发 React 重渲染 */
  const dragElRef = useRef<HTMLDivElement | null>(null);
  const slotElRef = useRef<HTMLDivElement | null>(null);
  const bandElRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  /** 仅在校验阈值后置位，用于给被拖图标加抓取样式 */
  const [draggingPath, setDraggingPath] = useState<string | null>(null);

  // rAF 回调里读取最新状态（避免把拖拽回调重建为每帧依赖）
  const latestSelected = useRef<Set<string>>(new Set());
  const latestParams = useRef<DragParams | null>(null);
  const latestOccupied = useRef<(exclude: Set<string>) => Set<string>>(() => new Set());

  // 网格列数随视口宽度推导（拖拽吸附与自动排列共用）
  const params = useMemo<DragParams>(
    () => ({
      ...DRAG,
      cellW: cell.w,
      cellH: cell.h,
      cols: Math.max(2, Math.floor((vw - DRAG.originX * 2) / cell.w)),
    }),
    [vw, cell.w, cell.h],
  );

  // 初始加载 + fs-changed 刷新（300ms 去抖由 Rust 侧完成）
  const refresh = useCallback(async () => {
    try {
      const [list, layout, gs, hidden] = await Promise.all([
        containerListItems(),
        containerLoadLayout(),
        groupList(),
        desktopIconsGet(),
      ]);
      setItems(list);
      setGroups(gs);
      setTakeover(hidden);
      setPositions(new Map(layout.map((e) => [e.path, { x: e.x, y: e.y }])));
    } catch (e) {
      console.error("refresh failed", e);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const unlisteners: (() => void)[] = [];
    void onEvent(EVENTS.fsChanged, () => {
      void refresh();
    }).then((f) => unlisteners.push(f));
    void onEvent<GroupEntry[]>(EVENTS.groupsChanged, setGroups).then((f) =>
      unlisteners.push(f),
    );
    void onEvent<boolean>(EVENTS.desktopIconsChanged, setTakeover).then((f) =>
      unlisteners.push(f),
    );
    return () => unlisteners.forEach((f) => f());
  }, [refresh, active]);

  // 视口宽度变化 → 重新计算列数（吸附边界随之更新）
  useEffect(() => {
    if (!active) return;
    const onResize = () => setVw(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [active]);

  // 图标懒加载（shell 图标 → base64，按路径缓存；失败不再重试）。
  // 接管桌面时自由图标不渲染（收进「桌面」盒子，由 groups store 统一加载），
  // 这里必须跳过，否则同一批图标会被重复提取一遍。
  useEffect(() => {
    if (!active || takeover) return;
    let cancelled = false;
    for (const item of items) {
      if (icons.has(item.path) || iconErrors.has(item.path)) continue;
      containerIcon(item.path)
        .then((b64) => {
          if (cancelled) return;
          if (!b64 || b64.length < 32) {
            setIconErrors((m) => new Map(m).set(item.path, "empty"));
            return;
          }
          setIcons((m) => new Map(m).set(item.path, b64));
        })
        .catch((e) => {
          if (cancelled) return;
          console.error("icon invoke failed", item.path, e);
          setIconErrors((m) => new Map(m).set(item.path, String(e)));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [items, icons, iconErrors, active, takeover]);

  // 诊断滴答（S4 回归）：仅 ?diag=1（debug 构建自动携带）时每秒上报
  useEffect(() => {
    if (!shouldEnableDiag(window.location.search)) return;
    const id = window.setInterval(() => {
      void diagTick().catch(() => {});
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // 桌面右键替换：钩子拦截桌面右键 → 在容器局部坐标弹出自定义菜单
  useEffect(() => {
    if (!active) return;
    let unlisten: (() => void) | undefined;
    void onEvent<{ x: number; y: number }>(EVENTS.desktopMenuClick, (p) => {
      setMenu({ x: p.x, y: p.y, path: null });
      setGroupSubmenu(false);
    }).then((f) => {
      unlisten = f;
    });
    return () => unlisten?.();
  }, [active]);

  // 已归入自定义盒子的图标不再占用桌面自由网格（接管后由盒子统一展示）
  const assigned = useMemo(
    () =>
      new Set(
        groups.filter((g) => g.id !== DESKTOP_GROUP_ID).flatMap((g) => g.item_paths),
      ),
    [groups],
  );

  /** 自由网格可见项：接管桌面时隐藏（全部进盒子），否则只显示未归组项 */
  const visibleItems = useMemo(
    () => (takeover ? [] : items.filter((it) => !assigned.has(it.path))),
    [takeover, items, assigned],
  );

  const indexOf = useMemo(() => {
    const m = new Map<string, number>();
    visibleItems.forEach((item, i) => m.set(item.path, i));
    return m;
  }, [visibleItems]);

  const posOf = useCallback(
    (item: ContainerItem): Pos => {
      const saved = positions.get(item.path);
      return resolvePos(saved, indexOf.get(item.path) ?? 0, params);
    },
    [positions, indexOf, params],
  );

  /** 其它图标占用的格子（排除本次拖拽的项），用于吸附时避让 */
  const occupiedCells = useCallback(
    (exclude: Set<string>): Set<string> => {
      const set = new Set<string>();
      for (const it of visibleItems) {
        if (exclude.has(it.path)) continue;
        set.add(cellKey(cellOf(posOf(it), params)));
      }
      return set;
    },
    [visibleItems, posOf, params],
  );

  const clearMenu = useCallback(() => {
    setMenu(null);
    setGroupSubmenu(false);
    setWidgetSubmenu(false);
  }, []);

  // 浮层内被 WebView 接住的右键（弹层遮罩等）→ 兜底打开桌面菜单
  useEffect(() => {
    const onRequest = (e: Event) => {
      const detail = (e as CustomEvent<{ x: number; y: number }>).detail;
      if (!detail) return;
      setMenu({ x: detail.x, y: detail.y, path: null });
      setGroupSubmenu(false);
      setWidgetSubmenu(false);
    };
    window.addEventListener(DESKTOP_CONTEXTMENU_EVENT, onRequest);
    return () => window.removeEventListener(DESKTOP_CONTEXTMENU_EVENT, onRequest);
  }, []);

  // 菜单键盘操作：Esc 关闭，↑/↓ 在菜单项间移动；失焦自动关闭
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        clearMenu();
        return;
      }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const root = menuElRef.current;
      if (!root) return;
      const nodes = Array.from(
        root.querySelectorAll<HTMLButtonElement>("button[data-menu-item]:not(:disabled)"),
      );
      if (nodes.length === 0) return;
      e.preventDefault();
      const idx = nodes.indexOf(document.activeElement as HTMLButtonElement);
      const next =
        e.key === "ArrowDown"
          ? (idx + 1) % nodes.length
          : (idx - 1 + nodes.length) % nodes.length;
      nodes[next]?.focus();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", clearMenu);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", clearMenu);
    };
  }, [menu, clearMenu]);

  // 每帧拖动只读这些最新值（避免闭包过期）
  latestSelected.current = selected;
  latestParams.current = params;
  latestOccupied.current = occupiedCells;

  /** 把落点预览框移到吸附后的目标格 */
  const paintSlot = useCallback((cur: Pos) => {
    const slot = slotElRef.current;
    const d = dragRef.current;
    const p = latestParams.current;
    if (!slot || !d || !p) return;
    const moving = new Set(latestSelected.current);
    moving.add(d.path);
    const target = snapToCell(cur, p, latestOccupied.current(moving), p.cols - 1);
    slot.style.transform = `translate3d(${target.x}px, ${target.y}px, 0)`;
  }, []);

  /** 合并到下一个动画帧：位移用 transform 直写 DOM，避免每帧 React 重渲染 */
  const schedulePaint = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const d = dragRef.current;
      if (d?.moved) {
        const el = dragElRef.current;
        if (el) {
          el.style.transform = `translate3d(${d.cur.x - d.origin.x}px, ${
            d.cur.y - d.origin.y
          }px, 0)`;
        }
        paintSlot(d.cur);
      }
      const b = bandRef.current;
      const bandEl = bandElRef.current;
      if (b && bandEl) {
        bandEl.style.left = `${Math.min(b.x0, b.x1)}px`;
        bandEl.style.top = `${Math.min(b.y0, b.y1)}px`;
        bandEl.style.width = `${Math.abs(b.x1 - b.x0)}px`;
        bandEl.style.height = `${Math.abs(b.y1 - b.y0)}px`;
      }
    });
  }, [paintSlot]);

  /** 复位拖拽期间直写的视觉状态 */
  const resetVisuals = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (dragElRef.current) dragElRef.current.style.transform = "";
    if (bandElRef.current) bandElRef.current.style.display = "none";
  }, []);

  // 拖拽开始（draggingPath 变化）→ 首帧前就位，避免预览/图标闪回原位
  useLayoutEffect(() => {
    const d = dragRef.current;
    if (!draggingPath || !d) return;
    const el = dragElRef.current;
    if (el) {
      el.style.transform = `translate3d(${d.cur.x - d.origin.x}px, ${
        d.cur.y - d.origin.y
      }px, 0)`;
    }
    paintSlot(d.cur);
  }, [draggingPath, paintSlot]);

  /** 自动排列：按当前顺序把自由图标铺回网格 */
  const doAutoArrange = useCallback(() => {
    const entries = autoArrange(
      visibleItems.map((it) => it.path),
      params,
    );
    setPositions((m) => {
      const nm = new Map(m);
      for (const en of entries) nm.set(en.path, { x: en.x, y: en.y });
      return nm;
    });
    if (entries.length > 0) void containerSaveLayout(entries);
    clearMenu();
  }, [visibleItems, params, clearMenu]);

  const toLocal = useCallback((e: React.PointerEvent): Pos => {
    const rect = pageRef.current?.getBoundingClientRect();
    return { x: e.clientX - (rect?.left ?? 0), y: e.clientY - (rect?.top ?? 0) };
  }, []);

  /**
   * 按类型整理（小智/腾讯桌面整理的「一键整理」）：
   * 只处理未归组的图标，同类合并进同名收纳箱，快捷方式等无法判定的保持原位。
   */
  const doTidy = useCallback(async () => {
    const candidates = items.filter((it) => !assigned.has(it.path));
    const plan = tidyPlan(candidates);
    clearMenu();
    if (plan.length === 0) return;
    try {
      let current = groups;
      for (const bucket of plan) {
        let group = current.find((g) => g.id !== DESKTOP_GROUP_ID && g.name === bucket.name);
        if (!group) {
          current = await groupCreate(bucket.name);
          group = current.find((g) => g.id !== DESKTOP_GROUP_ID && g.name === bucket.name);
        }
        if (!group) continue;
        // 合并已有成员，避免覆盖用户手动整理的结果
        const merged = Array.from(new Set([...group.item_paths, ...bucket.paths]));
        current = await groupUpdate({ ...group, item_paths: merged });
      }
      setGroups(current);
    } catch (e) {
      console.error("tidy by type failed", e);
    }
  }, [items, assigned, groups, clearMenu]);

  const onPointerDown = useCallback(
    (e: React.PointerEvent, item?: ContainerItem) => {
      if (e.button !== 0) return;
      clearMenu();
      // 浮层窗口只在命中区内收鼠标：置位命中锁，指针移出图标矩形后拖动不中断
      setHitLock(true);
      const p = toLocal(e);
      if (item) {
        const multi = e.ctrlKey || e.metaKey;
        setSelected((s) => {
          const ns = new Set(multi ? s : []);
          if (multi && s.has(item.path)) ns.delete(item.path);
          else ns.add(item.path);
          return ns;
        });
        // 真实起点 = 该项目的实际渲染位（已存布局或默认网格位）
        const origin = posOf(item);
        dragRef.current = {
          startX: p.x,
          startY: p.y,
          path: item.path,
          origin,
          cur: origin,
          moved: false,
        };
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
      } else {
        // 空白区：开始框选（框体直写 DOM，避免每帧重渲染图标列表）
        setSelected(new Set());
        const b = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        bandRef.current = b;
        const bandEl = bandElRef.current;
        if (bandEl) {
          bandEl.style.display = "block";
          bandEl.style.left = `${p.x}px`;
          bandEl.style.top = `${p.y}px`;
          bandEl.style.width = "0px";
          bandEl.style.height = "0px";
        }
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
      }
    },
    [clearMenu, toLocal, posOf],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const p = toLocal(e);
      if (dragRef.current) {
        const d = dragRef.current;
        const dx = p.x - d.startX;
        const dy = p.y - d.startY;
        if (!d.moved && Math.hypot(dx, dy) > 4) {
          d.moved = true;
          setDraggingPath(d.path); // 只在这里触发一次重渲染
        }
        if (d.moved) {
          d.cur = { x: d.origin.x + dx, y: d.origin.y + dy };
          schedulePaint();
        }
      } else if (bandRef.current) {
        const b = { ...bandRef.current, x1: p.x, y1: p.y };
        bandRef.current = b;
        schedulePaint();
      }
    },
    [toLocal, schedulePaint],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent) => {
      resetVisuals();
      if (dragRef.current) {
        const d = dragRef.current;
        if (d.moved) {
          // 拖到收纳盒上 → 归入该分组，桌面自由网格不再显示该项
          // （拖拽中的图标 z-index 更高，需从命中栈中找最上层的盒子）
          const boxEl = document
            .elementsFromPoint(e.clientX, e.clientY)
            .map((el) => el.closest<HTMLElement>("[data-group-id]"))
            .find((el): el is HTMLElement => el !== null);
          const boxId = boxEl?.dataset.groupId;
          if (boxId && boxId !== DESKTOP_GROUP_ID) {
            const paths = new Set(selected);
            paths.add(d.path);
            void (async () => {
              for (const path of paths) await groupAddItem(boxId, path);
              setGroups(await groupList());
            })();
            dragRef.current = null;
            setDraggingPath(null);
            setHitLock(false);
            return;
          }

          // 用 ref 里的最终位置（状态异步，读 state 会滞后一帧导致落点偏移）
          const moving = new Set(selected);
          moving.add(d.path);
          const occupied = occupiedCells(moving);
          const snapped = snapToCell(d.cur, params, occupied, params.cols - 1);
          const selectedItems = visibleItems.filter((it) => moving.has(it.path));
          const origins = selectedItems.map((it) => ({
            path: it.path,
            origin: posOf(it),
          }));
          const entries = dropEntries(origins, d.path, snapped.x, snapped.y);
          if (entries.length > 0) {
            // 本地立即回填全部移动项（含未持久化的选中项）
            setPositions((m) => {
              const nm = new Map(m);
              for (const en of entries) nm.set(en.path, { x: en.x, y: en.y });
              return nm;
            });
            void containerSaveLayout(entries);
          }
        }
        dragRef.current = null;
        setDraggingPath(null);
      } else if (bandRef.current) {
        // 框选结束：命中检测
        const b = bandRef.current;
        const bx0 = Math.min(b.x0, b.x1);
        const by0 = Math.min(b.y0, b.y1);
        const bx1 = Math.max(b.x0, b.x1);
        const by1 = Math.max(b.y0, b.y1);
        const hit = new Set<string>();
        visibleItems.forEach((item) => {
          const pos = posOf(item);
          if (
            pos.x + params.cellW > bx0 &&
            pos.x < bx1 &&
            pos.y + params.cellH > by0 &&
            pos.y < by1
          ) {
            hit.add(item.path);
          }
        });
        if (hit.size > 0) setSelected(hit);
        bandRef.current = null;
      }
      setHitLock(false);
    },
    [
      resetVisuals,
      visibleItems,
      selected,
      posOf,
      params,
      occupiedCells,
    ],
  );

  // 指针取消/窗口失焦时兜底释放命中锁，避免整窗长期可点
  useEffect(() => {
    const release = () => {
      dragRef.current = null;
      bandRef.current = null;
      resetVisuals();
      setDraggingPath(null);
      setHitLock(false);
    };
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("blur", release);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      setHitLock(false);
    };
  }, [resetVisuals]);

  const onContextMenu = useCallback(
    (e: React.MouseEvent, item?: ContainerItem) => {
      e.preventDefault();
      const p = toLocal(e as unknown as React.PointerEvent);
      setMenu({ x: p.x, y: p.y, path: item?.path ?? null });
      setGroupSubmenu(false);
      setWidgetSubmenu(false);
    },
    [toLocal],
  );

  const onDoubleClick = useCallback((item: ContainerItem) => {
    void containerOpenItem(item.path);
  }, []);

  const doGroupAdd = useCallback(
    async (groupId: string, path: string) => {
      await groupAddItem(groupId, path);
      setGroups(await groupList());
      clearMenu();
    },
    [clearMenu],
  );

  const doGroupCreate = useCallback(async () => {
    // 浮层为免激活窗口，window.prompt 不可靠：先按默认名创建，再让浮层内联命名
    const before = new Set(groups.map((g) => g.id));
    const gs = await groupCreate("收纳箱");
    setGroups(gs);
    const created = gs.find((g) => !before.has(g.id));
    if (!created) return;
    if (menu?.path) {
      await doGroupAdd(created.id, menu.path);
      return;
    }
    useGroupRename.getState().request(created.id);
    clearMenu();
  }, [groups, menu, doGroupAdd, clearMenu]);

  /** 右键新建小组件：落点取指针位置并钳位到视口内，浮层订阅 widgets-changed 即时刷新 */
  const doAddWidget = useCallback(
    async (kind: WidgetKind) => {
      if (!menu) return;
      const existing = await widgetsList().catch(() => []);
      if (kind === "clock" && existing.some((w) => w.kind === "clock")) {
        clearMenu();
        return;
      }
      const size = defaultWidgetSize(kind);
      // 以指针位置为优先落点，自动避开已有组件，避免新卡片覆盖旧卡片
      const pos = findFreeSpot(
        widgetRects(existing),
        size.w,
        size.h,
        window.innerWidth,
        window.innerHeight,
        { x: menu.x + 16, y: menu.y + 16 },
      );
      clearMenu();
      try {
        await widgetsUpsert({
          id: newWidgetId(kind),
          kind,
          ...pos,
          ...size,
          collapsed: false,
          locked: false,
        });
      } catch (e) {
        console.error("create widget failed", e);
      }
    },
    [menu, clearMenu],
  );

  // 壁纸层窗口完全不参与交互（系统 SHELLDLL_DefView 会吞掉点击），只保留诊断滴答
  if (!active) return null;

  // 菜单边缘定位：靠近屏幕底部向上展开，靠近右缘时子菜单向左飞出
  const menuPlaced = menu
    ? placeMenu(
        menu.x,
        menu.y,
        window.innerWidth,
        window.innerHeight,
        MENU_W,
        menu.path ? 180 : 292,
      )
    : null;
  const flyoutLeft = menuPlaced
    ? menuPlaced.left + MENU_W + 210 > window.innerWidth
    : false;

  return (
    <div
      ref={pageRef}
      className={styles.page}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onPointerDown(e);
      }}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onContextMenu={(e) => {
        if (e.target === e.currentTarget) onContextMenu(e);
      }}
    >
      {/* 组件层不再合并进容器：容器位于桌面图标层之下，点击被图标层吞掉，
          组件只能在 widgets-0 浮层窗口渲染（见 widgets_layer.rs 注释） */}

      {visibleItems.map((item) => {
        const isDragged = draggingPath === item.path;
        const pos = posOf(item);
        const isSel = selected.has(item.path);
        const label = displayFileName(item.name, item.is_dir, hideExtension);
        return (
          <div
            key={item.path}
            ref={isDragged ? dragElRef : undefined}
            data-hit-region=""
            className={`${styles.item} ${isSel ? styles.selected : ""}${
              isDragged ? ` ${styles.dragging}` : ""
            }`}
            style={{ left: pos.x, top: pos.y, width: params.cellW, height: params.cellH }}
            onPointerDown={(e) => onPointerDown(e, item)}
            onContextMenu={(e) => onContextMenu(e, item)}
            onDoubleClick={() => onDoubleClick(item)}
            title={label}
          >
            <div className={styles.iconWrap}>
              {icons.get(item.path) ? (
                <img className={styles.icon} src={`data:image/png;base64,${icons.get(item.path)}`} alt="" draggable={false} />
              ) : (
                <div className={styles.iconPlaceholder}>
                  {iconErrors.has(item.path) ? "!" : label.slice(0, 1)}
                </div>
              )}
            </div>
            <div className={styles.label}>{label}</div>
          </div>
        );
      })}

      {/* 吸附落点预览：拖动时提示将要对齐到的格子（位置由 rAF 直写 transform） */}
      {draggingPath && (
        <div
          ref={slotElRef}
          className={styles.slot}
          style={{ width: params.cellW, height: params.cellH }}
        />
      )}

      {/* 框选矩形常驻，显示/几何由 rAF 直写，避免每帧重渲染图标列表 */}
      <div ref={bandElRef} className={styles.band} style={{ display: "none" }} />

      {menu && menuPlaced && (
        <>
          {/* 浮层窗口只在命中区内收鼠标，菜单展开时用全屏遮罩承接外部点击 */}
          <div
            className={styles.backdrop}
            data-hit-region=""
            onPointerDown={clearMenu}
            onContextMenu={(e) => {
              e.preventDefault();
              clearMenu();
            }}
          />
          <div
            ref={menuElRef}
            className={`${styles.menu} ${menuPlaced.above ? styles.menuAbove : ""}`}
            data-hit-region=""
            style={{ left: menuPlaced.left, top: menuPlaced.top }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            role="menu"
            aria-label={menu.path ? "图标操作" : "桌面操作"}
          >
          {menu.path ? (
            <>
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => { void containerOpenItem(menu.path!); clearMenu(); }}
              >
                <MenuIcon name="open" />
                <span className={styles.menuLabel}>打开</span>
              </button>
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => { void containerRevealItem(menu.path!); clearMenu(); }}
              >
                <MenuIcon name="reveal" />
                <span className={styles.menuLabel}>在资源管理器中定位</span>
              </button>
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => {
                  useDock.getState().add(menu.path!);
                  clearMenu();
                }}
              >
                <MenuIcon name="dock" />
                <span className={styles.menuLabel}>添加到 Dock</span>
              </button>
              <div className={styles.menuSep} role="separator" />
              <div className={styles.subWrap} onMouseEnter={() => setGroupSubmenu(true)}>
                <button
                  data-menu-item
                  className={styles.menuItem}
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={groupSubmenu}
                  onClick={() => setGroupSubmenu((v) => !v)}
                >
                  <MenuIcon name="box" />
                  <span className={styles.menuLabel}>移入收纳箱</span>
                  <span className={styles.chevron}>›</span>
                </button>
                {groupSubmenu && (
                  <div
                    className={`${styles.flyout} ${flyoutLeft ? styles.flyoutLeft : ""}`}
                    data-hit-region=""
                    role="menu"
                  >
                    {groups.map((g) => (
                      <button
                        key={g.id}
                        data-menu-item
                        className={styles.menuItem}
                        role="menuitem"
                        onClick={() => void doGroupAdd(g.id, menu.path!)}
                      >
                        <MenuIcon name="box" />
                        <span className={styles.menuLabel}>
                          {g.id === DESKTOP_GROUP_ID ? "桌面（移出）" : g.name}
                        </span>
                      </button>
                    ))}
                    <div className={styles.menuSep} role="separator" />
                    <button
                      data-menu-item
                      className={styles.menuItem}
                      role="menuitem"
                      onClick={() => void doGroupCreate()}
                    >
                      <MenuIcon name="box" />
                      <span className={styles.menuLabel}>新建收纳箱…</span>
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => void doGroupCreate()}
              >
                <MenuIcon name="box" />
                <span className={styles.menuLabel}>新建收纳箱…</span>
              </button>
              <div className={styles.subWrap} onMouseEnter={() => setWidgetSubmenu(true)}>
                <button
                  data-menu-item
                  className={styles.menuItem}
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={widgetSubmenu}
                  onClick={() => setWidgetSubmenu((v) => !v)}
                >
                  <MenuIcon name="widget" />
                  <span className={styles.menuLabel}>新建小组件</span>
                  <span className={styles.chevron}>›</span>
                </button>
                {widgetSubmenu && (
                  <div
                    className={`${styles.flyout} ${flyoutLeft ? styles.flyoutLeft : ""}`}
                    data-hit-region=""
                    role="menu"
                  >
                    {(Object.keys(WIDGET_TITLES) as WidgetKind[]).map((k) => (
                      <button
                        key={k}
                        data-menu-item
                        className={styles.menuItem}
                        role="menuitem"
                        onClick={() => void doAddWidget(k)}
                      >
                        <MenuIcon name="widget" />
                        <span className={styles.menuLabel}>{WIDGET_TITLES[k]}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className={styles.menuSep} role="separator" />
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={doAutoArrange}
              >
                <MenuIcon name="grid" />
                <span className={styles.menuLabel}>自动排列图标</span>
              </button>
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => void doTidy()}
              >
                <MenuIcon name="sort" />
                <span className={styles.menuLabel}>按类型整理</span>
              </button>
              <div className={styles.menuSep} role="separator" />
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => {
                  useDock.getState().setEnabled(!dockEnabled);
                  clearMenu();
                }}
              >
                <MenuIcon name="dock" />
                <span className={styles.menuLabel}>
                  {dockEnabled ? "隐藏 Dock 栏" : "显示 Dock 栏"}
                </span>
                <span className={styles.menuHint}>{dockEnabled ? "已显示" : "已隐藏"}</span>
              </button>
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => { void refresh(); clearMenu(); }}
              >
                <MenuIcon name="refresh" />
                <span className={styles.menuLabel}>刷新</span>
              </button>
              <div className={styles.menuSep} role="separator" />
              <button
                data-menu-item
                className={styles.menuItem}
                role="menuitem"
                onClick={() => {
                  void openControl().catch(() => undefined);
                  clearMenu();
                }}
              >
                <MenuIcon name="settings" />
                <span className={styles.menuLabel}>打开控制台</span>
              </button>
              <div className={styles.menuFooter}>Shift + 右键使用系统菜单</div>
            </>
          )}
          </div>
        </>
      )}
    </div>
  );
}
