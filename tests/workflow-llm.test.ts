import { describe, expect, it, vi } from "vitest";
import {
  anthropicMessagesUrl,
  buildWorkflowLlmRoutes,
  coerceCommandCodeRoute,
  coerceOpenCodeGoRoute,
  coerceWorkflowLlmRoute,
  commandCodeProtocolForModel,
  completeWorkflowLlm,
  extractAnthropicResponseText,
  isCommandCodeBaseUrl,
  isOpenCodeGoBaseUrl,
  openCodeGoProtocolForModel,
  openaiChatCompletionsUrl,
  pickWorkflowLlmRoute,
  serializeWorkflowLlmRoutes,
  workflowLlmRequestHeaders,
} from "../src/main/workflow-llm";
import {
  coerceGatewayRoute,
  commandCodeProtocolForModel as sharedCommandCodeProtocol,
} from "../src/shared/gateway-route-coerce";
import {
  coerceWorkflowLlmRoute as mjsCoerce,
  commandCodeProtocolForModel as mjsCommandCodeProtocol,
} from "../resources/gateway-route-coerce.mjs";
import { extractAnthropicResponseText as mjsExtractAnthropic } from "../resources/workflow-llm-client.mjs";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";
import type { ProviderEntry } from "../src/shared/providers";
import { readWorkflowTranscript } from "../src/main/workflow-transcript";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

