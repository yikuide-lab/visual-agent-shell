// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FreeFlowLaunchModal } from "../src/renderer/components/FreeFlowLaunchModal";
import { useStore } from "../src/renderer/store";
import { buildOfflineDomainCatalog } from "../src/shared/domain-catalog";
import { defaultWorkflowSettings } from "../src/shared/workflow-settings";
import { freeFlowPreflight } from "../src/shared/workflow-free-flow-preflight";
import type { ProviderEntry } from "../src/shared/providers";

function provider(id: string): ProviderEntry {
  return {
    id,
    name: id,
    kind: "openai-compatible",
    enabled: true,
    source: "custom",
    options: { baseURL: "http://127.0.0.1:8080/v1", apiKey: "k" },
    models: { "m-1": {} },
    defaultModelId: "m-1",
    plan: {
      expiresAt: Date.now() + 30 * 86_400_000,
      quota: [{ kind: "weekly", limitTokens: 100_000 }],
    },
  };
}

describe("FreeFlowLaunchModal", () => {
  beforeEach(() => {
    cleanup();
    useStore.setState({
      freeFlowLaunchPrompt: null,
      bridge: {
        domainCatalogGet: async () => ({
          ok: true,
          cache: buildOfflineDomainCatalog(),
          source: "builtin" as const,
        }),
      } as never,
      settings: { intentRoutes: { profiles: [] } } as never,
    });
  });
  afterEach(() => cleanup());

  it("无 prompt 时不渲染", () => {
    const { container } = render(<FreeFlowLaunchModal />);
    expect(container.querySelector("[data-testid=free-flow-launch-modal]")).toBeNull();
  });

  it("展示五项检查并可取消", () => {
    const report = freeFlowPreflight({
      providers: { local: provider("local") },
      kernels: { workflow: { provider: "local" } },
      workflowSettings: defaultWorkflowSettings(),
      domainCatalog: buildOfflineDomainCatalog(),
      now: new Date(),
    });
    let cancelled = false;
    useStore.setState({
      freeFlowLaunchPrompt: {
        report,
        openaiRoutes: [
          {
            value: "local/m-1",
            label: "local / m-1",
            providerId: "local",
            providerName: "local",
            modelId: "m-1",
            kind: "openai-compatible",
          },
        ],
      },
      resolveFreeFlowLaunch: (r) => {
        if (r.kind === "cancelled") cancelled = true;
        useStore.setState({ freeFlowLaunchPrompt: null });
      },
    });
    render(<FreeFlowLaunchModal />);
    expect(screen.getByTestId("free-flow-launch-modal")).toBeTruthy();
    expect(screen.getByTestId("ff-check-plan")).toBeTruthy();
    expect(screen.getByTestId("ff-check-domain")).toBeTruthy();
    expect(screen.getByTestId("ff-check-roleCaps")).toBeTruthy();
    expect(screen.getByTestId("ff-check-jev")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ff-cancel"));
    expect(cancelled).toBe(true);
  });
});
