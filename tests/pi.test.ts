import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PiRpcClient } from "../src/main/kernels/pi/client";
import { PiKernelAdapter, friendlyPiError, isMissingPiSessionError } from "../src/main/kernels/pi/adapter";

const PROJECT_ROOT = path.resolve(__dirname, "..");
const MOCK_SCRIPT = path.join(PROJECT_ROOT, "resources", "mock-pi-rpc.mjs");

describe("PiRpcClient ↔ mock-pi-rpc", () => {
  const client = new PiRpcClient(
    "llm", // 启动器里 llm → node，用于运行夹具脚本
    [MOCK_SCRIPT],
    PROJECT_ROOT,
    undefined,
    { onEvent: () => {}, onProcessExit: () => {} },
  );

  afterAll(() => client.dispose());

  it("命令响应按 id 关联", async () => {
    await client.start();
    const res = await client.command({ type: "get_available_models" }, 10_000);
    expect(res.success).toBe(true);
    const models = (res.data as { models: unknown[] }).models;
    expect(models).toHaveLength(1);
  });

  it("失败命令返回 success:false", async () => {
    await expect(client.command({ type: "not_a_command" }, 5_000)).rejects.toThrow(/unsupported|失败/);
  });
});

describe("PiKernelAdapter 事件映射", () => {
  it("把 pi 事件映射为统一事件", async () => {
    const adapter = new PiKernelAdapter();
    const collected: { turns: number; chunks: string[]; thoughts: string[]; tools: string[]; dones: string[] } = {
      turns: 0,
      chunks: [],
      thoughts: [],
      tools: [],
      dones: [],
    };
    adapter.onEvent((e) => {
      if (e.type === "turn.started") collected.turns++;
      if (e.type === "assistant.chunk") collected.chunks.push(e.text);
      if (e.type === "thought.chunk") collected.thoughts.push(e.text);
      if (e.type === "tool.started") collected.tools.push(e.tool.kind);
      if (e.type === "assistant.done") collected.dones.push(e.text);
    });

    // 直接驱动私有 onPiEvent 做映射单测
    const drive = adapter as unknown as {
      onPiEvent: (e: Record<string, unknown>) => void;
    };
    drive.onPiEvent({ type: "agent_start" });
    drive.onPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "thinking_delta", delta: "思考" },
    });
    drive.onPiEvent({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "答案" },
    });
    drive.onPiEvent({
      type: "tool_execution_start",
      toolCallId: "c1",
      toolName: "bash",
      args: { command: "ls" },
    });
    drive.onPiEvent({
      type: "tool_execution_end",
      toolCallId: "c1",
      result: { content: [{ type: "text", text: "src/" }] },
      isError: false,
    });
    drive.onPiEvent({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "完了" }] } });

    expect(collected.thoughts).toEqual(["思考"]);
    expect(collected.chunks).toEqual(["答案"]);
    expect(collected.tools).toEqual(["execute"]);
    expect(collected.dones).toEqual(["完了"]);

    await adapter.dispose();
  });

  it("extension_ui_request select → permission.requested", () => {
    const adapter = new PiKernelAdapter();
    let request: { id: string; options: { optionId: string }[] } | null = null;
    adapter.onEvent((e) => {
      if (e.type === "permission.requested") request = e.request;
    });
    const drive = adapter as unknown as { onPiEvent: (e: Record<string, unknown>) => void };
    drive.onPiEvent({
      type: "extension_ui_request",
      id: "ui-1",
      method: "select",
      title: "允许吗？",
      options: ["Allow", "Block"],
    });
    expect(request).not.toBeNull();
    expect(request!.id).toBe("pi:ui-1");
    expect(request!.options.map((o) => o.optionId)).toEqual(["Allow", "Block"]);
  });
});

