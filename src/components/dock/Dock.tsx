import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  containerOpenItem,
  fsExists,
  runningWindowApps,
  shortcutTargetName,
  type ContainerItem,
  type RunningApp,
  type ShortcutTarget,
} from "../../lib/ipc";
import { missingPaths } from "../../lib/pathRemap";
import { useDock } from "../../stores/dock";
import { useGroups } from "../../stores/groups";
import { placeMenu } from "../../lib/menuPlacement";
import { FolderPreview } from "./FolderPreview";
import { WindowPreview } from "./WindowPreview";
import styles from "./Dock.module.css";

/** 运行状态轮询间隔 */
const RUNNING_POLL_MS = 2500;

/** 悬停运行中图标多久后弹出窗口预览 */
const PREVIEW_SHOW_DELAY_MS = 350;
/** 离开图标/预览面板后多久关闭（留出移动到面板的时间） */
const PREVIEW_HIDE_DELAY_MS = 220;

/** 与 CSS 保持一致的图标几何（用于磁吸放大的连续计算） */
const ICON = 44;
const GAP = 6;
const PAD = 12;

/** 高斯衰减：距离指针越近，图标放得越大 */
function magnify(pointerX: number | null, index: number) {
  if (pointerX === null) return { scale: 1, dx: 0, lift: 0 };
  const center = PAD + index * (ICON + GAP) + ICON / 2;
  const d = pointerX - center;
  const near = Math.exp(-(d * d) / (2 * 55 * 55));
  const spread = Math.exp(-(d * d) / (2 * 80 * 80));
  const scale = 1 + 0.55 * near;
  // 相邻图标向两侧让位，形成磁吸扩散
  const dx = Math.max(-18, Math.min(18, -d * 0.22 * spread));
  return { scale, dx, lift: -(scale - 1) * 16 };
}

/**
 * 底部玻璃 Dock 栏：
 * - 指针在栏上连续磁吸放大（缩放 + 水平扩散）
 * - 支持拖拽图标排序
 * - 可选自动隐藏：离开后下沉，靠近底边热区再唤出
 */
