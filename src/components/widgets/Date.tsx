import { useEffect, useMemo, useState } from "react";
import {
  calendarMonth,
  lunarDateLabel,
  monthTitle,
  weekdayLabel,
} from "../../lib/calendar";
import styles from "./widgets.module.css";

const WEEK_INITIALS = ["一", "二", "三", "四", "五", "六", "日"];

/** 日期组件：DeskZero 风格整月日历；顶部固定显示今天的公历 + 农历 */
export function DateWidget() {
  const [today, setToday] = useState(() => new Date());
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    const id = window.setInterval(() => {
      setToday((d) => {
        const n = new Date();
        return n.getDate() !== d.getDate() ? n : d;
      });
    }, 60_000);
    return () => window.clearInterval(id);
  }, []);

  const view = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  const year = view.getFullYear();
  const month = view.getMonth();
  const days = useMemo(() => calendarMonth(year, month, today), [year, month, today]);
  const lunarToday = lunarDateLabel(today);

  return (
    <div className={styles.date}>
      <div className={styles.dateHero}>
        <span className={styles.dateHeroMain}>
          {today.getMonth() + 1}月{today.getDate()}日, {weekdayLabel(today)}
        </span>
        <span className={styles.dateHeroLunar}>{lunarToday}</span>
      </div>

      <div className={styles.dateRule} />

      <div className={styles.calMonthRow}>
        <button
          type="button"
          className={styles.calMonthTitle}
          onClick={() => setOffset(0)}
          title="回到今天"
        >
          {monthTitle(year, month)}
        </button>
        <div className={styles.calNav}>
          <button
            type="button"
            className={styles.calNavBtn}
            onClick={() => setOffset((o) => o - 1)}
            aria-label="上个月"
            title="上个月"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m6 15 6-6 6 6" />
            </svg>
          </button>
          <button
            type="button"
            className={styles.calNavBtn}
            onClick={() => setOffset((o) => o + 1)}
            aria-label="下个月"
            title="下个月"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </div>
      </div>

      <div className={styles.calWeekdays} aria-hidden>
        {WEEK_INITIALS.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>

      <div className={styles.calGrid}>
        {days.map((d) => (
          <div key={d.key} className={styles.calDayCell}>
            <span
              className={`${styles.calDayNum} ${
                d.isToday ? styles.calTodayNum : ""
              } ${d.inMonth ? "" : styles.calMutedNum}`}
            >
              {d.day}
            </span>
            <span
              className={`${styles.calDaySub} ${d.inMonth ? "" : styles.calMuted}`}
            >
              {d.sub}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
