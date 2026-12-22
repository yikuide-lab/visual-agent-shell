import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { IPC } from "../src/shared/ipc";

/**
 * preload 在 sandbox:true 下不能 require 相对模块，频道名被内联为字面量。
 * 这个测试防止两处定义漂移。
 */
describe("preload 频道字面量与 shared/ipc 一致", () => {
  const preloadSrc = readFileSync(new URL("../src/preload/index.ts", import.meta.url), "utf8");
  const block = preloadSrc.match(/const CHANNELS = \{([\s\S]*?)\} as const;/)?.[1] ?? "";

  it("每个 shared IPC 频道在 preload 中有相同字面量", () => {
    const entries = Object.entries(IPC);
    expect(entries.length).toBeGreaterThan(10);
    for (const [key, value] of entries) {
      const re = new RegExp(`${key}:\\s*"${value.replace(/[-:]/g, (m) => `\\${m}`)}"`);
      expect(re.test(block), `preload CHANNELS 缺少 ${key}: "${value}"`).toBe(true);
    }
  });

  it("preload 不包含相对模块的运行时 import（类型导入除外）", () => {
    const runtimeImports = preloadSrc
      .split("\n")
      .filter((l) => l.trim().startsWith("import ") && !l.includes("import type"))
      .join("\n");
    expect(runtimeImports).toContain('from "electron"');
    expect(runtimeImports).not.toMatch(/from "\.\./);
  });

  it("dialog:pick-folder 频道在 preload 与 main 两侧字面量一致", () => {
    const preload = readFileSync(new URL("../src/preload/index.ts", import.meta.url), "utf8");
    const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
    const channel = "dialog:pick-folder";
    expect(preload.includes(`"${channel}"`)).toBe(true);
    expect(main.includes(`"${channel}"`)).toBe(true);
  });
});
