// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { KernelSelect } from "../src/renderer/components/KernelSelect";
import { useStore } from "../src/renderer/store";
import type { KernelAvailability, KernelId } from "../src/shared/protocol";

/** 内核单行胶囊下拉（触发器胶囊卡片 + 弹层胶囊列表）。 */

function kernel(kernel: string, label: string, available: boolean, protocol: KernelAvailability["protocol"] = "acp"): KernelAvailability {
  return { kernel: kernel as KernelId, label, protocol, available, defaultCommand: kernel };
}

function seedKernels(): void {
  useStore.setState({
    kernels: [
      kernel("llm", "直连模型", true, "builtin"),
      kernel("kimi", "Kimi CLI", true),
      kernel("claude", "Claude Code", true, "claude-stream"),
      kernel("pi", "pi", false, "pi-rpc"),
    ],
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("KernelSelect", () => {
  it("触发器展示选中内核胶囊（名称 + 协议徽标）；未在列表的值兜底显示", () => {
    seedKernels();
    const { rerender } = render(<KernelSelect value="kimi" onChange={() => {}} />);
    expect(screen.getByRole("button", { name: /Kimi CLI/ })).toBeTruthy();
    expect(screen.getByText("ACP")).toBeTruthy();

    rerender(<KernelSelect value={"custom:ghost" as KernelId} onChange={() => {}} />);
    expect(screen.getByText("custom:ghost")).toBeTruthy(); // 兜底：探测列表外的值
  });

  it("点开弹层：可用内核可回调，未安装项点击显示安装提示且不回调", () => {
    seedKernels();
    const onChange = vi.fn();
    render(<KernelSelect value="llm" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /直连模型/ }));

    const menu = screen.getByRole("listbox");
    expect(menu).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: /Kimi CLI/ }));
    expect(onChange).toHaveBeenCalledWith("kimi");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /直连模型/ }));
    onChange.mockClear();
    const pi = screen.getByRole("option", { name: /pi/ }) as HTMLButtonElement;
    expect(pi.disabled).toBe(false);
    fireEvent.click(pi);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("kernel-install-hint").textContent).toContain("npm install -g");
  });

  it("Esc 关闭；键盘 Enter 选中焦点项", () => {
    seedKernels();
    const onChange = vi.fn();
    render(<KernelSelect value="llm" onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: /直连模型/ });
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toBeTruthy();

    // 排序后首个可用为 llm
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("llm");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("disabled 时不展开", () => {
    seedKernels();
    render(<KernelSelect value="llm" onChange={() => {}} disabled />);
    fireEvent.click(screen.getByRole("button", { name: /直连模型/ }));
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
