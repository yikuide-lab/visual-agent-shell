// @vitest-environment node
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { AcpKernelAdapter, decodeModelValue, modelTableFromConfigOptions } from "../src/main/kernels/acp/adapter";
import { fixtureAcpStart } from "./acp-fixture";
import type { AcpConfigOption } from "../src/main/kernels/acp/client";
import type { AgentEvent } from "../src/shared/protocol";

/**
 * 模型能力审计修复：ACP 内核（opencode/kimi/dsh）的模型表来源是
 * session/new 的 configOptions（旧 models 字段已不返回），切模型走
 * session/set_config_option（dsh 唯一支持）。真内核形态见探测记录。
 */

const CWD = "/tmp";

describe("decodeModelValue（dsh JSON 二元组归一）", () => {
  it('\'["zai-coding-cn","glm-5.3"]\' → zai-coding-cn/glm-5.3', () => {
    expect(decodeModelValue('["zai-coding-cn","glm-5.3"]')).toBe("zai-coding-cn/glm-5.3");
  });
  it("普通 provider/model 与畸形串原样返回", () => {
    expect(decodeModelValue("kimi-code/k3-256k")).toBe("kimi-code/k3-256k");
    expect(decodeModelValue('["only-one"]')).toBe('["only-one"]');
    expect(decodeModelValue("[1,2]")).toBe("[1,2]");
    expect(decodeModelValue("[broken")).toBe("[broken");
  });
});

describe("modelTableFromConfigOptions（平铺/分组/回退）", () => {
  it("opencode 形态：平铺 options + category=model", () => {
    const opts: AcpConfigOption[] = [
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "zhipuai-coding-plan/glm-5.3",
        options: [
          { value: "zhipuai-coding-plan/glm-5.3", name: "GLM 5.3" },
          { value: "kimi-code-plan-cn/k3", name: "Kimi K3" },
        ],
      },
    ];
    const t = modelTableFromConfigOptions(opts);
    expect(t.configId).toBe("model");
    expect(t.currentModel).toBe("zhipuai-coding-plan/glm-5.3");
    expect(t.models).toEqual([
      { id: "zhipuai-coding-plan/glm-5.3", name: "GLM 5.3" },
      { id: "kimi-code-plan-cn/k3", name: "Kimi K3" },
    ]);
    expect(t.wire.size).toBe(0); // 值未编码，无需还原表
  });

  it("dsh 形态：分组嵌套 + JSON 二元组值 → 拍平并归一，wire 记录原值", () => {
    const opts: AcpConfigOption[] = [
      {
        id: "model",
        category: "model",
        type: "select",
        currentValue: '["deepseek-official","deepseek-v4-flash"]',
        options: [
          {
            group: "deepseek-official",
            name: "DeepSeek",
            options: [
              { value: '["deepseek-official","deepseek-flash"]', name: "DeepSeek-V41-Flash" },
              { value: '["deepseek-official","deepseek-v4-flash"]', name: "DeepSeek-V4-Flash" },
            ],
          },
          {
            group: "zai-coding-cn",
            name: "zai",
            options: [{ value: '["zai-coding-cn","glm-5.3"]', name: "GLM-5.3" }],
          },
        ],
      },
      { id: "reasoning_effort", category: "thought_level", type: "select", currentValue: "high", options: [{ value: "low" }] },
    ];
    const t = modelTableFromConfigOptions(opts);
    expect(t.models.map((m) => m.id)).toEqual([
      "deepseek-official/deepseek-flash",
      "deepseek-official/deepseek-v4-flash",
      "zai-coding-cn/glm-5.3",
    ]);
    expect(t.currentModel).toBe("deepseek-official/deepseek-v4-flash");
    expect(t.wire.get("zai-coding-cn/glm-5.3")).toBe('["zai-coding-cn","glm-5.3"]');
    // thought_level 项不进模型表
    expect(t.models.every((m) => !m.id.includes("low"))).toBe(true);
  });

  it("缺 category 时按 id=model 回落；无模型项 → 空表", () => {
    expect(modelTableFromConfigOptions([{ id: "model", type: "select", options: [{ value: "a/b" }] }]).models).toEqual([
      { id: "a/b", name: "a/b" },
    ]);
    expect(modelTableFromConfigOptions(undefined).models).toEqual([]);
    expect(modelTableFromConfigOptions([{ id: "thinking", category: "thought_level", options: [{ value: "x" }] }]).models).toEqual([]);
    expect(modelTableFromConfigOptions([{ id: "model", type: "boolean", currentValue: "true" }]).models).toEqual([]);
  });
});

