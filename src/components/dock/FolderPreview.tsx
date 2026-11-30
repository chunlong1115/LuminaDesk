import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fsDelete,
  fsMove,
  fsRename,
  listDirectory,
  type ContainerItem,
} from "../../lib/ipc";
import {
  appendTypePrefix,
  clampIndex,
  findByPrefix,
  moveIndex,
} from "../../lib/listNav";
import { placePanel } from "../../lib/panelPlacement";
import { buildCrumbs } from "../../lib/pathCrumbs";
import {
  LIST_ROW_HEIGHT,
  scrollIndexIntoView,
  visibleRange,
} from "../../lib/virtualList";
import styles from "./FolderPreview.module.css";

/** 导航栈条目：进入子文件夹前缓存的父目录快照 + 滚动位置 */
interface NavEntry {
  path: string;
  items: ContainerItem[];
  scrollTop: number;
}

interface FolderPreviewProps {
  /** 面板左上角锚点（屏幕坐标 px） */
  anchorX: number;
  anchorY: number;
  /** 初始打开的目录 */
  initialPath: string;
  /** 外部请求关闭（点击空白 / Esc / 上级单击） */
  onClose: () => void;
  /** 点击文件时的回调（文件夹预览内单击/右键打开） */
  onOpen: (path: string) => void;
  /** 点击"在资源管理器中显示"的回调 */
  onReveal: (path: string) => void;
  /** 文件被移动/重命名后的路径变更通知（用于同步 Dock 固定项） */
  onPathMoved?: (from: string, to: string) => void;
  /** 文件/文件夹被删除后的通知（用于清理 Dock 固定项） */
  onPathRemoved?: (path: string) => void;
}

/**
 * 文件夹堆叠预览面板：
 * - 面包屑层级导航（祖先可点击直达）
 * - 子文件夹递归展开（导航栈 + 目录缓存，返回上级零 IO）
 * - 返回上级自动恢复滚动位置
 * - 键盘导航：Backspace 返回 / ↑↓ 选中 / Enter 打开 / Esc 分级关闭
 * - 焦点态 + 选中高亮（可访问性）
 * - 每个条目右键菜单：展开/打开、显示位置、复制路径、重命名、删除（危险分组）
 */
