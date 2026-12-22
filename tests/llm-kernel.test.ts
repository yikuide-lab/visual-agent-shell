import { describe, expect, it, vi } from "vitest";
import { LlmKernelAdapter } from "../src/main/kernels/llm/adapter";
import { isBuiltinKernelId } from "../src/shared/protocol";
import { catalogModelsForKernel } from "../src/main/kernels/model-catalog";
import { assembleStartOptions, buildStartArgs, createAdapter } from "../src/main/kernels/registry";
import type { Settings } from "../src/shared/settings";

function waitEvents(adapter: LlmKernelAdapter, n: number, timeoutMs = 2000): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const out: unknown[] = [];
    const timer = setTimeout(() => reject(new Error(`timeout events=${JSON.stringify(out)}`)), timeoutMs);
    adapter.onEvent((ev) => {
      out.push(ev);
      if (out.length >= n) {
        clearTimeout(timer);
        resolve(out);
      }
    });
  });
}

describe("llm 直连内核", () => {
  it("isBuiltinKernelId + createAdapter", () => {
    expect(isBuiltinKernelId("llm")).toBe(true);
    expect(createAdapter("llm").kernel).toBe("llm");
  });

  it("catalogModelsForKernel 展开 providerId/modelId", () => {
    const settings = {
      kernels: {},
      providers: {
        p1: {
          id: "p1",
          name: "Demo",
          kind: "openai-compatible" as const,
          enabled: true,
          options: { apiKey: "k", baseURL: "https://api.example.com/v1" },
          models: { "gpt-test": {} },
          defaultModelId: "gpt-test",
        },
      },
    } as Settings;
    const models = catalogModelsForKernel("llm", settings);
    expect(models.some((m) => m.id === "p1/gpt-test")).toBe(true);
  });

  it("buildStartArgs 注入 VAS_LLM_ROUTES 且不带 CLI args", () => {
    const settings = {
      kernels: {},
      providers: {
        p1: {
          id: "p1",
          name: "Demo",
          kind: "openai-compatible" as const,
          enabled: true,
          options: { apiKey: "k", baseURL: "https://api.example.com/v1" },
          models: { m1: {} },
          defaultModelId: "m1",
        },
      },
    } as Settings;
    const start = buildStartArgs("llm", { cwd: "/tmp" }, settings, "/app", false, "/res");
    expect(start.args).toEqual([]);
    expect(start.env?.VAS_LLM_ROUTES).toBeTruthy();
    expect(JSON.parse(start.env!.VAS_LLM_ROUTES!)).toMatchObject({
      "p1/m1": expect.objectContaining({ model: "m1" }),
    });
    const opts = assembleStartOptions("llm", { cwd: "/tmp" }, start, settings);
    expect(opts.model).toBe("p1/m1");
    expect(opts.catalogModels?.[0]?.id).toBe("p1/m1");
  });

  it("setModel 未知 provider/model 报 warning 且不静默回落默认路由", async () => {
    const adapter = new LlmKernelAdapter();
    await adapter.start({
      cwd: "/tmp",
      kernel: "llm",
      model: "p1/m1",
      env: {
        VAS_LLM_ROUTES: JSON.stringify({
          "p1/m1": {
            key: "p1/m1",
            kind: "openai-compatible",
            baseURL: "https://api.example.com/v1",
            apiKey: "k",
            model: "m1",
            route: "p1/m1",
          },
          __default__: {
            key: "__default__",
            kind: "openai-compatible",
            baseURL: "https://api.example.com/v1",
            apiKey: "k",
            model: "m1",
            route: "p1/m1",
          },
        }),
      },
      catalogModels: [{ id: "p1/m1", name: "Demo / m1" }],
    });
    const events: Array<{ type: string; message?: string; currentModel?: string }> = [];
    adapter.onEvent((e) => events.push(e as { type: string; message?: string; currentModel?: string }));
    await adapter.setModel("ghost/whatever");
    expect(events.some((e) => e.type === "notify" && /未知模型路由/.test(e.message ?? ""))).toBe(true);
    expect(events.some((e) => e.type === "session.config")).toBe(false);
    await adapter.dispose();
  });

  it("refreshProviderCatalog 后 setModel 可命中新路由", async () => {
    const adapter = new LlmKernelAdapter();
    await adapter.start({
      cwd: "/tmp",
      kernel: "llm",
      model: "p1/m1",
      env: {
        VAS_LLM_ROUTES: JSON.stringify({
          "p1/m1": {
            key: "p1/m1",
            kind: "openai-compatible",
            baseURL: "https://api.example.com/v1",
            apiKey: "k",
            model: "m1",
            route: "p1/m1",
          },
          __default__: {
            key: "__default__",
            kind: "openai-compatible",
            baseURL: "https://api.example.com/v1",
            apiKey: "k",
            model: "m1",
            route: "p1/m1",
          },
        }),
      },
      catalogModels: [{ id: "p1/m1", name: "Demo / m1" }],
    });
    const events: Array<{ type: string; models?: { id: string }[]; currentModel?: string; message?: string }> =
      [];
    adapter.onEvent((e) =>
      events.push(e as { type: string; models?: { id: string }[]; currentModel?: string; message?: string }),
    );
    adapter.refreshProviderCatalog({
      catalogModels: [
        { id: "p1/m1", name: "Demo / m1" },
        { id: "p1/m2", name: "Demo / m2" },
      ],
      routesJson: JSON.stringify({
        "p1/m1": {
          key: "p1/m1",
          kind: "openai-compatible",
          baseURL: "https://api.example.com/v1",
          apiKey: "k",
          model: "m1",
          route: "p1/m1",
        },
        "p1/m2": {
          key: "p1/m2",
          kind: "openai-compatible",
          baseURL: "https://api.example.com/v1",
          apiKey: "k",
          model: "m2",
          route: "p1/m2",
        },
        __default__: {
          key: "__default__",
          kind: "openai-compatible",
          baseURL: "https://api.example.com/v1",
          apiKey: "k",
          model: "m1",
          route: "p1/m1",
        },
      }),
    });
    const configEv = events.find((e) => e.type === "session.config");
    expect(configEv?.models?.map((m) => m.id)).toEqual(expect.arrayContaining(["p1/m1", "p1/m2"]));
    events.length = 0;
    await adapter.setModel("p1/m2");
    expect(events.some((e) => e.type === "notify" && /未知模型路由/.test(e.message ?? ""))).toBe(false);
    expect(events.some((e) => e.type === "session.config" && e.currentModel === "p1/m2")).toBe(true);
    await adapter.dispose();
  });

  it("prompt 走 OpenAI 兼容 completion 并维护多轮", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages: Array<{ role: string; content: string }>;
      };
      const lastUser = [...body.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      return {
        ok: true,
        status: 200,
        async text() {
          return JSON.stringify({
            choices: [{ message: { content: `echo:${lastUser}` } }],
          });
        },
      };
    });
    // monkey-patch global fetch used by completeWorkflowLlm
    const prev = globalThis.fetch;
    globalThis.fetch = fetchImpl as unknown as typeof fetch;

    const adapter = new LlmKernelAdapter();
    const started = waitEvents(adapter, 2);
    await adapter.start({
      cwd: "/tmp",
      kernel: "llm",
      model: "p1/m1",
      env: {
        VAS_LLM_ROUTES: JSON.stringify({
          "p1/m1": {
            key: "p1/m1",
            kind: "openai-compatible",
            baseURL: "https://api.example.com/v1",
            apiKey: "k",
            model: "m1",
            route: "p1/m1",
          },
          __default__: {
            key: "__default__",
            kind: "openai-compatible",
            baseURL: "https://api.example.com/v1",
            apiKey: "k",
            model: "m1",
            route: "p1/m1",
          },
        }),
      },
      catalogModels: [{ id: "p1/m1", name: "Demo / m1" }],
    });
    const boot = (await started) as Array<{ type: string }>;
    expect(boot.some((e) => e.type === "session.started")).toBe(true);

    const turn = waitEvents(adapter, 5);
    await adapter.prompt([{ type: "text", text: "hello" }]);
    const events = (await turn) as Array<{ type: string; text?: string; stopReason?: string }>;
    expect(events.some((e) => e.type === "user.message" && e.text === "hello")).toBe(true);
    expect(events.some((e) => e.type === "assistant.done" && e.text === "echo:hello")).toBe(true);
    expect(events.some((e) => e.type === "turn.completed" && e.stopReason === "end_turn")).toBe(true);
    expect(fetchImpl).toHaveBeenCalled();

    globalThis.fetch = prev;
    await adapter.dispose();
  });
});
