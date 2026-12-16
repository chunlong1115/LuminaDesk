import { useEffect, useRef, useState } from "react";
import { openControl } from "../../lib/ipc";
import {
  formatTemp,
  formatUpdatedAt,
  sourceLabel,
  weekdayLabel,
  weatherKind,
  weatherLabel,
} from "../../lib/weather";
import { useWeather } from "../../stores/weather";
import styles from "./widgets.module.css";

const SUN = "#fbbf24";
const CLOUD = "rgba(226, 232, 240, 0.88)";
const RAIN = "#7dd3fc";

/** 轻量天气图标：按 WMO 代码组合太阳/云/雨雪，避免引入图标库 */
function WeatherGlyph({ code, size = 28 }: { code: number; size?: number }) {
  const kind = weatherKind(code);
  const svg = {
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    fill: "none",
    "aria-hidden": true,
  } as const;

  const sun = (
    <>
      <circle cx="16" cy="16" r="5" fill={SUN} opacity={0.92} />
      <g stroke={SUN} strokeWidth="1.6" strokeLinecap="round" opacity={0.85}>
        <path d="M16 4.8v2.6M16 24.6v2.6M4.8 16h2.6M24.6 16h2.6" />
        <path d="M8 8l1.9 1.9M22.1 22.1L24 24M24 8l-1.9 1.9M9.9 22.1L8 24" />
      </g>
    </>
  );

  const cloud = (dy = 0) => (
    <path
      d={`M9 ${22 + dy}h13.2a4.4 4.4 0 0 0 .3-8.78A6.4 6.4 0 0 0 10.2 ${12.9 + dy}A4.7 4.7 0 0 0 9 ${22 + dy}z`}
      fill={CLOUD}
    />
  );

  switch (kind) {
    case "clear":
      return <svg {...svg}>{sun}</svg>;
    case "partly":
      return (
        <svg {...svg}>
          <circle cx="12" cy="11.5" r="4.2" fill={SUN} opacity={0.92} />
          <g stroke={SUN} strokeWidth="1.4" strokeLinecap="round" opacity={0.8}>
            <path d="M12 3.8v2M12 17.2v2M4.3 11.5h2M19.7 11.5h2M6.6 6.1l1.5 1.5M17.4 15.4l1.5 1.5M17.4 6.1l-1.5 1.5" />
          </g>
          {cloud(4)}
        </svg>
      );
    case "cloudy":
      return <svg {...svg}>{cloud()}</svg>;
    case "fog":
      return (
        <svg {...svg}>
          {cloud(-2)}
          <g stroke={CLOUD} strokeWidth="1.6" strokeLinecap="round" opacity={0.7}>
            <path d="M8 25h16M11 28h10" />
          </g>
        </svg>
      );
    case "drizzle":
      return (
        <svg {...svg}>
          {cloud(-2)}
          <g stroke={RAIN} strokeWidth="1.7" strokeLinecap="round">
            <path d="M12 25v2M17 24.5v2.5M22 25v2" />
          </g>
        </svg>
      );
    case "rain":
      return (
        <svg {...svg}>
          {cloud(-2)}
          <g stroke={RAIN} strokeWidth="1.8" strokeLinecap="round">
            <path d="M10.5 24.5l-1.2 3M16 24.5l-1.2 3M21.5 24.5l-1.2 3" />
          </g>
        </svg>
      );
    case "snow":
      return (
        <svg {...svg}>
          {cloud(-2)}
          <g stroke="#e2e8f0" strokeWidth="1.4" strokeLinecap="round">
            <path d="M10 27.2v.1M16 26.4v.1M22 27.2v.1" />
            <path d="M8.6 25.6l2.8 3.2M11.4 25.6l-2.8 3.2M20.6 25.6l2.8 3.2M23.4 25.6l-2.8 3.2" />
            <path d="M14.6 25.2l2.8 2.6M17.4 25.2l-2.8 2.6" />
          </g>
        </svg>
      );
    case "thunder":
      return (
        <svg {...svg}>
          {cloud(-2)}
          <path d="M16.6 22.4l-3.4 5h2.6l-1 3.4 3.8-5.2h-2.6l.6-3.2z" fill={SUN} />
        </svg>
      );
  }
}

function RefreshIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path
        d="M13 8a5 5 0 1 1-1.6-3.7"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M13.2 2.6v3.2h-3.2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * 天气卡片：当前天气 + 多日趋势 + 缓存时间与数据源署名。
 * 刷新由 store 统一调度（30 分钟 + 可见性恢复），手动刷新按钮立即重试。
 */
export function Weather() {
  const snapshot = useWeather((s) => s.snapshot);
  const hydrated = useWeather((s) => s.hydrated);
  const loading = useWeather((s) => s.loading);
  const error = useWeather((s) => s.error);
  const refresh = useWeather((s) => s.refresh);
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimer = useRef<number | null>(null);

  useEffect(() => {
    useWeather.getState().hydrate();
    return () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    };
  }, []);

  const manualRefresh = () => {
    void (async () => {
      await refresh(true);
      const failed = useWeather.getState().error;
      setFlash(failed ? "更新失败，显示缓存" : "已更新");
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
      flashTimer.current = window.setTimeout(() => setFlash(null), 2400);
    })();
  };

  if (!hydrated) {
    return <div className={styles.weatherEmpty}>正在读取天气…</div>;
  }

  const location = snapshot?.location ?? null;
  if (!location) {
    return (
      <div className={styles.weatherEmpty}>
        <span>尚未设置城市</span>
        <button
          type="button"
          className={styles.weatherLink}
          onClick={() => void openControl()}
        >
          去控制台设置
        </button>
      </div>
    );
  }

  const cache = snapshot?.cache ?? null;
  if (!cache) {
    return (
      <div className={styles.weather}>
        <div className={styles.weatherHead}>
          <span className={styles.weatherCity}>{location.name}</span>
          <button
            type="button"
            className={styles.weatherRefresh}
            title="刷新天气"
            aria-label="刷新天气"
            disabled={loading}
            onClick={manualRefresh}
          >
            <RefreshIcon />
          </button>
        </div>
        <div className={styles.weatherPlaceholder}>
          {loading ? "正在获取天气…" : (error ?? "暂无天气数据")}
        </div>
      </div>
    );
  }

  const { current } = cache;
  const days = cache.daily.slice(0, 5);
  const stale = snapshot?.stale ?? false;

  return (
    <div className={styles.weather}>
      <div className={styles.weatherHead}>
        <span
          className={styles.weatherCity}
          title={[location.name, location.admin1, location.country]
            .filter(Boolean)
            .join(" · ")}
        >
          {location.name}
        </span>
        <button
          type="button"
          className={`${styles.weatherRefresh} ${loading ? styles.weatherSpin : ""}`}
          title="刷新天气"
          aria-label="刷新天气"
          disabled={loading}
          onClick={manualRefresh}
        >
          <RefreshIcon />
        </button>
      </div>

      <div className={styles.weatherMain}>
        <WeatherGlyph code={current.code} size={36} />
        <span className={styles.weatherTemp}>{formatTemp(current.temp_c)}</span>
        <div className={styles.weatherMeta}>
          <span className={styles.weatherDesc}>
            {current.description || weatherLabel(current.code)}
          </span>
          <span className={styles.weatherRange}>
            {formatTemp(current.high_c)} / {formatTemp(current.low_c)}
          </span>
        </div>
      </div>

      <div className={styles.weatherStats}>
        <span>湿度 {Math.round(current.humidity)}%</span>
        <span>风速 {Math.round(current.wind_kph)} km/h</span>
      </div>

      <div className={styles.weatherTrend}>
        {days.map((d) => (
          <div
            key={d.date}
            className={styles.weatherDay}
            title={`${weatherLabel(d.code)} ${formatTemp(d.high_c)} / ${formatTemp(d.low_c)}`}
          >
            <span className={styles.weatherDayName}>{weekdayLabel(d.date)}</span>
            <WeatherGlyph code={d.code} size={16} />
            <span className={styles.weatherDayTemp}>
              {formatTemp(d.high_c)}
              <em>{formatTemp(d.low_c)}</em>
            </span>
          </div>
        ))}
      </div>

      <div className={styles.weatherFoot}>
        <span className={stale ? styles.weatherStale : undefined}>
          {stale ? "离线缓存 · " : ""}
          {formatUpdatedAt(cache.fetched_at)}
        </span>
        <span>{sourceLabel(cache.source)}</span>
      </div>

      {(flash ?? error) && (
        <div className={styles.weatherError}>{flash ?? "更新失败，显示缓存"}</div>
      )}
    </div>
  );
}
