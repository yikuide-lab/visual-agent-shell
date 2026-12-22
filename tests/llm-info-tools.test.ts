import { describe, expect, it, vi } from "vitest";
import { LlmKernelAdapter, setLlmInfoToolBinding } from "../src/main/kernels/llm/adapter";
import type { WorkflowLlmRoute } from "../src/main/workflow-llm";
import { serializeWorkflowLlmRoutes } from "../src/main/workflow-llm";

const route: WorkflowLlmRoute = {
  key: "demo/m",
  kind: "openai-compatible",
  baseURL: "https://llm.example/v1",
  apiKey: "llm-secret",
  model: "m",
  route: "demo/m",
};

describe("直连模型信息工具", () => {
  it("授权后调用 web.search，且不把模型 Key 写进工具参数", async () => {
    const calls: Array<Record<string, unknown>> = [];
    setLlmInfoToolBinding(() => ({
      search: true,
      fetch: false,
      call: async (name, args) => {
        calls.push({ name, ...args });
        return { results: [{ title: "Hit", url: "https://example.com" }] };
      },
    }));
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const hasTool = (body.messages as Array<{ role?: string }>).some((m) => m.role === "tool");
      if (!hasTool) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [
                    { id: "call-1", type: "function", function: { name: "web.search", arguments: '{"query":"tide"}' } },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { role: "assistant", content: "found tide" } }] }),
        { status: 200 },
      );
    });
    const adapter = new LlmKernelAdapter();
    const events: string[] = [];
    adapter.onEvent((event) => events.push(event.type));
    await adapter.start({
      cwd: "/tmp",
      kernel: "llm",
      model: "demo/m",
      env: { VAS_LLM_ROUTES: serializeWorkflowLlmRoutes({ "demo/m": route }) },
    });
    const original = globalThis.fetch;
    globalThis.fetch = fetchImpl as unknown as typeof fetch;
    try {
      expect(adapter.capabilities().nativeTools).toBe(true);
      await adapter.prompt([{ type: "text", text: "搜索潮汐" }]);
      expect(calls).toEqual([{ name: "web.search", query: "tide" }]);
      expect(events).toContain("tool.started");
      expect(events).toContain("assistant.done");
      const firstBody = JSON.parse(String((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body));
      expect(firstBody.tools[0].function.name).toBe("web.search");
      expect(JSON.stringify(firstBody)).not.toContain("llm-secret");
    } finally {
      globalThis.fetch = original;
      setLlmInfoToolBinding(null);
    }
  });
});
