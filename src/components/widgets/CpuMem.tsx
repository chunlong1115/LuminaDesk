import { useEffect } from "react";
import { clampPct, formatMb } from "../../lib/format";
import { useStats } from "../../stores/stats";
import styles from "./widgets.module.css";

/** CPU 历史折线：viewBox 100×26，非等比拉伸填满底部 */
function Sparkline({ data }: { data: number[] }) {
  if (data.length < 2) return <div className={styles.spark} />;
  const points = data
    .map((v, i) => {
      const x = (i / (data.length - 1)) * 100;
      const y = 26 - (clampPct(v) / 100) * 26;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg
      className={styles.spark}
      viewBox="0 0 100 26"
      preserveAspectRatio="none"
      aria-hidden
    >
      <polyline
        points={points}
        fill="none"
        stroke="#2dd4bf"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 单项指标：标题 + 百分比 + 进度条 + 可选补充说明 */
function Metric({
  label,
  pct,
  sub,
  color,
}: {
  label: string;
  pct: number;
  sub?: string;
  color: string;
}) {
  return (
    <div className={styles.metric}>
      <div className={styles.metricHead}>
        <span>{label}</span>
        <strong>{Math.round(pct)}%</strong>
      </div>
      <div className={styles.metricTrack}>
        <span
          className={styles.metricFill}
          style={{ width: `${pct}%`, background: color }}
        />
      </div>
      {sub && <span className={styles.metricSub}>{sub}</span>}
    </div>
  );
}

/** 性能组件：CPU / 内存进度条 + CPU 历史曲线（Rust 侧 1Hz 推送，前端零轮询） */
export function CpuMem() {
  const history = useStats((s) => s.history);
  const subscribe = useStats((s) => s.subscribe);
  const unsubscribe = useStats((s) => s.unsubscribe);

  useEffect(() => {
    subscribe();
    return unsubscribe;
  }, [subscribe, unsubscribe]);

  const last = history[history.length - 1];
  const cpu = clampPct(last?.cpu ?? 0);
  const memPct =
    last && last.memTotalMb > 0 ? clampPct((last.memUsedMb / last.memTotalMb) * 100) : 0;

  return (
    <div className={styles.perf}>
      <div className={styles.perfHead}>
        <span className={styles.perfTitle}>性能</span>
        <span className={styles.perfLive}>
          <i />
          实时
        </span>
      </div>
      <Metric label="CPU" pct={cpu} color="#2dd4bf" />
      <Metric
        label="内存"
        pct={memPct}
        color="#818cf8"
        sub={last ? `${formatMb(last.memUsedMb)} / ${formatMb(last.memTotalMb)}` : "等待采样…"}
      />
      <Sparkline data={history.map((h) => h.cpu)} />
    </div>
  );
}
