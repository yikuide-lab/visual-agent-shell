import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AcpClient } from "../src/main/kernels/acp/client";
import { AcpKernelAdapter } from "../src/main/kernels/acp/adapter";
import { SessionManager } from "../src/main/session-manager";
import { buildStartArgs } from "../src/main/kernels/registry";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import { fixtureAcpStart, MOCK_AGENT_JS } from "./acp-fixture";

const PROJECT_ROOT = path.resolve(__dirname, "..");
const CWD = os.tmpdir();

describe("AcpClient ↔ mock-agent (端到端 JSON-RPC)", () => {
  const client = new AcpClient(
    "llm",
    [MOCK_AGENT_JS],
    CWD,
    undefined,
    {
      onSessionUpdate: () => {},
      onServerRequest: (req) => {
        if (req.kind === "permission") {
          client.respondPermission(req.requestId, { outcome: "selected", optionId: "allow_once" });
        } else if (req.kind === "fs.write_text_file") {
          client.respondFsWrite(req.requestId);
        }
      },
      onProcessExit: () => {},
    },
    undefined,
    "node",
  );

  afterAll(() => client.dispose());

  it("initialize 握手返回协议版本", async () => {
    const init = await client.start();
    expect(Number(init.protocolVersion)).toBe(1);
    expect(Array.isArray(init.authMethods)).toBe(true);
  });

  it("session/new 返回 sessionId 与 models/modes", async () => {
    const res = await client.newSession();
    expect(res.sessionId).toMatch(/^mock-/);
    expect(res.models?.availableModels?.length).toBeGreaterThan(0);
    expect(res.modes?.currentModeId).toBe("code");
  });

  it("prompt 完整跑完一轮并以 end_turn 结束", async () => {
    const sessionId = (await client.newSession()).sessionId;
    const result = await client.prompt(sessionId, [{ type: "text", text: "帮我改下代码" }]);
    expect(result.stopReason).toBe("end_turn");
  }, 15_000);
});

describe("AcpKernelAdapter ↔ mock-agent（统一事件流）", () => {
  it("start/prompt 产生完整统一事件序列", async () => {
    const adapter = new AcpKernelAdapter("opencode");
    const events: string[] = [];
    const toolState = new Map<string, { kind: string; status: string }>();
    adapter.onEvent((e) => {
      events.push(e.type);
      if (e.type === "tool.started") toolState.set(e.tool.id, { kind: e.tool.kind, status: e.tool.status });
      if (e.type === "tool.updated" && toolState.has(e.toolCallId)) {
        const cur = toolState.get(e.toolCallId)!;
        toolState.set(e.toolCallId, { ...cur, ...e.patch });
      }
      if (e.type === "permission.requested") {
        void adapter.respondPermission(e.request.id, "allow_once");
      }
    });
    await adapter.start(fixtureAcpStart(CWD));

    await adapter.prompt([{ type: "text", text: "测试一下" }]);
    await adapter.dispose();

    expect(events[0]).toBe("session.config");
    expect(events).toContain("session.started");
    expect(events).toContain("turn.started");
    expect(events).toContain("assistant.chunk");
    expect(events).toContain("thought.chunk");
    expect(events).toContain("tool.started");
    expect(events).toContain("permission.requested");
    expect(events).toContain("turn.completed");
    expect(events[events.length - 1]).toBe("session.closed");

    const readTool = [...toolState.values()].find((t) => t.kind === "read");
    expect(readTool?.status).toBe("completed");
  }, 20_000);

  it("resumeKernelSession 走 session/load（mock 支持 loadSession）", async () => {
    const adapter = new AcpKernelAdapter("opencode");
    const notifies: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "notify") notifies.push(e.message);
      if (e.type === "permission.requested") {
        void adapter.respondPermission(e.request.id, "allow_once");
      }
    });
    await adapter.start(fixtureAcpStart(CWD, { resumeKernelSession: "mock-restored-1" }));
    expect(adapter.kernelSessionId()).toBe("mock-restored-1");
    expect(notifies.some((m) => m.includes("不支持加载历史会话"))).toBe(false);
    await adapter.dispose();
  }, 10_000);
});

describe("buildStartArgs 会话恢复", () => {
  it("pi 恢复附加 --session <id>；ACP 内核启动参数不含 session/load", () => {
    const pi = buildStartArgs(
      "pi",
      { cwd: CWD, resumeKernelSession: "01a0d04b-abc" },
      DEFAULT_SETTINGS_FOR_TEST,
      PROJECT_ROOT,
      false,
      "/unused",
    );
    expect(pi.args).toContain("--session");
    expect(pi.args[pi.args.indexOf("--session") + 1]).toBe("01a0d04b-abc");

    const acp = buildStartArgs(
      "opencode",
      { cwd: CWD, resumeKernelSession: "mock-restored-1" },
      DEFAULT_SETTINGS_FOR_TEST,
      PROJECT_ROOT,
      false,
      "/unused",
    );
    expect(acp.args).not.toContain("--session");
  });
});

describe("SessionManager 集成", () => {
  it("创建会话、事件扇出、关闭清理", async () => {
    const seen: string[] = [];
    const manager = new SessionManager((sessionId, event) => {
      seen.push(`${sessionId}:${event.type}`);
    });
    const { sessionId } = await manager.create({
      kernel: "opencode",
      cwd: CWD,
      startOptions: fixtureAcpStart(CWD),
    });
    expect(manager.get(sessionId)).toBeDefined();
    const adapter = manager.get(sessionId);
    expect(adapter).toBeDefined();
    manager.get(sessionId)?.onEvent((e) => {
      if (e.type === "permission.requested") {
        void adapter!.respondPermission!(e.request.id, "allow_once");
      }
    });
    await adapter!.prompt([{ type: "text", text: "hi" }]);
    await manager.close(sessionId);
    expect(manager.get(sessionId)).toBeUndefined();
    expect(seen.some((s) => s.endsWith("session.started"))).toBe(true);
    expect(seen.some((s) => s.endsWith("session.closed"))).toBe(true);
  }, 20_000);
});
