// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import { setPermissionMode, resetPermissionModesForTest } from "../src/main/permission-mode";
import type { AgentEvent } from "../src/shared/protocol";
import { fixtureAcpStart } from "./acp-fixture";

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("readonly 权限模式：主进程写闸门（端到端）", () => {
  let adapter: AcpKernelAdapter;
  let cwd: string;
  const events: AgentEvent[] = [];

  beforeAll(async () => {
    resetPermissionModesForTest();
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vca-ro-"));
    tmpDirs.push(cwd);
    adapter = new AcpKernelAdapter("opencode");
    adapter.onEvent((e) => {
      events.push(e);
      if (e.type === "permission.requested") {
        void adapter.respondPermission(e.request.id, "allow_once"); // 用户允许了编辑
      }
    });
    await adapter.start(fixtureAcpStart(cwd));
    // 会话级只读模式（渲染端经 IPC 设置；此处直接调主进程模块）
    setPermissionMode(adapter.sessionId, "readonly");
  }, 20_000);

  afterAll(async () => {
    await adapter?.dispose();
    resetPermissionModesForTest();
  });

  it("内核请求写入被壳层拒绝（即便用户允许了权限），文件不落盘", async () => {
    await adapter.prompt([{ type: "text", text: "改一下 demo" }]);

    // mock 收到 fs.write 错误 → 走「写入被拒绝」分支
    const texts = events
      .filter((e): e is Extract<AgentEvent, { type: "assistant.chunk" }> => e.type === "assistant.chunk")
      .map((e) => e.text)
      .join("");
    expect(texts).toContain("已按要求取消修改");
    // 壳层确实没写文件
    expect(fs.existsSync(path.join(cwd, "src", "demo.ts"))).toBe(false);
    // raw log 留有拦截记录
    expect(adapter.rawLog().some((l) => l.includes("只读模式拒绝写入"))).toBe(true);
  }, 30_000);
});
