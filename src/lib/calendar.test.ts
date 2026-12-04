import { describe, expect, it } from "vitest";
import {
  calendarMonth,
  daySubLabel,
  lunarDateLabel,
  lunarDayName,
  mondayFirstIndex,
  monthGrid,
  monthTitle,
  solarTermName,
  weekdayLabel,
} from "./calendar";

describe("mondayFirstIndex", () => {
  it("周一为 0、周日为 6", () => {
    // 2026-11-30 是周一
    expect(mondayFirstIndex(new Date(2026, 10, 30))).toBe(0);
    expect(mondayFirstIndex(new Date(2026, 11, 6))).toBe(6);
  });
});

describe("monthGrid", () => {
  it("固定 42 格，当前月天数正确", () => {
    const cells = monthGrid(2026, 11); // 2026 年 12 月
    expect(cells).toHaveLength(42);
    expect(cells.filter((c) => c.inMonth)).toHaveLength(31);
  });

  it("首格按周一补位：2026 年 12 月 1 日是周二", () => {
    const cells = monthGrid(2026, 11);
    expect(cells[0]).toMatchObject({ day: 30, inMonth: false });
    expect(cells[0]!.date.getMonth()).toBe(10); // 11 月
    expect(cells[1]).toMatchObject({ day: 1, inMonth: true });
  });

  it("闰年二月包含 29 天", () => {
    const cells = monthGrid(2028, 1);
    expect(cells.filter((c) => c.inMonth)).toHaveLength(29);
  });
});

describe("weekdayLabel / monthTitle", () => {
  it("输出中文星期与月份", () => {
    expect(weekdayLabel(new Date(2026, 11, 4))).toBe("星期五");
    expect(monthTitle(2026, 11)).toBe("2026年12月");
  });
});

describe("lunarDayName", () => {
  it("覆盖初十、二十、廿六、三十", () => {
    expect(lunarDayName(1)).toBe("初一");
    expect(lunarDayName(10)).toBe("初十");
    expect(lunarDayName(11)).toBe("十一");
    expect(lunarDayName(20)).toBe("二十");
    expect(lunarDayName(26)).toBe("廿六");
    expect(lunarDayName(30)).toBe("三十");
  });
});

describe("lunarDateLabel / 农历初一", () => {
  it("初一显示月名，且十一月映射为冬月", () => {
    expect(lunarDateLabel(new Date(2026, 11, 4))).toBe("十月廿六");
    expect(lunarDateLabel(new Date(2026, 11, 9))).toBe("冬月");
    expect(lunarDateLabel(new Date(2027, 0, 8))).toBe("腊月");
  });

  it("单元格初一副标签显示月名而不是「初一」", () => {
    expect(daySubLabel(new Date(2026, 11, 8))).toBe("三十");
    expect(daySubLabel(new Date(2026, 11, 9))).toBe("冬月");
    expect(daySubLabel(new Date(2027, 0, 8))).toBe("腊月");
    // 春节优先级高于月初
    expect(daySubLabel(new Date(2026, 1, 17))).toBe("春节");
  });
});

describe("solarTermName", () => {
  it("2026 年大雪与冬至日期", () => {
    expect(solarTermName(new Date(2026, 11, 7))).toBe("大雪");
    expect(solarTermName(new Date(2026, 11, 22))).toBe("冬至");
    expect(solarTermName(new Date(2026, 11, 8))).toBeNull();
  });
});

describe("daySubLabel", () => {
  it("节气/节日优先于农历日", () => {
    expect(daySubLabel(new Date(2026, 11, 4))).toBe("廿六");
    expect(daySubLabel(new Date(2026, 11, 7))).toBe("大雪");
    expect(daySubLabel(new Date(2026, 11, 25))).toBe("圣诞节");
    expect(daySubLabel(new Date(2027, 0, 1))).toBe("元旦");
  });

  it("识别春节", () => {
    expect(daySubLabel(new Date(2026, 1, 17))).toBe("春节");
  });
});

describe("calendarMonth", () => {
  it("标记今天并生成副标签", () => {
    const today = new Date(2026, 11, 4);
    const days = calendarMonth(2026, 11, today);
    const cell = days.find((d) => d.isToday);
    expect(cell).toMatchObject({ day: 4, inMonth: true, sub: "廿六" });
    expect(days.filter((d) => d.isToday)).toHaveLength(1);
  });
});
