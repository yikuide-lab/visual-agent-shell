// @vitest-environment node
import { describe, expect, it, beforeEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  mergePathLists,
  effectivePath,
  resetEffectivePathCache,
  resolveProgramInPath,
  windowsPathExts,
  parseRegQueryPathOutput,
  expandWinPathVars,
} from "../src/main/kernels/login-path";
import { quoteWinCmdArg } from "../src/main/kernels/launch-kernel";
import { probeKernels } from "../src/main/kernels/registry";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

describe("mergePathLists", () => {
  it("合并多段 PATH 并按首次出现去重", () => {
    const a = ["/a", "/b"].join(path.delimiter);
    const b = ["/b", "/c"].join(path.delimiter);
    expect(mergePathLists(a, b)).toBe(["/a", "/b", "/c"].join(path.delimiter));
  });

  it("undefined/空段被忽略", () => {
    expect(mergePathLists(undefined, "", ["/x", ""].join(path.delimiter))).toBe("/x");
  });
});

describe("effectivePath", () => {
  beforeEach(() => resetEffectivePathCache());

  it("包含继承的 process.env.PATH 目录", () => {
    const p = effectivePath();
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
      if (dir) expect(p.split(path.delimiter)).toContain(dir);
    }
  });

  it("结果非空且可缓存", () => {
    expect(effectivePath().length).toBeGreaterThan(0);
    expect(effectivePath()).toBe(effectivePath());
  });
});

describe("Windows PATH 解析（vel）", () => {
  it("windowsPathExts：.exe 优先于 .cmd/.bat", () => {
    const exts = windowsPathExts(".COM;.EXE;.BAT;.CMD");
    expect(exts.indexOf(".exe")).toBeLessThan(exts.indexOf(".cmd"));
    expect(exts.indexOf(".exe")).toBeLessThan(exts.indexOf(".bat"));
  });

  it("resolveProgramInPath win32 按 PATHEXT 找到 pi.cmd", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-win-"));
    try {
      const file = path.join(dir, "pi.cmd");
      fs.writeFileSync(file, "@echo off\r\n");
      const resolved = resolveProgramInPath("pi", dir, {
        platform: "win32",
        pathExt: ".EXE;.CMD",
      });
      expect(resolved).toBe(file);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolveProgramInPath 拒绝含路径分隔符的程序名", () => {
    expect(resolveProgramInPath("../evil", "/tmp", { platform: "win32" })).toBeUndefined();
    expect(resolveProgramInPath("a\\b", "/tmp", { platform: "win32" })).toBeUndefined();
  });

  it("parseRegQueryPathOutput 提取 Path 值", () => {
    const stdout = [
      "",
      "HKEY_CURRENT_USER\\Environment",
      "    Path    REG_EXPAND_SZ    C:\\Users\\u\\AppData\\Local\\bin;C:\\Windows",
      "",
    ].join("\r\n");
    expect(parseRegQueryPathOutput(stdout)).toBe(
      "C:\\Users\\u\\AppData\\Local\\bin;C:\\Windows",
    );
  });

  it("expandWinPathVars 展开已知变量、保留未知", () => {
    expect(expandWinPathVars("%SystemRoot%\\system32", { SystemRoot: "C:\\Windows" })).toBe(
      "C:\\Windows\\system32",
    );
    expect(expandWinPathVars("%NOPE%\\x", {})).toBe("%NOPE%\\x");
  });

  it("quoteWinCmdArg：含空格加引号，否则原样", () => {
    expect(quoteWinCmdArg("plain")).toBe("plain");
    expect(quoteWinCmdArg("C:\\Program Files\\x")).toBe('"C:\\Program Files\\x"');
  });
});

describe("probeKernels 显式 pathEnv", () => {
  it("pathEnv 中无目标程序时全部不可用（workflow / llm 除外）", () => {
    const list = probeKernels(DEFAULT_SETTINGS_FOR_TEST, "/nonexistent-dir-for-test", {
      includeInternal: false,
    });
    expect(list.some((k) => k.kernel === "mock")).toBe(false);
    expect(list.some((k) => k.kernel === "workflow")).toBe(true);
    for (const k of list) {
      if (k.kernel === "workflow" || k.kernel === "llm") continue; // 内置恒可用
      expect(k.available).toBe(false);
      expect(k.hint).toBeTruthy();
    }
  });

  it("产品面不再注册 mock 内核", () => {
    const nodeDir = path.dirname(process.execPath);
    const prod = probeKernels(DEFAULT_SETTINGS_FOR_TEST, nodeDir, { includeInternal: false });
    expect(prod.some((k) => k.kernel === "mock")).toBe(false);
    expect(prod.some((k) => k.kernel === "workflow")).toBe(true);
    const withInternal = probeKernels(DEFAULT_SETTINGS_FOR_TEST, nodeDir, { includeInternal: true });
    expect(withInternal.some((k) => k.kernel === "mock")).toBe(false);
  });

  it("settings.kernels[k].enabled=false 时即使内置恒可用也标为不可用", () => {
    const nodeDir = path.dirname(process.execPath);
    const list = probeKernels(
      {
        ...DEFAULT_SETTINGS_FOR_TEST,
        kernels: {
          ...DEFAULT_SETTINGS_FOR_TEST.kernels,
          workflow: { enabled: false },
          llm: { enabled: false },
          pi: { enabled: false },
        },
      },
      nodeDir,
      { includeInternal: false },
    );
    expect(list.find((k) => k.kernel === "workflow")).toMatchObject({
      available: false,
      hint: "已在设置中禁用",
    });
    expect(list.find((k) => k.kernel === "llm")).toMatchObject({
      available: false,
      hint: "已在设置中禁用",
    });
    expect(list.find((k) => k.kernel === "pi")?.available).toBe(false);
    expect(list.some((k) => k.kernel === "mock")).toBe(false);
  });
});
