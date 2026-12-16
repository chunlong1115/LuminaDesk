import { useEffect, useState } from "react";
import { mediaNext, mediaPlayPause, mediaPrevious } from "../../lib/ipc";
import { formatTrackTime, progressAt, progressRatio } from "../../lib/media";
import { useMedia } from "../../stores/media";
import { SpectrumBars } from "./Spectrum";
import styles from "./widgets.module.css";

/** 进度外推刷新间隔（毫秒） */
const TICK_MS = 500;

function NoteIcon({ size = 22 }: { size?: number }) {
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
 * 音乐组件：展示 SMTC 当前会话（封面/歌名/歌手/进度）与控制按钮。
 * 挂载即订阅媒体事件，卸载退订；播放中按快照时间点外推进度（500ms 刷新）。
 */
export function Music() {
  const snapshot = useMedia((s) => s.snapshot);
  const artwork = useMedia((s) => s.artwork);
  const receivedAt = useMedia((s) => s.receivedAt);
  const [coverError, setCoverError] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const { subscribe, unsubscribe } = useMedia.getState();
    subscribe();
    return unsubscribe;
  }, []);

  // 换曲重置封面加载失败状态
  useEffect(() => {
    setCoverError(false);
  }, [snapshot.track_id]);

  // 仅播放中推进本地时钟（暂停时 progressAt 直接用快照位置）
  useEffect(() => {
    if (!snapshot.playing) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, [snapshot.playing]);

  const position = progressAt(snapshot, now - receivedAt);
  const ratio = progressRatio(position, snapshot.duration_ms);

  const run = (action: () => Promise<void>) => {
    void action().catch(() => {});
  };

  if (!snapshot.has_session) {
    return (
      <div className={styles.musicEmpty}>
        <NoteIcon size={26} />
        <span>未在播放</span>
        <em>打开任意播放器后自动显示</em>
        <SpectrumBars compact />
      </div>
    );
  }

  return (
    <div className={styles.music}>
      <div className={styles.musicMain}>
        <div className={styles.musicCover}>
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
        <div className={styles.musicMeta}>
          <div className={styles.musicTitle} title={snapshot.title || "未知曲目"}>
            {snapshot.title || "未知曲目"}
          </div>
          <div
            className={styles.musicArtist}
            title={snapshot.artist || snapshot.album}
          >
            {snapshot.artist || snapshot.album || "未知歌手"}
          </div>
          <div className={styles.musicProgress}>
            <div className={styles.musicBar}>
              <span
                className={styles.musicBarFill}
                style={{ width: `${Math.round(ratio * 100)}%` }}
              />
            </div>
            <div className={styles.musicTime}>
              <span>{formatTrackTime(position)}</span>
              <span>{formatTrackTime(snapshot.duration_ms)}</span>
            </div>
          </div>
        </div>
      </div>
      <SpectrumBars compact />
      <div className={styles.musicControls}>
        <button
          type="button"
          className={styles.musicBtn}
          title="上一首"
          aria-label="上一首"
          onClick={() => run(mediaPrevious)}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M4.2 3.2v9.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <path
              d="M12 3.8 5.6 8l6.4 4.2z"
              fill="currentColor"
            />
          </svg>
        </button>
        <button
          type="button"
          className={`${styles.musicBtn} ${styles.musicPlayBtn}`}
          title={snapshot.playing ? "暂停" : "播放"}
          aria-label={snapshot.playing ? "暂停" : "播放"}
          onClick={() => run(mediaPlayPause)}
        >
          {snapshot.playing ? (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <rect x="4" y="3" width="2.8" height="10" rx="1" />
              <rect x="9.2" y="3" width="2.8" height="10" rx="1" />
            </svg>
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <path d="M4.6 3.2 12.4 8l-7.8 4.8z" />
            </svg>
          )}
        </button>
        <button
          type="button"
          className={styles.musicBtn}
          title="下一首"
          aria-label="下一首"
          onClick={() => run(mediaNext)}
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
            <path d="M11.8 3.2v9.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <path d="M4 3.8 10.4 8 4 12.2z" fill="currentColor" />
          </svg>
        </button>
      </div>
    </div>
  );
}
