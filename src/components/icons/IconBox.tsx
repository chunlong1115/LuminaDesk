import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ContainerItem, type GroupEntry } from "../../lib/ipc";
import { setHitLock } from "../../lib/hitLock";
import { gridDropIndex } from "../../lib/iconOrder";
import { snapMove } from "../../lib/snap";
import { useGroups } from "../../stores/groups";
import styles from "./IconBox.module.css";

const DRAG_THRESHOLD = 3;
const MIN_W = 220;
const MIN_H = 160;
const AUTO_SCROLL_EDGE = 28;
const AUTO_SCROLL_SPEED = 12;
const FLIP_DURATION = 160;

interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface DragState extends Frame {
  mode: "move" | "resize";
  startX: number;
  startY: number;
  moved: boolean;
}

const clampNum = (v: number, min: number, max: number) => Math.min(Math.max(min, v), max);

function gridItems(grid: HTMLElement): HTMLElement[] {
  return Array.from(grid.querySelectorAll<HTMLElement>("[data-icon-item]"));
}

function insertionIndexAt(grid: HTMLElement, x: number, y: number): number {
  return gridDropIndex(
    gridItems(grid).map((el) => el.getBoundingClientRect()),
    x,
    y,
  );
}

function captureItemRects(grid: HTMLElement): Map<string, DOMRect> {
  const rects = new Map<string, DOMRect>();
  for (const el of gridItems(grid)) {
    const path = el.dataset.iconItem;
    if (path) rects.set(path, el.getBoundingClientRect());
  }
  return rects;
}

/**
 * 桌面图标盒子（DeskBox 风格）：标题栏拖动、右下角缩放、可锁定；
 * 图标网格支持双击打开、拖动到其它盒子即移组。
 */