describe("workflow-llm URL helpers", () => {
  it("anthropic messages URL", () => {
    expect(anthropicMessagesUrl("https://api.deepseek.com/anthropic")).toBe(
      "https://api.deepseek.com/anthropic/v1/messages",
    );
    expect(anthropicMessagesUrl("https://api.deepseek.com/anthropic/v1")).toBe(
      "https://api.deepseek.com/anthropic/v1/messages",
    );
  });

  it("openai chat completions URL", () => {
    expect(openaiChatCompletionsUrl("https://api.deepseek.com/v1")).toBe(
      "https://api.deepseek.com/v1/chat/completions",
    );
  });

  it("识别 OpenCode Go baseURL", () => {
    expect(isOpenCodeGoBaseUrl("https://opencode.ai/zen/go")).toBe(true);
    expect(isOpenCodeGoBaseUrl("https://opencode.ai/zen/go/v1")).toBe(true);
    expect(isOpenCodeGoBaseUrl("https://api.deepseek.com/anthropic")).toBe(false);
  });

  it("OpenCode 请求头含 x-opencode-session", () => {
    const h = workflowLlmRequestHeaders(
      { kind: "anthropic", baseURL: "https://opencode.ai/zen/go", apiKey: "k" },
      { sessionId: "run-1" },
    );
    expect(h["x-opencode-session"]).toBe("run-1");
    expect(h["user-agent"]).toBe("visual-agent-shell/0.1.0");
  });

  it("无 API Key 时不带 Authorization / x-api-key（本机网关）", () => {
    const openai = workflowLlmRequestHeaders({
      kind: "openai-compatible",
      baseURL: "http://127.0.0.1:8080",
      apiKey: "",
    });
    expect(openai.authorization).toBeUndefined();
    const anthropic = workflowLlmRequestHeaders({
      kind: "anthropic",
      baseURL: "http://127.0.0.1:8080",
      apiKey: "",
    });
    expect(anthropic["x-api-key"]).toBeUndefined();
    expect(anthropic["anthropic-version"]).toBe("2023-06-01");
  });

  it("按模型纠正 OpenCode 协议端点", () => {
    expect(openCodeGoProtocolForModel("glm-5.3")).toBe("openai-compatible");
    expect(openCodeGoProtocolForModel("kimi-k3")).toBe("openai-compatible");
    expect(openCodeGoProtocolForModel("minimax-m2.7")).toBe("anthropic");
    expect(openCodeGoProtocolForModel("qwen3.8-flash")).toBe("anthropic");
    expect(openCodeGoProtocolForModel("gpt-6-luna")).toBe("responses");
    const coerced = coerceOpenCodeGoRoute({
      key: "analysis",
      kind: "anthropic",
      baseURL: "https://opencode.ai/zen/go",
      apiKey: "k",
      model: "glm-5.3",
      route: "builtin:opencode-go-messages/glm-5.3",
    });
    expect(coerced.kind).toBe("openai-compatible");
    expect(coerced.baseURL).toBe("https://opencode.ai/zen/go/v1");
  });

  it("识别 Command Code baseURL", () => {
    expect(isCommandCodeBaseUrl("https://api.commandcode.ai/provider")).toBe(true);
    expect(isCommandCodeBaseUrl("https://api.commandcode.ai/provider/v1")).toBe(true);
    expect(isCommandCodeBaseUrl("https://opencode.ai/zen/go")).toBe(false);
  });

  it("按模型纠正 Command Code 协议端点", () => {
    expect(commandCodeProtocolForModel("claude-sonnet-4-6")).toBe("anthropic");
    expect(commandCodeProtocolForModel("anthropic/claude-opus-4-7")).toBe("anthropic");
    expect(commandCodeProtocolForModel("google/gemini-3.8-flash")).toBe("openai-compatible");
    expect(commandCodeProtocolForModel("gpt-5.4")).toBe("openai-compatible");
    expect(commandCodeProtocolForModel("deepseek/deepseek-v4-flash")).toBe("openai-compatible");
    expect(commandCodeProtocolForModel("typesafe/jev")).toBe("unknown");
    const geminiOnMessages = coerceCommandCodeRoute({
      key: "triage",
      kind: "anthropic",
      baseURL: "https://api.commandcode.ai/provider",
      apiKey: "k",
      model: "google/gemini-3.8-flash",
      route: "builtin:commandcode-messages/google/gemini-3.8-flash",
    });
    expect(geminiOnMessages.kind).toBe("openai-compatible");
    expect(geminiOnMessages.baseURL).toBe("https://api.commandcode.ai/provider/v1");
    const claudeOnChat = coerceCommandCodeRoute({
      key: "coding",
      kind: "openai-compatible",
      baseURL: "https://api.commandcode.ai/provider/v1",
      apiKey: "k",
      model: "claude-sonnet-4-6",
      route: "builtin:commandcode-chat/claude-sonnet-4-6",
    });
    expect(claudeOnChat.kind).toBe("anthropic");
    expect(claudeOnChat.baseURL).toBe("https://api.commandcode.ai/provider");
  });

  it("非 Command Code / OpenCode 提供方原样透传", () => {
    const deepseek = {
      key: "coding",
      kind: "anthropic" as const,
      baseURL: "https://api.deepseek.com/anthropic",
      apiKey: "sk-x",
      model: "deepseek-chat",
      route: "builtin:deepseek-api/deepseek-chat",
    };
    expect(coerceWorkflowLlmRoute(deepseek)).toEqual(deepseek);
    expect(coerceGatewayRoute(deepseek)).toEqual(deepseek);
    const openaiGw = {
      key: "k",
      kind: "openai-compatible" as const,
      baseURL: "https://api.openai.com/v1",
      apiKey: "sk",
      model: "gpt-4o",
      route: "p/gpt-4o",
    };
    expect(coerceWorkflowLlmRoute(openaiGw)).toEqual(openaiGw);
  });

  it("typesafe/jev 在 Command Code 上不纠偏", () => {
    const jev = {
      key: "d",
      kind: "anthropic" as const,
      baseURL: "https://api.commandcode.ai/provider",
      apiKey: "k",
      model: "typesafe/jev",
      route: "builtin:commandcode-messages/typesafe/jev",
    };
    expect(coerceCommandCodeRoute(jev)).toEqual(jev);
  });

  it("TS shared 与 mjs 协议判定一致", () => {
    for (const id of [
      "google/gemini-3.8-flash",
      "claude-sonnet-4-6",
      "gpt-5.4",
      "typesafe/jev",
    ]) {
      expect(sharedCommandCodeProtocol(id)).toBe(mjsCommandCodeProtocol(id));
      expect(commandCodeProtocolForModel(id)).toBe(mjsCommandCodeProtocol(id));
    }
    const gemini = {
      kind: "anthropic" as const,
      baseURL: "https://api.commandcode.ai/provider",
      model: "google/gemini-3.8-flash",
    };
    expect(coerceGatewayRoute(gemini)).toEqual(mjsCoerce(gemini));
  });
});

