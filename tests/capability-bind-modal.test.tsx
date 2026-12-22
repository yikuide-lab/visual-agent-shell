// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CapabilityBindModal } from "../src/renderer/components/CapabilityBindModal";
import { useStore } from "../src/renderer/store";
import type { WorkflowCapabilityBinding } from "../src/shared/workflow-settings";

describe("CapabilityBindModal", () => {
  beforeEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useStore.setState({ capabilityBindPrompt: null });
  });
  afterEach(() => cleanup());

  it("确认写回 {capability, difficulty, models[]}", () => {
    const resolveBind = vi.fn();
    useStore.setState({
      resolveCapabilityBind: resolveBind,
      capabilityBindPrompt: {
        capabilities: ["coding"],
        routes: [
          {
            value: "p/a",
            label: "p / a",
            providerId: "p",
            providerName: "Prov",
            modelId: "a",
            kind: "openai-compatible",
          },
          {
            value: "p/b",
            label: "p / b",
            providerId: "p",
            providerName: "Prov",
            modelId: "b",
            kind: "openai-compatible",
          },
        ],
        defaults: { coding: "p/a" },
        suggestions: {},
      },
    });

    render(<CapabilityBindModal />);
    expect(screen.getByTestId("bind-cap-coding")).toBeTruthy();

    fireEvent.change(screen.getByTestId("bind-difficulty-coding"), {
      target: { value: "hard" },
    });
    fireEvent.click(screen.getByTestId("wf-binding-model-add"));
    // 第二候选自动挑未使用的 p/b
    fireEvent.click(screen.getByTestId("wf-bind-confirm"));

    expect(resolveBind).toHaveBeenCalledTimes(1);
    const result = resolveBind.mock.calls[0]?.[0] as {
      kind: string;
      bindings: WorkflowCapabilityBinding[];
    };
    expect(result.kind).toBe("confirmed");
    expect(result.bindings).toEqual([
      {
        capability: "coding",
        difficulty: "hard",
        models: ["p/a", "p/b"],
      },
    ]);
  });
});
