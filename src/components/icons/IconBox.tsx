import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type ContainerItem, type GroupEntry } from "../../lib/ipc";
import { displayFileName } from "../../lib/appearance";
import { sanitizeGroupName, GROUP_NAME_MAX } from "../../lib/groupName";
import { resolveIconDrop, type IconDragState, type IconDropTarget } from "../../lib/iconDrag";
import { setHitLock } from "../../lib/hitLock";
import { gridDropIndex } from "../../lib/iconOrder";
import { snapMove } from "../../lib/snap";
import { boxObstacles, GROUP_GAP } from "../../lib/groupLayout";
import { limitResizeToFree, separateMove } from "../../lib/widgetLayout";
import { setActiveIfWidgets } from "../../lib/windowRole";
import { useAppearance } from "../../stores/appearance";
import { DESKTOP_GROUP_ID, useGroups } from "../../stores/groups";
import { useGroupRename } from "../../stores/renameGroup";
import { useWidgets } from "../../stores/widgets";
import { GlassSurface } from "../glass/GlassSurface";
import styles from "./IconBox.module.css";

const DRAG_THRESHOLD = 3;
/** 图标拖拽启动阈值（比盒体拖动略大，避免双击时误启动） */
const ICON_DRAG_THRESHOLD = 4;
const MIN_W = 220;
const MIN_H = 160;
/** 卷起态（Fences Roll up）只保留标题栏 */
const HEADER_H = 34;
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

/** 图标按下但尚未越过阈值的候选拖拽 */
interface IconPress {
  path: string;
  pointerId: number;
  startX: number;
  startY: number;
  el: HTMLElement;
  moved: boolean;
}

interface DropHit extends IconDropTarget {
  /** 目标盒当前图标数（移组插入位上限） */
  count: number;
  /** 指针是否落在目标盒的网格内（标题栏/网格外按末尾） */
  inside: boolean;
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
 * 图标网格支持双击打开、指针拖拽排序/移组（浮层为免激活窗口，原生 HTML5 拖放不可靠）。
 */
export function IconBox({
  group,
  items,
  drag,
  renaming,
  onRenameEnd,
  onItemMenu,
  onBoxMenu,
  onIconDragStart,
  onIconDragMove,
  onIconDragEnd,
}: {
  group: GroupEntry;
  items: ContainerItem[];
  /** 收纳箱层共享的拖拽状态（响应来自本盒或其它盒） */
  drag: IconDragState | null;
  /** 是否处于标题内联重命名 */
  renaming: boolean;
  /** 重命名结束（提交/取消） */
  onRenameEnd: () => void;
  /** 图标右键（屏幕坐标） */
  onItemMenu: (item: ContainerItem, groupId: string, x: number, y: number) => void;
  /** 盒子空白/标题栏右键（屏幕坐标） */
  onBoxMenu: (group: GroupEntry, x: number, y: number) => void;
  /** 盒内图标开始拖拽（供收纳箱层同步目标高亮） */
  onIconDragStart: (path: string) => void;
  /** 拖拽经过某个盒子 / 盒子外桌面 */
  onIconDragMove: (over: string | null, index: number | null) => void;
  /** 拖拽结束（松手/取消） */
  onIconDragEnd: () => void;
}) {
  const updateGroup = useGroups((s) => s.updateGroup);
  const moveItem = useGroups((s) => s.moveItem);
  const reorderItem = useGroups((s) => s.reorderItem);
  const openItem = useGroups((s) => s.openItem);
  const icons = useGroups((s) => s.icons);
  const hideExtension = useAppearance((s) => s.settings?.hide_extension ?? false);

  const dragRef = useRef<DragState | null>(null);
  const latestRef = useRef<Frame | null>(null);
  /** 卷起态：双击标题栏切换，仅会话内保留（不写盘，避免下次启动全是窄条） */
  const [rolled, setRolled] = useState(false);
  /** 自行判定标题栏双击：begin 里 preventDefault 会抑制原生 dblclick */
  const headerClickRef = useRef<{ t: number; x: number; y: number } | null>(null);
  /** 盒子 DOM：拖动/缩放期间直写样式，避免每帧 React 重渲染整格图标 */
  const boxRef = useRef<HTMLDivElement | null>(null);
  const paintRafRef = useRef<number | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLSpanElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  /** Esc 取消时避免随后的 blur 再次提交 */
  const renameEscapeRef = useRef(false);
  const [draft, setDraft] = useState("");

  // 图标指针拖拽
  const pressRef = useRef<IconPress | null>(null);
  const ghostRef = useRef<HTMLElement | null>(null);
  const ghostSizeRef = useRef<{ w: number; h: number } | null>(null);
  const ghostPointRef = useRef<{ x: number; y: number } | null>(null);
  const ghostRafRef = useRef<number | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const scrollDirectionRef = useRef<-1 | 0 | 1>(0);
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null);
  const flipRectsRef = useRef<Map<string, DOMRect> | null>(null);

