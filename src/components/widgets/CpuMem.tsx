import { useEffect } from "react";
import { clampPct } from "../../lib/format";
import { gaugeDash } from "../../lib/gauge";
import { useStats } from "../../stores/stats";
import styles from "./widgets.module.css";

/** 圆环半径（viewBox 60×60，线宽 4.5） */
const RING_R = 25;

/** 圆环仪表：进度弧 + 中心百分比 */
function Gauge({ label, pct }: { label: string; pct: number }) {
  const { dash, rest } = gaugeDash(pct, RING_R);
  return (
    <div className={styles.gauge}>
      <span className={styles.gaugeLabel}>{label}</span>
      <div className={styles.gaugeDial}>
        <svg width="60" height="60" viewBox="0 0 60 60" aria-hidden>
          <circle
            cx="30"
            cy="30"
            r={RING_R}
            fill="none"
            stroke="rgba(255, 255, 255, 0.10)"
            strokeWidth="4.5"
          />
          <circle
            cx="30"
            cy="30"
            r={RING_R}
            fill="none"
            stroke="#8db8ff"
            strokeWidth="4.5"
            strokeLinecap="round"
            strokeDasharray={`${dash} ${rest}`}
            transform="rotate(-90 30 30)"
          />
        </svg>
        <span className={styles.gaugeValue}>{Math.round(pct)}%</span>
      </div>
    </div>
  );
}

/** CPU/内存组件：双圆环仪表（Rust 侧 1Hz 推送，前端零轮询） */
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
    <div className={styles.cpuMem}>
      <Gauge label="CPU" pct={cpu} />
      <Gauge label="内存" pct={memPct} />
    </div>
  );
}
