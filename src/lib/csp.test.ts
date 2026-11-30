/// <reference types="vite/client" />
import { describe, expect, it } from "vitest";
import confRaw from "../../src-tauri/tauri.conf.json?raw";

/**
 * 回归保护：生产构建的 CSP 必须放行 data: 图片。
 * 桌面图标、Dock 图标、文件夹预览图标都以 base64 data URI 渲染；
 * 开发模式不注入 CSP，只有打包后才会被拦截（曾导致打包版整个桌面无图标）。
 */
describe("生产构建 CSP", () => {
  const conf = JSON.parse(confRaw) as {
    app: { security: { csp: string } };
  };
  const directives = conf.app.security.csp
    .split(";")
    .map((d) => d.trim())
    .filter(Boolean);

  const imgSrc = directives.find((d) => d.startsWith("img-src"));

  it("声明了 img-src", () => {
    expect(imgSrc).toBeTruthy();
  });

  it("允许 base64 data: 图标", () => {
    expect(imgSrc).toContain("data:");
  });

  it("保留本地资源来源", () => {
    expect(imgSrc).toContain("'self'");
    expect(imgSrc).toContain("asset:");
  });
});