describe("PiKernelAdapter.kernelSessionId", () => {
  it("未 start 前为 undefined；写入后原样返回", () => {
    const adapter = new PiKernelAdapter();
    expect(adapter.kernelSessionId()).toBeUndefined();
    (adapter as unknown as { piSessionId?: string }).piSessionId = "01a0d04b-test";
    expect(adapter.kernelSessionId()).toBe("01a0d04b-test");
  });
});

describe("PiKernelAdapter ↔ mock-pi-rpc（协议级：prompt 拒绝与完整回合）", () => {
  const adapter = () => {
    const a = new PiKernelAdapter();
    (a as unknown as { kernel: string }).kernel = "llm"; // spawn 程序 = node
    return a;
  };

  it("prompt 被即席拒绝（success:false，如未认证模型）→ 错误上屏 + 回合收尾，不挂 busy", async () => {
    const a = adapter();
    const events: string[] = [];
    a.onEvent((e) => {
      if (e.type === "turn.started") events.push("turn:start");
      if (e.type === "turn.completed") events.push(`turn:${(e as { stopReason: string }).stopReason}`);
      if (e.type === "status") events.push(`busy:${(e as { busy: boolean }).busy}`);
      if (e.type === "notify") events.push((e as { message: string }).message);
    });
    await a.start({ cwd: PROJECT_ROOT, args: [MOCK_SCRIPT] } as never);
    await a.prompt([{ type: "text", text: "[fail] 这条会被 mock 拒绝" }]);
    expect(events.some((m) => typeof m === "string" && m.includes("拒绝了 prompt") && m.includes("No API key"))).toBe(true);
    expect(events).toContain("turn:error");
    expect(events).toContain("busy:false");
    await a.dispose();
  }, 15_000);

  it("turn 级静默失败（accept 后无输出即 turn_end(error)）→ 结构化报错：provider/model + 零 token 判定", async () => {
    const a = adapter();
    const events: string[] = [];
    let assistantText = "";
    a.onEvent((e) => {
      if (e.type === "assistant.chunk") assistantText += (e as { text: string }).text;
      if (e.type === "turn.completed") events.push(`turn:${(e as { stopReason: string }).stopReason}`);
      if (e.type === "notify") events.push((e as { message: string }).message);
    });
    await a.start({ cwd: PROJECT_ROOT, args: [MOCK_SCRIPT] } as never);
    await a.prompt([{ type: "text", text: "[turn-error] 这条会静默失败" }]);
    expect(assistantText).toBe("");
    expect(events).toContain("turn:error");
    expect(
      events.some(
        (m) =>
          typeof m === "string" &&
          m.includes("回合以错误结束") &&
          m.includes("zai/glm-5.3-flash") &&
          m.includes("零输出零 token") &&
          m.includes("认证或额度"),
      ),
    ).toBe(true);
    await a.dispose();
  }, 15_000);

  it("完整回合（真进程真协议节奏）不被静默看门狗误杀，正常 end_turn 收尾", async () => {
    const a = adapter();
    let assistantText = "";
    let stop: string | null = null;
    a.onEvent((e) => {
      if (e.type === "assistant.chunk") assistantText += (e as { text: string }).text;
      if (e.type === "turn.completed") stop = (e as { stopReason: string }).stopReason;
      if (e.type === "notify") stop = `notify:${(e as { message: string }).message}`;
    });
    await a.start({ cwd: PROJECT_ROOT, args: [MOCK_SCRIPT] } as never);
    await a.prompt([{ type: "text", text: "你好" }]);
    expect(assistantText).toContain("你好，收到");
    expect(stop).toBe("end_turn");
    await a.dispose();
  }, 15_000);
});

describe("isMissingPiSessionError / friendlyPiError（会话恢复失效）", () => {
  it("识别 No session found matching", () => {
    expect(
      isMissingPiSessionError(
        "pi 进程启动后立即退出：No session found matching '01a1053d-d676-74e5-a1a5-f6ef9e1c821c'",
      ),
    ).toBe(true);
    expect(isMissingPiSessionError(new Error("No session found matching 'x'"))).toBe(true);
    expect(isMissingPiSessionError("Model not found")).toBe(false);
  });

  it("友好提示引导放弃恢复", () => {
    expect(friendlyPiError("No session found matching '01a1'")).toMatch(/不存在|新建|恢复/);
  });
});

