import { describe, expect, it } from "vitest";
import {
  createDefaultDock,
  normalizeDockIconSize,
  parseLegacyDock,
} from "./dockConfig";

describe("createDefaultDock", () => {
  it("returns a fresh default object each call", () => {
    const a = createDefaultDock();
    const b = createDefaultDock();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.items).not.toBe(b.items);
  });
});

describe("normalizeDockIconSize", () => {
  it("maps values to 40/44/48", () => {
    expect(normalizeDockIconSize(0)).toBe(40);
    expect(normalizeDockIconSize(41)).toBe(40);
    expect(normalizeDockIconSize(42)).toBe(44);
    expect(normalizeDockIconSize(45)).toBe(44);
    expect(normalizeDockIconSize(46)).toBe(48);
    expect(normalizeDockIconSize(999)).toBe(48);
  });
});

describe("parseLegacyDock", () => {
  it("parses the legacy camelCase shape", () => {
    const cfg = parseLegacyDock(
      JSON.stringify({
        enabled: false,
        items: ["C:\\a.lnk", "C:\\b.lnk"],
        initialized: true,
        autoHide: true,
      }),
    );
    expect(cfg).toEqual({
      enabled: false,
      items: ["C:\\a.lnk", "C:\\b.lnk"],
      initialized: true,
      auto_hide: true,
      icon_size: 44,
      magnification: true,
      floating: false,
    });
  });

  it("fills defaults for missing fields", () => {
    const cfg = parseLegacyDock("{}");
    expect(cfg).toEqual(createDefaultDock());
  });

  it("filters non-string and empty items", () => {
    const cfg = parseLegacyDock(
      JSON.stringify({ items: ["C:\\a.lnk", 1, null, "   ", "C:\\b.lnk"] }),
    );
    expect(cfg?.items).toEqual(["C:\\a.lnk", "C:\\b.lnk"]);
  });

  it("returns null for missing or corrupt data", () => {
    expect(parseLegacyDock(null)).toBeNull();
    expect(parseLegacyDock("")).toBeNull();
    expect(parseLegacyDock("{{{bad json")).toBeNull();
    expect(parseLegacyDock("null")).toBeNull();
    expect(parseLegacyDock("123")).toBeNull();
  });
});
