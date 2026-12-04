import { describe, expect, it } from "vitest";
import {
  blurForTier,
  glassGeometry,
  glassUsable,
  isFrameBudgetExceeded,
  padForBlur,
  type GlassTexture,
  type RectPx,
} from "./glass";

const rect = (x: number, y: number, width: number, height: number): RectPx => ({
  x,
  y,
  width,
  height,
});

function texture(overrides: Partial<GlassTexture> = {}): GlassTexture {
  return {
    available: true,
    generation: 1,
    tier: "balanced",
    downsample: 8,
    data_url: "data:image/png;base64,abc",
    texture_width: 240,
    texture_height: 135,
    virtual_bounds: rect(0, 0, 1920, 1080),
    work_area: rect(0, 0, 1920, 1032),
    scale_factor: 1,
    source: "transcoded",
    reason: null,
    ...overrides,
  };
}

describe("blurForTier", () => {
  it("maps tiers to blur radius", () => {
    expect(blurForTier("high")).toBeGreaterThan(blurForTier("balanced"));
    expect(blurForTier("balanced")).toBeGreaterThan(blurForTier("performance"));
    expect(blurForTier("unknown")).toBe(0);
  });

  it("pads the blur layer by roughly twice the radius", () => {
    expect(padForBlur(0)).toBe(0);
    expect(padForBlur(18)).toBe(36);
    expect(padForBlur(26)).toBe(52);
  });
});

describe("glassGeometry", () => {
  it("maps the shared texture to the panel at 100% scale", () => {
    const g = glassGeometry({
      boxX: 100,
      boxY: 50,
      boxW: 320,
      boxH: 380,
      scale: 1,
      workArea: rect(0, 0, 1920, 1032),
      virtualBounds: rect(0, 0, 1920, 1080),
      textureWidth: 240,
      textureHeight: 135,
      downsample: 8,
      pad: 36,
    });
    // 纹理铺满虚拟桌面：240×8 = 1920 逻辑像素
    expect(g.backgroundSize).toBe("1920px 1080px");
    // 模糊层窗口位置 = 面板 - pad，背景相对层原点偏移
    expect(g.width).toBe(320 + 72);
    expect(g.height).toBe(380 + 72);
    expect(g.backgroundPosition).toBe("-64px -14px");
  });

  it("accounts for display scale factor", () => {
    const g = glassGeometry({
      boxX: 0,
      boxY: 0,
      boxW: 100,
      boxH: 100,
      scale: 1.25,
      workArea: rect(0, 0, 1920, 1290),
      virtualBounds: rect(0, 0, 1920, 1290),
      textureWidth: 192,
      textureHeight: 129,
      downsample: 10,
      pad: 0,
    });
    // 纹理逻辑尺寸 = 像素 × 降采样 / 缩放 = 192×10/1.25
    expect(g.backgroundSize).toBe("1536px 1032px");
    expect(g.backgroundPosition).toBe("0px 0px");
  });

  it("handles negative virtual desktop origins", () => {
    const g = glassGeometry({
      boxX: 100,
      boxY: 20,
      boxW: 200,
      boxH: 200,
      scale: 1,
      workArea: rect(0, 0, 1920, 1080),
      virtualBounds: rect(-1920, 0, 3840, 1080),
      textureWidth: 480,
      textureHeight: 135,
      downsample: 8,
      pad: 0,
    });
    expect(g.backgroundSize).toBe("3840px 1080px");
    // 虚拟桌面原点在窗口左侧 -1920，面板/层原点在 100 → -2020
    expect(g.backgroundPosition).toBe("-2020px -20px");
  });

  it("never divides by zero", () => {
    const g = glassGeometry({
      boxX: 0,
      boxY: 0,
      boxW: 10,
      boxH: 10,
      scale: 0,
      workArea: rect(0, 0, 10, 10),
      virtualBounds: rect(0, 0, 10, 10),
      textureWidth: 10,
      textureHeight: 10,
      downsample: 0,
      pad: 0,
    });
    expect(g.backgroundSize).toBe("10px 10px");
    expect(Number.isFinite(Number.parseFloat(g.backgroundPosition))).toBe(true);
  });
});

describe("glassUsable", () => {
  it("requires an enabled, available, non-dragging texture", () => {
    expect(glassUsable(texture(), true, false, false)).toBe(true);
    expect(glassUsable(texture(), false, false, false)).toBe(false);
    expect(glassUsable(texture(), true, true, false)).toBe(false);
    expect(glassUsable(texture(), true, false, true)).toBe(false);
    expect(glassUsable(texture({ available: false }), true, false, false)).toBe(false);
    expect(glassUsable(texture({ data_url: null }), true, false, false)).toBe(false);
    expect(glassUsable(texture({ downsample: 0 }), true, false, false)).toBe(false);
    expect(glassUsable(null, true, false, false)).toBe(false);
  });
});

describe("isFrameBudgetExceeded", () => {
  it("flags slow average frame time or high drop ratio", () => {
    expect(isFrameBudgetExceeded(16.6, 0.02)).toBe(false);
    expect(isFrameBudgetExceeded(20.1, 0.02)).toBe(true);
    expect(isFrameBudgetExceeded(16.6, 0.11)).toBe(true);
    expect(isFrameBudgetExceeded(Number.NaN, 0)).toBe(false);
  });
});
