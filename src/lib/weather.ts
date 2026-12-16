/**
 * 天气展示纯函数：WMO 天气代码分类/文案、温度与时间的格式化。
 * 与 Rust commands::weather 的数据结构对齐；不发起网络请求，便于单测。
 */

export type WeatherKind =
  | "clear"
  | "partly"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "snow"
  | "thunder";

/** WMO 天气代码 → 展示分类 */
export function weatherKind(code: number): WeatherKind {
  if (code === 0 || code === 1) return "clear";
  if (code === 2) return "partly";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95 && code <= 99) return "thunder";
  return "cloudy";
}

/** WMO 天气代码 → 中文短文案 */
export function weatherLabel(code: number): string {
  switch (code) {
    case 0:
      return "晴";
    case 1:
      return "晴间多云";
    case 2:
      return "多云";
    case 3:
      return "阴";
    case 45:
    case 48:
      return "雾";
    case 51:
    case 53:
    case 55:
      return "毛毛雨";
    case 56:
    case 57:
      return "冻毛毛雨";
    case 61:
      return "小雨";
    case 63:
      return "中雨";
    case 65:
      return "大雨";
    case 66:
    case 67:
      return "冻雨";
    case 71:
      return "小雪";
    case 73:
      return "中雪";
    case 75:
      return "大雪";
    case 77:
      return "米雪";
    case 80:
      return "阵雨";
    case 81:
      return "强阵雨";
    case 82:
      return "暴雨";
    case 85:
    case 86:
      return "阵雪";
    case 95:
      return "雷阵雨";
    case 96:
    case 99:
      return "雷暴伴冰雹";
    default:
      return "未知";
  }
}

/** 温度取整并带度数符号 */
export function formatTemp(c: number): string {
  if (!Number.isFinite(c)) return "--°";
  return `${Math.round(c)}°`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 缓存更新时间：当天只显示 HH:mm，跨天补 MM-DD */
export function formatUpdatedAt(unixSec: number, now = new Date()): string {
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) return "--:--";
  const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  return sameDay ? time : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${time}`;
}

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

/** YYYY-MM-DD → 周几（本地时区，避免 new Date(string) 的 UTC 偏移） */
export function weekdayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  if (!y || !m || !d) return date;
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return date;
  return WEEKDAYS[dt.getDay()] ?? date;
}

/** 数据源署名文案（CC BY 4.0） */
export function sourceLabel(source: string): string {
  return source === "wttr.in" ? "数据：wttr.in" : "数据：Open-Meteo";
}
