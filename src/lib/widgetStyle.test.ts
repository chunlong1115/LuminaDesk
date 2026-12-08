import { describe, expect, it } from "vitest";
import {
  hasWidgetStyle,
  hexToRgbTriplet,
  widgetMaterial,
  widgetStyleVars,
} from "./widgetStyle";

describe("widgetStyle", () => {
  it("converts hex to rgb triplet", () => {
    expect(hexToRgbTriplet("#12AbEf")).toBe("18, 171, 239");
    expect(hexToRgbTriplet("#000000")).toBe("0, 0, 0");
    expect(hexToRgbTriplet("#ffffff")).toBe("255, 255, 255");
  });

  it("rejects invalid hex", () => {
    expect(hexToRgbTriplet("red")).toBeNull();
    expect(hexToRgbTriplet("#12345")).toBeNull();
    expect(hexToRgbTriplet("#1234567")).toBeNull();
    expect(hexToRgbTriplet("")).toBeNull();
  });

  it("maps material with glass fallback", () => {
    expect(widgetMaterial()).toBe("glass");
    expect(widgetMaterial({})).toBe("glass");
    expect(widgetMaterial({ material: "solid" })).toBe("solid");
    expect(widgetMaterial({ material: "none" })).toBe("none");
  });

  it("builds css vars and clamps numeric values", () => {
    const vars = widgetStyleVars({
      accent_color: "#12abef",
      text_color: "#ffffff",
      font_family: "  Microsoft YaHei UI  ",
      radius: 999,
      opacity: 150,
    }) as Record<string, string>;
    expect(vars["--accent"]).toBe("18, 171, 239");
    expect(vars["--widget-text"]).toBe("#ffffff");
    expect(vars["--widget-font"]).toBe("Microsoft YaHei UI");
    expect(vars["--widget-radius"]).toBe("32px");
    expect(vars["--widget-opacity"]).toBe("1");
  });

  it("omits invalid or empty fields", () => {
    const vars = widgetStyleVars({
      accent_color: "red",
      text_color: "blue",
      font_family: "   ",
    }) as Record<string, string>;
    expect(vars).toEqual({});
  });

  it("detects whether any override exists", () => {
    expect(hasWidgetStyle()).toBe(false);
    expect(hasWidgetStyle({})).toBe(false);
    expect(hasWidgetStyle({ font_family: "  " })).toBe(false);
    expect(hasWidgetStyle({ radius: 0 })).toBe(true);
    expect(hasWidgetStyle({ material: "solid" })).toBe(true);
  });
});
