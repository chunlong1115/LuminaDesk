import { useCallback, useEffect, useState } from "react";
import { itemsInOrder, orderItems } from "../../lib/iconOrder";
import type { ContainerItem, GroupEntry } from "../../lib/ipc";
import { DESKTOP_GROUP_ID, useGroups } from "../../stores/groups";
import { IconBox } from "./IconBox";
import { IconMenu, type MenuTarget } from "./IconMenu";
import styles from "./IconBox.module.css";

/**
 * 桌面图标层：
 * - 接管桌面时渲染全部盒子（内置「桌面」盒 + 自定义收纳箱）；
 * - 未接管时只渲染自定义收纳箱，未归组图标仍留在桌面自由网格。
 * 右键菜单挂在本层之上（全屏透明遮罩负责点击外部关闭）。
 */
export function IconBoxes() {
  const enabled = useGroups((s) => s.enabled);
  const groups = useGroups((s) => s.groups);
  const items = useGroups((s) => s.items);
  const moveItem = useGroups((s) => s.moveItem);
  const [menu, setMenu] = useState<MenuTarget | null>(null);
  const [dragState, setDragState] = useState<{ path: string; from: string } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    useGroups.getState().hydrate();
  }, []);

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

  /** 从盒内拖出并落在盒子以外的桌面 → 移回桌面（自由网格/桌面盒） */
  const onDesktopDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes("application/x-lumina-icon")) return;
    e.preventDefault();
    try {
      const payload = JSON.parse(
        e.dataTransfer.getData("application/x-lumina-icon"),
      ) as { path?: unknown; from?: unknown };
      if (typeof payload.path === "string" && typeof payload.from === "string") {
        if (payload.from !== DESKTOP_GROUP_ID) {
          moveItem(payload.path, payload.from, DESKTOP_GROUP_ID);
        }
      }
    } catch {
      /* 非法载荷忽略 */
    }
    setDragState(null);
  };

  return (
    <>
      {/* 拖拽期间的全屏投放层：盒内图标拖到桌面空白处即移出分组 */}
      {dragState && (
        <div
          className={styles.dropZone}
          data-hit-region=""
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("application/x-lumina-icon")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
          }}
          onDrop={onDesktopDrop}
        />
      )}
      <div className={styles.layer}>
        {visibleGroups.map((g) => (
          <IconBox
            key={g.id}
            group={g}
            onItemMenu={openItemMenu}
            onBoxMenu={openBoxMenu}
            onDragStateChange={setDragState}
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
