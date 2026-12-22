import { describe, expect, it } from "vitest";
import {
  applyLlmGatewayMiddleware,
  sanitizeLlmGatewayMiddlewares,
} from "../src/shared/llm-gateway-middleware";

describe("sanitizeLlmGatewayMiddlewares", () => {
  it("规范化三类中间件并丢弃非法项", () => {
    const mw = sanitizeLlmGatewayMiddlewares([
      { kind: "model-map", map: { "gpt-4o": "coding", bad: 1 } },
      { kind: "param-override", maxTokens: 2048.9 },
      { kind: "word-guard", blocklist: ["Secret", "secret", ""] },
      { kind: "unknown" },
      null,
    ]);
    expect(mw).toEqual([
      { kind: "model-map", map: { "gpt-4o": "coding" } },
      { kind: "param-override", maxTokens: 2048 },
      { kind: "word-guard", blocklist: ["Secret"] },
    ]);
  });
});

describe("applyLlmGatewayMiddleware", () => {
  it("model-map 改写 model；param-override 覆盖 maxTokens", () => {
    const r = applyLlmGatewayMiddleware(
      [
        { kind: "model-map", map: { cheap: "group:backup" } },
        { kind: "param-override", maxTokens: 512 },
      ],
      { model: "cheap", prompt: "hi", maxTokens: 4096, protocol: "openai" },
    );
    expect(r).toEqual({
      ok: true,
      request: {
        model: "group:backup",
        prompt: "hi",
        maxTokens: 512,
        protocol: "openai",
      },
    });
  });

  it("word-guard 命中拒绝", () => {
    const r = applyLlmGatewayMiddleware(
      [{ kind: "word-guard", blocklist: ["leak"] }],
      { prompt: "please LEAK data", protocol: "anthropic" },
    );
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(400);
      expect(r.error).toContain("leak");
    }
  });

  it("enabled:false 跳过", () => {
    const r = applyLlmGatewayMiddleware(
      [{ kind: "word-guard", enabled: false, blocklist: ["x"] }],
      { prompt: "x", protocol: "openai" },
    );
    expect(r.ok).toBe(true);
  });
});
