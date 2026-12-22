// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROVIDER_TEMPLATES,
  entryFromTemplate,
  findProviderTemplate,
  knownModelContextWindow,
} from "../src/shared/providers";
import type { ProviderEntry } from "../src/shared/providers";
import { buildStartArgs } from "../src/main/kernels/registry";
import { sanitizeProviderEntry, sanitizeProviders, sanitizeSettingsPatch } from "../src/main/settings";
import { ClaudeKernelAdapter } from "../src/main/kernels/claude/adapter";
import { CodexKernelAdapter } from "../src/main/kernels/codex/adapter";
import { GeminiCliKernelAdapter, parseGeminiOutput } from "../src/main/kernels/geminicli/adapter";
import type { AgentEvent } from "../src/shared/protocol";
import type { Settings } from "../src/shared/settings";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MOCK_CLAUDE = path.join(ROOT, "resources", "mock-claude-agent.mjs");
const MOCK_CODEX = path.join(ROOT, "resources", "mock-codex-agent.mjs");
const MOCK_GEMINI = path.join(ROOT, "resources", "mock-gemini-agent.mjs");

const tmpDirs: string[] = [];
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function settingsWith(patch: Partial<Settings>): Settings {
  return { ...DEFAULT_SETTINGS_FOR_TEST, ...patch } as Settings;
}

/** 注册表条目快捷构造（测试用）。 */
function entry(over: Partial<ProviderEntry> & { id: string; kind: ProviderEntry["kind"]; baseURL: string }): ProviderEntry {
  return {
    name: over.id,
    enabled: true,
    source: "custom",
    options: { baseURL: over.baseURL, apiKey: over.apiKey },
    models: over.models ?? { "m-default": {} },
    defaultModelId: over.defaultModelId ?? "m-default",
    ...over,
    options: { baseURL: over.baseURL, apiKey: over.apiKey, ...(over.options ?? {}) },
  } as ProviderEntry;
}

