import { describe, expect, it } from "vitest";
import {
  ACCENT_PRESETS,
  DEFAULT_ACCENT,
  accentPalette,
  clampFontSize,
  clampGridSize,
  clampOpacity,
  displayFileName,
  fontLooksAvailable,
  fontStack,
  gridCellSize,
  parseHexColor,
  resolveTheme,
} from "./appearance";

describe("parseHexColor", () => {
  it("解析 #RRGGBB，允许省略 #", () => {
    expect(parseHexColor("#4cc2ff")).toEqual({ r: 0x4c, g: 0xc2, b: 0xff });
    expect(parseHexColor("4CC2FF")).toEqual({ r: 0x4c, g: 0xc2, b: 0xff });
  });

  it("非法输入返回 null", () => {
    expect(parseHexColor("red")).toBeNull();
    expect(parseHexColor("#12345")).toBeNull();
    expect(parseHexColor("#gggggg")).toBeNull();
  });
});

describe("accentPalette", () => {
  it("合法颜色映射出主色、深色端与半透明底色", () => {
    const p = accentPalette("#5b7cff");
    expect(p.accent).toBe("#5b7cff");
    expect(p.accentStrong).toBe("#4b66d1");
    expect(p.accentSoft).toBe("rgba(91, 124, 255, 0.16)");
  });

  it("非法颜色回退默认强调色", () => {
    expect(accentPalette("not-a-color").accent).toBe(DEFAULT_ACCENT);
  });

  it("预设色板都是合法颜色", () => {
    for (const preset of ACCENT_PRESETS) {
      expect(parseHexColor(preset.value)).not.toBeNull();
    }
  });
});

describe("resolveTheme", () => {
  it("显式浅/深色优先于系统偏好", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("system 跟随系统偏好", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("未知模式按深色处理", () => {
    expect(resolveTheme("neon", true)).toBe("dark");
  });
});

describe("clamp", () => {
  it("不透明度钳位到 0–1，非有限值回退 1", () => {
    expect(clampOpacity(-1)).toBe(0);
    expect(clampOpacity(2)).toBe(1);
    expect(clampOpacity(0.42)).toBe(0.42);
    expect(clampOpacity(Number.NaN)).toBe(1);
  });

  it("字号钳位到 10–32 并取整", () => {
    expect(clampFontSize(9)).toBe(10);
    expect(clampFontSize(33)).toBe(32);
    expect(clampFontSize(13.6)).toBe(14);
    expect(clampFontSize(Number.POSITIVE_INFINITY)).toBe(12);
  });

  it("网格钳位到 40–160，非有限值回退默认", () => {
    expect(clampGridSize(20, 104)).toBe(40);
    expect(clampGridSize(999, 104)).toBe(160);
    expect(clampGridSize(Number.NaN, 104)).toBe(104);
  });
});

describe("fontStack", () => {
  it("留空返回系统栈", () => {
    expect(fontStack("  ")).toContain("Segoe UI");
    expect(fontStack("")).toContain("sans-serif");
  });

  it("自定义字体排在系统栈之前，并去掉引号", () => {
    const stack = fontStack('  "Noto Sans SC"  ');
    expect(stack.startsWith('"Noto Sans SC",')).toBe(true);
    expect(stack).toContain("Segoe UI");
  });
});

describe("fontLooksAvailable", () => {
  it("留空视为可用", () => {
    expect(fontLooksAvailable("", () => 100)).toBe(true);
  });

  it("宽度与系统栈不同 → 命中了自定义字体", () => {
    const measure = (css: string) => (css.includes("Custom Font") ? 128 : 100);
    expect(fontLooksAvailable("Custom Font", measure)).toBe(true);
  });

  it("宽度与系统栈一致 → 已回退，提示缺失", () => {
    expect(fontLooksAvailable("Missing Font", () => 100)).toBe(false);
  });
});

describe("gridCellSize", () => {
  it("默认网格保持 104×96 或更高的安全高度", () => {
    const c = gridCellSize(104, 96, 12);
    expect(c.w).toBe(104);
    expect(c.h).toBeGreaterThanOrEqual(96);
  });

  it("网格调小后按字号抬高行高，避免图标与文字重叠", () => {
    const small = gridCellSize(40, 40, 12);
    const large = gridCellSize(40, 40, 32);
    expect(small.w).toBe(64);
    expect(small.h).toBeGreaterThanOrEqual(80);
    expect(large.h).toBeGreaterThan(small.h);
  });
});

describe("displayFileName", () => {
  it("文件夹保持原名", () => {
    expect(displayFileName("照片.png", true, true)).toBe("照片.png");
  });

  it("快捷方式始终隐藏 .lnk / .url", () => {
    expect(displayFileName("微信.lnk", false, false)).toBe("微信");
    expect(displayFileName("官网.url", false, false)).toBe("官网");
  });

  it("开启隐藏扩展名后去掉最后一个扩展名", () => {
    expect(displayFileName("报告.docx", false, true)).toBe("报告");
    expect(displayFileName("归档.tar.gz", false, true)).toBe("归档.tar");
    expect(displayFileName("README", false, true)).toBe("README");
    expect(displayFileName(".gitignore", false, true)).toBe(".gitignore");
  });

  it("关闭隐藏扩展名时普通文件保留扩展名", () => {
    expect(displayFileName("报告.docx", false, false)).toBe("报告.docx");
  });
});