describe("buildWorkflowLlmRoutes", () => {
  const providers: Record<string, ProviderEntry> = {
    "builtin:deepseek-api": {
      id: "builtin:deepseek-api",
      name: "DeepSeek",
      kind: "anthropic",
      enabled: true,
      source: "builtin",
      options: { baseURL: "https://api.deepseek.com/anthropic", apiKey: "sk-x" },
      models: { "deepseek-chat": {} },
      defaultModelId: "deepseek-chat",
    },
  };

  it("无 API Key 的本机套餐仍进入直指路由", () => {
    const local: Record<string, ProviderEntry> = {
      "custom-qwen4-local": {
        id: "custom-qwen4-local",
        name: "qwen4-local",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "http://127.0.0.1:8080" },
        models: { qwen4: {}, "qwen4-35b-a3b": {} },
        defaultModelId: "qwen4",
      },
    };
    const routes = buildWorkflowLlmRoutes(local, defaultWorkflowSettings());
    const hit = routes["custom-qwen4-local/qwen4".toLowerCase()];
    expect(hit?.model).toBe("qwen4");
    expect(hit?.apiKey).toBe("");
    expect(hit?.baseURL).toBe("http://127.0.0.1:8080");
  });

  it("透传 ProviderEntry.useProxy 到路由", () => {
    const withProxy: Record<string, ProviderEntry> = {
      ...providers,
      "builtin:deepseek-api": { ...providers["builtin:deepseek-api"]!, useProxy: true },
    };
    const routes = buildWorkflowLlmRoutes(withProxy, defaultWorkflowSettings());
    const hit = routes["builtin:deepseek-api/deepseek-chat".toLowerCase()];
    expect(hit?.useProxy).toBe(true);
    const direct = buildWorkflowLlmRoutes(providers, defaultWorkflowSettings());
    expect(direct["builtin:deepseek-api/deepseek-chat".toLowerCase()]?.useProxy).toBeUndefined();
  });

  it("Command Code：组装路由时 Gemini 纠偏到 chat 端点", () => {
    const cc: Record<string, ProviderEntry> = {
      "builtin:commandcode-messages": {
        id: "builtin:commandcode-messages",
        name: "CC msg",
        kind: "anthropic",
        enabled: true,
        source: "builtin",
        options: { baseURL: "https://api.commandcode.ai/provider", apiKey: "cmd" },
        models: {
          "claude-sonnet-4-6": {},
          "google/gemini-3.8-flash": {},
        },
        defaultModelId: "claude-sonnet-4-6",
      },
    };
    const routes = buildWorkflowLlmRoutes(cc, defaultWorkflowSettings());
    const gemini = routes["builtin:commandcode-messages/google/gemini-3.8-flash".toLowerCase()];
    expect(gemini?.kind).toBe("openai-compatible");
    expect(gemini?.baseURL).toBe("https://api.commandcode.ai/provider/v1");
    const claude = routes["builtin:commandcode-messages/claude-sonnet-4-6".toLowerCase()];
    expect(claude?.kind).toBe("anthropic");
    expect(claude?.baseURL).toBe("https://api.commandcode.ai/provider");
  });

  it("pickWorkflowLlmRoute 对错配路由再纠偏", () => {
    const stale = {
      "builtin:commandcode-chat/claude-sonnet-4-6": {
        key: "builtin:commandcode-chat/claude-sonnet-4-6",
        kind: "openai-compatible" as const,
        baseURL: "https://api.commandcode.ai/provider/v1",
        apiKey: "k",
        model: "claude-sonnet-4-6",
        route: "builtin:commandcode-chat/claude-sonnet-4-6",
      },
    };
    const hit = pickWorkflowLlmRoute(stale, {
      model: "builtin:commandcode-chat/claude-sonnet-4-6",
    });
    expect(hit?.kind).toBe("anthropic");
    expect(hit?.baseURL).toBe("https://api.commandcode.ai/provider");
  });

  it("从 capabilityBindings 展开并带 __default__", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      defaultCapability: "coding",
      capabilityBindings: [
        { capability: "coding", model: "builtin:deepseek-api/deepseek-chat" },
        { capability: "review", model: "builtin:deepseek-api/deepseek-chat" },
      ],
    };
    const routes = buildWorkflowLlmRoutes(providers, settings);
    expect(routes.coding?.model).toBe("deepseek-chat");
    expect(routes.__default__?.apiKey).toBe("sk-x");
    expect(routes["builtin:deepseek-api/deepseek-chat".toLowerCase()]?.kind).toBe("anthropic");
    const json = serializeWorkflowLlmRoutes(routes);
    expect(JSON.parse(json).coding.model).toBe("deepseek-chat");
    expect(JSON.parse(json).coding.baseURL).toContain("deepseek");
  });

  it("为所有已启用 provider 注册直连路由（非默认 provider 不再回落 __default__）", () => {
    const multi: Record<string, ProviderEntry> = {
      ...providers,
      "custom-local": {
        id: "custom-local",
        name: "Local Qwen",
        kind: "openai-compatible",
        enabled: true,
        source: "custom",
        options: { baseURL: "http://127.0.0.1:8080/v1", apiKey: "demo" },
        models: { "qwen38-flash": {} },
        defaultModelId: "qwen38-flash",
      },
    };
    const routes = buildWorkflowLlmRoutes(multi, defaultWorkflowSettings());
    const hit = pickWorkflowLlmRoute(routes, { model: "custom-local/qwen38-flash" });
    expect(hit?.baseURL).toBe("http://127.0.0.1:8080/v1");
    expect(hit?.route).toBe("custom-local/qwen38-flash");
    expect(hit?.kind).toBe("openai-compatible");
  });

  it("套餐内禁用的模型不注册直连路由，绑定指向禁用模型时 put 失败", () => {
    const withOff: Record<string, ProviderEntry> = {
      "builtin:deepseek-api": {
        ...providers["builtin:deepseek-api"]!,
        models: {
          "deepseek-chat": {},
          "deepseek-reasoner": { enabled: false },
        },
        defaultModelId: "deepseek-chat",
      },
    };
    const settings = {
      ...defaultWorkflowSettings(),
      routeBindings: [
        {
          domain: "general",
          difficulty: "standard" as const,
          role: "coding",
          models: ["builtin:deepseek-api/deepseek-reasoner"],
        },
      ],
    };
    const routes = buildWorkflowLlmRoutes(withOff, settings);
    expect(routes["builtin:deepseek-api/deepseek-chat".toLowerCase()]?.model).toBe("deepseek-chat");
    expect(routes["builtin:deepseek-api/deepseek-reasoner".toLowerCase()]).toBeUndefined();
    // 绑定未生效：即便 __default__ 回落写出 coding 键，也不得指向禁用模型
    expect(routes["general@standard@coding"]?.model).not.toBe("deepseek-reasoner");
    expect(routes.coding?.model).not.toBe("deepseek-reasoner");
  });

  it("pickWorkflowLlmRoute：model > capability > default", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      capabilityBindings: [{ capability: "coding", model: "builtin:deepseek-api/deepseek-chat" }],
    };
    const routes = buildWorkflowLlmRoutes(providers, settings);
    expect(pickWorkflowLlmRoute(routes, { model: "builtin:deepseek-api/deepseek-chat" })?.model).toBe(
      "deepseek-chat",
    );
    expect(pickWorkflowLlmRoute(routes, { capability: "coding" })?.route).toContain("deepseek");
    expect(pickWorkflowLlmRoute(routes, {})?.key).toBeDefined();
  });

  // 难度维必须在路由表里可寻址，且裸键不得由数组顺序决定
  const twoProviders: Record<string, ProviderEntry> = {
    ...providers,
    "custom-local": {
      id: "custom-local",
      name: "Local Qwen",
      kind: "openai-compatible",
      enabled: true,
      source: "custom",
      options: { baseURL: "http://127.0.0.1:8080/v1", apiKey: "demo" },
      models: { "qwen38-flash": {} },
      defaultModelId: "qwen38-flash",
    },
  };

  it("为每个难度档写入 cap@tier 键（同能力三档可区分）", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      capabilityBindings: [
        { capability: "coding", difficulty: "easy" as const, models: ["builtin:deepseek-api/deepseek-chat"] },
        { capability: "coding", difficulty: "standard" as const, models: ["builtin:deepseek-api/deepseek-chat"] },
        { capability: "coding", difficulty: "hard" as const, models: ["builtin:deepseek-api/deepseek-chat"] },
      ],
    };
    const routes = buildWorkflowLlmRoutes(providers, settings);
    for (const tier of ["easy", "standard", "hard"] as const) {
      expect(routes[`coding@${tier}`], `coding@${tier}`).toBeDefined();
    }
    expect(pickWorkflowLlmRoute(routes, { capability: "coding", tier: "hard" })?.model).toBe(
      "deepseek-chat",
    );
  });

  it("裸键取 standard 档，不被数组中靠后的 hard 绑定覆盖", () => {
    const settings = {
      ...defaultWorkflowSettings(),
      capabilityBindings: [
        { capability: "coding", difficulty: "standard" as const, models: ["builtin:deepseek-api/deepseek-chat"] },
        { capability: "coding", difficulty: "hard" as const, models: ["custom-local/qwen38-flash"] },
      ],
    };
    const routes = buildWorkflowLlmRoutes(twoProviders, settings);
    // 修复前是「数组末条静默胜出」→ 裸键会变成 hard 那条
    expect(routes.coding?.route).toBe("builtin:deepseek-api/deepseek-chat");
    expect(pickWorkflowLlmRoute(routes, { capability: "coding" })?.route).toBe(
      "builtin:deepseek-api/deepseek-chat",
    );
    // 显式 hard 档仍能拿到深档路由
    expect(pickWorkflowLlmRoute(routes, { capability: "coding", tier: "hard" })?.route).toBe(
      "custom-local/qwen38-flash",
    );
  });

  it("无 standard 档时裸键按 hard → easy 确定性兜底（与数组顺序无关）", () => {
    const bindings = [
      { capability: "coding", difficulty: "easy" as const, models: ["builtin:deepseek-api/deepseek-chat"] },
      { capability: "coding", difficulty: "hard" as const, models: ["custom-local/qwen38-flash"] },
    ];
    const forward = buildWorkflowLlmRoutes(twoProviders, {
      ...defaultWorkflowSettings(),
      capabilityBindings: bindings,
    });
    const reversed = buildWorkflowLlmRoutes(twoProviders, {
      ...defaultWorkflowSettings(),
      capabilityBindings: [...bindings].reverse(),
    });
    expect(forward.coding?.route).toBe("custom-local/qwen38-flash");
    expect(reversed.coding?.route).toBe(forward.coding?.route);
  });

  it("按档取到不同模型；缺档回落 standard（与 describePhysicalStep 同向）", () => {
    // 判别性用例：easy / standard 绑**不同**模型——若实现忽略 tier，取到的值与断言不符
    const settings = {
      ...defaultWorkflowSettings(),
      capabilityBindings: [
        { capability: "coding", difficulty: "easy" as const, models: ["custom-local/qwen38-flash"] },
        { capability: "coding", difficulty: "standard" as const, models: ["builtin:deepseek-api/deepseek-chat"] },
      ],
    };
    const routes = buildWorkflowLlmRoutes(twoProviders, settings);
    expect(pickWorkflowLlmRoute(routes, { capability: "coding", tier: "easy" })?.route).toBe(
      "custom-local/qwen38-flash",
    );
    expect(pickWorkflowLlmRoute(routes, { capability: "coding", tier: "standard" })?.route).toBe(
      "builtin:deepseek-api/deepseek-chat",
    );
    // 无 hard 档 → 回落 standard
    expect(pickWorkflowLlmRoute(routes, { capability: "coding", tier: "hard" })?.route).toBe(
      "builtin:deepseek-api/deepseek-chat",
    );
    // 未传 tier 等价 standard
    expect(pickWorkflowLlmRoute(routes, { capability: "coding" })?.route).toBe(
      "builtin:deepseek-api/deepseek-chat",
    );
  });
});