describe("provider 模板与注册表", () => {
  it("模板健康：templateId 唯一、kind 合法、baseURL/模型齐备", () => {
    const ids = new Set(PROVIDER_TEMPLATES.map((t) => t.templateId));
    expect(ids.size).toBe(PROVIDER_TEMPLATES.length);
    for (const t of PROVIDER_TEMPLATES) {
      expect(["anthropic", "openai-compatible"]).toContain(t.kind);
      expect(t.baseURL).toMatch(/^https:\/\/|^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/);
      if (!t.templateId.startsWith("magpie-")) {
        expect(t.builtinModelIds.length).toBeGreaterThan(0);
      }
    }
    // 点名模板齐备（六家 + Z.ai + 端点拆分）
    for (const id of [
      "bigmodel-coding-plan", "bigmodel-standard-api", "zai-coding-plan", "moonshot-kimi",
      "deepseek-api", "deepseek-openai-api", "xiaomi-mimo", "xiaomi-mimo-openai",
      "opencode-go-messages", "opencode-go-chat",
      "commandcode-messages", "commandcode-chat",
    ]) {
      expect(findProviderTemplate(id)).toBeDefined();
    }
  });

  it("OpenCode Go 双模板端点分层（anthropic /zen/go vs openai /zen/go/v1）", () => {
    expect(findProviderTemplate("opencode-go-messages")).toMatchObject({
      kind: "anthropic",
      baseURL: "https://opencode.ai/zen/go",
    });
    expect(findProviderTemplate("opencode-go-chat")).toMatchObject({
      kind: "openai-compatible",
      baseURL: "https://opencode.ai/zen/go/v1",
    });
  });

  it("Command Code 双模板端点分层（anthropic /provider vs openai /provider/v1）", () => {
    expect(findProviderTemplate("commandcode-messages")).toMatchObject({
      kind: "anthropic",
      baseURL: "https://api.commandcode.ai/provider",
    });
    expect(findProviderTemplate("commandcode-chat")).toMatchObject({
      kind: "openai-compatible",
      baseURL: "https://api.commandcode.ai/provider/v1",
    });
    const msg = entryFromTemplate(findProviderTemplate("commandcode-messages")!);
    expect(msg.id).toBe("builtin:commandcode-messages");
    expect(msg.defaultModelId).toBe("claude-sonnet-4-6");
    const chat = entryFromTemplate(findProviderTemplate("commandcode-chat")!);
    expect(Object.keys(chat.models)).toContain("google/gemini-3.8-flash");
  });

  it("entryFromTemplate：内置条目 id 固定 builtin:<templateId>，模型来自模板", () => {
    const e = entryFromTemplate(findProviderTemplate("bigmodel-coding-plan")!);
    expect(e.id).toBe("builtin:bigmodel-coding-plan");
    expect(e.source).toBe("builtin");
    expect(e.defaultModelId).toBe("glm-5.3");
    expect(Object.keys(e.models)).toContain("glm-5.3-flash");
  });

  it("knownModelContextWindow：前缀命中，特殊型号优先于族前缀，支持 vendor/ 前缀", () => {
    expect(knownModelContextWindow("deepseek-chat")).toBe(131_072);
    expect(knownModelContextWindow("glm-4.5-air")).toBe(131_072); // 特殊规则先于 glm 族
    expect(knownModelContextWindow("glm-5.3")).toBe(204_800);
    expect(knownModelContextWindow("kimi-k2-0905-preview")).toBe(262_144);
    expect(knownModelContextWindow("anthropic/claude-sonnet-4-5")).toBe(200_000);
    expect(knownModelContextWindow("unknown-xyz")).toBeUndefined();
  });

  it("entryFromTemplate 预填已知型号的 limit.context，未知型号留空", () => {
    const glm = entryFromTemplate(findProviderTemplate("bigmodel-coding-plan")!);
    expect(glm.models["glm-5.3"]?.limit?.context).toBe(204_800);
    const goChat = entryFromTemplate(findProviderTemplate("opencode-go-chat")!);
    expect(goChat.models["glm-5.3"]?.limit?.context).toBe(204_800);
    expect(goChat.models["hy4-preview"]?.limit).toBeUndefined();
    const goMsg = entryFromTemplate(findProviderTemplate("opencode-go-messages")!);
    expect(goMsg.models["minimax-m2.7"]?.limit?.context).toBe(204_800);
    expect(goMsg.models["hy4-preview"]).toBeUndefined();
  });

  it("sanitizeProviderEntry：套餐 plan 保留合法字段、剔除脏规则（曾整条丢失导致「配置套餐」点击无效）", () => {
    const e = sanitizeProviderEntry("p1", {
      kind: "openai-compatible",
      options: { baseURL: "https://example.test" },
      plan: {
        startedAt: Date.parse("2026-09-01T00:00:00Z"),
        expiresAt: Date.parse("2026-12-01T00:00:00Z"),
        quota: [
          { kind: "weekly", limitTokens: 1_000_000 },
          { kind: "nope", limitTokens: 5 },
          { kind: "monthly", limitTokens: -1 },
        ],
      },
    });
    expect(e?.plan?.startedAt).toBe(Date.parse("2026-09-01T00:00:00Z"));
    expect(e?.plan?.expiresAt).toBe(Date.parse("2026-12-01T00:00:00Z"));
    expect(e?.plan?.quota).toEqual([{ kind: "weekly", limitTokens: 1_000_000 }]);
  });

  it("sanitizeProviderEntry：空额度套餐保留（配置入口），plan 非对象则丢弃", () => {
    const withEmpty = sanitizeProviderEntry("p1", {
      kind: "openai-compatible",
      options: { baseURL: "https://example.test" },
      plan: { quota: [] },
    });
    expect(withEmpty?.plan).toEqual({ quota: [] });
    const junk = sanitizeProviderEntry("p1", {
      kind: "openai-compatible",
      options: { baseURL: "https://example.test" },
      plan: "junk",
    });
    expect(junk?.plan).toBeUndefined();
  });

  it("sanitizeProviders：新 schema 校验（kind 白名单 / baseURL http(s) fail-closed）", () => {
    const { providers } = sanitizeProviders({
      "builtin:moonshot-kimi": entry({
        id: "builtin:moonshot-kimi", kind: "anthropic",
        baseURL: "https://api.moonshot.cn/anthropic", apiKey: "sk-k",
      }),
      bad: { kind: "nope", options: { baseURL: "https://x" } },
      "bad-url": { kind: "anthropic", options: { baseURL: "file:///etc" } },
      // 空 baseURL = 尚未配置的自定义条目，保留（先建后填）
      "custom-draft": { kind: "openai-compatible", source: "custom", options: { baseURL: "" } },
    });
    expect(Object.keys(providers).sort()).toEqual(["builtin:moonshot-kimi", "custom-draft"]);
    expect(providers["builtin:moonshot-kimi"].options.apiKey).toBe("sk-k");
    expect(providers["custom-draft"].options.baseURL).toBe("");
  });

  it("旧 preset schema 自动迁移：key/端点覆盖/模型保留，绑定 id 同步改写", () => {
    const patch = sanitizeSettingsPatch({
      providers: {
        "glm-plan": { preset: "glm-plan", apiKey: "sk-glm", model: "glm-5.2", anthropicBaseOverride: "https://mirror.example/anthropic" },
        "opencode-go": { preset: "opencode-go", apiKey: "oc-key" },
      },
      kernels: { claude: { provider: "glm-plan" }, codex: { provider: "opencode-go" } },
    });
    const providers = patch.providers ?? {};
    expect(providers["builtin:bigmodel-coding-plan"].options.apiKey).toBe("sk-glm");
    expect(providers["builtin:bigmodel-coding-plan"].options.baseURL).toBe("https://mirror.example/anthropic");
    expect(providers["builtin:bigmodel-coding-plan"].defaultModelId).toBe("glm-5.2");
    expect(providers["builtin:opencode-go-messages"].kind).toBe("anthropic");
    // kernels 绑定 id 改写为新条目 id
    expect(patch.kernels?.claude?.provider).toBe("builtin:bigmodel-coding-plan");
    expect(patch.kernels?.codex?.provider).toBe("builtin:opencode-go-messages");
  });
});