describe("friendlyPiError（不支持的模型友好提示，不裸抛 JSON）", () => {
  it("常见失败形态补行动指引", () => {
    expect(friendlyPiError("Model not found: zai/glm-5.3-flash")).toMatch(
      /Model not found.*该 provider 未配置或未认证.*「当前」分组内的模型/,
    );
    expect(friendlyPiError("No API key found for zai.")).toMatch(/\/login|重新登录/);
    expect(friendlyPiError("provider quota exceeded (429)")).toMatch(/额度|限流/);
  });
  it("对象/Error 载荷取 message，绝不整段裸抛 JSON", () => {
    expect(friendlyPiError(new Error("boom"))).toBe("boom");
    expect(friendlyPiError({ message: "inner msg" })).toBe("inner msg");
    const unknown = friendlyPiError({ weird: { a: 1 } });
    expect(unknown).toContain("未知错误");
    expect(unknown.length).toBeLessThan(160); // 短摘要而非整段
  });
  it("setModel 拒绝 → 友好文案（含目标模型与指引）", async () => {
    const a = new PiKernelAdapter();
    (a as unknown as { kernel: string }).kernel = "llm";
    await a.start({ cwd: PROJECT_ROOT, args: [MOCK_SCRIPT] } as never);
    await expect(a.setModel("zai/glm-5.3-flash")).rejects.toThrow(
      /切换到 zai\/glm-5.3-flash 失败.*Model not found.*「当前」分组/,
    );
    await a.dispose();
  }, 15_000);
});

describe("PiKernelAdapter 死进程防护（模型 id 歧义 → pi 启动即退出）", () => {
  // 模拟 pi 对歧义 --model 的真实行为：stderr 打印错误后自行退出（退出码 0）。
  // kernel 覆写为 mock（spawn 程序 = node）以可控复现「启动即死」，其余路径与生产一致。
  const DIE_ARGS = [
    "-e",
    'console.error(\'Error: Model "glm-x" is ambiguous across providers. Use --provider or provider/model.\'); process.exit(0)',
  ];
  const dieAdapter = (): PiKernelAdapter => {
    const adapter = new PiKernelAdapter();
    (adapter as unknown as { kernel: string }).kernel = "llm";
    return adapter;
  };

  it("启动即退出：start() 抛错并带 stderr 真因（会话创建失败上屏）", async () => {
    const adapter = dieAdapter();
    await expect(
      adapter.start({ cwd: PROJECT_ROOT, args: DIE_ARGS } as never),
    ).rejects.toThrow(/ambiguous/);
    await adapter.dispose().catch(() => {});
  }, 15_000);

  it("进程已死时 prompt 不进入回合：user.message + 错误通知，无 turn.started", async () => {
    const adapter = dieAdapter();
    const events: string[] = [];
    adapter.onEvent((e) => {
      if (e.type === "user.message") events.push("user");
      if (e.type === "turn.started") events.push("turn");
      if (e.type === "notify") events.push(`notify:${e.level}`);
      if (e.type === "status") events.push(`status:${(e as { busy: boolean }).busy}`);
    });
    await expect(
      adapter.start({ cwd: PROJECT_ROOT, args: DIE_ARGS } as never),
    ).rejects.toThrow(/退出|ambiguous/);
    await adapter.prompt([{ type: "text", text: "你好" }]);
    expect(events).toContain("user");
    expect(events.some((e) => e.startsWith("notify:error"))).toBe(true);
    expect(events).not.toContain("turn");
    expect(events).not.toContain("status:true");
    await adapter.dispose().catch(() => {});
  }, 15_000);
});