describe("extractAnthropicResponseText", () => {
  it("标准 content[].type=text", () => {
    expect(
      extractAnthropicResponseText({ content: [{ type: "text", text: "你好" }] }),
    ).toBe("你好");
  });

  it("跳过 thinking/tool_use，拼接后续 text（含中文长文）", () => {
    const md = "# 意见书\n\n**结论**：可用中等强度他汀。";
    expect(
      extractAnthropicResponseText({
        content: [
          { type: "thinking", thinking: "先想一下……" },
          { type: "tool_use", id: "t1", name: "x", input: {} },
          { type: "text", text: md },
        ],
        stop_reason: "end_turn",
      }),
    ).toBe(md);
  });

  it("顶层 text / content 为 string / 无 type 的 text 块", () => {
    expect(extractAnthropicResponseText({ text: "顶层" })).toBe("顶层");
    expect(extractAnthropicResponseText({ content: "纯字符串" })).toBe("纯字符串");
    expect(extractAnthropicResponseText({ content: [{ text: "无 type" }] })).toBe("无 type");
  });

  it("message / data / OpenAI choices 包装", () => {
    expect(
      extractAnthropicResponseText({ message: { content: [{ type: "text", text: "msg" }] } }),
    ).toBe("msg");
    expect(extractAnthropicResponseText({ data: { text: "wrapped" } })).toBe("wrapped");
    expect(
      extractAnthropicResponseText({
        choices: [{ message: { content: "chat 形" } }],
      }),
    ).toBe("chat 形");
  });

  it("仅 thinking 时为空（真阴性）", () => {
    expect(
      extractAnthropicResponseText({
        content: [{ type: "thinking", thinking: "…" }],
        stop_reason: "max_tokens",
      }),
    ).toBe("");
  });

  it("TS 与 mjs 提取一致", () => {
    const samples = [
      { content: [{ type: "text", text: "a" }, { type: "thinking", thinking: "t" }] },
      { text: "top", content: [] },
      { choices: [{ message: { content: [{ type: "output_text", text: "o" }] } }] },
    ];
    for (const s of samples) {
      expect(mjsExtractAnthropic(s)).toBe(extractAnthropicResponseText(s));
    }
  });

  it("completeWorkflowLlm 接受 thinking+text 混合响应", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [
            { type: "thinking", thinking: "plan" },
            { type: "text", text: "最终答复" },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "writing",
        kind: "anthropic",
        baseURL: "https://api.deepseek.com/anthropic",
        apiKey: "k",
        model: "deepseek-flash",
        route: "builtin:deepseek-api/deepseek-flash",
      },
      "synthesize",
      { fetchImpl },
    );
    expect(result).toEqual({ ok: true, text: "最终答复", raw: expect.any(Object) });
  });

  it("max_tokens 且无 text 时提高上限并续写一次", async () => {
    const bodies: Array<{ max_tokens?: number; thinking?: unknown; messages?: Array<{ content: string }> }> = [];
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            content: [{ type: "thinking", thinking: "仍在想" }],
            stop_reason: "max_tokens",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: "交付报告正文" }], stop_reason: "end_turn" }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "writing",
        kind: "anthropic",
        baseURL: "https://api.example/anthropic",
        apiKey: "k",
        model: "claude",
        route: "p/claude",
      },
      "写 deliver",
      { fetchImpl, disableFailover: true },
    );
    expect(result).toEqual({ ok: true, text: "交付报告正文", raw: expect.any(Object) });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.max_tokens).toBe(4096);
    expect(bodies[1]?.max_tokens).toBeGreaterThanOrEqual(8192);
    expect(bodies[1]?.thinking).toEqual({ type: "disabled" });
    expect(bodies[1]?.messages?.[0]?.content).toContain("不要只保留思考过程");
  });

  it("fetch failed 会重试并在成功后返回正文", async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => {
      n += 1;
      if (n === 1) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ choices: [{ message: { content: "kimi ok" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "analysis",
        kind: "openai-compatible",
        baseURL: "https://api.moonshot.cn/v1",
        apiKey: "k",
        model: "kimi",
        route: "moonshot/kimi",
      },
      "expert",
      { fetchImpl, disableFailover: true },
    );
    expect(result).toEqual({ ok: true, text: "kimi ok", raw: expect.any(Object) });
    expect(n).toBe(2);
  });
});