export function FolderPreview({
  anchorX,
  anchorY,
  initialPath,
  onClose,
  onOpen,
  onReveal,
  onPathMoved,
  onPathRemoved,
}: FolderPreviewProps) {
  const [path, setPath] = useState(initialPath);
  const [entries, setEntries] = useState<ContainerItem[]>([]);
  const [stack, setStack] = useState<NavEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    item: ContainerItem;
  } | null>(null);
  /** 键盘选中索引 */
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  /** 拖拽进入的目录条目索引（面板内 drop 高亮） */
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);
  /** 虚拟滚动的滚动位置与视口高度 */
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(0);

  const listRef = useRef<HTMLDivElement | null>(null);
  /** 目录缓存（path → 条目列表） */
  const cacheRef = useRef<Map<string, ContainerItem[]>>(new Map());
  /** 每个访问过目录的滚动位置（path → scrollTop） */
  const scrollMapRef = useRef<Map<string, number>>(new Map());
  /** 首字母跳转的输入缓冲 */
  const typeBufRef = useRef({ text: "", at: 0 });
  /** 正在预取中的目录（避免重复请求） */
  const prefetchingRef = useRef<Set<string>>(new Set());
  /** 悬停预取定时器 */
  const prefetchTimerRef = useRef<number | null>(null);

  /** 悬停文件夹时预取目录内容，双击进入零等待 */
  const schedulePrefetch = useCallback((item: ContainerItem) => {
    if (!item.is_dir) return;
    if (prefetchTimerRef.current !== null) window.clearTimeout(prefetchTimerRef.current);
    prefetchTimerRef.current = window.setTimeout(() => {
      const key = item.path;
      if (cacheRef.current.has(key) || prefetchingRef.current.has(key)) return;
      prefetchingRef.current.add(key);
      void listDirectory(key)
        .then((items) => {
          cacheRef.current.set(key, items);
        })
        .catch(() => {
          /* 预取失败静默：真正进入时会再次尝试并展示错误 */
        })
        .finally(() => prefetchingRef.current.delete(key));
    }, 150);
  }, []);

  // 卸载时清理未触发的预取定时器
  useEffect(
    () => () => {
      if (prefetchTimerRef.current !== null) window.clearTimeout(prefetchTimerRef.current);
    },
    [],
  );

  // 跟踪列表视口高度（虚拟滚动需要）
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const sync = () => setViewportH(el.clientHeight);
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  /** 加载并显示指定目录（invalidate=true 跳过缓存强制刷新） */
  const loadDir = useCallback(
    async (target: string, invalidate = false) => {
      if (!invalidate) {
        const cached = cacheRef.current.get(target);
        if (cached) {
          setEntries(cached);
          setLoading(false);
          return;
        }
      }
      setLoading(true);
      try {
        const items = await listDirectory(target);
        cacheRef.current.set(target, items);
        setEntries(items);
      } catch (e) {
        console.warn("FolderPreview listDirectory failed:", target, e);
        setEntries([]);
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // path 变化时加载目录 + 恢复滚动位置
  useEffect(() => {
    void loadDir(path);
    // 恢复该路径的滚动位置（若之前访问过）
    requestAnimationFrame(() => {
      const saved = scrollMapRef.current.get(path);
      if (saved !== undefined && listRef.current) {
        listRef.current.scrollTop = saved;
      }
    });
    setSelectedIndex(null);
  }, [path, loadDir]);

  /** 保存当前目录的滚动位置到 Map */
  const saveScroll = useCallback(() => {
    if (listRef.current) {
      scrollMapRef.current.set(path, listRef.current.scrollTop);
    }
  }, [path]);

  /** 把完整路径切成可点击的 segments（最后一项为当前目录） */
  const crumbs = useMemo(() => buildCrumbs(path), [path]);

  // ---- 导航 ----

  /** 单击条目：只做选中（打开/展开走双击或 Enter） */
  const handleItemSelect = useCallback(
    (_item: ContainerItem, index: number) => {
      setMenu(null);
      setSelectedIndex(index);
    },
    [],
  );

  /** 激活条目：文件夹→压栈并进入；文件→直接打开（双击 / Enter / 右键菜单"展开"） */
  const handleItemActivate = useCallback(
    (item: ContainerItem, index: number) => {
      setMenu(null);
      setSelectedIndex(index);
      if (item.is_dir) {
        saveScroll();
        setStack((prev) => [
          ...prev,
          {
            path,
            items: entries,
            scrollTop: listRef.current?.scrollTop ?? 0,
          },
        ]);
        setPath(item.path);
      } else {
        onOpen(item.path);
      }
    },
    [path, entries, saveScroll, onOpen],
  );

  /** 返回上一级（从导航栈恢复，零 IO）；返回后选中刚离开的子文件夹 */
  const handleBack = useCallback(() => {
    if (stack.length === 0) return;
    const idx = stack.length - 1;
    const parent = stack[idx]!;
    const childPath = path;
    // 保存当前滚动位置到 Map（跨调用持久化）
    scrollMapRef.current.set(path, listRef.current?.scrollTop ?? 0);
    setStack(stack.slice(0, idx));
    setEntries(parent.items);
    setPath(parent.path);
    // 双层 rAF：等目录切换的 effect 跑完（它会清空选中），再恢复选中并滚到可见
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (el) el.scrollTop = parent.scrollTop;
      requestAnimationFrame(() => {
        const ci = parent.items.findIndex(
          (e) => e.path.toLowerCase() === childPath.toLowerCase(),
        );
        if (ci < 0) return;
        setSelectedIndex(ci);
        const l = listRef.current;
        if (l) {
          l.scrollTop = scrollIndexIntoView(ci, l.scrollTop, l.clientHeight, LIST_ROW_HEIGHT);
        }
      });
    });
  }, [path, stack]);

  /** 跳转到指定祖先路径（面包屑点击），中间路径全部压栈；跳转后选中通往当前目录的那一级 */
  const navigateToAncestor = useCallback(
    (targetPath: string) => {
      const targetKey = targetPath.toLowerCase();
      if (targetKey === path.toLowerCase()) return; // 已是当前，忽略
      // 当前路径中位于目标路径下一级的目录（用于跳转后选中）
      const segIdx = crumbs.findIndex((c) => c.path.toLowerCase() === targetKey);
      const childPath = segIdx >= 0 ? (crumbs[segIdx + 1]?.path ?? null) : null;

      saveScroll();
      const idx = stack.findIndex((e) => e.path.toLowerCase() === targetKey);
      if (idx >= 0) {
        // 栈里已有 target，直接截断 + 恢复
        const target = stack[idx]!; // idx >= 0 已排除越界
        scrollMapRef.current.set(path, listRef.current?.scrollTop ?? 0);
        setStack(stack.slice(0, idx));
        setEntries(target.items);
        setPath(target.path);
        requestAnimationFrame(() => {
          const l = listRef.current;
          if (l) l.scrollTop = target.scrollTop;
          if (!childPath) return;
          const ci = target.items.findIndex(
            (e) => e.path.toLowerCase() === childPath.toLowerCase(),
          );
          if (ci < 0) return;
          setSelectedIndex(ci);
          if (l) {
            l.scrollTop = scrollIndexIntoView(ci, l.scrollTop, l.clientHeight, LIST_ROW_HEIGHT);
          }
        });
      } else {
        // 栈里没有：当作新目录打开（走 path 变化触发的 loadDir）
        scrollMapRef.current.set(path, listRef.current?.scrollTop ?? 0);
        setPath(targetPath);
        setSelectedIndex(null);
      }
    },
    [path, stack, saveScroll, crumbs],
  );

  // ---- 右键菜单 ----

  const openContextMenu = useCallback(
    (e: React.MouseEvent, item: ContainerItem, index: number) => {
      e.preventDefault();
      e.stopPropagation();
      setMenu({ x: e.clientX, y: e.clientY, item });
      setSelectedIndex(index);
    },
    [],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  /** 重命名：prompt → Rust → 刷新当前目录 */
  const handleRename = useCallback(
    async (item: ContainerItem) => {
      const newName = window.prompt("重命名为：", item.name);
      closeMenu();
      if (!newName || newName === item.name) return;
      try {
        const moved = await fsRename(item.path, newName.trim());
        onPathMoved?.(item.path, moved);
        // 只 invalidate 当前目录（祖先不需要：祖先列表里的直接子条目没变）
        await loadDir(path, true);
        setSelectedIndex(null);
      } catch (e) {
        console.warn("rename failed:", e);
        window.alert(
          typeof e === "string" ? `重命名失败：${e}` : `重命名失败${JSON.stringify(e)}`,
        );
      }
    },
    [closeMenu, loadDir, path, onPathMoved],
  );

  /** 删除：confirm → Rust → 刷新当前目录 */
  const handleDelete = useCallback(
    async (item: ContainerItem) => {
      closeMenu();
      const label = item.is_dir ? `文件夹 "${item.name}"` : `"${item.name}"`;
      const ok = window.confirm(`确定要删除 ${label} 吗？\n\n此操作无法撤销。`);
      if (!ok) return;
      try {
        await fsDelete(item.path);
        onPathRemoved?.(item.path);
        await loadDir(path, true);
        setSelectedIndex(null);
      } catch (e) {
        console.warn("delete failed:", e);
        window.alert(
          typeof e === "string" ? `删除失败：${e}` : `删除失败${JSON.stringify(e)}`,
        );
      }
    },
    [closeMenu, loadDir, path, onPathRemoved],
  );

  /** 把拖入的文件/文件夹移动到目标文件夹里 */
  const handleMoveInto = useCallback(
    async (source: string, folder: ContainerItem) => {
      // 源已在该文件夹内 → 无操作（Rust 侧同样会识别为同路径）
      const parent = source.replace(/[/\\][^/\\]+$/, "");
      if (parent.toLowerCase() === folder.path.toLowerCase()) return;
      try {
        const moved = await fsMove(source, folder.path);
        onPathMoved?.(source, moved);
        // 目录内容变化：清空全部缓存（源目录与目标目录都可能被缓存过）
        cacheRef.current.clear();
        await loadDir(path, true);
        setSelectedIndex(null);
      } catch (e) {
        console.warn("move failed:", e);
        window.alert(
          typeof e === "string" ? `移动失败：${e}` : `移动失败${JSON.stringify(e)}`,
        );
      }
    },
    [loadDir, path, onPathMoved],
  );

  // ---- 键盘导航 ----

  /** 选中并把条目滚动到可见（虚拟滚动下按行高计算，不依赖 DOM 是否已渲染） */
  const selectIndex = useCallback((next: number | null) => {
    setSelectedIndex(next);
    if (next === null) return;
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (!el) return;
      el.scrollTop = scrollIndexIntoView(next, el.scrollTop, el.clientHeight, LIST_ROW_HEIGHT);
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isMenuOpen = !!menu;
      const target = e.target as HTMLElement | null;
      // 输入框内不拦截按键
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;

      if (e.key === "Escape") {
        e.preventDefault();
        if (isMenuOpen) closeMenu();
        else if (stack.length > 0) handleBack();
        else onClose();
        return;
      }

      // 菜单打开时不响应列表导航
      if (isMenuOpen) return;

      // Alt+↑ / Alt+← 返回上一级（Windows 资源管理器习惯）
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowLeft")) {
        if (stack.length > 0) {
          e.preventDefault();
          handleBack();
        }
        return;
      }

      switch (e.key) {
        case "Backspace":
          if (stack.length > 0) {
            e.preventDefault();
            handleBack();
          }
          return;
        case "ArrowUp":
          e.preventDefault();
          selectIndex(moveIndex(selectedIndex, entries.length, -1));
          return;
        case "ArrowDown":
          e.preventDefault();
          selectIndex(moveIndex(selectedIndex, entries.length, 1));
          return;
        case "Home":
          e.preventDefault();
          selectIndex(clampIndex(0, entries.length));
          return;
        case "End":
          e.preventDefault();
          selectIndex(clampIndex(entries.length - 1, entries.length));
          return;
        case "PageUp":
          e.preventDefault();
          selectIndex(moveIndex(selectedIndex, entries.length, -10));
          return;
        case "PageDown":
          e.preventDefault();
          selectIndex(moveIndex(selectedIndex, entries.length, 10));
          return;
        case "Enter":
        case " ":
          if (selectedIndex !== null && selectedIndex >= 0 && selectedIndex < entries.length) {
            e.preventDefault();
            handleItemActivate(entries[selectedIndex]!, selectedIndex);
          }
          return;
      }

      // 首字母/前缀跳转（700ms 内连续输入累积成前缀）
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const state = appendTypePrefix(typeBufRef.current, e.key, Date.now());
        typeBufRef.current = state;
        const idx = findByPrefix(
          entries.map((it) => it.name),
          state.text,
        );
        if (idx !== null) selectIndex(idx);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    menu,
    stack.length,
    selectedIndex,
    entries,
    handleBack,
    handleItemActivate,
    closeMenu,
    onClose,
    selectIndex,
  ]);

  // panel mount 后让列表容器可聚焦（Tab 导航的起点）
  useEffect(() => {
    listRef.current?.focus();
  }, []);

  // ---- 面板定位（水平钳位，上方放不下时改为向下展开） ----

  const placement = useMemo(
    () => placePanel(anchorX, anchorY, window.innerWidth),
    [anchorX, anchorY],
  );

  const folderName = path.split(/[/\\]/).pop() ?? path;

  /** 虚拟滚动可见区间 */
  const visible = useMemo(
    () => visibleRange(scrollTop, viewportH, LIST_ROW_HEIGHT, entries.length),
    [scrollTop, viewportH, entries.length],
  );

  return (
    <>
      <div
        className={styles.backdrop}
        data-hit-region=""
        onPointerDown={() => {
          closeMenu();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          closeMenu();
        }}
      />
      <div
        className={`${styles.panel}${placement.below ? ` ${styles.panelBelow}` : ""}`}
        data-hit-region=""
        style={{ left: placement.x, top: anchorY }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          closeMenu();
        }}
      >
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            {stack.length > 0 && (
              <button
                type="button"
                className={styles.backBtn}
                onClick={handleBack}
                title="返回上级 (Backspace)"
              >
                ←
              </button>
            )}
            {/* 面包屑：祖先可点击，当前目录不可点 */}
            <div className={styles.breadcrumb} title={path}>
              {crumbs.map((c, i) =>
                i === crumbs.length - 1 ? (
                  <span key={c.path} className={styles.breadcrumbCurrent}>
                    {c.label}
                  </span>
                ) : (
                  <span key={c.path} className={styles.breadcrumbSegment}>
                    <button
                      type="button"
                      className={styles.breadcrumbBtn}
                      onClick={() => navigateToAncestor(c.path)}
                    >
                      {c.label}
                    </button>
                    <span className={styles.breadcrumbSep}>›</span>
                  </span>
                ),
              )}
            </div>
          </div>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            title="关闭"
          >
            ✕
          </button>
        </div>

        <div
          ref={listRef}
          className={styles.list}
          tabIndex={0}
          onScroll={(e) => {
            setScrollTop(e.currentTarget.scrollTop);
            saveScroll();
          }}
          onDragLeave={() => setDropTargetIndex(null)}
          onClick={(e) => {
            // 点空白处取消选中
            if (e.target === e.currentTarget) setSelectedIndex(null);
          }}
          onDoubleClick={(e) => {
            // 双击空白处返回上一级（资源管理器习惯）
            if (e.target === e.currentTarget && stack.length > 0) handleBack();
          }}
          role="list"
          aria-label={`${folderName} 的内容`}
        >
          {loading ? (
            <div className={styles.loading}>加载中…</div>
          ) : entries.length === 0 ? (
            <div className={styles.empty}>此文件夹为空</div>
          ) : (
            <div
              className={styles.virtualSpacer}
              style={{ height: visible.totalHeight }}
            >
              {entries.slice(visible.start, visible.end).map((item, k) => {
                const i = visible.start + k;
                return (
                  <button
                    key={item.path}
                    type="button"
                    data-idx={i}
                    role="listitem"
                    draggable
                    className={`${styles.item} ${styles.itemVirtual}${selectedIndex === i ? ` ${styles.itemSelected}` : ""}${dropTargetIndex === i ? ` ${styles.itemDropTarget}` : ""}`}
                    style={{ top: i * LIST_ROW_HEIGHT }}
                    onClick={() => handleItemSelect(item, i)}
                    onDoubleClick={() => handleItemActivate(item, i)}
                    onPointerEnter={() => schedulePrefetch(item)}
                    onContextMenu={(e) => openContextMenu(e, item, i)}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/x-lumina-dock", item.path);
                      e.dataTransfer.setData("text/plain", item.path);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                      if (!item.is_dir) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dropTargetIndex !== i) setDropTargetIndex(i);
                    }}
                    onDragLeave={(e) => {
                      // 只有鼠标真的离开该条目时才清理
                      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      if (
                        e.clientX < rect.left ||
                        e.clientX > rect.right ||
                        e.clientY < rect.top ||
                        e.clientY > rect.bottom
                      ) {
                        if (dropTargetIndex === i) setDropTargetIndex(null);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDropTargetIndex(null);
                      if (!item.is_dir) return;
                      const source =
                        e.dataTransfer.getData("application/x-lumina-dock") ||
                        e.dataTransfer.getData("text/plain");
                      // 只处理本应用内部的拖拽数据（外部拖入的纯文本不当作路径）
                      if (!source || !e.dataTransfer.types.includes("application/x-lumina-dock")) {
                        return;
                      }
                      void handleMoveInto(source, item);
                    }}
                  >
                    <span className={styles.itemIcon}>
                      {item.is_dir
                        ? "📁"
                        : item.name.split(".").pop()?.toUpperCase().slice(0, 3) ?? "FILE"}
                    </span>
                    <span className={styles.itemName}>{item.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {!loading && entries.length > 0 && (
          <div className={styles.footer}>{entries.length} 项</div>
        )}
      </div>

      {menu && (
        <div
          className={styles.menu}
          data-hit-region=""
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => {
              const idx = entries.findIndex((e) => e.path === menu.item.path);
              handleItemActivate(menu.item, idx >= 0 ? idx : 0);
              closeMenu();
            }}
          >
            {menu.item.is_dir ? "展开" : "打开"}
          </button>
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => {
              onReveal(menu.item.path);
              closeMenu();
            }}
          >
            在资源管理器中显示
          </button>
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => {
              void navigator.clipboard.writeText(menu.item.path);
              closeMenu();
            }}
          >
            复制路径
          </button>
          <div className={styles.menuSeparator} />
          <button
            type="button"
            className={styles.menuItem}
            onClick={() => void handleRename(menu.item)}
          >
            重命名
          </button>
          <button
            type="button"
            className={`${styles.menuItem} ${styles.menuDanger}`}
            onClick={() => void handleDelete(menu.item)}
          >
            删除
          </button>
        </div>
      )}
    </>
  );
}
