import { describe, expect, it } from "vitest";
import {
  formatTrackTime,
  mergeArtwork,
  progressAt,
  progressRatio,
} from "./media";

const base = {
  has_session: true,
  playing: true,
  position_ms: 30_000,
  duration_ms: 120_000,
};

describe("formatTrackTime", () => {
  it("整数秒与补零", () => {
    expect(formatTrackTime(0)).toBe("0:00");
    expect(formatTrackTime(5_000)).toBe("0:05");
    expect(formatTrackTime(65_000)).toBe("1:05");
    expect(formatTrackTime(3_661_000)).toBe("61:01");
  });

  it("非法/负值兜底", () => {
    expect(formatTrackTime(-1)).toBe("0:00");
    expect(formatTrackTime(Number.NaN)).toBe("0:00");
  });
});

describe("progressAt", () => {
  it("暂停时不推进", () => {
    expect(progressAt({ ...base, playing: false }, 5_000)).toBe(30_000);
  });

  it("播放中按经过时间外推", () => {
    expect(progressAt(base, 5_000)).toBe(35_000);
  });

  it("外推超过时长时截断", () => {
    expect(progressAt(base, 999_000)).toBe(120_000);
  });

  it("无会话或时长未知归零", () => {
    expect(progressAt({ ...base, has_session: false }, 5_000)).toBe(0);
    expect(progressAt({ ...base, duration_ms: 0 }, 5_000)).toBe(0);
  });
});

describe("progressRatio", () => {
  it("比例钳位 0..1", () => {
    expect(progressRatio(30_000, 120_000)).toBeCloseTo(0.25);
    expect(progressRatio(300_000, 120_000)).toBe(1);
    expect(progressRatio(-1, 120_000)).toBe(0);
    expect(progressRatio(10, 0)).toBe(0);
  });
});

describe("mergeArtwork", () => {
  it("缺省沿用、null 清空、字符串替换", () => {
    expect(mergeArtwork("a", undefined)).toBe("a");
    expect(mergeArtwork("a", null)).toBeNull();
    expect(mergeArtwork(null, "b")).toBe("b");
  });
});
