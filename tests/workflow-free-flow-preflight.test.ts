import { describe, expect, it } from "vitest";
import type { ProviderEntry } from "../src/shared/providers";
import { buildOfflineDomainCatalog } from "../src/shared/domain-catalog";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";
import {
  freeFlowConfirmBindings,
  freeFlowPreflight,
  freeFlowSettingsFingerprint,
} from "../src/shared/workflow-free-flow-preflight";

function provider(over: Partial<ProviderEntry> & { id: string }): ProviderEntry {
  return {
    name: over.name ?? over.id,
    kind: over.kind ?? "openai-compatible",
    enabled: over.enabled ?? true,
    source: "custom",
    options: { baseURL: over.options?.baseURL ?? "http://127.0.0.1:8080/v1", apiKey: "k" },
    models: over.models ?? { "m-1": {} },
    defaultModelId: over.defaultModelId ?? "m-1",
    plan: over.plan ?? {
      startedAt: Date.parse("2026-01-01"),
      expiresAt: Date.now() + 30 * 86_400_000,
      quota: [{ kind: "weekly", limitTokens: 100_000 }],
    },
    ...over,
  };
}

describe("freeFlowPreflight", () => {
  const now = new Date();
  const catalog = buildOfflineDomainCatalog({ nowIso: now.toISOString() });

  it("无启用套餐 → plan error，整体 not ok", () => {
    const report = freeFlowPreflight({
      providers: {},
      kernels: { workflow: {} },
      workflowSettings: defaultWorkflowSettings(),
      domainCatalog: catalog,
      now,
    });
    expect(report.ok).toBe(false);
    expect(report.items.find((i) => i.id === "plan")?.status).toBe("error");
  });

  it("套餐过期 → plan error", () => {
    const report = freeFlowPreflight({
      providers: {
        a: provider({
          id: "a",
          plan: { expiresAt: Date.now() - 1000, quota: [] },
        }),
      },
      kernels: { workflow: { provider: "a" } },
      workflowSettings: defaultWorkflowSettings(),
      domainCatalog: catalog,
      now,
    });
    expect(report.ok).toBe(false);
    expect(report.items.find((i) => i.id === "plan")?.status).toBe("error");
  });

  it("健康 openai 套餐：领域/角色需确认，jev needsConfirm", () => {
    const providers = { local: provider({ id: "local", name: "Local" }) };
    const wf = {
      ...defaultWorkflowSettings(),
      defaultDomain: "general",
      defaultRole: "coding",
    };
    const report = freeFlowPreflight({
      providers,
      kernels: { workflow: { provider: "local" } },
      workflowSettings: wf,
      domainCatalog: catalog,
      intentRoutes: { profiles: [] },
      now,
    });
    expect(report.ok).toBe(true);
    expect(report.items.find((i) => i.id === "plan")?.status).toMatch(/ok|warning/);
    expect(report.items.find((i) => i.id === "domain")?.status).toBe("needsConfirm");
    expect(report.items.find((i) => i.id === "roleCaps")?.status).toMatch(/needsConfirm|ok|warning/);
    expect(report.items.find((i) => i.id === "jev")?.status).toBe("needsConfirm");
    expect(report.domainId).toBe("general");
    expect(report.proposal?.bindings.length).toBeGreaterThan(0);
  });

  it("启用 JEV 且模型合法 → jev ok", () => {
    const providers = { local: provider({ id: "local" }) };
    const report = freeFlowPreflight({
      providers,
      kernels: { workflow: { provider: "local" } },
      workflowSettings: defaultWorkflowSettings(),
      domainCatalog: catalog,
      intentRoutes: {
        profiles: [],
        classifier: { enabled: true, model: "local/m-1" },
      },
      now,
    });
    expect(report.items.find((i) => i.id === "jev")?.status).toBe("ok");
  });

  it("启用 JEV 但 anthropic 套餐 → jev error", () => {
    const providers = {
      ant: provider({ id: "ant", kind: "anthropic", options: { baseURL: "https://api.anthropic.com", apiKey: "k" } }),
    };
    const report = freeFlowPreflight({
      providers,
      kernels: { workflow: { provider: "ant" } },
      workflowSettings: defaultWorkflowSettings(),
      domainCatalog: catalog,
      intentRoutes: {
        profiles: [],
        classifier: { enabled: true, model: "ant/m-1" },
      },
      now,
    });
    expect(report.ok).toBe(false);
    expect(report.items.find((i) => i.id === "jev")?.status).toBe("error");
  });

  it("fingerprint 随领域/分类器变化", () => {
    const a = freeFlowSettingsFingerprint({
      domainId: "general",
      defaultRole: "coding",
      classifierEnabled: false,
    });
    const b = freeFlowSettingsFingerprint({
      domainId: "software-dev",
      defaultRole: "coding",
      classifierEnabled: false,
    });
    const c = freeFlowSettingsFingerprint({
      domainId: "general",
      defaultRole: "coding",
      classifierEnabled: true,
      classifierModel: "local/m-1",
    });
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });

  it("freeFlowConfirmBindings 按 selectedKeys 过滤", () => {
    const providers = { local: provider({ id: "local" }) };
    const report = freeFlowPreflight({
      providers,
      kernels: { workflow: { provider: "local" } },
      workflowSettings: defaultWorkflowSettings(),
      domainCatalog: catalog,
      now,
    });
    const first = report.proposal?.bindings[0];
    expect(first).toBeTruthy();
    const key = `${first!.capability}@${first!.difficulty ?? "standard"}`;
    const confirmed = freeFlowConfirmBindings(report.proposal, new Set([key]));
    expect(confirmed.capabilityBindings).toHaveLength(1);
    expect(confirmed.routeBindings.length).toBeGreaterThanOrEqual(1);
  });
});
