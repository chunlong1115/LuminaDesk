import { useEffect, useRef, useState } from "react";
import { mediaNext, mediaPlayPause, mediaPrevious } from "../../lib/ipc";
import { HIT_REGIONS_DIRTY_EVENT } from "../../lib/hitRegions";
import { islandSubtitle, islandTitle, islandVisible } from "../../lib/island";
import { progressAt, progressRatio } from "../../lib/media";
import { useDesktopHidden } from "../../stores/desktopHidden";
import { useMedia } from "../../stores/media";
import styles from "./DynamicIsland.module.css";

/** 进度外推刷新间隔（毫秒） */
const TICK_MS = 500;
/** 展开态空闲自动收拢：指针离开命中区时 WebView 可能收不到 leave，做超时兜底 */
const COLLAPSE_IDLE_MS = 3000;

function NoteIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M6.2 12.2V3.8l5.6-1.2v8"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="4.6" cy="12.2" r="1.7" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="10.2" cy="10.8" r="1.7" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

/**
 * 顶部居中灵动岛：默认紧凑胶囊，悬停展开为媒体控制面板。
 * 仅在存在媒体会话（且桌面内容未隐藏）时渲染，避免顶部常驻命中区。
 */
export function DynamicIsland() {
  const snapshot = useMedia((s) => s.snapshot);
  const artwork = useMedia((s) => s.artwork);
  const receivedAt = useMedia((s) => s.receivedAt);
  const desktopHidden = useDesktopHidden((s) => s.hidden);

  const [expanded, setExpanded] = useState(false);
  const [coverError, setCoverError] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const collapseTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const { subscribe, unsubscribe } = useMedia.getState();
    subscribe();
    return unsubscribe;
  }, []);

  // 会话消失 → 收拢
  useEffect(() => {
    if (!snapshot.has_session) setExpanded(false);
  }, [snapshot.has_session]);

  // 换曲重置封面加载失败状态
  useEffect(() => {
    setCoverError(false);
  }, [snapshot.track_id]);

  // 仅播放中推进本地时钟
  useEffect(() => {
    if (!snapshot.playing) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, [snapshot.playing]);

  // 展开/收拢带 180ms 过渡：动画结束后补报命中区，避免只上报到动画中间态尺寸
  useEffect(() => {
    const id = window.setTimeout(() => {
      window.dispatchEvent(new Event(HIT_REGIONS_DIRTY_EVENT));
    }, 220);
    return () => window.clearTimeout(id);
  }, [expanded]);

  // 展开态空闲收拢定时器（指针活动经 keepAlive 重置；清理时清掉最新定时器）
  useEffect(() => {
    if (!expanded) return;
    collapseTimer.current = window.setTimeout(
      () => setExpanded(false),
      COLLAPSE_IDLE_MS,
    );
    return () => {
      if (collapseTimer.current !== undefined) {
        window.clearTimeout(collapseTimer.current);
        collapseTimer.current = undefined;
      }
    };
  }, [expanded]);

  const keepAlive = () => {
    if (!expanded) return;
    if (collapseTimer.current !== undefined) {
      window.clearTimeout(collapseTimer.current);
    }
    collapseTimer.current = window.setTimeout(
      () => setExpanded(false),
      COLLAPSE_IDLE_MS,
    );
  };

  if (!islandVisible(snapshot) || desktopHidden) return null;

  const position = progressAt(snapshot, now - receivedAt);
  const ratio = progressRatio(position, snapshot.duration_ms);
  const title = islandTitle(snapshot);
  const subtitle = islandSubtitle(snapshot);

  const run = (action: () => Promise<void>) => {
    keepAlive();
    void action().catch(() => {});
  };

  return (
    <div
      className={`${styles.island} ${expanded ? styles.expanded : ""}`}
      data-hit-region=""
      onPointerEnter={() => setExpanded(true)}
      onPointerMove={keepAlive}
      onPointerDown={keepAlive}
      onPointerLeave={() => setExpanded(false)}
    >
      {expanded ? (
        <>
          <div className={styles.coverExpanded}>
            {artwork && !coverError ? (
              <img
                key={snapshot.track_id}
                src={artwork}
                alt=""
                onError={() => setCoverError(true)}
              />
            ) : (
              <NoteIcon size={20} />
            )}
          </div>
          <div className={styles.meta}>
            <div className={styles.title} title={title}>
              {title}
            </div>
            <div className={styles.subtitle} title={subtitle}>
              {subtitle}
            </div>
            <div className={styles.progress}>
              <span
                className={styles.progressFill}
                style={{ width: `${Math.round(ratio * 100)}%` }}
              />
            </div>
          </div>
          <div className={styles.controls}>
            <button
              type="button"
              className={styles.control}
              title="上一首"
              aria-label="上一首"
              onClick={() => run(mediaPrevious)}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path
                  d="M4.2 3.2v9.6"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <path d="M12 3.8 5.6 8l6.4 4.2z" fill="currentColor" />
              </svg>
            </button>
            <button
              type="button"
              className={`${styles.control} ${styles.play}`}
              title={snapshot.playing ? "暂停" : "播放"}
              aria-label={snapshot.playing ? "暂停" : "播放"}
              onClick={() => run(mediaPlayPause)}
            >
              {snapshot.playing ? (
                <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                  <rect x="4" y="3" width="2.8" height="10" rx="1" />
                  <rect x="9.2" y="3" width="2.8" height="10" rx="1" />
                </svg>
              ) : (
                <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                  <path d="M4.6 3.2 12.4 8l-7.8 4.8z" />
                </svg>
              )}
            </button>
            <button
              type="button"
              className={styles.control}
              title="下一首"
              aria-label="下一首"
              onClick={() => run(mediaNext)}
            >
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path
                  d="M11.8 3.2v9.6"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                />
                <path d="M4 3.8 10.4 8 4 12.2z" fill="currentColor" />
              </svg>
            </button>
          </div>
        </>
      ) : (
        <>
          <div className={styles.cover}>
            {artwork && !coverError ? (
              <img
                key={snapshot.track_id}
                src={artwork}
                alt=""
                onError={() => setCoverError(true)}
              />
            ) : (
              <NoteIcon />
            )}
          </div>
          <span className={`${styles.title} ${styles.compactTitle}`}>{title}</span>
          {snapshot.playing ? (
            <span className={styles.bars} aria-hidden>
              <span />
              <span />
              <span />
            </span>
          ) : (
            <svg
              className={styles.pausedIcon}
              width="11"
              height="11"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden
            >
              <path d="M4.6 3.2 12.4 8l-7.8 4.8z" />
            </svg>
          )}
        </>
      )}
    </div>
  );
}
