// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { resolveScriptCwd, normalizeScriptPolicy } from "../resources/workflow-engine/engine/script-policy.js";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore vendored 引擎（JS，无类型声明）
import { isPathInsideRoot, resolveSandboxedCwd, assertRealInsideRoot } from "../resources/workflow-engine/engine/path-sandbox.js";

/**
 * scriptPolicy 三档做实。
 *
 * 早先 allow 与 workspace-only 在有 WORKSPACE_ROOT 时走同一函数，三档里有一档是空的；
 * 且 jail 只有词法判断，symlink 可直接逃逸。
 */

let root: string;
let outside: string;
const tmp: string[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "vas-ws-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "vas-outside-"));
  tmp.push(root, outside);
});

afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("三档语义真的不同", () => {
  it("deny：拒绝所有脚本步骤", () => {
    expect(() => resolveScriptCwd("deny", root, root)).toThrow(/disabled by scriptPolicy=deny/);
  });

  it("workspace-only：cwd 越界即拒", () => {
    expect(() => resolveScriptCwd("workspace-only", outside, root)).toThrow(/escapes workspaceRoot/);
  });

  it("allow：**不设**工作区限制（这正是与 workspace-only 的实质差别）", () => {
    // 此前该场景会被 workspaceRoot 拦住 —— 三档里有一档是空的
    expect(() => resolveScriptCwd("allow", outside, root)).not.toThrow();
    expect(resolveScriptCwd("allow", outside, root)).toBe(outside);
  });

  it("workspace-only 缺 root 时报错；allow 缺 root 时放行", () => {
    expect(() => resolveScriptCwd("workspace-only", root, "")).toThrow(/require WORKSPACE_ROOT/);
    expect(() => resolveScriptCwd("allow", root, "")).not.toThrow();
  });

  it("同一越界 cwd：allow 放行、workspace-only 拒绝（三档可观测地不同）", () => {
    expect(resolveScriptCwd("allow", outside, root)).toBe(outside);
    expect(() => resolveScriptCwd("workspace-only", outside, root)).toThrow();
  });

  it("未知策略值 fail-closed 当 workspace-only（不放行）", () => {
    expect(normalizeScriptPolicy("bogus")).toBe("workspace-only");
    expect(() => resolveScriptCwd("bogus", outside, root)).toThrow();
    expect(() => resolveScriptCwd(undefined, outside, root)).toThrow();
  });

  it("默认档（settings 默认值）即 workspace-only，确认未放宽默认", async () => {
    const { defaultWorkflowSettings } = await import("../src/shared/workflow-settings");
    expect(defaultWorkflowSettings().scriptPolicy).toBe("workspace-only");
  });
});

describe("jail 防护：symlink 逃逸（早先词法判断挡不住）", () => {
  it("词法判断会被 symlink 绕过", () => {
    const link = path.join(root, "link");
    fs.symlinkSync(outside, link, "dir");
    // 纯词法：link 解析后仍在 root 下 —— 骗过了第一层
    expect(isPathInsideRoot(root, link)).toBe(true);
  });

  it("realpath 层拦下 symlink 逃逸（workspace-only 拒绝）", () => {
    const link = path.join(root, "link");
    fs.symlinkSync(outside, link, "dir");
    expect(() => resolveSandboxedCwd(link, root)).toThrow(/symlink/);
    expect(() => resolveScriptCwd("workspace-only", link, root)).toThrow(/symlink/);
  });

  it("symlink 指向工作区内的目录仍然放行（不误伤）", () => {
    const inner = path.join(root, "inner");
    fs.mkdirSync(inner);
    const link = path.join(root, "inner-link");
    fs.symlinkSync(inner, link, "dir");
    expect(resolveSandboxedCwd(link, root)).toBe(link);
  });

  it("allow 档不受 jail 影响（symlink 也放行，与语义一致）", () => {
    const link = path.join(root, "link");
    fs.symlinkSync(outside, link, "dir");
    expect(resolveScriptCwd("allow", link, root)).toBe(link);
  });
});

describe("jail 边界处理", () => {
  it("cwd 就是工作区根本身：放行", () => {
    expect(resolveSandboxedCwd(root, root)).toBe(root);
  });

  it("目标尚不存在：校验最近存在祖先，不误拒", () => {
    const notYet = path.join(root, "a", "b", "c.ts");
    expect(resolveSandboxedCwd(notYet, root)).toBe(notYet);
  });

  it("目标不存在且最近祖先经 symlink 指向外部：拒绝", () => {
    const link = path.join(root, "link");
    fs.symlinkSync(outside, link, "dir");
    const ghost = path.join(link, "not-created-yet.ts");
    expect(() => assertRealInsideRoot(root, ghost)).toThrow(/symlink/);
  });

  it("相对路径 cwd：按 process.cwd() 解析后再做包含性校验，逃出即拒", () => {
    // 相对路径先按 process.cwd() 规范化；若结果落在工作区外则拒绝。
    // （不把相对路径当作「相对工作区根」——那会凭空放大权限）
    expect(() => resolveScriptCwd("workspace-only", ".", root)).toThrow(/escapes workspaceRoot/);
    // allow 档不做限制，相对路径照常规范化
    expect(resolveScriptCwd("allow", ".", root)).toBe(path.resolve("."));
  });

  it("词法 .. 逃逸仍被第一层拦下", () => {
    expect(() => resolveSandboxedCwd(path.join(root, "..", "elsewhere"), root)).toThrow();
  });
});