export function IconBox({
  group,
  items,
  onItemMenu,
  onBoxMenu,
  onDragStateChange,
}: {
  group: GroupEntry;
  items: ContainerItem[];
  /** 图标右键（屏幕坐标） */
  onItemMenu: (item: ContainerItem, groupId: string, x: number, y: number) => void;
  /** 盒子空白/标题栏右键（屏幕坐标） */
  onBoxMenu: (group: GroupEntry, x: number, y: number) => void;
  /** 盒内图标开始/结束拖拽（用于挂载桌面投放层） */
  onDragStateChange: (state: { path: string; from: string } | null) => void;
}) {
  const updateGroup = useGroups((s) => s.updateGroup);
  const moveItem = useGroups((s) => s.moveItem);
  const reorderItem = useGroups((s) => s.reorderItem);
  const openItem = useGroups((s) => s.openItem);
  const groups = useGroups((s) => s.groups);
  const icons = useGroups((s) => s.icons);

  const dragRef = useRef<DragState | null>(null);
  const latestRef = useRef<Frame | null>(null);
  /** 盒子 DOM：拖动/缩放期间直写样式，避免每帧 React 重渲染整格图标 */
  const boxRef = useRef<HTMLDivElement | null>(null);
  const paintRafRef = useRef<number | null>(null);
  /** 拖拽排序插入位（0..n，n=末尾） */
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [draggingPath, setDraggingPath] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const ghostRef = useRef<HTMLElement | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const scrollDirectionRef = useRef<-1 | 0 | 1>(0);
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null);
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);

  const stopAutoScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = null;
    scrollDirectionRef.current = 0;
    dragPointerRef.current = null;
  }, []);

  const clearIconDrag = useCallback(() => {
    stopAutoScroll();
    ghostRef.current?.remove();
    ghostRef.current = null;
    setDropIndex(null);
    setDraggingPath(null);
    onDragStateChange(null);
  }, [stopAutoScroll, onDragStateChange]);

  /** 把当前最新几何直写到盒子样式（仅 drag 期间调用） */
  const paintBox = useCallback(() => {
    paintRafRef.current = null;
    const el = boxRef.current;
    const next = latestRef.current;
    if (!el || !next) return;
    el.style.left = `${next.x}px`;
    el.style.top = `${next.y}px`;
    el.style.width = `${next.w}px`;
    el.style.height = `${next.h}px`;
  }, []);

  const scheduleBoxPaint = useCallback(() => {
    if (paintRafRef.current !== null) return;
    paintRafRef.current = requestAnimationFrame(paintBox);
  }, [paintBox]);

  /** 取消拖拽/缩放：样式回到已持久化几何 */
  const restoreBox = useCallback(() => {
    if (paintRafRef.current !== null) {
      cancelAnimationFrame(paintRafRef.current);
      paintRafRef.current = null;
    }
    const el = boxRef.current;
    if (!el) return;
    el.style.left = `${group.x}px`;
    el.style.top = `${group.y}px`;
    el.style.width = `${group.w}px`;
    el.style.height = `${group.h}px`;
  }, [group.x, group.y, group.w, group.h]);

  // 拖动中窗口失焦（Alt+Tab 等）→ 复位，避免命中锁和拖拽状态悬挂
  useEffect(() => {
    const abort = () => {
      if (dragRef.current) {
        dragRef.current = null;
        latestRef.current = null;
        restoreBox();
        setHitLock(false);
      }
      clearIconDrag();
    };
    window.addEventListener("blur", abort);
    return () => {
      window.removeEventListener("blur", abort);
      stopAutoScroll();
      ghostRef.current?.remove();
      if (paintRafRef.current !== null) cancelAnimationFrame(paintRafRef.current);
    };
  }, [clearIconDrag, stopAutoScroll, restoreBox]);

  const begin = (e: React.PointerEvent, mode: "move" | "resize") => {
    if (group.locked || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      x: group.x,
      y: group.y,
      w: group.w,
      h: group.h,
      moved: false,
    };
    latestRef.current = null;
    setHitLock(true);
  };

  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;
    d.moved = true;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let next: Frame;
    if (d.mode === "move") {
      const others = groups
        .filter((g) => g.id !== group.id)
        .map((g) => ({ x: g.x, y: g.y, w: g.w, h: g.h }));
      const p = snapMove({ x: d.x + dx, y: d.y + dy, w: d.w, h: d.h }, others, vw, vh);
      next = { x: p.x, y: p.y, w: d.w, h: d.h };
    } else {
      const w = clampNum(Math.round(d.w + dx), MIN_W, Math.max(MIN_W, vw - d.x));
      const h = clampNum(Math.round(d.h + dy), MIN_H, Math.max(MIN_H, vh - d.y));
      next = { x: d.x, y: d.y, w, h };
    }
    latestRef.current = next;
    scheduleBoxPaint();
  };

  const end = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    setHitLock(false);
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (paintRafRef.current !== null) {
      cancelAnimationFrame(paintRafRef.current);
      paintRafRef.current = null;
    }
    const next = latestRef.current;
    latestRef.current = null;
    if (!next) return;
    if (next.x === d.x && next.y === d.y && next.w === d.w && next.h === d.h) {
      restoreBox();
      return;
    }
    updateGroup({ ...group, ...next });
  };

  const autoScrollStep = () => {
    const grid = gridRef.current;
    const direction = scrollDirectionRef.current;
    const pointer = dragPointerRef.current;
    if (!grid || direction === 0 || !pointer) {
      scrollFrameRef.current = null;
      return;
    }

    const before = grid.scrollTop;
    const max = Math.max(0, grid.scrollHeight - grid.clientHeight);
    grid.scrollTop = clampNum(before + direction * AUTO_SCROLL_SPEED, 0, max);
    setDropIndex(insertionIndexAt(grid, pointer.x, pointer.y));
    if (grid.scrollTop === before) {
      scrollFrameRef.current = null;
      return;
    }
    scrollFrameRef.current = requestAnimationFrame(autoScrollStep);
  };

  const updateAutoScroll = (grid: HTMLElement, x: number, y: number) => {
    const rect = grid.getBoundingClientRect();
    dragPointerRef.current = { x, y };
    scrollDirectionRef.current =
      y < rect.top + AUTO_SCROLL_EDGE ? -1 : y > rect.bottom - AUTO_SCROLL_EDGE ? 1 : 0;

    if (scrollDirectionRef.current === 0) {
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
      return;
    }
    if (scrollFrameRef.current === null) {
      scrollFrameRef.current = requestAnimationFrame(autoScrollStep);
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const idx = dropIndex ?? items.length;
    const raw = e.dataTransfer.getData("application/x-lumina-icon");
    clearIconDrag();
    if (!raw) return;
    try {
      const { path, from } = JSON.parse(raw) as { path?: unknown; from?: unknown };
      if (typeof path !== "string" || typeof from !== "string") return;
      if (from === group.id) {
        const fromIndex = items.findIndex((item) => item.path === path);
        if (gridRef.current && fromIndex >= 0 && idx !== fromIndex && idx !== fromIndex + 1) {
          flipRectsRef.current = captureItemRects(gridRef.current);
        } else {
          flipRectsRef.current = null;
        }
        reorderItem(group.id, path, idx);
      } else {
        flipRectsRef.current = null;
        moveItem(path, from, group.id, idx);
      }
    } catch {
      /* 非法载荷忽略 */
    }
  };

  const ordered = items;

  useLayoutEffect(() => {
    const previous = flipRectsRef.current;
    flipRectsRef.current = null;
    const grid = gridRef.current;
    if (!previous || !grid || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    for (const el of gridItems(grid)) {
      const path = el.dataset.iconItem;
      const before = path ? previous.get(path) : undefined;
      if (!before) continue;
      const after = el.getBoundingClientRect();
      const dx = before.left - after.left;
      const dy = before.top - after.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      el.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)` },
          { transform: "translate(0, 0)" },
        ],
        { duration: FLIP_DURATION, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
    }
  }, [items]);

  return (
    <div
      ref={boxRef}
      className={`${styles.box} ${group.locked ? styles.locked : ""} ${
        dropIndex !== null ? styles.boxDragOver : ""
      }`}
      style={{ left: group.x, top: group.y, width: group.w, height: group.h }}
      data-hit-region=""
      data-group-id={group.id}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("application/x-lumina-icon")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        stopAutoScroll();
        setDropIndex(ordered.length); // 标题栏等网格以外区域 = 追加到末尾
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          stopAutoScroll();
          setDropIndex(null);
        }
      }}
      onDrop={onDrop}
      onContextMenu={(e) => {
        e.preventDefault();
        onBoxMenu(group, e.clientX, e.clientY);
      }}
    >
      <div
        className={styles.header}
        onPointerDown={(e) => begin(e, "move")}
        onPointerMove={onMove}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <span className={styles.title}>{group.name}</span>
        <span className={styles.count}>{ordered.length}</span>
        <button
          className={styles.lockBtn}
          title={group.locked ? "解锁位置" : "锁定位置"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => updateGroup({ ...group, locked: !group.locked })}
        >
          {group.locked ? "已锁" : "锁定"}
        </button>
      </div>

      <div
        ref={gridRef}
        className={`${styles.grid}${dropIndex !== null ? ` ${styles.gridDragActive}` : ""}`}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("application/x-lumina-icon")) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "move";
          setDropIndex(insertionIndexAt(e.currentTarget, e.clientX, e.clientY));
          updateAutoScroll(e.currentTarget, e.clientX, e.clientY);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            stopAutoScroll();
            setDropIndex(null);
          }
        }}
        onDrop={onDrop}
      >
        {ordered.length === 0 ? (
          <div className={styles.empty}>拖动图标到此分组</div>
        ) : (
          ordered.map((it, i) => (
            <div
              key={it.path}
              data-icon-item={it.path}
              className={`${styles.item}${draggingPath === it.path ? ` ${styles.dragging}` : ""}${
                dropIndex === i ? ` ${styles.dropBefore}` : ""
              }${
                dropIndex === ordered.length && i === ordered.length - 1
                  ? ` ${styles.dropAfter}`
                  : ""
              }`}
              draggable
              title={`${it.name}（双击打开，拖动可排序/移组）`}
              onDragStart={(e) => {
                e.dataTransfer.setData(
                  "application/x-lumina-icon",
                  JSON.stringify({ path: it.path, from: group.id }),
                );
                e.dataTransfer.effectAllowed = "move";

                const source = e.currentTarget;
                const rect = source.getBoundingClientRect();
                const ghost = source.cloneNode(true) as HTMLElement;
                ghost.className = `${styles.item} ${styles.dragGhost}`;
                ghost.style.width = `${rect.width}px`;
                ghost.style.height = `${rect.height}px`;
                ghostRef.current?.remove();
                ghostRef.current = ghost;
                document.body.appendChild(ghost);
                e.dataTransfer.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top);
                setDraggingPath(it.path);
                onDragStateChange({ path: it.path, from: group.id });
              }}
              onDragEnd={clearIconDrag}
              onDoubleClick={() => openItem(it.path)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onItemMenu(it, group.id, e.clientX, e.clientY);
              }}
            >
              {icons[it.path] ? (
                <img
                  className={styles.icon}
                  src={`data:image/png;base64,${icons[it.path]}`}
                  alt=""
                  draggable={false}
                />
              ) : (
                <span className={styles.iconPlaceholder} />
              )}
              <span className={styles.name}>{it.name}</span>
            </div>
          ))
        )}
      </div>

      {!group.locked && (
        <div
          className={styles.resize}
          title="调整大小"
          onPointerDown={(e) => begin(e, "resize")}
          onPointerMove={onMove}
          onPointerUp={end}
          onPointerCancel={end}
        />
      )}
    </div>
  );
}
