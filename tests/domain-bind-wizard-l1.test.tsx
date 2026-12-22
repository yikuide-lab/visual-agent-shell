// @vitest-environment jsdom
/**
 * 领域绑定向导的 L1 接线（开关 → awfProxy → 平台建议 → 回落）。
 * 模块级构造/解析由 tests/domain-bind-l1.test.ts 覆盖，这里只验证组件接线与凭证边界。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DomainBindWizardModal } from "../src/renderer/components/DomainBindWizardModal";
import { useStore } from "../src/renderer/store";
import { buildOfflineDomainCatalog } from "../src/shared/domain-catalog";
import type { DesktopBridge } from "../src/shared/bridge";
import type { ProviderEntry, ProviderModelInfo } from "../src/shared/providers";

const SECRET = "sk-DO-NOT-LEAK";
const catalog = buildOfflineDomainCatalog({ nowIso: "2026-01-01T00:00:00.000Z" });

function modelMap(ids: string[]): Record<string, ProviderModelInfo> {
  const m: Record<string, ProviderModelInfo> = {};
  for (const id of ids) m[id] = {};
  return m;
}

const providers: Record<string, ProviderEntry> = {
  a: {
    id: "a",
    name: "a",
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: "https://x.internal/v1", apiKey: SECRET },
    models: modelMap(["m1", "m2"]),
    defaultModelId: "m1",
    latencyClass: "balanced",
  },
};

/** 离线目录的 general 领域里可绑的能力（L0 需至少能产出一条建议）。 */
function firstCapabilityId(): string {
  const general = catalog.domains.find((d) => d.id === "general")!;
  return general.capabilities[0]!.id;
}

function seed(bridge: Partial<DesktopBridge>): void {
  useStore.setState({
    // 组件只读 settings.providers / usageLedger / bridge
    settings: { providers } as unknown as ReturnType<typeof useStore.getState>["settings"],
    usageLedger: [],
    bridge: bridge as DesktopBridge,
  });
}

function renderWizard(onApply = vi.fn()): ReturnType<typeof render> {
  return render(
    <DomainBindWizardModal
      open
      catalog={catalog}
      existing={[]}
      onClose={() => {}}
      onApply={onApply}
    />,
  );
}

describe("DomainBindWizardModal L1", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
  afterEach(() => cleanup());

  it("未开 L1：不调用 awfProxy，产 L0 建议", async () => {
    const awfProxy = vi.fn();
    seed({ awfProxy: awfProxy as unknown as DesktopBridge["awfProxy"] });
    renderWizard();
    fireEvent.click(screen.getByTestId("domain-bind-wizard-generate"));
    await waitFor(() =>
      expect(screen.getByTestId("domain-bind-wizard-layer").textContent).toContain("L0"),
    );
    expect(awfProxy).not.toHaveBeenCalled();
  });

  it("开 L1：POST ai-assist kind=domain_capability_bind，采纳平台建议并显示 L1", async () => {
    const cap = firstCapabilityId();
    const awfProxy = vi.fn(async () => ({
      ok: true,
      json: {
        result: {
          bindings: [{ capability: cap, difficulty: "hard", models: ["a/m2"] }],
          rationale: { [`${cap}@hard`]: "平台给的理由" },
        },
      },
    }));
    seed({ awfProxy: awfProxy as unknown as DesktopBridge["awfProxy"] });
    renderWizard();
    fireEvent.click(screen.getByTestId("domain-bind-wizard-l1"));
    fireEvent.click(screen.getByTestId("domain-bind-wizard-generate"));
    await waitFor(() => expect(awfProxy).toHaveBeenCalledTimes(1));

    const arg = awfProxy.mock.calls[0]![0] as { path: string; method: string; body: Record<string, unknown> };
    expect(arg.path).toBe("/api/ai-assist/generate");
    expect(arg.method).toBe("POST");
    expect(arg.body.kind).toBe("domain_capability_bind");
    // 凭证/端点绝不外发
    const sent = JSON.stringify(arg.body);
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain("x.internal");
    // 上送 context 含白名单与 L0 候选
    const ctx = JSON.parse(String(arg.body.context)) as { availableModels: string[]; l0: unknown[] };
    expect(ctx.availableModels.sort()).toEqual(["a/m1", "a/m2"]);
    expect(ctx.l0.length).toBeGreaterThan(0);

    await waitFor(() =>
      expect(screen.getByTestId("domain-bind-wizard-layer").textContent).toContain("L1"),
    );
    // 理由与「建议」标签同处一个元素，故用子串匹配
    expect(screen.getByText(/平台给的理由/)).toBeTruthy();
  });

  it("平台不可达：回落 L0 并给出可本地化提示", async () => {
    const awfProxy = vi.fn(async () => ({ ok: false, status: 401, error: "未登录" }));
    seed({ awfProxy: awfProxy as unknown as DesktopBridge["awfProxy"] });
    renderWizard();
    fireEvent.click(screen.getByTestId("domain-bind-wizard-l1"));
    fireEvent.click(screen.getByTestId("domain-bind-wizard-generate"));
    const layer = await screen.findByTestId("domain-bind-wizard-layer");
    await waitFor(() => expect(layer.textContent).toContain("L0"));
    expect(layer.textContent).toContain("未登录");
  });

  it("平台返回白名单外的模型：丢弃且不留 L1", async () => {
    const cap = firstCapabilityId();
    const awfProxy = vi.fn(async () => ({
      ok: true,
      json: {
        result: {
          bindings: [{ capability: cap, difficulty: "hard", models: ["evil/expensive"] }],
          rationale: { [`${cap}@hard`]: "x" },
        },
      },
    }));
    seed({ awfProxy: awfProxy as unknown as DesktopBridge["awfProxy"] });
    renderWizard();
    fireEvent.click(screen.getByTestId("domain-bind-wizard-l1"));
    fireEvent.click(screen.getByTestId("domain-bind-wizard-generate"));
    const layer = await screen.findByTestId("domain-bind-wizard-layer");
    await waitFor(() => expect(layer.textContent).toContain("L0"));
    expect(screen.queryByText("x")).toBeNull();
  });
});
