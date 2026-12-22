// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROJECT_CONTEXT_MARKER,
  buildContextPrefix,
  ensureProjectContext,
  injectProjectContext,
  planProjectContextInjection,
} from "../src/main/project-context";
import { deleteNote, listNotes, readNote, writeNote } from "../src/main/notes";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import type { AgentEvent } from "../src/shared/protocol";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOCK = path.join(ROOT, "resources", "mock-agent.mjs");

const tmpDirs: string[] = [];
function mkProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vca-projctx-"));
  tmpDirs.push(dir);
  return dir;
}

/** 写入「已编辑」的 context.md（区别于 ensureProjectContext 生成的未编辑模板）。 */
function writeContext(cwd: string, text: string): void {
  fs.mkdirSync(path.join(cwd, ".vca/project"), { recursive: true });
  fs.writeFileSync(path.join(cwd, ".vca/project/context.md"), `# 我的项目\n${text}\n`);
}

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("project-context（Repo Wiki-lite）", () => {
  it("会话创建脚手架：模板 context.md + index.json（含文件树，跳过忽略目录）", () => {
    const cwd = mkProject();
    fs.mkdirSync(path.join(cwd, "src"));
    fs.writeFileSync(path.join(cwd, "src", "a.ts"), "1");
    fs.mkdirSync(path.join(cwd, "node_modules", "big"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "node_modules", "big", "x.js"), "1");

    ensureProjectContext(cwd);
    const ctx = fs.readFileSync(path.join(cwd, ".vca/project/context.md"), "utf8");
    expect(ctx).toContain("项目上下文");
    const idx = JSON.parse(fs.readFileSync(path.join(cwd, ".vca/project/index.json"), "utf8")) as {
      tree: { path: string }[];
      gitRecent: unknown[];
    };
    expect(idx.tree.some((e) => e.path === "src/a.ts")).toBe(true);
    expect(idx.tree.some((e) => e.path.startsWith("node_modules"))).toBe(false);
    expect(idx.gitRecent).toEqual([]);

    // 二次调用幂等：不覆盖用户已编辑内容
    fs.writeFileSync(path.join(cwd, ".vca/project/context.md"), "# 我的项目\n自定义内容");
    ensureProjectContext(cwd);
    expect(fs.readFileSync(path.join(cwd, ".vca/project/context.md"), "utf8")).toBe("# 我的项目\n自定义内容");
  });

  it("前缀构建：未编辑模板/缺失 → null；已编辑 → 带标记包装；超 4KB 截断", () => {
    const cwd = mkProject();
    expect(buildContextPrefix(cwd)).toBeNull(); // 尚无 context.md

    ensureProjectContext(cwd);
    expect(buildContextPrefix(cwd)).toBeNull(); // 未编辑的模板不注入

    fs.writeFileSync(path.join(cwd, ".vca/project/context.md"), "# 架构\n壳 + 内核");
    const prefix = buildContextPrefix(cwd);
    expect(prefix).toContain(PROJECT_CONTEXT_MARKER);
    expect(prefix).toContain("壳 + 内核");

    fs.writeFileSync(path.join(cwd, ".vca/project/context.md"), "x".repeat(8192));
    const truncated = buildContextPrefix(cwd)!;
    expect(Buffer.byteLength(truncated, "utf8")).toBeLessThan(8192);
    expect(truncated).toContain("已截断至 4KB");
  });

  it("注入：前缀块前置，用户原始块不动；null 前缀原样返回", () => {
    const user = [{ type: "text", text: "改一下" }];
    expect(injectProjectContext(user, null)).toBe(user);
    const injected = injectProjectContext(user, "PREFIX");
    expect(injected.length).toBe(2);
    expect(injected[0]).toEqual({ type: "text", text: "PREFIX" });
    expect(injected[1]).toBe(user[0]);
  });
});

