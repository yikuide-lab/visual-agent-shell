import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  deleteGlobalWorkflow,
  globalWorkflowExists,
  listGlobalWorkflows,
  readGlobalWorkflow,
  renameGlobalWorkflow,
  writeGlobalWorkflow,
} from "../src/main/workflow-global-store";
import { globalWorkflowDir } from "../src/shared/workflow-scope";

/** 全局库 IO。重点是路径逃逸必须 fail-closed。 */

let ud: string;
beforeEach(() => {
  ud = fs.mkdtempSync(path.join(os.tmpdir(), "vas-global-wf-"));
});
afterEach(() => {
  fs.rmSync(ud, { recursive: true, force: true });
});

describe("全局库读写", () => {
  it("目录不存在时列表为空（首用是常态，不报错）", () => {
    expect(listGlobalWorkflows(ud)).toEqual([]);
  });

  it("写入后可读回", () => {
    writeGlobalWorkflow(ud, "demo", "apiVersion: workflow-wise/v1\n");
    expect(readGlobalWorkflow(ud, "demo")).toBe("apiVersion: workflow-wise/v1\n");
    expect(globalWorkflowExists(ud, "demo")).toBe(true);
  });

  it("落在 <userData>/workflow-global/ 下", () => {
    writeGlobalWorkflow(ud, "demo", "x: 1\n");
    expect(fs.existsSync(path.join(globalWorkflowDir(ud), "demo.yaml"))).toBe(true);
  });

  it("列出全部并按名排序；非法名与非 yaml 一律剔除", () => {
    writeGlobalWorkflow(ud, "beta", "x: 1\n");
    writeGlobalWorkflow(ud, "alpha", "x: 1\n");
    // 直接塞非法名与杂项，验证过滤
    fs.writeFileSync(path.join(globalWorkflowDir(ud), "notes.txt"), "hi");
    fs.writeFileSync(path.join(globalWorkflowDir(ud), "../escape.yaml"), "x: 1\n");
    expect(listGlobalWorkflows(ud)).toEqual(["alpha", "beta"]);
  });

  it("删除后再写同名不残留旧内容（原子 rename 覆盖）", () => {
    writeGlobalWorkflow(ud, "demo", "old\n");
    deleteGlobalWorkflow(ud, "demo");
    expect(globalWorkflowExists(ud, "demo")).toBe(false);
    writeGlobalWorkflow(ud, "demo", "new\n");
    expect(readGlobalWorkflow(ud, "demo")).toBe("new\n");
  });

  it("删除不存在的文件不抛（幂等）", () => {
    expect(() => deleteGlobalWorkflow(ud, "nope")).not.toThrow();
  });

  it("重命名：写新删旧，可选改写 content；目标已存在则失败", () => {
    writeGlobalWorkflow(ud, "old-name", "apiVersion: v1\nmetadata:\n  name: old-name\n");
    const ok = renameGlobalWorkflow(ud, "old-name", "new-name", "apiVersion: v1\nmetadata:\n  name: new-name\n");
    expect(ok).toEqual({ ok: true, path: path.join(globalWorkflowDir(ud), "new-name.yaml") });
    expect(globalWorkflowExists(ud, "old-name")).toBe(false);
    expect(readGlobalWorkflow(ud, "new-name")).toContain("name: new-name");

    writeGlobalWorkflow(ud, "taken", "x: 1\n");
    expect(renameGlobalWorkflow(ud, "new-name", "taken")).toEqual({
      ok: false,
      error: "目标名称已存在",
    });
    expect(renameGlobalWorkflow(ud, "new-name", "new-name")).toEqual({
      ok: false,
      error: "新旧名称相同",
    });
    expect(renameGlobalWorkflow(ud, "missing", "other")).toEqual({
      ok: false,
      error: "源工作流不存在",
    });
  });
});

describe("路径逃逸与非法输入：fail-closed", () => {
  it("拒绝 ../ 逃逸（读写删都拒绝）", () => {
    expect(() => writeGlobalWorkflow(ud, "../evil", "x")).toThrow();
    expect(() => readGlobalWorkflow(ud, "../evil")).toThrow();
    expect(() => deleteGlobalWorkflow(ud, "../evil")).toThrow();
    // 确认没写到库外
    expect(fs.existsSync(path.join(path.dirname(ud), "evil.yaml"))).toBe(false);
  });

  it("拒绝绝对路径与斜杠混入", () => {
    expect(() => writeGlobalWorkflow(ud, "/etc/evil", "x")).toThrow();
    expect(() => writeGlobalWorkflow(ud, "a/b", "x")).toThrow();
    expect(() => writeGlobalWorkflow(ud, "..", "x")).toThrow();
  });

  it("拒绝点开头 / 非字母数字开头 / 超长名", () => {
    // 首字符必须字母数字：挡隐藏文件与 "."/".."
    for (const bad of [".hidden", "-lead", "_lead", "..", ".", "中文", ""]) {
      expect(() => writeGlobalWorkflow(ud, bad, "x")).toThrow();
    }
    // 超长名（>121 字符）
    expect(() => writeGlobalWorkflow(ud, "a".repeat(122), "x")).toThrow();
  });

  it("允许点号（与 AWF 导入的 safeStem 口径一致，sfh3）", () => {
    // 文件名只是句柄；身份是 YAML 内的 metadata.name。禁点号会导致「导入成功却打不开」
    writeGlobalWorkflow(ud, "my.wf.v2", "x: 1\n");
    expect(readGlobalWorkflow(ud, "my.wf.v2")).toBe("x: 1\n");
    expect(listGlobalWorkflows(ud)).toEqual(["my.wf.v2"]);
  });

  it("拒绝非字符串内容", () => {
    expect(() => writeGlobalWorkflow(ud, "ok", 123 as unknown as string)).toThrow();
  });

  it("读不存在的文件抛错（UI 据此提示，而非静默空内容）", () => {
    expect(() => readGlobalWorkflow(ud, "missing")).toThrow();
  });
});

describe("复制回项目：内容逐字保真", () => {
  it("全局存的 YAML 读出后可原样落进项目库（copy 语义）", () => {
    const yaml = [
      "apiVersion: workflow-wise/v1",
      "kind: Workflow",
      "metadata:",
      "  name: demo",
      "spec:",
      "  steps:",
      "    - id: only",
      "      type: llm",
      "      capability: analysis",
      "      prompt: 做点事",
      "",
    ].join("\n");
    writeGlobalWorkflow(ud, "demo", yaml);
    // 复制即「读全局 → 写项目」，主进程 handler 正是这么做的；此处验证读出内容无损
    expect(readGlobalWorkflow(ud, "demo")).toBe(yaml);
  });

  it("含中文/多行/特殊字符的 YAML 不被转义或截断", () => {
    const yaml = ['prompt: "含 \\"引号\\" 与换行"', "备注: emoji ✅", ""].join("\n");
    writeGlobalWorkflow(ud, "demo", yaml);
    expect(readGlobalWorkflow(ud, "demo")).toBe(yaml);
  });
});