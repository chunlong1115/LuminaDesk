import { useCallback, useEffect, useState } from "react";
import { clampBox } from "../../lib/clamp";
import { resolveGroupOverlaps } from "../../lib/groupLayout";
import { widgetRects } from "../../lib/widgetLayout";
import { type IconDragState } from "../../lib/iconDrag";
import { itemsInOrder, orderItems } from "../../lib/iconOrder";
import type { ContainerItem, GroupEntry } from "../../lib/ipc";
import { DESKTOP_GROUP_ID, useGroups } from "../../stores/groups";
import { useGroupRename } from "../../stores/renameGroup";
import { useWidgets } from "../../stores/widgets";
import { IconBox } from "./IconBox";
import { IconMenu, type MenuTarget } from "./IconMenu";
import styles from "./IconBox.module.css";

/**
 * 桌面图标层：
 * - 接管桌面时渲染全部盒子（内置「桌面」盒 + 自定义收纳箱）；
 * - 未接管时只渲染自定义收纳箱，未归组图标仍留在桌面自由网格。
 * 盒内图标拖拽状态在此聚合，源盒与目标盒共享插入位/高亮。
 * 右键菜单挂在本层之上（全屏透明遮罩负责点击外部关闭）。
 */
export function IconBoxes() {
  const enabled = useGroups((s) => s.enabled);
  const groups = useGroups((s) => s.groups);
  const items = useGroups((s) => s.items);
  const widgets = useWidgets((s) => s.widgets);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [drag, setDrag] = useState<IconDragState | null>(null);
  const renamingId = useGroupRename((s) => s.target);
  const clearRename = useGroupRename((s) => s.clear);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    useGroups.getState().hydrate();
    useWidgets.getState().hydrate();
  }, []);

  // 收纳箱几何自愈：缩放手柄固定在右下角，尺寸/坐标超出视口时手柄会落到浮层窗口外，
  // 命中区收不到鼠标（表现为「这个收纳箱无法调整大小」）。按实际视口收缩尺寸并收回坐标，
  // 再消除收纳箱之间 / 与小组件之间的重叠后落盘。
  useEffect(() => {
    const fit = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (vw <= 0 || vh <= 0) return;
      const current = useGroups.getState().groups;
      if (current.length === 0) return;
      const clamped = current.map((g) => {
        const next = clampBox(g.x, g.y, g.w, g.h, vw, vh);
        return next.x === g.x && next.y === g.y && next.w === g.w && next.h === g.h
          ? g
          : { ...g, ...next };
      });
      const resolved = resolveGroupOverlaps(
        clamped,
        vw,
        vh,
        widgetRects(useWidgets.getState().widgets),
      );
      for (let i = 0; i < resolved.length; i += 1) {
        const g = resolved[i];
        const cur = current[i];
        if (!g || !cur || g === cur) continue;
        useGroups.getState().updateGroup(g);
      }
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [groups, widgets]);

  const assigned = new Set(
    groups.filter((g) => g.id !== DESKTOP_GROUP_ID).flatMap((g) => g.item_paths),
  );
  const desktop = groups.find((g) => g.id === DESKTOP_GROUP_ID);
  const desktopItems = orderItems(
    items.filter((i) => !assigned.has(i.path)),
    desktop?.item_paths ?? [],
  );

  // 接管后桌面盒子接管全部未归组图标；未接管时仅保留自定义收纳箱
  const visibleGroups = enabled
    ? groups
    : groups.filter((g) => g.id !== DESKTOP_GROUP_ID);
  if (visibleGroups.length === 0) return null;

  const openItemMenu = (item: ContainerItem, groupId: string, x: number, y: number) =>
    setMenu({ kind: "item", x, y, item, groupId });
  const openBoxMenu = (group: GroupEntry, x: number, y: number) =>
    setMenu({ kind: "box", x, y, group });

  const onIconDragStart = (path: string, from: string) =>
    setDrag({ path, from, over: from, index: null });

  /** 仅当悬停目标/插入位变化时更新，避免每帧整层重渲染 */
  const onIconDragMove = (over: string | null, index: number | null) =>
    setDrag((d) => {
      if (!d) return d;
      if (d.over === over && d.index === index) return d;
      return { ...d, over, index };
    });

  const onIconDragEnd = () => setDrag(null);

  return (
    <>
      <div className={styles.layer}>
        {visibleGroups.map((g) => (
          <IconBox
            key={g.id}
            group={g}
            drag={drag}
            renaming={renamingId === g.id}
            onRenameEnd={clearRename}
            onItemMenu={openItemMenu}
            onBoxMenu={openBoxMenu}
            onIconDragStart={(path) => onIconDragStart(path, g.id)}
            onIconDragMove={onIconDragMove}
            onIconDragEnd={onIconDragEnd}
            items={
              g.id === DESKTOP_GROUP_ID ? desktopItems : itemsInOrder(items, g.item_paths)
            }
          />
        ))}
      </div>
      {menu && (
        <div className={styles.menuLayer}>
          {/* 点击/右键空白处关闭（浮层窗口只在命中区内收鼠标，必须自带遮罩） */}
          <div
            className={styles.backdrop}
            data-hit-region=""
            onPointerDown={closeMenu}
            onContextMenu={(e) => {
              e.preventDefault();
              closeMenu();
            }}
          />
          <IconMenu target={menu} onClose={closeMenu} />
        </div>
      )}
    </>
  );
}