describe("notes（项目笔记）", () => {
  it("写/列/读/删 往返", () => {
    const cwd = mkProject();
    writeNote(cwd, "todo.md", "# 待办\n- 阶段4");
    writeNote(cwd, "2026-09 review.md", "评审记录");

    const names = listNotes(cwd).map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(["todo.md", "2026-09 review.md"]));
    expect(readNote(cwd, "todo.md")).toContain("阶段4");

    deleteNote(cwd, "todo.md");
    expect(listNotes(cwd).map((n) => n.name)).toEqual(["2026-09 review.md"]);
  });

  it("文件名白名单与目录 jail：拒绝路径分隔/后缀不符/越界名", () => {
    const cwd = mkProject();
    expect(() => writeNote(cwd, "../escape.md", "x")).toThrow(/非法的笔记名/);
    expect(() => writeNote(cwd, "a/b.md", "x")).toThrow(/非法的笔记名/);
    expect(() => writeNote(cwd, "not-txt.txt", "x")).toThrow(/非法的笔记名/);
    expect(() => readNote(cwd, "不存在.md")).toThrow();
    expect(listNotes(cwd)).toEqual([]);
  });
});

describe("AcpKernelAdapter ↔ mock-agent（首条 prompt 注入端到端）", () => {
  let adapter: AcpKernelAdapter;
  let cwd: string;
  const events: AgentEvent[] = [];

  beforeAll(async () => {
    cwd = mkProject();
    ensureProjectContext(cwd);
    fs.writeFileSync(path.join(cwd, ".vca/project/context.md"), "# 架构\n演示项目：壳 + mock 内核");

    adapter = new AcpKernelAdapter("opencode");
    adapter.onEvent((e) => {
      events.push(e);
      if (e.type === "permission.requested") {
        void adapter.respondPermission(e.request.id, "allow_once");
      }
    });
    await adapter.start({ cwd, kernel: "llm", args: [MOCK], program: "node" });
  }, 20_000);

  afterAll(async () => {
    await adapter?.dispose();
  });

  it("注入后的首条 prompt 被内核完整收到（thought 回显含上下文标记）", async () => {
    const prefix = buildContextPrefix(cwd);
    expect(prefix).toContain("演示项目：壳 + mock 内核");
    const blocks = injectProjectContext([{ type: "text", text: "看看这个项目" }], prefix);
    await adapter.prompt(blocks);

    const echoed = events
      .filter((e): e is Extract<AgentEvent, { type: "thought.chunk" }> => e.type === "thought.chunk")
      .map((e) => e.text)
      .join("");
    expect(echoed).toContain(PROJECT_CONTEXT_MARKER);
    expect(echoed).toContain("演示项目：壳 + mock 内核");
  }, 30_000);

describe("注入判据", () => {
  it("会话首条：注水并记账", () => {
    const cwd = mkProject();
    writeContext(cwd, "这是本项目的关键背景：使用 pnpm 而非 npm。");
    const r = planProjectContextInjection({ alreadyInjected: false, enabled: true, cwd });
    expect(r.inject).toBe(true);
    expect(r.markInjected).toBe(true);
    expect(r.prefix).toContain("pnpm");
  });

  it("已注水过：不再重复注入（不浪费 token）", () => {
    const cwd = mkProject();
    writeContext(cwd, "背景");
    const r = planProjectContextInjection({ alreadyInjected: true, enabled: true, cwd });
    expect(r.inject).toBe(false);
    expect(r.prefix).toBeNull();
  });

  it("设置关闭：一律不注入", () => {
    const cwd = mkProject();
    writeContext(cwd, "背景");
    expect(planProjectContextInjection({ alreadyInjected: false, enabled: false, cwd }).inject).toBe(false);
  });

  it("**回归**：判据不看 turnNo —— 回滚后（新会话、未注水）同样会注入", () => {
    // 旧实现判 turnNo === 1：回滚到第 N>1 回合时 turnNo = N，永不注入。
    // 而回滚正是内核上下文被清空、最需要项目背景的时刻。
    const cwd = mkProject();
    writeContext(cwd, "回滚后仍需注入的背景");
    const r = planProjectContextInjection({ alreadyInjected: false, enabled: true, cwd });
    expect(r.inject).toBe(true);
  });

  it("未编辑模板（无 prefix）：不注入也不记账，允许后续重新判定", () => {
    const cwd = mkProject();
    ensureProjectContext(cwd);
    const r = planProjectContextInjection({ alreadyInjected: false, enabled: true, cwd });
    expect(r.inject).toBe(false);
    expect(r.markInjected).toBe(false);
    // 用户中途编辑了 context.md → 下一条 prompt 仍能注上
    writeContext(cwd, "后来才写的背景");
    expect(planProjectContextInjection({ alreadyInjected: false, enabled: true, cwd }).inject).toBe(true);
  });
});
});
