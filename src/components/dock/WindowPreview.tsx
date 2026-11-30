import { useEffect, useMemo, useState } from "react";
import {
  activateWindow,
  windowList,
  windowThumbnail,
  type WindowInfo,
} from "../../lib/ipc";
import { placePanel } from "../../lib/panelPlacement";
import { limitPreviewWindows, previewPanelWidth } from "../../lib/windowPreview";
import styles from "./WindowPreview.module.css";

/** 定位用的面板预估高度 */
const PANEL_HEIGHT = 210;

interface WindowPreviewProps {
  /** 目标应用 exe 名（小写、去 .exe） */
  exeName: string;
  /** 目标应用 AUMID（UWP 窗口进程不是自身 exe 时靠它匹配） */
  aumid: string | null;
  /** 锚点：Dock 图标中心 x / 图标顶部 y（屏幕坐标） */
  anchorX: number;
  anchorY: number;
  /** 指针进入/离开面板（父组件据此取消或重启关闭定时器） */
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  /** 无窗口或加载失败时请求关闭 */
  onClose: () => void;
}

/**
 * Dock 运行中图标的窗口预览：
 * - 挂载时拉取该应用的可见窗口，并行抓取缩略图（base64 PNG）
 * - 横向卡片展示，点击卡片激活对应窗口
 */
export function WindowPreview({
  exeName,
  aumid,
  anchorX,
  anchorY,
  onPointerEnter,
  onPointerLeave,
  onClose,
}: WindowPreviewProps) {
  const [windows, setWindows] = useState<WindowInfo[] | null>(null);
  /** hwnd → dataURL；null 表示抓取失败 */
  const [thumbs, setThumbs] = useState<Record<number, string | null>>({});

  useEffect(() => {
    let cancelled = false;
    windowList(exeName, aumid)
      .then((list) => {
        if (cancelled) return;
        const limited = limitPreviewWindows(list);
        setWindows(limited);
        if (limited.length === 0) {
          onClose();
          return;
        }
        for (const win of limited) {
          windowThumbnail(win.hwnd)
            .then((t) => {
              if (cancelled) return;
              setThumbs((prev) => ({
                ...prev,
                [win.hwnd]: t ? `data:image/png;base64,${t.png}` : null,
              }));
            })
            .catch(() => {
              if (cancelled) return;
              setThumbs((prev) => ({ ...prev, [win.hwnd]: null }));
            });
        }
      })
      .catch(() => {
        if (!cancelled) onClose();
      });
    return () => {
      cancelled = true;
    };
  }, [exeName, aumid, onClose]);

  const placement = useMemo(
    () =>
      placePanel(
        anchorX,
        anchorY,
        window.innerWidth,
        previewPanelWidth(windows?.length ?? 1),
        PANEL_HEIGHT,
      ),
    [anchorX, anchorY, windows],
  );

  if (windows === null) return null;

  return (
    <div
      className={`${styles.panel}${placement.below ? ` ${styles.panelBelow}` : ""}`}
      data-hit-region=""
      style={{ left: placement.x, top: anchorY, width: previewPanelWidth(windows.length) }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {windows.map((win) => {
        const thumb = thumbs[win.hwnd];
        return (
          <button
            key={win.hwnd}
            type="button"
            className={styles.card}
            title={win.title}
            onClick={() => {
              void activateWindow(win.hwnd);
              onClose();
            }}
          >
            <span className={styles.thumbBox}>
              {thumb ? (
                <img
                  className={styles.thumb}
                  src={thumb}
                  alt=""
                  draggable={false}
                />
              ) : thumb === null ? (
                <span className={styles.thumbHint}>无法预览</span>
              ) : (
                <span className={styles.thumbHint}>加载中…</span>
              )}
            </span>
            <span className={styles.title}>{win.title}</span>
          </button>
        );
      })}
    </div>
  );
}
