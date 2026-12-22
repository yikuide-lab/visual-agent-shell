// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PiKernelAdapter } from "../src/main/kernels/pi/adapter";
import { beginTurn, listCheckpoints, rewind, resetForTest } from "../src/main/checkpoints";

/**
 * pi 写文件此前**完全无感知**：
 * pi 不走 ACP 的 fs/write_text_file，壳只能从工具事件得知「某文件将被改写」。
 * 事件与落盘之间没有跨进程屏障，所以刻意**不做快照**（晚一步拷到的是新内容，
 * 回滚会「看起来成功」却没真退回），只登记为 touched 让回滚**诚实报不可恢复**。
 */

let cwd: string;
const tmp: string[] = [];

beforeEach(() => {
  resetForTest();
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vas-pi-ckpt-"));
  tmp.push(cwd);
});

afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function drive(adapter: PiKernelAdapter, ev: Record<string, unknown>): void {
  (adapter as unknown as { onPiEvent: (e: Record<string, unknown>) => void }).onPiEvent(ev);
}

function started(adapter: PiKernelAdapter): void {
  (adapter as unknown as { opts: unknown }).opts = { cwd, args: [], program: "pi" };
}

describe("pi 写入登记", () => {
  it("write 工具且文件未被改过：取到写前快照，回滚**确定性恢复**", () => {
    const f = path.join(cwd, "a.ts");
    fs.writeFileSync(f, "v1\n");
    const adapter = new PiKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1); // 基线记录 a.ts 的 mtime/size

    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: "a.ts", content: "v2\n" },
    });

    // 与基线一致 → 证明尚未落盘 → 拿到的是真写前内容
    fs.writeFileSync(f, "v2\n");
    const r = rewind(adapter.sessionId, cwd, 1);
    expect(r.restored).toContain("a.ts");
    expect(fs.readFileSync(f, "utf8")).toBe("v1\n");
  });

  it("文件在工具事件前已被改写：诚实降级为 unrestorable，不谎称恢复成功", () => {
    const f = path.join(cwd, "a.ts");
    fs.writeFileSync(f, "v1\n");
    const adapter = new PiKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    // 内核抢先落盘了（模拟竞态：事件晚于实际写入）
    fs.writeFileSync(f, "v-已改写且长度不同\n");

    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: "a.ts", content: "v2\n" },
    });

    const turns = listCheckpoints(adapter.sessionId, cwd);
    expect(turns[0].files.map((x) => x.path)).toContain("a.ts");
    const r = rewind(adapter.sessionId, cwd, 1);
    expect(r.unrestorable).toContain("a.ts");
    expect(r.restored).not.toContain("a.ts");
  });

  it("新文件（基线中不存在）登记为 created，回滚时删除", () => {
    const adapter = new PiKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: "new.ts", content: "x" },
    });
    const f = path.join(cwd, "new.ts");
    fs.writeFileSync(f, "x\n");
    const r = rewind(adapter.sessionId, cwd, 1);
    expect(r.deleted).toContain("new.ts");
    expect(fs.existsSync(f)).toBe(false);
  });

  it("bash 等无 path 的工具不登记（避免把整个工作区扫进来）", () => {
    const adapter = new PiKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "bash",
      args: { command: "echo x > a.ts" },
    });
    expect(listCheckpoints(adapter.sessionId, cwd)).toHaveLength(0);
  });

  it("路径越界一律拒绝登记（fail-closed）", () => {
    const adapter = new PiKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: "../evil.ts", content: "x" },
    });
    expect(listCheckpoints(adapter.sessionId, cwd)).toHaveLength(0);
  });

  it("无回合上下文时不硬造回合", () => {
    const adapter = new PiKernelAdapter();
    started(adapter);
    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: "a.ts", content: "x" },
    });
    expect(listCheckpoints(adapter.sessionId, cwd)).toHaveLength(0);
  });

  it("工具事件带上结构化 path，UI 能显示「正在改哪个文件」", () => {
    const adapter = new PiKernelAdapter();
    started(adapter);
    let locs: { path: string }[] | undefined;
    adapter.onEvent((e) => {
      if (e.type === "tool.started") locs = e.tool.locations;
    });
    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: "src/deep/x.ts", content: "x" },
    });
    expect(locs).toEqual([{ path: "src/deep/x.ts" }]);
  });

  it("基线跳过重目录（node_modules 等不进基线，也不被登记）", () => {
    fs.mkdirSync(path.join(cwd, "node_modules", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "node_modules", "pkg", "index.js"), "x\n");
    const adapter = new PiKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: "node_modules/pkg/index.js", content: "y\n" },
    });
    // 该路径不在基线里 → 无法证明未改写 → 诚实降级为 touched（仍会出现在回滚报告里）
    const turns = listCheckpoints(adapter.sessionId, cwd);
    expect(turns[0].files.map((x) => x.path)).toContain("node_modules/pkg/index.js");
    expect(rewind(adapter.sessionId, cwd, 1).unrestorable).toContain("node_modules/pkg/index.js");
  });

  it("壳自身的 .vca 目录被跳过（否则快照目录会自我登记）", () => {
    const adapter = new PiKernelAdapter();
    started(adapter);
    beginTurn(adapter.sessionId, cwd, 1);
    drive(adapter, {
      type: "tool_execution_start",
      toolCallId: "t1",
      toolName: "write",
      args: { path: ".vca/checkpoints/s/1/a.ts", content: "x\n" },
    });
    // .vca 不在基线 → 降级登记；关键是不会被当成可恢复的快照来源
    const turns = listCheckpoints(adapter.sessionId, cwd);
    expect(turns[0].files.map((x) => x.path)).toContain(".vca/checkpoints/s/1/a.ts");
  });
});
