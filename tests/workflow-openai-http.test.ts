// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  extractAnthropicPrompt,
  extractUserPrompt,
  normalizeOpenAiHttpSettings,
  WorkflowOpenAiHttpServer,
} from "../src/main/workflow-openai-http";
import type { WorkflowLlmRoute } from "../src/main/workflow-llm";

const ROUTE: WorkflowLlmRoute = {
  key: "coding",
  kind: "openai-compatible",
  baseURL: "http://llm.test/v1",
  apiKey: "sk",
  model: "m",
  route: "p/m",
};

describe("normalizeOpenAiHttpSettings", () => {
  it("默认关闭", () => {
    const d = normalizeOpenAiHttpSettings(undefined);
    expect(d.enabled).toBe(false);
    expect(d.port).toBe(8787);
    expect(d.token).toBe("");
  });
});

describe("extractUserPrompt / extractAnthropicPrompt", () => {
  it("取最后一条 user 文本", () => {
    expect(extractUserPrompt({ messages: [{ role: "user", content: "hi" }] })).toBe("hi");
    expect(
      extractUserPrompt({
        messages: [
          { role: "user", content: "a" },
          { role: "assistant", content: "b" },
          { role: "user", content: [{ type: "text", text: "c" }] },
        ],
      }),
    ).toBe("c");
  });

  it("Anthropic 拼 system + user", () => {
    expect(
      extractAnthropicPrompt({
        system: "sys",
        messages: [{ role: "user", content: "hi" }],
      }),
    ).toBe("sys\n\nhi");
  });
});

describe("normalizeOpenAiHttpSettings middleware", () => {
  it("保留合法中间件", () => {
    const s = normalizeOpenAiHttpSettings({
      enabled: true,
      port: 9,
      token: "t",
      middleware: [{ kind: "model-map", map: { a: "b" } }],
    });
    expect(s.middleware).toEqual([{ kind: "model-map", map: { a: "b" } }]);
  });
});

describe("WorkflowOpenAiHttpServer", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("默认不监听；无 token 拒绝 start", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-oai-"));
    dirs.push(userData);
    const srv = new WorkflowOpenAiHttpServer(userData, () => ({ __default__: ROUTE, coding: ROUTE }));
    expect(srv.status().listening).toBe(false);
    expect(srv.status().enabled).toBe(false);
    const st = await srv.start();
    expect(st.listening).toBe(false);
    expect(st.lastError).toContain("token");
  });

  it("/v1/chat/completions 需 Bearer，并接到 LLM 路由", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-oai-"));
    dirs.push(userData);
    const srv = new WorkflowOpenAiHttpServer(
      userData,
      () => ({ __default__: ROUTE, coding: ROUTE }),
      async () => ({ ok: true, text: "pong" }),
    );
    const st = await srv.apply({ enabled: true, port: 0, token: "secret-token" });
    expect(st.listening).toBe(true);
    expect(st.bindHost).toBe("127.0.0.1");
    const base = st.baseUrl!;
    const unauth = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    expect(unauth.status).toBe(401);
    const ok = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer secret-token" },
      body: JSON.stringify({ model: "coding", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(ok.status).toBe(200);
    const json = (await ok.json()) as { choices: Array<{ message: { content: string } }> };
    expect(json.choices[0]?.message.content).toBe("pong");
    const models = await fetch(`${base}/models`, { headers: { authorization: "Bearer secret-token" } });
    expect(models.status).toBe(200);
    expect(srv.listCalls()[0]?.stream).toBe(false);
    expect(srv.listCalls()[0]?.status).toBe(200);
    await srv.stop();
    expect(srv.status().listening).toBe(false);
    expect(srv.status().enabled).toBe(false);
  });

  it("stream:true 记入账本并以 SSE 回包", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-oai-"));
    dirs.push(userData);
    const srv = new WorkflowOpenAiHttpServer(
      userData,
      () => ({ __default__: ROUTE, coding: ROUTE }),
      async () => ({ ok: true, text: "pong" }),
    );
    const st = await srv.apply({ enabled: true, port: 0, token: "secret-token" });
    const res = await fetch(`${st.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer secret-token" },
      body: JSON.stringify({ model: "coding", stream: true, messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const body = await res.text();
    expect(body).toContain("data: ");
    expect(body).toContain("[DONE]");
    expect(srv.listCalls()[0]?.stream).toBe(true);
    await srv.stop();
  });

  it("/v1/messages 接受 x-api-key 并回 Anthropic 形响应", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-oai-"));
    dirs.push(userData);
    const complete = vi.fn(async () => ({ ok: true as const, text: "anthro" }));
    const srv = new WorkflowOpenAiHttpServer(
      userData,
      () => ({ __default__: ROUTE, coding: ROUTE }),
      complete,
    );
    const st = await srv.apply({ enabled: true, port: 0, token: "secret-token" });
    const res = await fetch(`${st.baseUrl}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "secret-token" },
      body: JSON.stringify({
        model: "coding",
        max_tokens: 100,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      content: Array<{ type: string; text: string }>;
      type: string;
    };
    expect(json.type).toBe("message");
    expect(json.content[0]).toEqual({ type: "text", text: "anthro" });
    expect(complete).toHaveBeenCalled();
    await srv.stop();
  });

  it("中间件：model-map + word-guard + param-override", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-oai-"));
    dirs.push(userData);
    const complete = vi.fn(async (_route, _prompt, opts?: { maxTokens?: number }) => {
      expect(opts?.maxTokens).toBe(128);
      return { ok: true as const, text: "mapped" };
    });
    const srv = new WorkflowOpenAiHttpServer(
      userData,
      () => ({ __default__: ROUTE, coding: ROUTE }),
      complete,
    );
    const st = await srv.apply({
      enabled: true,
      port: 0,
      token: "secret-token",
      middleware: [
        { kind: "model-map", map: { alias: "coding" } },
        { kind: "param-override", maxTokens: 128 },
        { kind: "word-guard", blocklist: ["forbidden"] },
      ],
    });
    expect(st.middleware).toHaveLength(3);

    const blocked = await fetch(`${st.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer secret-token" },
      body: JSON.stringify({
        model: "alias",
        messages: [{ role: "user", content: "this is forbidden" }],
      }),
    });
    expect(blocked.status).toBe(400);

    const ok = await fetch(`${st.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer secret-token" },
      body: JSON.stringify({
        model: "alias",
        messages: [{ role: "user", content: "hello" }],
      }),
    });
    expect(ok.status).toBe(200);
    const json = (await ok.json()) as { choices: Array<{ message: { content: string } }> };
    expect(json.choices[0]?.message.content).toBe("mapped");
    await srv.stop();
  });

  it("超过 1 MiB 的请求体返回 413，正常 Bearer 请求不受影响", async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), "vca-oai-"));
    dirs.push(userData);
    const srv = new WorkflowOpenAiHttpServer(
      userData,
      () => ({ __default__: ROUTE, coding: ROUTE }),
      async () => ({ ok: true as const, text: "pong" }),
    );
    try {
      const st = await srv.apply({ enabled: true, port: 0, token: "secret-token" });
      const headers = { "content-type": "application/json", authorization: "Bearer secret-token" };
      const oversized = await fetch(`${st.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: "coding",
          messages: [{ role: "user", content: "x".repeat(1024 * 1024) }],
        }),
      });
      expect(oversized.status).toBe(413);

      const ok = await fetch(`${st.baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({ model: "coding", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(ok.status).toBe(200);
    } finally {
      await srv.stop();
    }
  });
});
