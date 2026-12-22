import { describe, expect, it } from "vitest";
import {
  defaultIntentRouteProfiles,
  detectIntentFromText,
  intentHasBoundModel,
  resolveIntentModel,
  sanitizeIntentRouteSettings,
} from "../src/shared/intent-routes";
import { pickWorkflowLlmRoute, type WorkflowLlmRoute } from "../src/main/workflow-llm";

const ROUTE = (key: string, route: string): WorkflowLlmRoute => ({
  key,
  kind: "openai-compatible",
  baseURL: "https://x.example/v1",
  apiKey: "k",
  model: route.split("/")[1] ?? "m",
  route,
});

describe("sanitizeIntentRouteSettings", () => {
  it("缺省回落内置五档（含 compress）", () => {
    const s = sanitizeIntentRouteSettings(undefined);
    expect(s.profiles.map((p) => p.id)).toEqual([
      "chat",
      "coding",
      "review",
      "research",
      "compress",
    ]);
    expect(s.autoDetect).toBeUndefined();
  });

  it("保留合法档案与 activeIntentId", () => {
    const s = sanitizeIntentRouteSettings({
      activeIntentId: "CODING",
      autoDetect: true,
      profiles: [
        { id: "coding", domain: "general", difficulty: "hard", role: "coding", keywords: ["fix"] },
        { id: "1bad", domain: "g", difficulty: "easy", role: "x" },
      ],
    });
    expect(s.profiles).toHaveLength(1);
    expect(s.profiles[0]?.difficulty).toBe("hard");
    expect(s.activeIntentId).toBe("coding");
    expect(s.autoDetect).toBe(true);
  });
});

describe("resolveIntentModel / detectIntentFromText", () => {
  const profiles = defaultIntentRouteProfiles();

  it("按三元组命中 routeBindings", () => {
    const model = resolveIntentModel(profiles.find((p) => p.id === "coding")!, [
      { domain: "general", difficulty: "standard", role: "coding", models: ["p/coder"] },
    ]);
    expect(model).toBe("p/coder");
  });

  it("回落同 role@difficulty", () => {
    const model = resolveIntentModel(
      { id: "x", domain: "other", difficulty: "hard", role: "review" },
      [{ domain: "general", difficulty: "hard", role: "review", models: ["p/rev"] }],
    );
    expect(model).toBe("p/rev");
  });

  it("无绑定或空 models 时 intentHasBoundModel 为 false", () => {
    const coding = profiles.find((p) => p.id === "coding")!;
    expect(intentHasBoundModel(coding, undefined)).toBe(false);
    expect(intentHasBoundModel(coding, [])).toBe(false);
    expect(
      intentHasBoundModel(coding, [
        { domain: "general", difficulty: "standard", role: "coding", models: [] },
      ]),
    ).toBe(false);
    expect(
      intentHasBoundModel(coding, [
        { domain: "general", difficulty: "standard", role: "coding", models: ["p/coder"] },
      ]),
    ).toBe(true);
  });

  it("关键词探测选最高分意图", () => {
    expect(detectIntentFromText("帮我 review 这个 PR", profiles)).toBe("review");
    expect(detectIntentFromText("实现这个函数并修复 bug", profiles)).toBe("coding");
    expect(detectIntentFromText("无关内容", profiles)).toBeUndefined();
  });
});

describe("pickWorkflowLlmRoute domain×tier×role", () => {
  it("优先三元组，再回落 role@tier", () => {
    const routes = {
      "general@hard@review": ROUTE("general@hard@review", "p/strong"),
      "review@hard": ROUTE("review@hard", "p/mid"),
      __default__: ROUTE("__default__", "p/def"),
    };
    expect(
      pickWorkflowLlmRoute(routes, {
        domain: "general",
        role: "review",
        capability: "review",
        tier: "hard",
      })?.route,
    ).toBe("p/strong");
    expect(
      pickWorkflowLlmRoute(routes, { capability: "review", tier: "hard" })?.route,
    ).toBe("p/mid");
  });
});
