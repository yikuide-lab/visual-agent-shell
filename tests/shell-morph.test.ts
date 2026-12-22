import { describe, expect, it } from "vitest";
import {
  applyMorphPatch,
  applyTemplate,
  armModule,
  createDefaultMorph,
  createMorphPatch,
  createPolicyPatch,
  deriveMainColumnView,
  formatSurfaceStatusesForSteward,
  parseShellMorph,
  reduceMorph,
  setMorphFocus,
  studioPageForFocus,
} from "../src/shared/shell-morph";

describe("shell-morph", () => {
  it("默认形态为纯 chat", () => {
    const m = createDefaultMorph("s1");
    expect(m).toEqual({
      sessionId: "s1",
      base: "chat",
      modules: ["chat"],
      focus: "chat",
      templateId: undefined,
    });
  });

  it("带模板启动时武装 executor 但 focus 保持 chat（附模板≠即跑）", () => {
    const m = createDefaultMorph("s1", "demo.yaml");
    expect(m.modules).toEqual(["chat", "executor"]);
    expect(m.focus).toBe("chat");
    expect(m.templateId).toBe("demo.yaml");
  });

  it("arm / reduce 对称且保留 sessionId", () => {
    let m = createDefaultMorph("s1");
    m = armModule(m, "designer");
    expect(m.modules).toEqual(["chat", "designer"]);
    expect(m.focus).toBe("designer");
    expect(m.sessionId).toBe("s1");

    m = armModule(m, "community");
    expect(m.modules).toContain("community");

    m = reduceMorph(m, "community");
    expect(m.modules).toEqual(["chat", "designer"]);
    expect(m.sessionId).toBe("s1");

    m = reduceMorph(m, "chat");
    expect(m.modules).toEqual(["chat"]);
    expect(m.focus).toBe("chat");
  });

  it("focus 仅允许已武装模块", () => {
    let m = createDefaultMorph("s1");
    m = setMorphFocus(m, "designer");
    expect(m.focus).toBe("chat");
    m = armModule(m, "library");
    m = setMorphFocus(m, "library");
    expect(m.focus).toBe("library");
  });

  it("applyTemplate 武装 executor", () => {
    const m = applyTemplate(createDefaultMorph("s1"), "wf-a");
    expect(m.templateId).toBe("wf-a");
    expect(m.modules).toContain("executor");
    expect(m.focus).toBe("executor");
  });

  it("parseShellMorph 容错", () => {
    expect(parseShellMorph(null)).toBeNull();
    expect(parseShellMorph({ sessionId: "x", modules: ["chat", "nope"], focus: "executor" })).toEqual({
      sessionId: "x",
      base: "chat",
      modules: ["chat"],
      focus: "chat",
      templateId: undefined,
    });
  });

  it("deriveMainColumnView 按 focus 推导", () => {
    const morph = armModule(createDefaultMorph("s1"), "library");
    expect(
      deriveMainColumnView({ hasActiveSession: true, morph, dashboardOpen: false }),
    ).toBe("workflow");
    expect(
      deriveMainColumnView({
        hasActiveSession: true,
        morph: armModule(createDefaultMorph("s1"), "aspChat"),
        dashboardOpen: false,
      }),
    ).toBe("workflow");
    expect(
      deriveMainColumnView({
        hasActiveSession: true,
        morph: armModule(createDefaultMorph("s1"), "designer"),
        dashboardOpen: false,
      }),
    ).toBe("workflow");
    expect(
      deriveMainColumnView({ hasActiveSession: false, morph: null, dashboardOpen: true }),
    ).toBe("dashboard");
    expect(
      deriveMainColumnView({
        hasActiveSession: false,
        morph: null,
        dashboardOpen: false,
        kernelHubOpen: true,
      }),
    ).toBe("kernelHub");
  });

  it("deriveMainColumnView：有会话忽略 workflowOpen；无会话仍可用旗标", () => {
    const chat = createDefaultMorph("s1");
    expect(
      deriveMainColumnView({
        hasActiveSession: true,
        morph: chat,
        dashboardOpen: false,
        workflowOpen: true,
      }),
    ).toBe("chat");
    expect(
      deriveMainColumnView({
        hasActiveSession: false,
        morph: null,
        dashboardOpen: false,
        workflowOpen: true,
      }),
    ).toBe("workflow");
    expect(
      deriveMainColumnView({
        hasActiveSession: false,
        morph: null,
        dashboardOpen: false,
        workflowOpen: false,
      }),
    ).toBe("welcome");
  });

  it("studioPageForFocus 映射", () => {
    expect(studioPageForFocus("library")).toBe("studio");
    expect(studioPageForFocus("community")).toBe("market");
    expect(studioPageForFocus("designer")).toBe("design");
    expect(studioPageForFocus("executor")).toBe("run");
    expect(studioPageForFocus("chat")).toBeNull();
  });

  it("兼容旧 morph id harness → library", () => {
    const legacy = parseShellMorph({
      sessionId: "s-legacy",
      modules: ["chat", "harness"],
      focus: "harness",
    });
    expect(legacy?.modules).toEqual(["chat", "library"]);
    expect(legacy?.focus).toBe("library");
    expect(studioPageForFocus("library")).toBe("studio");
  });

  it("MorphPatch 可审计 apply", () => {
    const base = createDefaultMorph("s1");
    const patch = createMorphPatch(
      "s1",
      { modules: ["chat", "designer"], focus: "designer" },
      "对话建议武装设计器",
    );
    expect(patch.status).toBe("pending");
    const next = applyMorphPatch(base, patch);
    expect(next.modules).toEqual(["chat", "designer"]);
    expect(next.focus).toBe("designer");
  });

  it("PolicyPatch 与表面格式化", () => {
    const p = createPolicyPatch("s1", { permissionMode: "readonly" }, "建议只读");
    expect(p.status).toBe("pending");
    expect(p.proposed.permissionMode).toBe("readonly");
    expect(
      formatSurfaceStatusesForSteward([
        { kind: "api", enabled: true, running: true, endpoint: "http://127.0.0.1:3920", detail: "loopback" },
        { kind: "mcp", enabled: true, running: false, detail: "等待 API" },
      ]),
    ).toContain("api: running");
  });

  it("多肢 reduce：只卸指定模块；focus 被卸时回 chat", () => {
    let m = createDefaultMorph("s1");
    m = armModule(m, "designer");
    m = armModule(m, "executor");
    expect(m.modules).toEqual(["chat", "designer", "executor"]);
    expect(m.focus).toBe("executor");

    m = reduceMorph(m, "designer");
    expect(m.modules).toEqual(["chat", "executor"]);
    expect(m.focus).toBe("executor");

    m = reduceMorph(m, "executor");
    expect(m.modules).toEqual(["chat"]);
    expect(m.focus).toBe("chat");
  });

  it("armModule 重复武装幂等；非法 module 不改状态", () => {
    let m = createDefaultMorph("s1");
    m = armModule(m, "library");
    const once = { ...m, modules: [...m.modules] };
    m = armModule(m, "library");
    expect(m.modules).toEqual(once.modules);
    expect(m.focus).toBe("library");

    const before = { ...m, modules: [...m.modules] };
    m = armModule(m, "not-a-module" as never);
    expect(m).toEqual(before);
  });

  it("createMorphPatch / applyMorphPatch 规范化 modules（chat 恒首位）", () => {
    const base = createDefaultMorph("s1");
    const patch = createMorphPatch(
      "s1",
      { modules: ["designer", "chat", "designer", "executor"], focus: "executor" },
      "规范化",
    );
    expect(patch.proposed.modules[0]).toBe("chat");
    expect(patch.proposed.modules).toEqual(["chat", "designer", "executor"]);
    const next = applyMorphPatch(base, patch);
    expect(next.modules).toEqual(["chat", "designer", "executor"]);
    expect(next.focus).toBe("executor");
  });
});