  /** 当前盒是否为目标：显示插入位/高亮 */
  const dropIndex = drag && drag.over === group.id ? drag.index : null;

  const stopAutoScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = null;
    scrollDirectionRef.current = 0;
    dragPointerRef.current = null;
  }, []);

  /** 清理图标拖拽视觉与共享状态（不主动释放命中锁） */
  const clearIconDrag = useCallback(() => {
    stopAutoScroll();
    if (ghostRafRef.current !== null) cancelAnimationFrame(ghostRafRef.current);
    ghostRafRef.current = null;
    ghostPointRef.current = null;
    ghostSizeRef.current = null;
    ghostRef.current?.remove();
    ghostRef.current = null;
    onIconDragEnd();
  }, [stopAutoScroll, onIconDragEnd]);

  /** 取消图标拖拽：释放命中锁并复位 */
  const cancelIconDrag = useCallback(() => {
    const wasMoved = pressRef.current?.moved ?? false;
    pressRef.current = null;
    clearIconDrag();
    if (wasMoved) setHitLock(false);
  }, [clearIconDrag]);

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
    el.style.height = `${rolled ? HEADER_H : group.h}px`;
  }, [group.x, group.y, group.w, group.h, rolled]);

  // 拖动中窗口失焦（Alt+Tab 等）→ 复位，避免命中锁和拖拽状态悬挂；
  // Esc 取消进行中的图标拖拽
  useEffect(() => {
    const abort = () => {
      if (dragRef.current) {
        dragRef.current = null;
        latestRef.current = null;
        restoreBox();
        setHitLock(false);
      }
      cancelIconDrag();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pressRef.current?.moved) {
        e.preventDefault();
        cancelIconDrag();
      }
    };
    window.addEventListener("blur", abort);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("blur", abort);
      window.removeEventListener("keydown", onKey);
      stopAutoScroll();
      if (ghostRafRef.current !== null) cancelAnimationFrame(ghostRafRef.current);
      ghostRef.current?.remove();
      if (paintRafRef.current !== null) cancelAnimationFrame(paintRafRef.current);
    };
  }, [cancelIconDrag, stopAutoScroll, restoreBox]);

  // 进入重命名：填充当前名称并聚焦全选
  useEffect(() => {
    if (!renaming) return;
    renameEscapeRef.current = false;
    setDraft(group.name);
    const id = requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
    return () => cancelAnimationFrame(id);
  }, [renaming, group.name]);

  /** 结束重命名并恢复浮层免激活（否则前台态会一直保留） */
  const endRename = () => {
    setActiveIfWidgets(window.location.search, false);
    onRenameEnd();
  };

  const commitRename = () => {
    const name = sanitizeGroupName(draft, group.name);
    if (name !== group.name) updateGroup({ ...group, name });
    endRename();
  };

  // ---- 盒体拖动/缩放 ----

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
      // 卷起态拖动只移动标题栏，落盘时仍复原完整高度（见 end）
      h: rolled ? HEADER_H : group.h,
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
    const others = boxObstacles(
      useGroups.getState().groups,
      useWidgets.getState().widgets,
      group.id,
    );
    let next: Frame;
    if (d.mode === "move") {
      const p = snapMove({ x: d.x + dx, y: d.y + dy, w: d.w, h: d.h }, others, vw, vh);
      const prev = latestRef.current ?? { x: d.x, y: d.y, w: group.w, h: group.h };
      // 碰撞占用完整盒高（卷起态也不与其它盒/组件重叠，展开后同样安全）
      const pos = separateMove(
        { x: p.x, y: p.y, w: d.w, h: rolled ? group.h : d.h },
        { x: prev.x, y: prev.y },
        others,
      );
      next = { x: pos.x, y: pos.y, w: d.w, h: d.h };
    } else {
      const w = clampNum(Math.round(d.w + dx), MIN_W, Math.max(MIN_W, vw - d.x));
      const h = clampNum(Math.round(d.h + dy), MIN_H, Math.max(MIN_H, vh - d.y));
      const lim = limitResizeToFree(d.x, d.y, w, h, others, GROUP_GAP);
      next = {
        x: d.x,
        y: d.y,
        w: lim.w < MIN_W ? d.w : lim.w,
        h: lim.h < MIN_H ? d.h : lim.h,
      };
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
    // 标题栏原地双击：标题上 = 重命名（非桌面组），其余区域 = 卷起/展开
    if (!d.moved && d.mode === "move") {
      const now = performance.now();
      const last = headerClickRef.current;
      const isDouble =
        last !== null &&
        now - last.t <= 350 &&
        Math.abs(e.clientX - last.x) <= 5 &&
        Math.abs(e.clientY - last.y) <= 5;
      headerClickRef.current = isDouble ? null : { t: now, x: e.clientX, y: e.clientY };
      if (isDouble) {
        const rect = titleRef.current?.getBoundingClientRect();
        const onTitle =
          rect !== undefined &&
          e.clientX >= rect.left &&
          e.clientX <= rect.right &&
          e.clientY >= rect.top &&
          e.clientY <= rect.bottom;
        if (onTitle && group.id !== DESKTOP_GROUP_ID) {
          useGroupRename.getState().request(group.id);
        } else {
          setRolled((v) => !v);
        }
      }
    } else {
      headerClickRef.current = null;
    }
    const next = latestRef.current;
    latestRef.current = null;
    if (!next) return;
    if (next.x === d.x && next.y === d.y && next.w === d.w && next.h === d.h) {
      restoreBox();
      return;
    }
    // 卷起态的高度只是视觉折叠，不写回分组几何
    updateGroup({ ...group, ...next, ...(rolled ? { h: group.h } : {}) });
  };

  // ---- 图标指针拖拽 ----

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
    onIconDragMove(group.id, insertionIndexAt(grid, pointer.x, pointer.y));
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

  /** 指针位置落点：最上层盒子 + 网格插入位（标题栏/网格外按末尾） */
  const dropHitAt = (x: number, y: number): DropHit | null => {
    const boxEl = document
      .elementsFromPoint(x, y)
      .map((el) => el.closest<HTMLElement>("[data-group-id]"))
      .find((el): el is HTMLElement => el !== null);
    const groupId = boxEl?.dataset.groupId;
    if (!boxEl || !groupId) return null;
    const grid = boxEl.querySelector<HTMLElement>("[data-icon-grid]");
    const count = grid ? gridItems(grid).length : 0;
    if (!grid) return { groupId, index: count, count, inside: false };
    const rect = grid.getBoundingClientRect();
    const inside =
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    return {
      groupId,
      index: inside ? insertionIndexAt(grid, x, y) : count,
      count,
      inside,
    };
  };

  const paintGhost = () => {
    ghostRafRef.current = null;
    const ghost = ghostRef.current;
    const point = ghostPointRef.current;
    const size = ghostSizeRef.current;
    if (!ghost || !point || !size) return;
    ghost.style.transform = `translate3d(${point.x - size.w / 2}px, ${point.y - size.h / 2}px, 0)`;
  };

  const scheduleGhost = (x: number, y: number) => {
    ghostPointRef.current = { x, y };
    if (ghostRafRef.current === null) ghostRafRef.current = requestAnimationFrame(paintGhost);
  };

  const updateDropTarget = (x: number, y: number, hit: DropHit | null) => {
    if (!hit) {
      stopAutoScroll();
      onIconDragMove(null, null);
      return;
    }
    if (hit.groupId === group.id && hit.inside && gridRef.current) {
      updateAutoScroll(gridRef.current, x, y);
    } else {
      stopAutoScroll();
    }
    onIconDragMove(hit.groupId, hit.index);
  };

  const startIconDrag = (press: IconPress) => {
    press.moved = true;
    setHitLock(true);
    const rect = press.el.getBoundingClientRect();
    const ghost = press.el.cloneNode(true) as HTMLElement;
    ghost.className = `${styles.item} ${styles.dragGhost}`;
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghostRef.current?.remove();
    ghostRef.current = ghost;
    ghostSizeRef.current = { w: rect.width, h: rect.height };
    document.body.appendChild(ghost);
    onIconDragStart(press.path);
  };

  const onItemPointerDown = (e: React.PointerEvent, item: ContainerItem) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    pressRef.current = {
      path: item.path,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      el: e.currentTarget as HTMLElement,
      moved: false,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onItemPointerMove = (e: React.PointerEvent) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== e.pointerId) return;
    if (e.currentTarget !== press.el) return;
    if (!press.moved) {
      const dx = e.clientX - press.startX;
      const dy = e.clientY - press.startY;
      if (Math.hypot(dx, dy) < ICON_DRAG_THRESHOLD) return;
      startIconDrag(press);
    }
    scheduleGhost(e.clientX, e.clientY);
    updateDropTarget(e.clientX, e.clientY, dropHitAt(e.clientX, e.clientY));
  };

  const onItemPointerUp = (e: React.PointerEvent) => {
    const press = pressRef.current;
    if (!press || press.pointerId !== e.pointerId) return;
    if (e.currentTarget !== press.el) return;
    pressRef.current = null;
    const el = e.currentTarget as HTMLElement;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (!press.moved) return;

    const hit = dropHitAt(e.clientX, e.clientY);
    const target: IconDropTarget | null = hit
      ? { groupId: hit.groupId, index: hit.index }
      : null;
    // 仅在原盒内排序时播放 FLIP 动画
    flipRectsRef.current =
      target?.groupId === group.id && gridRef.current
        ? captureItemRects(gridRef.current)
        : null;
    const action = resolveIconDrop(
      group.id,
      target,
      items.length,
      hit?.count ?? 0,
      DESKTOP_GROUP_ID,
    );
    clearIconDrag();
    setHitLock(false);
    if (action.kind === "reorder") {
      reorderItem(group.id, press.path, action.index);
    } else if (action.kind === "move") {
      moveItem(press.path, group.id, action.to, action.index);
    }
  };

  const ordered = items;
  const boxHeight = rolled ? HEADER_H : group.h;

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
      }${rolled ? ` ${styles.rolled}` : ""}`}
      style={{
        left: group.x,
        top: group.y,
        width: group.w,
        height: boxHeight,
      }}
      data-hit-region=""
      data-group-id={group.id}
      onContextMenu={(e) => {
        e.preventDefault();
        onBoxMenu(group, e.clientX, e.clientY);
      }}
    >
      <GlassSurface x={group.x} y={group.y} w={group.w} h={boxHeight} />
      <div
        className={styles.header}
        title={rolled ? "双击标题栏展开" : "双击标题栏卷起"}
        onPointerDown={(e) => begin(e, "move")}
        onPointerMove={onMove}
        onPointerUp={end}
        onPointerCancel={end}
      >
        {renaming ? (
          <input
            ref={renameInputRef}
            className={styles.titleInput}
            value={draft}
            maxLength={GROUP_NAME_MAX}
            aria-label="收纳箱名称"
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            // 浮层为免激活窗口，键盘输入前必须先抢前台焦点（同便签/待办）
            onFocus={() => setActiveIfWidgets(window.location.search, true)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitRename();
              } else if (e.key === "Escape") {
                e.preventDefault();
                renameEscapeRef.current = true;
                endRename();
              }
            }}
            onBlur={() => {
              setActiveIfWidgets(window.location.search, false);
              if (renameEscapeRef.current) {
                renameEscapeRef.current = false;
                return;
              }
              commitRename();
            }}
          />
        ) : (
          <span ref={titleRef} className={styles.title}>
            {group.name}
          </span>
        )}
        <span className={styles.count}>{ordered.length}</span>
        <button
          className={styles.rollBtn}
          title={rolled ? "展开收纳箱" : "卷起收纳箱"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setRolled((v) => !v)}
        >
          <svg
            width="10"
            height="10"
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden
            style={{ transform: rolled ? "rotate(180deg)" : undefined }}
          >
            <path
              d="M4.4 10.2L8 6.6l3.6 3.6"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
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
        data-icon-grid=""
      >
        {ordered.length === 0 ? (
          <div className={styles.empty}>拖动图标到此分组</div>
        ) : (
          ordered.map((it, i) => {
            const label = displayFileName(it.name, it.is_dir, hideExtension);
            return (
            <div
              key={it.path}
              data-icon-item={it.path}
              className={`${styles.item}${drag?.path === it.path ? ` ${styles.dragging}` : ""}${
                dropIndex === i ? ` ${styles.dropBefore}` : ""
              }${
                dropIndex === ordered.length && i === ordered.length - 1
                  ? ` ${styles.dropAfter}`
                  : ""
              }`}
              title={`${label}（双击打开，拖动可排序/移组）`}
              onPointerDown={(e) => onItemPointerDown(e, it)}
              onPointerMove={onItemPointerMove}
              onPointerUp={onItemPointerUp}
              onPointerCancel={cancelIconDrag}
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
              <span className={styles.name}>{label}</span>
            </div>
            );
          })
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
