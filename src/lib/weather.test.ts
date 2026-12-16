import { describe, expect, it } from "vitest";
import {
  formatTemp,
  formatUpdatedAt,
  sourceLabel,
  weekdayLabel,
  weatherKind,
  weatherLabel,
} from "./weather";

describe("weatherKind", () => {
  it("覆盖 WMO 常见分段", () => {
    expect(weatherKind(0)).toBe("clear");
    expect(weatherKind(1)).toBe("clear");
    expect(weatherKind(2)).toBe("partly");
    expect(weatherKind(3)).toBe("cloudy");
    expect(weatherKind(45)).toBe("fog");
    expect(weatherKind(53)).toBe("drizzle");
    expect(weatherKind(63)).toBe("rain");
    expect(weatherKind(81)).toBe("rain");
    expect(weatherKind(75)).toBe("snow");
    expect(weatherKind(86)).toBe("snow");
    expect(weatherKind(95)).toBe("thunder");
    expect(weatherKind(999)).toBe("cloudy");
  });
});

describe("weatherLabel", () => {
  it("常见代码有中文文案，未知代码回退", () => {
    expect(weatherLabel(0)).toBe("晴");
    expect(weatherLabel(3)).toBe("阴");
    expect(weatherLabel(61)).toBe("小雨");
    expect(weatherLabel(95)).toBe("雷阵雨");
    expect(weatherLabel(1234)).toBe("未知");
  });
});

describe("formatTemp", () => {
  it("取整并处理非法值", () => {
    expect(formatTemp(7.4)).toBe("7°");
    expect(formatTemp(-1.6)).toBe("-2°");
    expect(formatTemp(Number.NaN)).toBe("--°");
  });
});

describe("formatUpdatedAt", () => {
  it("当天只显示时分，跨天补日期", () => {
    const now = new Date(2026, 11, 8, 15, 0);
    const sameDay = new Date(2026, 11, 8, 14, 32).getTime() / 1000;
    expect(formatUpdatedAt(sameDay, now)).toBe("14:32");
    const prevDay = new Date(2026, 11, 7, 9, 5).getTime() / 1000;
    expect(formatUpdatedAt(prevDay, now)).toBe("12-07 09:05");
    expect(formatUpdatedAt(Number.NaN, now)).toBe("--:--");
  });
});

describe("weekdayLabel", () => {
  it("按本地日期解析星期", () => {
    // 2026-12-08 是周二
    expect(weekdayLabel("2026-12-08")).toBe("周二");
    expect(weekdayLabel("2026-12-13")).toBe("周日");
    expect(weekdayLabel("bad")).toBe("bad");
  });
});

describe("sourceLabel", () => {
  it("按数据源输出署名", () => {
    expect(sourceLabel("open-meteo")).toBe("数据：Open-Meteo");
    expect(sourceLabel("wttr.in")).toBe("数据：wttr.in");
  });
});
