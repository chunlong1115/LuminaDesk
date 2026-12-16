import { Fragment, useEffect, useState, type ReactNode } from "react";
import {
  mediaPlayPause,
  openControl,
  type TopBarConfig,
} from "../../lib/ipc";
import { useMedia } from "../../stores/media";
import { useStats } from "../../stores/stats";
import { useWidgets } from "../../stores/widgets";
import styles from "./TopBar.module.css";

/** 每秒走时（仅时钟模块使用；卸载即清理） */
function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function ClockModule() {
  const now = useClock();
  const week = ["日", "一", "二", "三", "四", "五", "六"][now.getDay()];
  return (
    <div className={styles.clock}>
      <span className={styles.clockTime}>
        {pad2(now.getHours())}:{pad2(now.getMinutes())}
      </span>
      <span className={styles.clockDate}>
        {now.getMonth() + 1}月{now.getDate()}日 周{week}
      </span>
    </div>
  );
}

function MediaModule() {
  const snapshot = useMedia((s) => s.snapshot);
  const subscribe = useMedia((s) => s.subscribe);
  const unsubscribe = useMedia((s) => s.unsubscribe);

  useEffect(() => {
    subscribe();
    return () => unsubscribe();
  }, [subscribe, unsubscribe]);

  if (!snapshot.has_session) return null;
  return (
    <div className={styles.media}>
      <button
        type="button"
        className={styles.mediaBtn}
        title={snapshot.playing ? "暂停" : "播放"}
        onClick={() => void mediaPlayPause()}
      >
        {snapshot.playing ? (
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <rect x="2" y="1.5" width="2.6" height="9" rx="0.8" fill="currentColor" />
            <rect x="7.4" y="1.5" width="2.6" height="9" rx="0.8" fill="currentColor" />
          </svg>
        ) : (
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
            <path d="M3 1.6v8.8l7-4.4z" fill="currentColor" />
          </svg>
        )}
      </button>
      <span className={styles.mediaText} title={`${snapshot.title} - ${snapshot.artist}`}>
        {snapshot.title || "未知曲目"}
        {snapshot.artist && <em> · {snapshot.artist}</em>}
      </span>
    </div>
  );
}

function StatsModule() {
  const history = useStats((s) => s.history);
  const subscribe = useStats((s) => s.subscribe);
  const unsubscribe = useStats((s) => s.unsubscribe);

  useEffect(() => {
    subscribe();
    return () => unsubscribe();
  }, [subscribe, unsubscribe]);

  const last = history[history.length - 1];
  if (!last) return null;
  const memPct =
    last.memTotalMb > 0
      ? Math.round((last.memUsedMb / last.memTotalMb) * 100)
      : 0;
  return (
    <div className={styles.stats} title="CPU / 内存占用">
      <span>CPU {Math.round(last.cpu)}%</span>
      <span>内存 {memPct}%</span>
    </div>
  );
}

function QuickModule() {
  return (
    <button
      type="button"
      className={styles.quickBtn}
      title="打开 LuminaDesk 控制台"
      onClick={() => void openControl()}
    >
      控制台
    </button>
  );
}

function renderModule(name: string): ReactNode {
  switch (name) {
    case "clock":
      return <ClockModule />;
    case "media":
      return <MediaModule />;
    case "stats":
      return <StatsModule />;
    case "quick":
      return <QuickModule />;
    default:
      return null;
  }
}

/**
 * 顶部信息条：chrome-0 窗口内唯一可见元素。
 * 根节点带 data-hit-region，ChromePage 据此上报命中区；
 * 窗口其余透明区由 Rust WM_NCHITTEST 透传给下方应用。
 */
export function TopBar({ config }: { config: TopBarConfig }) {
  const hydrateWidgets = useWidgets((s) => s.hydrate);
  // 桌面已有桌面时钟组件时隐藏顶栏时钟，保证全局只显示一个时钟
  const hasDesktopClock = useWidgets((s) => s.widgets.some((w) => w.kind === "clock"));

  useEffect(() => {
    hydrateWidgets();
  }, [hydrateWidgets]);

  const rendered = config.modules
    .filter((name) => !(name === "clock" && hasDesktopClock))
    .map((name) => ({ name, node: renderModule(name) }))
    .filter((m) => m.node !== null);

  return (
    <div
      className={`${styles.bar} ${
        config.position === "bottom" ? styles.bottom : styles.top
      }`}
      style={{ height: config.height }}
      data-hit-region=""
    >
      {rendered.map((m, i) => (
        <Fragment key={m.name}>
          {i > 0 && <span className={styles.divider} aria-hidden />}
          {m.node}
        </Fragment>
      ))}
    </div>
  );
}