describe("completeWorkflowLlm", () => {
  it("openai-compatible POST chat/completions", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://gw.example/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("m1");
      const headers = init?.headers as Record<string, string>;
      expect(headers["user-agent"]).toBe("visual-agent-shell/0.1.0");
      expect(headers["x-opencode-session"]).toBeUndefined();
      return new Response(JSON.stringify({ choices: [{ message: { content: "hello" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "coding",
        kind: "openai-compatible",
        baseURL: "https://gw.example/v1",
        apiKey: "k",
        model: "m1",
        route: "p/m1",
      },
      "hi",
      { fetchImpl },
    );
    expect(result).toEqual({ ok: true, text: "hello", raw: expect.any(Object) });
  });

  it("OpenCode Go anthropic 请求带 x-opencode-session 与 User-Agent", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://opencode.ai/zen/go/v1/messages");
      const headers = init?.headers as Record<string, string>;
      expect(headers["user-agent"]).toBe("visual-agent-shell/0.1.0");
      expect(headers["x-opencode-session"]).toBe("wf-run-42");
      expect(headers["x-api-key"]).toBe("oc-key");
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: "ok" }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "analysis",
        kind: "anthropic",
        baseURL: "https://opencode.ai/zen/go",
        apiKey: "oc-key",
        model: "minimax-m2.7",
        route: "builtin:opencode-go-messages/minimax-m2.7",
      },
      "analyze",
      { fetchImpl, sessionId: "wf-run-42" },
    );
    expect(result).toEqual({ ok: true, text: "ok", raw: expect.any(Object) });
  });

  it("OpenCode Go openai-compatible 在缺 sessionId 时自动生成", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-opencode-session"]).toMatch(/^vas-/);
      return new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "coding",
        kind: "openai-compatible",
        baseURL: "https://opencode.ai/zen/go/v1",
        apiKey: "oc-key",
        model: "hy4-preview",
        route: "builtin:opencode-go-chat/hy4-preview",
      },
      "hi",
      { fetchImpl },
    );
    expect(result.ok).toBe(true);
  });

  it("OpenCode Go：chat 模型绑在 messages 端点时自动改打 chat/completions", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://opencode.ai/zen/go/v1/chat/completions");
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer oc-key");
      expect(headers["x-api-key"]).toBeUndefined();
      return new Response(JSON.stringify({ choices: [{ message: { content: "rewired" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "analysis",
        kind: "anthropic",
        baseURL: "https://opencode.ai/zen/go",
        apiKey: "oc-key",
        model: "glm-5.3",
        route: "builtin:opencode-go-messages/glm-5.3",
      },
      "intake",
      { fetchImpl, sessionId: "wf-run-1" },
    );
    expect(result).toEqual({ ok: true, text: "rewired", raw: expect.any(Object) });
  });

  it("Command Code：Gemini 绑在 messages 端点时自动改打 chat/completions", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.commandcode.ai/provider/v1/chat/completions");
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer cmd-key");
      expect(headers["x-api-key"]).toBeUndefined();
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("google/gemini-3.8-flash");
      return new Response(JSON.stringify({ choices: [{ message: { content: "triaged" } }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "triage",
        kind: "anthropic",
        baseURL: "https://api.commandcode.ai/provider",
        apiKey: "cmd-key",
        model: "google/gemini-3.8-flash",
        route: "builtin:commandcode-messages/google/gemini-3.8-flash",
      },
      "triage case",
      { fetchImpl },
    );
    expect(result).toEqual({ ok: true, text: "triaged", raw: expect.any(Object) });
  });

  it("Command Code：Claude 绑在 chat 端点时自动改打 /messages", async () => {
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("https://api.commandcode.ai/provider/v1/messages");
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-api-key"]).toBe("cmd-key");
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;

    const result = await completeWorkflowLlm(
      {
        key: "coding",
        kind: "openai-compatible",
        baseURL: "https://api.commandcode.ai/provider/v1",
        apiKey: "cmd-key",
        model: "claude-sonnet-4-6",
        route: "builtin:commandcode-chat/claude-sonnet-4-6",
      },
      "hi",
      { fetchImpl },
    );
    expect(result).toEqual({ ok: true, text: "ok", raw: expect.any(Object) });
  });
});

describe("readWorkflowTranscript", () => {
  it("读尾部行并解析 JSONL", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "vca-wf-tr-"));
    try {
      const dir = path.join(cwd, ".vca", "workflow-state", "runs");
      fs.mkdirSync(dir, { recursive: true });
      const runId = "run-abc123";
      const file = path.join(dir, `${runId}.transcript.jsonl`);
      fs.writeFileSync(
        file,
        [
          JSON.stringify({ type: "run.start" }),
          JSON.stringify({ type: "llm.request", stepId: "s1" }),
          "not-json",
          JSON.stringify({ type: "run.complete" }),
        ].join("\n"),
        "utf8",
      );
      const r = readWorkflowTranscript(cwd, runId, 10);
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.lines).toHaveLength(4);
        expect((r.lines[1].parsed as { stepId?: string }).stepId).toBe("s1");
        expect(r.lines[2].parsed).toBeUndefined();
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("拒绝非法 runId", () => {
    expect(readWorkflowTranscript("/tmp", "../x").ok).toBe(false);
  });
});
