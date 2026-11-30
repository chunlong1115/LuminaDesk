import { describe, expect, it } from "vitest";
import { gaugeDash } from "./gauge";

describe("gaugeDash 圆环弧长", () => {
  it("0% → 无进度弧", () => {
    const { dash, rest } = gaugeDash(0, 10);
    expect(dash).toBe(0);
    expect(rest).toBeCloseTo(2 * Math.PI * 10);
  });

  it("50% → 半圈", () => {
    const { dash, rest } = gaugeDash(50, 10);
    expect(dash).toBeCloseTo(Math.PI * 10);
    expect(rest).toBeCloseTo(Math.PI * 10);
  });

  it("越界钳位到 0/100", () => {
    expect(gaugeDash(150, 10).dash).toBeCloseTo(2 * Math.PI * 10);
    expect(gaugeDash(-20, 10).dash).toBe(0);
  });

  it("NaN/Infinity → 0", () => {
    expect(gaugeDash(NaN, 10).dash).toBe(0);
    expect(gaugeDash(Infinity, 10).dash).toBe(0);
  });
});
