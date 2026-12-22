// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeKernelAdapter } from "../src/main/kernels/claude/adapter";
import { beginTurn, listCheckpoints, rewind, resetForTest } from "../src/main/checkpoints";

/**
 * claude 内核同样绕过壳写通道。
 *
 * Claude Code 作为单内核产品，Edit/Write 就是唯一写入口，所以它能逐次拦截拿写前
 * 快照；我们是多内核壳，claude 自己落盘，只能从 `tool_use.input.file_path` 得知
 * 「某文件将被改写」。做法与 pi 一致：登记 touched，回滚**诚实报无法恢复**，
 * 而不是冒险快照出一个「看起来成功却没真退回」的结果。
 */

let cwd: string;
const tmp: string[] = [];

beforeEach(() => {
  resetForTest();
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-claude-ckpt-"));
  tmp.push(cwd);
});

afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function drive(adapter: ClaudeKernelAdapter, ev: Record<string, unknown>): void {
  (adapter as unknown as { handleStreamEvent: (e: Record<string, unknown>) => void }).handleStreamEvent(ev);
}

function started(adapter: ClaudeKernelAdapter): void {
  (adapter as unknown as { opts: unknown }).opts = { cwd, args: [], program: "claude" };
}

function toolUse(name: string, input: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "t1", name, input }] },
  };
}

describe("claude 写入登记", () => {
  it("Edit 工具且文件未被改过：确定性恢复（与 ACP 通道同等）", () => {
    const f = path.join(cwd, "a.ts");
    fs.writeFileSync(f, "v1\n");
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);

    drive(adapter, toolUse("Edit", { file_path: "a.ts", old_string: "v1", new_string: "v2" }));
    fs.writeFileSync(f, "v2\n");

    const r = rewind(adapter.sessionId, cwd, 1);
    expect(r.restored).toContain("a.ts");
    expect(fs.readFileSync(f, "utf8")).toBe("v1\n");
  });

  it("已被改写则诚实降级为 unrestorable", () => {
    const f = path.join(cwd, "a.ts");
    fs.writeFileSync(f, "v1\n");
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    fs.writeFileSync(f, "v-抢先改写过的内容\n"); // 竞态：事件晚于落盘

    drive(adapter, toolUse("Edit", { file_path: "a.ts", old_string: "v1", new_string: "v2" }));

    const r = rewind(adapter.sessionId, cwd, 1);
    expect(r.unrestorable).toContain("a.ts");
    expect(r.restored).not.toContain("a.ts");
  });

  it("Write 工具同样登记", () => {
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, toolUse("Write", { file_path: "new.ts", content: "x" }));
    expect(listCheckpoints(adapter.sessionId, cwd)[0].files.map((f) => f.path)).toContain("new.ts");
  });

  it("NotebookEdit 的 notebook_path 也识别", () => {
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, toolUse("NotebookEdit", { notebook_path: "nb.ipynb" }));
    expect(listCheckpoints(adapter.sessionId, cwd)[0].files.map((f) => f.path)).toContain("nb.ipynb");
  });

  it("Bash 不登记（command 无文件路径参数，已知残留）", () => {
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, toolUse("Bash", { command: "echo x > a.ts" }));
    expect(listCheckpoints(adapter.sessionId, cwd)).toHaveLength(0);
  });

  it("Read/Grep 等只读工具不登记", () => {
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, toolUse("Read", { file_path: "a.ts" }));
    expect(listCheckpoints(adapter.sessionId, cwd)).toHaveLength(0);
  });

  it("路径越界 fail-closed", () => {
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, toolUse("Edit", { file_path: "../evil.ts", old_string: "a", new_string: "b" }));
    expect(listCheckpoints(adapter.sessionId, cwd)).toHaveLength(0);
  });

  it("工具事件带上结构化 path 供 UI 显示", () => {
    const adapter = new ClaudeKernelAdapter();
    started(adapter);
    let locs: { path: string }[] | undefined;
    adapter.onEvent((e) => {
      if (e.type === "tool.started") locs = e.tool.locations;
    });
    drive(adapter, toolUse("Edit", { file_path: "src/x.ts", old_string: "a", new_string: "b" }));
    expect(locs).toEqual([{ path: "src/x.ts" }]);
  });
});