export function Dock() {
  const enabled = useDock((s) => s.enabled);
  const pinned = useDock((s) => s.items);
  const initialized = useDock((s) => s.initialized);
  const autoHide = useDock((s) => s.autoHide);
  const seedOnce = useDock((s) => s.seedOnce);
  const removeItem = useDock((s) => s.remove);
  const prunePath = useDock((s) => s.prunePath);
  const setEnabled = useDock((s) => s.setEnabled);
  const setAutoHide = useDock((s) => s.setAutoHide);
  const moveBefore = useDock((s) => s.moveBefore);

  const items = useGroups((s) => s.items);
  const icons = useGroups((s) => s.icons);
  const ensureIcons = useGroups((s) => s.ensureIcons);
  const openItem = useGroups((s) => s.openItem);
  const revealItem = useGroups((s) => s.revealItem);

  const [pointerX, setPointerX] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [hovering, setHovering] = useState(false);
  const [dragPath, setDragPath] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  /** 快捷方式 → 目标 exe 名 + AUMID（双轨匹配） */
  const [targets, setTargets] = useState<Record<string, ShortcutTarget>>({});
  /** 当前运行中应用列表（exe 名 + AUMID） */
  const [running, setRunning] = useState<RunningApp[]>([]);
  /** 文件夹预览：首次出现时的锚点与初始路径；null 表示关闭 */
  const [folderPreview, setFolderPreview] = useState<{
    anchorX: number;
    anchorY: number;
    path: string;
  } | null>(null);
  /** 运行中应用的窗口预览（悬停触发）；null 表示未展示 */
  const [winPreview, setWinPreview] = useState<{
    path: string;
    exeName: string;
    aumid: string | null;
    anchorX: number;
    anchorY: number;
  } | null>(null);

  const barRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<number | null>(null);
  const pendingXRef = useRef<number | null>(null);
  /** 窗口预览：延迟展示 / 延迟关闭定时器 */
  const previewShowRef = useRef<number | null>(null);
  const previewHideRef = useRef<number | null>(null);

  // 首次展示：用桌面图标播种，避免 Dock 空着
  useEffect(() => {
    if (!enabled || initialized || items.length === 0) return;
    seedOnce(items.slice(0, 12).map((i) => i.path));
  }, [enabled, initialized, items, seedOnce]);

  useEffect(() => {
    if (enabled) ensureIcons();
  }, [enabled, ensureIcons, items]);

  // 幽灵项自愈：固定项指向的文件/快捷方式被删除或移动后自动剔除
  // （桌面列表变化时也复查一次，避免用户删掉桌面快捷方式后 Dock 仍残留）
  useEffect(() => {
    if (!enabled || pinned.length === 0) return;
    let cancelled = false;
    void fsExists(pinned)
      .then((exists) => {
        if (cancelled) return;
        for (const p of missingPaths(pinned, exists)) prunePath(p);
      })
      .catch(() => {
        /* 校验失败保持原状，待下次列表变化再试 */
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, pinned, items, prunePath]);

  // 解析快捷方式目标（按路径缓存，避免轮询重复 COM 调用）
  useEffect(() => {
    if (!enabled) return;
    const missing = pinned.filter((p) => !(p in targets));
    if (missing.length === 0) return;
    let cancelled = false;
    void Promise.all(
      missing.map(
        async (p) =>
          [
            p,
            await shortcutTargetName(p).catch(() => ({
              exe_name: "",
              aumid: null,
            })),
          ] as const,
      ),
    ).then((entries) => {
      if (cancelled) return;
      setTargets((prev) => {
        const next = { ...prev };
        for (const [p, t] of entries) next[p] = t;
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, pinned, targets]);

  // 自动收起时暂停运行状态轮询：runningWindowApps 会枚举全部可见窗口，
  // Dock 不可见时没必要每 2.5s 跑一次。展开时立即补一次最新状态。
  const pollPaused = autoHide && !revealed;

  // 运行进程轮询：列表没变化就不触发重渲染
  useEffect(() => {
    if (!enabled || pinned.length === 0 || pollPaused) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const list = await runningWindowApps();
        if (cancelled) return;
        setRunning((prev) => {
          // 用 JSON 序列化比较（RunningApp 只有基础类型，够用）
          if (JSON.stringify(prev) === JSON.stringify(list)) return prev;
          return list;
        });
      } catch {
        /* 单次失败忽略，下轮重试 */
      }
    };
    void tick();
    const id = window.setInterval(() => void tick(), RUNNING_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [enabled, pinned.length, pollPaused]);

  // ---- 窗口预览的定时器 ----

  const clearPreviewShow = useCallback(() => {
    if (previewShowRef.current !== null) {
      window.clearTimeout(previewShowRef.current);
      previewShowRef.current = null;
    }
  }, []);

  const clearPreviewHide = useCallback(() => {
    if (previewHideRef.current !== null) {
      window.clearTimeout(previewHideRef.current);
      previewHideRef.current = null;
    }
  }, []);

  /** 延迟关闭预览（同时取消尚未触发的展示） */
  const schedulePreviewHide = useCallback(
    (ms: number) => {
      clearPreviewShow();
      clearPreviewHide();
      previewHideRef.current = window.setTimeout(() => {
        previewHideRef.current = null;
        setWinPreview(null);
      }, ms);
    },
    [clearPreviewShow, clearPreviewHide],
  );

  const closeWinPreview = useCallback(() => {
    clearPreviewShow();
    clearPreviewHide();
    setWinPreview(null);
  }, [clearPreviewShow, clearPreviewHide]);

  /** 悬停运行中的应用图标：延迟弹出窗口预览 */
  const handleIconEnter = (
    it: ContainerItem,
    target: ShortcutTarget | undefined,
    isRunning: boolean,
    el: HTMLElement,
  ) => {
    clearPreviewHide();
    if (!isRunning || !target || it.is_dir) {
      // 悬停到非运行项时收起上一个应用的预览
      schedulePreviewHide(140);
      return;
    }
    clearPreviewShow();
    const rect = el.getBoundingClientRect();
    const anchorX = rect.left + rect.width / 2;
    const anchorY = rect.top;
    previewShowRef.current = window.setTimeout(() => {
      previewShowRef.current = null;
      setWinPreview({
        path: it.path,
        exeName: target.exe_name,
        aumid: target.aumid,
        anchorX,
        anchorY,
      });
    }, PREVIEW_SHOW_DELAY_MS);
  };

  const handleIconLeave = () => {
    clearPreviewShow();
    schedulePreviewHide(PREVIEW_HIDE_DELAY_MS);
  };

  const handlePreviewEnter = () => clearPreviewHide();
  const handlePreviewLeave = () => schedulePreviewHide(PREVIEW_HIDE_DELAY_MS);

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
      clearPreviewShow();
      clearPreviewHide();
    },
    [clearPreviewShow, clearPreviewHide],
  );

  // 自动隐藏：无悬停、无菜单、无窗口预览时延迟下沉
  useEffect(() => {
    if (!autoHide || !revealed || hovering || menu || winPreview) return;
    const t = window.setTimeout(() => {
      setPointerX(null);
      setRevealed(false);
    }, 320);
    return () => window.clearTimeout(t);
  }, [autoHide, revealed, hovering, menu, winPreview]);

  const byPath = useMemo(() => new Map(items.map((i) => [i.path, i])), [items]);

  const shown = useMemo(
    () =>
      pinned
        .map((p) => byPath.get(p))
        .filter((it): it is ContainerItem => it !== undefined),
    [pinned, byPath],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  /** 指针正下方（最近）的图标下标，用于单条名称气泡 */
  const activeIndex =
    pointerX === null
      ? null
      : Math.max(
          0,
          Math.min(
            shown.length - 1,
            Math.round((pointerX - PAD - ICON / 2) / (ICON + GAP)),
          ),
        );

  const reveal = useCallback(() => {
    setRevealed(true);
  }, []);

  const onBarMove = useCallback((e: React.PointerEvent) => {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect) return;
    pendingXRef.current = e.clientX - rect.left;
    if (frameRef.current !== null) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      setPointerX(pendingXRef.current);
    });
  }, []);

  const onDragEnterItem = (path: string) => {
    if (dragPath && dragPath !== path) moveBefore(dragPath, path);
  };

  if (!enabled) return null;

  const hidden = autoHide && !revealed && !menu;
  // 菜单以指针为锚点，接近屏幕边缘时自动收回/向上翻转
  const menuPos = menu
    ? placeMenu(menu.x, menu.y, window.innerWidth, window.innerHeight)
    : null;

  return (
    <>
      {autoHide && (
        <div
          className={styles.hotZone}
          data-hit-region=""
          onPointerEnter={() => {
            reveal();
            setHovering(true);
          }}
          onPointerLeave={() => setHovering(false)}
        />
      )}

      <div className={styles.wrap}>
        <div
          className={`${styles.dock}${hidden ? ` ${styles.hidden}` : ""}`}
          data-hit-region=""
          onPointerEnter={() => {
            reveal();
            setHovering(true);
          }}
          onPointerLeave={() => {
            setHovering(false);
            setPointerX(null);
          }}
        >
          <div
            ref={barRef}
            className={styles.bar}
            onPointerMove={onBarMove}
            onPointerLeave={() => setPointerX(null)}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("application/x-lumina-dock")) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
            }}
          >
            {shown.length === 0 ? (
              <div className={styles.empty}>把桌面快捷方式加入 Dock</div>
            ) : (
              shown.map((it, i) => {
                const { scale, dx, lift } = magnify(pointerX, i);
                const target = targets[it.path];
                // 双轨匹配：exe 名 或 AUMID 任一命中即算运行中
                const isRunning = target
                  ? running.some(
                      (r) =>
                        (target.exe_name && r.exe_name === target.exe_name) ||
                        (target.aumid && r.aumid === target.aumid),
                    )
                  : false;
                return (
                  <button
                    key={it.path}
                    type="button"
                    className={styles.iconBtn}
                    style={{
                      transform: `translate(${dx}px, ${lift}px) scale(${scale})`,
                    }}
                    title={pointerX === null ? it.name : undefined}
                    draggable
                    onPointerEnter={(e) =>
                      handleIconEnter(it, target, isRunning, e.currentTarget)
                    }
                    onPointerLeave={handleIconLeave}
                    onClick={(e) => {
                      closeWinPreview();
                      if (it.is_dir) {
                        // 文件夹：弹出堆叠预览面板
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        setFolderPreview({
                          anchorX: rect.left + rect.width / 2,
                          anchorY: rect.top,
                          path: it.path,
                        });
                      } else {
                        openItem(it.path);
                      }
                    }}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("application/x-lumina-dock", it.path);
                      e.dataTransfer.effectAllowed = "move";
                      setDragPath(it.path);
                      setPointerX(null);
                      closeWinPreview();
                    }}
                    onDragEnter={() => onDragEnterItem(it.path)}
                    onDragEnd={() => setDragPath(null)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      closeWinPreview();
                      setMenu({ x: e.clientX, y: e.clientY, path: it.path });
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
                      <span className={styles.placeholder}>{it.name.slice(0, 1)}</span>
                    )}
                    {activeIndex === i && dragPath === null && (
                      <span className={styles.tip}>{it.name}</span>
                    )}
                    {isRunning && <span className={styles.runningDot} />}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {menu && (
          <>
            <div
              className={styles.backdrop}
              data-hit-region=""
              onPointerDown={closeMenu}
              onContextMenu={(e) => {
                e.preventDefault();
                closeMenu();
              }}
            />
            <div
              className={styles.menu}
              data-hit-region=""
              style={{ left: menuPos?.left ?? menu.x, top: menuPos?.top ?? menu.y }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  openItem(menu.path);
                  closeMenu();
                }}
              >
                打开
              </button>
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  revealItem(menu.path);
                  closeMenu();
                }}
              >
                在资源管理器中显示
              </button>
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  removeItem(menu.path);
                  closeMenu();
                }}
              >
                从 Dock 移除
              </button>
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  setAutoHide(!autoHide);
                  closeMenu();
                }}
              >
                {autoHide ? "关闭自动隐藏" : "开启自动隐藏"}
              </button>
              <button
                type="button"
                className={styles.menuItem}
                onClick={() => {
                  setEnabled(false);
                  closeMenu();
                }}
              >
                隐藏 Dock
              </button>
            </div>
          </>
        )}

        {/* 文件夹堆叠预览面板（已抽取为独立组件） */}
        {folderPreview && (
          <FolderPreview
            key={folderPreview.path}
            anchorX={folderPreview.anchorX}
            anchorY={folderPreview.anchorY}
            initialPath={folderPreview.path}
            onClose={() => setFolderPreview(null)}
            onOpen={(p) => void containerOpenItem(p)}
            onReveal={(p) => revealItem(p)}
            onPathMoved={(from, to) => useDock.getState().remapPath(from, to)}
            onPathRemoved={(p) => useDock.getState().prunePath(p)}
          />
        )}

        {/* 运行中应用的窗口预览（悬停触发） */}
        {winPreview && (
          <WindowPreview
            key={winPreview.path}
            exeName={winPreview.exeName}
            aumid={winPreview.aumid}
            anchorX={winPreview.anchorX}
            anchorY={winPreview.anchorY}
            onPointerEnter={handlePreviewEnter}
            onPointerLeave={handlePreviewLeave}
            onClose={closeWinPreview}
          />
        )}
      </div>
    </>
  );
}
