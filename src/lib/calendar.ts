/** 日历纯函数：周一为首列的 6×7 月视图 + 农历/节气/节日副标签。 */

export interface CalendarCell {
  /** 该格日期数字 */
  day: number;
  /** 是否属于当前月份（否则为前后月的补位） */
  inMonth: boolean;
  /** 该格对应的本地日期 */
  date: Date;
}

export interface CalendarDay extends CalendarCell {
  /** 是否为今天 */
  isToday: boolean;
  /** 农历日 / 节气 / 节日副标签 */
  sub: string;
  /** 稳定 key（年-月-日） */
  key: string;
}

const FULL_WEEKDAYS = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
];

const LUNAR_MONTH_FMT = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", {
  month: "long",
});
const LUNAR_DAY_FMT = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", {
  day: "numeric",
});

const LUNAR_DIGITS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

/** 二十四节气（按公历月份顺序，从小寒开始） */
const TERM_NAMES = [
  "小寒",
  "大寒",
  "立春",
  "雨水",
  "惊蛰",
  "春分",
  "清明",
  "谷雨",
  "立夏",
  "小满",
  "芒种",
  "夏至",
  "小暑",
  "大暑",
  "立秋",
  "处暑",
  "白露",
  "秋分",
  "寒露",
  "霜降",
  "立冬",
  "小雪",
  "大雪",
  "冬至",
];

/** 1900–2100 适用的节气分钟偏移表 */
const TERM_MINUTES = [
  0, 21208, 42467, 63836, 85337, 107014, 128867, 150921, 173149, 195551, 218072, 240693,
  263343, 285989, 308563, 331033, 353350, 375494, 397447, 419210, 440795, 462224, 483532,
  504758,
];

/** 固定公历节日 */
const FIXED_HOLIDAYS: Record<string, string> = {
  "1-1": "元旦",
  "2-14": "情人节",
  "3-8": "妇女节",
  "5-1": "劳动节",
  "6-1": "儿童节",
  "10-1": "国庆节",
  "12-25": "圣诞节",
};

/** 农历节日（键为「月-日」） */
const LUNAR_HOLIDAYS: Record<string, string> = {
  "正月-1": "春节",
  "正月-15": "元宵节",
  "五月-5": "端午节",
  "八月-15": "中秋节",
};

const lunarCache = new Map<string, { month: string; day: number }>();
const termCache = new Map<number, Map<string, string>>();

/** 周一为首列时的列索引：周一 0 … 周日 6 */
export function mondayFirstIndex(date: Date): number {
  return (date.getDay() + 6) % 7;
}

/** 生成 42 格月视图（含前后月补位），周一为首列 */
export function monthGrid(year: number, month: number): CalendarCell[] {
  const offset = mondayFirstIndex(new Date(year, month, 1));
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const date = new Date(year, month, 1 - offset + i);
    cells.push({ day: date.getDate(), inMonth: date.getMonth() === month, date });
  }
  return cells;
}

/** 中文星期全称，例如「星期五」 */
export function weekdayLabel(date: Date): string {
  return FULL_WEEKDAYS[date.getDay()]!;
}

/** 中文月份标题，例如「2026年12月」 */
export function monthTitle(year: number, month: number): string {
  return `${year}年${month + 1}月`;
}

/** Intl 的 zh-CN 中国日历返回「十一月」；传统日历习惯用「冬月」，统一映射 */
function normalizeLunarMonth(month: string): string {
  const leap = month.startsWith("闰");
  const base = leap ? month.slice(1) : month;
  const mapped =
    base === "十一月" ? "冬月" : base === "十二月" ? "腊月" : base;
  return leap ? `闰${mapped}` : mapped;
}

/** 农历月名与日号（日号为数字，便于再格式化） */
export function lunarParts(date: Date): { month: string; day: number } {
  const key = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  const hit = lunarCache.get(key);
  if (hit) return hit;
  let result = { month: "", day: 1 };
  try {
    const month = normalizeLunarMonth(LUNAR_MONTH_FMT.format(date));
    const dayPart = LUNAR_DAY_FMT
      .formatToParts(date)
      .find((p) => p.type === "day")?.value;
    result = { month, day: Number(dayPart) || 1 };
  } catch {
    // 无完整 ICU 时退化为空月名，只显示公历
  }
  if (lunarCache.size > 800) lunarCache.clear();
  lunarCache.set(key, result);
  return result;
}

/** 顶部农历标题：初一直接显示月名（如「冬月」），避免「冬月初一」重复 */
export function lunarDateLabel(date: Date): string {
  const { month, day } = lunarParts(date);
  return day === 1 ? month : `${month}${lunarDayName(day)}`;
}

/** 农历日号转中文：1→初一，20→二十，26→廿六，30→三十 */
export function lunarDayName(day: number): string {
  if (day <= 10) return `初${LUNAR_DIGITS[day - 1] ?? "一"}`;
  if (day < 20) return `十${LUNAR_DIGITS[day - 11] ?? "一"}`;
  if (day === 20) return "二十";
  if (day < 30) return `廿${LUNAR_DIGITS[day - 21] ?? "一"}`;
  return "三十";
}

/** 某年的节气日期映射：`月-日` → 节气名 */
function termMap(year: number): Map<string, string> {
  const hit = termCache.get(year);
  if (hit) return hit;
  const map = new Map<string, string>();
  for (let i = 0; i < 24; i += 1) {
    const at = new Date(
      31556925974.7 * (year - 1900) +
        TERM_MINUTES[i]! * 60_000 +
        Date.UTC(1900, 0, 6, 2, 5),
    );
    map.set(`${at.getUTCMonth() + 1}-${at.getUTCDate()}`, TERM_NAMES[i]!);
  }
  termCache.set(year, map);
  return map;
}

/** 当天节气名，不是节气日返回 null */
export function solarTermName(date: Date): string | null {
  return termMap(date.getFullYear()).get(`${date.getMonth() + 1}-${date.getDate()}`) ?? null;
}

/** 单元格副标签：节气 > 固定节日 > 农历节日 > 农历日 */
export function daySubLabel(date: Date, lunar = lunarParts(date)): string {
  const term = solarTermName(date);
  if (term) return term;

  const fixed = FIXED_HOLIDAYS[`${date.getMonth() + 1}-${date.getDate()}`];
  if (fixed) return fixed;

  const lunarHoliday = LUNAR_HOLIDAYS[`${lunar.month}-${lunar.day}`];
  if (lunarHoliday) return lunarHoliday;

  // 农历初一显示月名（冬月 / 腊月 / 闰二月…），与常见日历一致
  if (lunar.day === 1) return lunar.month;

  return lunarDayName(lunar.day);
}

/** 完整月视图：包含今天标记与副标签 */
export function calendarMonth(year: number, month: number, today: Date): CalendarDay[] {
  return monthGrid(year, month).map((cell) => {
    const lunar = lunarParts(cell.date);
    return {
      ...cell,
      isToday:
        cell.date.getFullYear() === today.getFullYear() &&
        cell.date.getMonth() === today.getMonth() &&
        cell.date.getDate() === today.getDate(),
      sub: daySubLabel(cell.date, lunar),
      key: `${cell.date.getFullYear()}-${cell.date.getMonth() + 1}-${cell.date.getDate()}`,
    };
  });
}
