import { useEffect, useState } from "react";
import { formatClockHms, msToNextSecond } from "../../lib/format";
import styles from "./widgets.module.css";

type DigitGroup = "h" | "m" | "s";

/**
 * 一位翻页数字牌：key 含数值，值变化时重挂载以触发一次翻页动画
 * （只动画真正变化的位，未变化的位保持静止）。
 */
function FlipDigit({
  value,
  muted,
}: {
  value: string;
  muted?: boolean;
}) {
  return (
    <span className={`${styles.flipDigit} ${muted ? styles.flipDigitMuted : ""}`}>
      {value}
    </span>
  );
}

/** 两位分组（时分秒），逐位渲染 */
function FlipPair({
  value,
  group,
  muted,
}: {
  value: string;
  group: DigitGroup;
  muted?: boolean;
}) {
  return (
    <>
      {value.split("").map((d, i) => (
        <FlipDigit key={`${group}-${i}-${d}`} value={d} muted={muted} />
      ))}
    </>
  );
}

/**
 * 翻页风格时钟：HH:MM 主数字牌 + 灰色小秒块。
 * 首帧按秒沿对齐（避免相位漂移），此后每秒一次重渲染；
 * 数字变化时仅对应位播放翻页动画（尊重系统的减少动态效果设置）。
 */
export function Clock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    let interval: number | undefined;
    const timeout = window.setTimeout(() => {
      setNow(new Date());
      interval = window.setInterval(() => setNow(new Date()), 1000);
    }, msToNextSecond(new Date()));
    return () => {
      window.clearTimeout(timeout);
      window.clearInterval(interval);
    };
  }, []);

  const [hh = "00", mm = "00", ss = "00"] = formatClockHms(now).split(":");

  return (
    <div className={styles.flipClock}>
      <div className={styles.flipRow}>
        <FlipPair value={hh} group="h" />
        <span className={styles.flipColon}>:</span>
        <FlipPair value={mm} group="m" />
        <span className={styles.flipColon}>:</span>
        <span className={styles.flipSeconds}>
          <FlipPair value={ss} group="s" muted />
        </span>
      </div>
    </div>
  );
}