describe("AcpKernelAdapter ↔ mock-agent（configOptions 形态端到端）", () => {
  let adapter: AcpKernelAdapter;
  const events: AgentEvent[] = [];

  beforeAll(async () => {
    adapter = new AcpKernelAdapter("opencode");
    adapter.onEvent((e) => events.push(e));
    await adapter.start(fixtureAcpStart(CWD, { env: { MOCK_ACP_CONFIG_OPTIONS: "1" } }));
  }, 15_000);

  afterAll(async () => {
    await adapter.dispose();
  });

  it("模型表来自 configOptions：分组拍平 + 二元组归一 + 当前模型", () => {
    const cfg = events.find((e) => e.type === "session.config");
    expect(cfg).toBeDefined();
    if (cfg?.type !== "session.config") return;
    expect(cfg.models.map((m) => m.id)).toEqual([
      "mock-group/mock-pro",
      "mock-group/mock-lite",
      "flat/flat-model",
    ]);
    expect(cfg.currentModel).toBe("mock-group/mock-pro");
  });

  it("setEffort：协商 thought_level 并在不支持 max 时降级", async () => {
    await adapter.setEffort("max");
    const down = events.find((e) => e.type === "effort.downgraded");
    expect(down).toMatchObject({ type: "effort.downgraded", from: "max", to: "high" });
  });

  it("setModel：归一 id 经 wire 还原为原值发送，回读刷新 currentModel", async () => {
    await adapter.setModel("zai-style"); // 不在列表 → 原样发送（容错）
    const last = [...events].reverse().find((e) => e.type === "session.config");
    expect(last?.type === "session.config" && last.currentModel).toBe("zai-style");
    // 列表内归一 id：wire 还原后 mock 回读 currentValue 与之对应
    await adapter.setModel("mock-group/mock-lite");
    const after = [...events].reverse().find((e) => e.type === "session.config");
    expect(after?.type === "session.config" && after.currentModel).toBe("mock-group/mock-lite");
  });

  it("启动带不受支持的模型（如错传的 builtin:... 路由）时静默忽略，不发报警通知", async () => {
    const freshAdapter = new AcpKernelAdapter("opencode");
    const freshEvents: AgentEvent[] = [];
    freshAdapter.onEvent((e) => freshEvents.push(e));
    try {
      await freshAdapter.start(fixtureAcpStart(CWD, { model: "builtin:opencode-go-messages/deepseek-v4.1-flash", env: { MOCK_ACP_CONFIG_OPTIONS: "1" } }));
      // 验证未发出设置模型失败通知
      const warning = freshEvents.find((e) => e.type === "notify" && e.message.includes("设置模型失败"));
      expect(warning).toBeUndefined();
      const cfg = freshEvents.find((e) => e.type === "session.config");
      expect(cfg?.type === "session.config" && cfg.currentModel).toBe("mock-group/mock-pro");
    } finally {
      await freshAdapter.dispose();
    }
  });

  it("直接向 AcpKernelAdapter 传不受支持的 model 时静默忽略并保留内核默认，不发报警通知", async () => {
    const freshAdapter = new AcpKernelAdapter("opencode");
    const freshEvents: AgentEvent[] = [];
    freshAdapter.onEvent((e) => freshEvents.push(e));
    try {
      await freshAdapter.start({
        ...fixtureAcpStart(CWD, { env: { MOCK_ACP_CONFIG_OPTIONS: "1" } }),
        model: "unsupported-custom-model-xyz",
      });
      // 验证 AcpKernelAdapter 本身校验 isSupported 时跳过 setModel，不发出设置模型失败通知
      const warning = freshEvents.find((e) => e.type === "notify" && e.message.includes("设置模型失败"));
      expect(warning).toBeUndefined();
      const cfg = freshEvents.find((e) => e.type === "session.config");
      expect(cfg?.type === "session.config" && cfg.currentModel).toBe("mock-group/mock-pro");
    } finally {
      await freshAdapter.dispose();
    }
  });
});

