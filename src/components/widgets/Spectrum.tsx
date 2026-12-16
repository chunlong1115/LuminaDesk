import { useEffect, type CSSProperties } from "react";
import { useSpectrum } from "../../stores/spectrum";
import styles from "./widgets.module.css";

/** 无数据时的占位段数（与 Rust BAND_COUNT 对齐） */
const FALLBACK_BANDS = 32;

/** 挂载即订阅频谱，卸载退订；窗口隐藏时暂停采集，恢复可见后续订 */
function useSpectrumSubscription(): void {
  useEffect(() => {
    const { subscribe, unsubscribe } = useSpectrum.getState();
    let active = document.visibilityState !== "hidden";
    if (active) subscribe();
    const apply = (next: boolean) => {
      if (active === next) return;
      active = next;
      if (next) subscribe();
      else unsubscribe();
    };
    const onVisibility = () => apply(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (active) unsubscribe();
    };
  }, []);
}

/**
 * 频谱柱体（可内嵌复用于音乐卡片）。
 * 挂载即订阅（Rust 按需启动 WASAPI 环回采集，引用计数共享同一采集线程）。
 */
export function SpectrumBars({ compact = false }: { compact?: boolean }) {
  const snapshot = useSpectrum((s) => s.snapshot);
  useSpectrumSubscription();

  const bars =
    snapshot.levels.length > 0
      ? snapshot.levels
      : new Array(snapshot.bands || FALLBACK_BANDS).fill(0);

  return (
    <div
      className={`${styles.spectrumBars} ${compact ? styles.spectrumBarsCompact : ""}`}
      data-silent={snapshot.silent || undefined}
      aria-hidden
    >
      {bars.map((v, i) => (
        <span
          key={i}
          className={styles.spectrumBar}
          style={
            {
              height: `${Math.max(6, Math.round(v * 100))}%`,
              "--bar-i": i,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
