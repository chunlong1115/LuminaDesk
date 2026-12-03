import { useEffect, useState } from "react";
import type { ContainerItem, GroupEntry } from "../../lib/ipc";
import { useDock } from "../../stores/dock";
import { DESKTOP_GROUP_ID, useGroups } from "../../stores/groups";
import { useGroupRename } from "../../stores/renameGroup";
import styles from "./IconMenu.module.css";

export type MenuTarget =
  | { kind: "item"; x: number; y: number; item: ContainerItem; groupId: string }
  | { kind: "box"; x: number; y: number; group: GroupEntry };

/**
 * 桌面图标/盒子的右键菜单：
 * - 图标：打开、定位、移出分组、移动到其它分组（子菜单）
 * - 盒子：锁定/解锁、新建分组、删除分组（默认组不可删）
 */
export function IconMenu({ target, onClose }: { target: MenuTarget; onClose: () => void }) {
  const groups = useGroups((s) => s.groups);
  const openItem = useGroups((s) => s.openItem);
  const revealItem = useGroups((s) => s.revealItem);
  const moveItem = useGroups((s) => s.moveItem);
  const updateGroup = useGroups((s) => s.updateGroup);
  const createGroup = useGroups((s) => s.createGroup);
  const removeGroup = useGroups((s) => s.removeGroup);
  const [subOpen, setSubOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [onClose]);

  const style = {
    left: Math.max(4, Math.min(target.x, window.innerWidth - 214)),
    top: Math.max(4, Math.min(target.y, window.innerHeight - 236)),
  };
  // 靠近右缘时子菜单向左展开，避免出屏
  const submenuLeft = target.x > window.innerWidth - 430;

  if (target.kind === "item") {
    const { item, groupId } = target;
    const others = groups.filter((g) => g.id !== groupId);
    return (
      <div
        className={styles.menu}
        style={style}
        data-hit-region=""
        role="menu"
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          className={styles.row}
          role="menuitem"
          onClick={() => {
            openItem(item.path);
            onClose();
          }}
        >
          打开
        </button>
        <button
          type="button"
          className={styles.row}
          role="menuitem"
          onClick={() => {
            revealItem(item.path);
            onClose();
          }}
        >
          在资源管理器中显示
        </button>
        <button
          type="button"
          className={styles.row}
          role="menuitem"
          onClick={() => {
            useDock.getState().add(item.path);
            onClose();
          }}
        >
          添加到 Dock
        </button>
        <div className={styles.sep} />
        {groupId !== DESKTOP_GROUP_ID && (
          <button
            type="button"
            className={styles.row}
            role="menuitem"
            onClick={() => {
              moveItem(item.path, groupId, DESKTOP_GROUP_ID);
              onClose();
            }}
          >
            移出分组
          </button>
        )}
        <div
          className={styles.subWrap}
          onMouseEnter={() => setSubOpen(true)}
          onMouseLeave={() => setSubOpen(false)}
        >
          <button type="button" className={styles.row} role="menuitem" aria-haspopup="true">
            移入收纳箱
            <span className={styles.arrow}>›</span>
          </button>
          {subOpen && (
            <div
              className={`${styles.submenu} ${submenuLeft ? styles.submenuLeft : ""}`}
              data-hit-region=""
              role="menu"
            >
              {others.length === 0 ? (
                <div className={styles.empty}>暂无其它收纳箱</div>
              ) : (
                others.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className={styles.row}
                    role="menuitem"
                    onClick={() => {
                      moveItem(item.path, groupId, g.id);
                      onClose();
                    }}
                  >
                    {g.name}
                    {g.id === DESKTOP_GROUP_ID ? "（移出）" : ""}
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  const { group } = target;
  return (
    <div
      className={styles.menu}
      style={style}
      data-hit-region=""
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className={styles.row}
        role="menuitem"
        onClick={() => {
          updateGroup({ ...group, locked: !group.locked });
          onClose();
        }}
      >
        {group.locked ? "解锁位置" : "锁定位置"}
      </button>
      <div className={styles.sep} />
      {group.id !== DESKTOP_GROUP_ID && (
        <button
          type="button"
          className={styles.row}
          role="menuitem"
          onClick={() => {
            useGroupRename.getState().request(group.id);
            onClose();
          }}
        >
          重命名
        </button>
      )}
      <button
        type="button"
        className={styles.row}
        role="menuitem"
        onClick={() => {
          // 新建后立即进入内联命名，避免固定叫「收纳箱」
          void createGroup("收纳箱").then((created) => {
            if (created) useGroupRename.getState().request(created.id);
          });
          onClose();
        }}
      >
        新建收纳箱
      </button>
      {group.id !== DESKTOP_GROUP_ID && (
        <button
          type="button"
          className={`${styles.row} ${styles.danger}`}
          role="menuitem"
          onClick={() => {
            void removeGroup(group.id);
            onClose();
          }}
        >
          删除分组
        </button>
      )}
    </div>
  );
}