describe("resume 路径同样上报配置（此前恢复的会话模型表为空）", () => {
  async function startResume(env: Record<string, string>): Promise<{ events: AgentEvent[]; adapter: AcpKernelAdapter }> {
    const a = new AcpKernelAdapter("opencode");
    const evts: AgentEvent[] = [];
    a.onEvent((e) => evts.push(e));
    // 两段式：先建会话拿到夹具 acpSessionId，再以其为 resume 目标
    const probe = new AcpKernelAdapter("opencode");
    await probe.start(fixtureAcpStart(CWD));
    const ksid = probe.kernelSessionId?.();
    await probe.dispose();
    expect(ksid).toBeTruthy();
    await a.start(fixtureAcpStart(CWD, { resumeKernelSession: ksid!, env }));
    return { events: evts, adapter: a };
  }

  it("session/load（opencode/kimi 形态）：resume 后 session.config 带模型表与当前模型", async () => {
    const { events, adapter } = await startResume({ MOCK_ACP_CONFIG_OPTIONS: "1" });
    try {
      const cfg = events.find((e) => e.type === "session.config");
      expect(cfg).toBeDefined();
      if (cfg?.type !== "session.config") return;
      expect(cfg.models.map((m) => m.id)).toEqual(["mock-group/mock-pro", "mock-group/mock-lite", "flat/flat-model"]);
      expect(cfg.currentModel).toBe("mock-group/mock-pro");
      // resume 生效：内核侧会话 id 保持为被恢复的 id
      expect(adapter.kernelSessionId?.()).toBeTruthy();
    } finally {
      await adapter.dispose();
    }
  }, 15_000);

  it("session/resume（dsh 形态，无 loadSession 能力）：走 resume-only 通路同样上报配置", async () => {
    const { events, adapter } = await startResume({ MOCK_ACP_RESUME_ONLY: "1", MOCK_ACP_CONFIG_OPTIONS: "1" });
    try {
      const cfg = events.find((e) => e.type === "session.config");
      expect(cfg).toBeDefined();
      if (cfg?.type !== "session.config") return;
      expect(cfg.models.length).toBe(3);
      expect(cfg.currentModel).toBe("mock-group/mock-pro");
    } finally {
      await adapter.dispose();
    }
  }, 15_000);
});

/** 真内核 e2e（无对应 CLI 自动跳过，同 pi-e2e 惯例）：configOptions 模型表。 */
const REAL: { kernel: "opencode" | "kimi" | "dsh"; program: string; args: string[] }[] = [
  { kernel: "opencode", program: "opencode", args: ["acp"] },
  { kernel: "kimi", program: "kimi", args: ["acp"] },
  { kernel: "dsh", program: "dsh", args: ["--profile", "acp"] },
];

for (const { kernel, program, args } of REAL) {
  const has = spawnSync("which", [program], { encoding: "utf8" }).status === 0;
  describe.skipIf(!has)(`真 ${kernel} 模型表（e2e）`, () => {
    it(
      "session/new 后模型表非空（configOptions 路径）",
      async () => {
        const adapter = new AcpKernelAdapter(kernel);
        const events: AgentEvent[] = [];
        adapter.onEvent((e) => events.push(e));
        try {
          await adapter.start({ kernel, cwd: CWD, args, program: program as never });
          // configOptions 在 session/new 响应内联解析，无需等待
          const cfg = events.find((e) => e.type === "session.config");
          expect(cfg?.type).toBe("session.config");
          if (cfg?.type !== "session.config") return;
          expect(cfg.models.length).toBeGreaterThan(0);
          expect(cfg.currentModel).toBeTruthy();
          // 无害回路：切到「当前模型」——锁定 set_config_option 写路径不抛
          // （dsh 不支持 set_model，此路径是它唯一通路）
          await adapter.setModel(cfg.currentModel!);
          const after = [...events].reverse().find((e) => e.type === "session.config");
          expect(after?.type === "session.config" && after.currentModel).toBeTruthy();
        } finally {
          await adapter.dispose();
        }
      },
      45_000,
    );

    it(
      "跨进程 resume（自动恢复的立足点）：杀进程重启后按旧 kernelSessionId 恢复且配置非空",
      async () => {
        // 第一段：建会话拿内核侧 id
        const first = new AcpKernelAdapter(kernel);
        let ksid: string | undefined;
        try {
          await first.start({ kernel, cwd: CWD, args, program: program as never });
          ksid = first.kernelSessionId?.();
        } finally {
          await first.dispose(); // 模拟应用退出：内核进程被杀
        }
        expect(ksid).toBeTruthy();
        // 第二段：全新进程用旧 id 恢复（opencode/kimi → session/load；dsh → session/resume）
        const second = new AcpKernelAdapter(kernel);
        const events: AgentEvent[] = [];
        second.onEvent((e) => events.push(e));
        try {
          await second.start({
            kernel,
            cwd: CWD,
            args,
            program: program as never,
            resumeKernelSession: ksid,
          });
          const cfg = events.find((e) => e.type === "session.config");
          expect(cfg?.type).toBe("session.config");
          if (cfg?.type !== "session.config") return;
          expect(cfg.models.length).toBeGreaterThan(0);
          expect(cfg.currentModel).toBeTruthy();
          expect(second.kernelSessionId?.()).toBe(ksid);
        } finally {
          await second.dispose();
        }
      },
      90_000,
    );
  });
}