describe("buildStartArgs 套餐注入矩阵（kind 语义）", () => {
  const common = { appRoot: ROOT, isPackaged: false, resourcesPath: "/unused" } as const;

  it("anthropic 条目 → claude ANTHROPIC_*；默认模型透传 --model", () => {
    const s = settingsWith({
      providers: {
        "builtin:bigmodel-coding-plan": entryFromTemplate(findProviderTemplate("bigmodel-coding-plan")!),
      },
    });
    s.providers["builtin:bigmodel-coding-plan"].options.apiKey = "sk-glm";
    s.kernels.claude = { provider: "builtin:bigmodel-coding-plan" };
    const { args, env } = buildStartArgs("claude", { cwd: "/tmp/p" }, s, common.appRoot, common.isPackaged, common.resourcesPath);
    expect(env?.ANTHROPIC_BASE_URL).toBe("https://open.bigmodel.cn/api/anthropic");
    expect(env?.ANTHROPIC_AUTH_TOKEN).toBe("sk-glm");
    // 未显式配 kernels.claude.model → 用条目默认模型 glm-5.3
    expect(args).toContain("--model");
    expect(args[args.indexOf("--model") + 1]).toBe("glm-5.3");
  });

  it("Command Code：chat 模型绑错 messages base 时 codex 注入纠正为 /provider/v1", () => {
    const e = entryFromTemplate(findProviderTemplate("commandcode-chat")!);
    e.options.apiKey = "cmd-key";
    e.options.baseURL = "https://api.commandcode.ai/provider"; // 误填 messages base
    e.models = { "google/gemini-3.8-flash": {} };
    e.defaultModelId = "google/gemini-3.8-flash";
    const s = settingsWith({ providers: { [e.id]: e } });
    s.kernels.codex = { provider: e.id };
    const { env } = buildStartArgs(
      "codex",
      { cwd: "/tmp/p" },
      s,
      common.appRoot,
      common.isPackaged,
      common.resourcesPath,
    );
    expect(env?.OPENAI_BASE_URL).toBe("https://api.commandcode.ai/provider/v1");
    expect(env?.OPENAI_API_KEY).toBe("cmd-key");
  });

  it("Command Code：Gemini 绑在 messages 条目时不向 claude 注入（纠偏后 kind 不匹配）", () => {
    const e = entryFromTemplate(findProviderTemplate("commandcode-messages")!);
    e.options.apiKey = "cmd-key";
    e.models = { "google/gemini-3.8-flash": {} };
    e.defaultModelId = "google/gemini-3.8-flash";
    const s = settingsWith({ providers: { [e.id]: e } });
    s.kernels.claude = { provider: e.id };
    const { env } = buildStartArgs(
      "claude",
      { cwd: "/tmp/p", model: "google/gemini-3.8-flash" },
      s,
      common.appRoot,
      common.isPackaged,
      common.resourcesPath,
    );
    expect(env?.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
  });

  it("非双端点提供方（DeepSeek）CLI 注入不改 baseURL", () => {
    const e = entryFromTemplate(findProviderTemplate("deepseek-api")!);
    e.options.apiKey = "sk-ds";
    const s = settingsWith({ providers: { [e.id]: e } });
    s.kernels.claude = { provider: e.id };
    const { env } = buildStartArgs(
      "claude",
      { cwd: "/tmp/p" },
      s,
      common.appRoot,
      common.isPackaged,
      common.resourcesPath,
    );
    expect(env?.ANTHROPIC_BASE_URL).toBe("https://api.deepseek.com/anthropic");
  });

  it("claude effort → --effort 启动参数（max 映射 high）", () => {
    const s = settingsWith({});
    const hi = buildStartArgs(
      "claude",
      { cwd: "/tmp/p", effort: "high" },
      s,
      common.appRoot,
      common.isPackaged,
      common.resourcesPath,
    );
    expect(hi.args).toContain("--effort");
    expect(hi.args[hi.args.indexOf("--effort") + 1]).toBe("high");
    const max = buildStartArgs(
      "claude",
      { cwd: "/tmp/p", effort: "max" },
      s,
      common.appRoot,
      common.isPackaged,
      common.resourcesPath,
    );
    expect(max.args[max.args.indexOf("--effort") + 1]).toBe("high");
  });

  it("claude：启用 skill → --plugin-dir 会话包（空白名单不注入）", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vca-claude-skill-"));
    try {
      const skillDir = path.join(tmp, "plug-skill");
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, "SKILL.md"),
        "---\nname: plug-skill\ndescription: \"d\"\n---\n# hi\n",
      );
      const packDir = path.join(tmp, "claude-pack");
      const s = settingsWith({});
      const withSkill = buildStartArgs(
        "claude",
        {
          cwd: tmp,
          pluginSkillRoots: [skillDir],
          skillAllow: [skillDir],
          claudeSkillPluginDir: packDir,
        },
        s,
        common.appRoot,
        common.isPackaged,
        common.resourcesPath,
      );
      expect(withSkill.args).toContain("--plugin-dir");
      expect(withSkill.args[withSkill.args.indexOf("--plugin-dir") + 1]).toBe(packDir);
      expect(fs.existsSync(path.join(packDir, ".claude-plugin", "plugin.json"))).toBe(true);
      expect(fs.existsSync(path.join(packDir, "skills", "plug-skill"))).toBe(true);

      const banned = buildStartArgs(
        "claude",
        {
          cwd: tmp,
          pluginSkillRoots: [skillDir],
          skillAllow: [],
          claudeSkillPluginDir: packDir,
        },
        s,
        common.appRoot,
        common.isPackaged,
        common.resourcesPath,
      );
      expect(banned.args).not.toContain("--plugin-dir");

      const oc = buildStartArgs(
        "opencode",
        {
          cwd: tmp,
          pluginSkillRoots: [skillDir],
          skillAllow: [skillDir],
          skillBundleDir: path.join(tmp, "bundle"),
        },
        s,
        common.appRoot,
        common.isPackaged,
        common.resourcesPath,
      );
      expect(oc.args).not.toContain("--skills-dir");
      expect(oc.args).not.toContain("--plugin-dir");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("openai-compatible 条目 → codex/qwen OPENAI_*；显式 kernels.model 优先", () => {
    const s = settingsWith({
      providers: {
        "builtin:opencode-go-chat": entryFromTemplate(findProviderTemplate("opencode-go-chat")!),
      },
    });
    s.providers["builtin:opencode-go-chat"].options.apiKey = "oc-key";
    s.kernels.codex = { provider: "builtin:opencode-go-chat", model: "hy4-preview" };
    s.kernels.qwen = { provider: "builtin:opencode-go-chat" };
    const codex = buildStartArgs("codex", { cwd: "/tmp/p" }, s, common.appRoot, common.isPackaged, common.resourcesPath);
    expect(codex.env?.OPENAI_BASE_URL).toBe("https://opencode.ai/zen/go/v1");
    expect(codex.env?.OPENAI_API_KEY).toBe("oc-key");
    const qwen = buildStartArgs("qwen", { cwd: "/tmp/p" }, s, common.appRoot, common.isPackaged, common.resourcesPath);
    expect(qwen.env?.OPENAI_API_KEY).toBe("oc-key");
  });

  it("kind 不匹配 / 条目禁用 / 无 key / 用户 env：分别不注入或被覆盖", () => {
    const s = settingsWith({
      providers: {
        "p-anth": entry({ id: "p-anth", kind: "anthropic", baseURL: "https://a.example", apiKey: "k1" }),
        "p-off": entry({ id: "p-off", kind: "anthropic", baseURL: "https://off.example", apiKey: "k2", enabled: false }),
        "p-nokey": entry({ id: "p-nokey", kind: "openai-compatible", baseURL: "https://nk.example", apiKey: undefined }),
      },
    });
    // claude 绑 openai-compatible → 不注入
    s.kernels.claude = { provider: "p-nokey" };
    expect(
      buildStartArgs("claude", { cwd: "/tmp/p" }, s, common.appRoot, common.isPackaged, common.resourcesPath).env
        ?.ANTHROPIC_BASE_URL,
    ).toBeUndefined();
    // 禁用条目 → 不注入
    s.kernels.claude = { provider: "p-off" };
    expect(
      buildStartArgs("claude", { cwd: "/tmp/p" }, s, common.appRoot, common.isPackaged, common.resourcesPath).env
        ?.ANTHROPIC_BASE_URL,
    ).toBeUndefined();
    // 用户显式 env 优先级最高
    s.kernels.claude = { provider: "p-anth", env: { ANTHROPIC_BASE_URL: "https://user-override" } };
    const env = buildStartArgs("claude", { cwd: "/tmp/p" }, s, common.appRoot, common.isPackaged, common.resourcesPath).env;
    expect(env?.ANTHROPIC_BASE_URL).toBe("https://user-override");
    expect(env?.ANTHROPIC_AUTH_TOKEN).toBe("k1");
  });
});

describe("ClaudeKernelAdapter ↔ mock-claude（stream-json 端到端）", () => {
  let adapter: ClaudeKernelAdapter;
  const events: AgentEvent[] = [];

  beforeAll(async () => {
    adapter = new ClaudeKernelAdapter("claude");
    adapter.onEvent((e) => {
      events.push(e);
      if (e.type === "permission.requested") {
        void adapter.respondPermission(e.request.id, "allow");
      }
    });
    await adapter.start({ cwd: ROOT, kernel: "claude", args: [MOCK_CLAUDE], program: "node" });
  }, 20_000);

  afterAll(async () => {
    await adapter?.dispose();
  });

  it("完整回合：init/assistant/tool/权限/result + 多轮同进程", async () => {
    await adapter.prompt([{ type: "text", text: "改一下 demo" }]);
    const types = events.map((e) => e.type);
    expect(types).toContain("session.config");
    expect(types).toContain("assistant.chunk");
    expect(types).toContain("tool.started");
    expect(types).toContain("permission.requested");
    expect(types).toContain("permission.resolved");
    expect(types).toContain("tool.updated");
    expect(types).toContain("turn.completed");
    expect(adapter.kernelSessionId()).toBe("mock-claude-session-1");

    // 第二轮（同进程）
    events.length = 0;
    await adapter.prompt([{ type: "text", text: "再来一轮" }]);
    expect(events.map((e) => e.type)).toContain("turn.completed");
    const dones = events.filter((e): e is Extract<AgentEvent, { type: "assistant.done" }> => e.type === "assistant.done");
    expect(dones.some((d) => d.text.includes("第 2 回合完成"))).toBe(true);
  }, 30_000);
});

describe("CodexKernelAdapter ↔ mock-codex（exec --json 端到端）", () => {
  it("单轮 + resume 续会话（thread id 回显）", async () => {
    const adapter = new CodexKernelAdapter("codex");
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vca-codex-"));
    tmpDirs.push(cwd);
    await adapter.start({ cwd, kernel: "codex", args: [MOCK_CODEX], program: "node" });

    await adapter.prompt([{ type: "text", text: "第一轮" }]);
    expect(events.map((e) => e.type)).toContain("assistant.done");
    expect(events.map((e) => e.type)).toContain("tool.started");
    expect(events.at(-1)?.type).toBe("turn.completed");
    expect(adapter.kernelSessionId()).toBe("thread-mock-42");

    await adapter.prompt([{ type: "text", text: "第二轮" }]);
    const done = events.filter((e): e is Extract<AgentEvent, { type: "assistant.done" }> => e.type === "assistant.done");
    expect(done.at(-1)?.text).toContain("resume thread-mock-42");
    await adapter.dispose();
  }, 30_000);
});

describe("GeminiCliKernelAdapter ↔ mock-gemini（gemini/qwen 共用）", () => {
  it.each(["gemini", "qwen"] as const)("%s 单轮回复解析", async (kernel) => {
    const adapter = new GeminiCliKernelAdapter(kernel);
    const events: AgentEvent[] = [];
    adapter.onEvent((e) => events.push(e));
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), `vca-${kernel}-`));
    tmpDirs.push(cwd);
    await adapter.start({ cwd, kernel, args: [MOCK_GEMINI], program: "node" });
    await adapter.prompt([{ type: "text", text: "你好" }]);
    const done = events.find((e) => e.type === "assistant.done") as Extract<AgentEvent, { type: "assistant.done" }>;
    expect(done?.text).toContain("已收到：你好");
    expect(events.at(-1)?.type).toBe("turn.completed");
    await adapter.dispose();
  }, 20_000);

  it("parseGeminiOutput：JSON 主路径 / 纯文本回退 / 剥 ANSI", () => {
    expect(parseGeminiOutput('{"response":"ok"}')).toBe("ok");
    expect(parseGeminiOutput("前置噪声\n{\"response\":\"nested ok\"}")).toBe("nested ok");
    expect(parseGeminiOutput("plain text")).toBe("plain text");
    expect(parseGeminiOutput("[32mcolored[0m")).toBe("colored");
  });
});
