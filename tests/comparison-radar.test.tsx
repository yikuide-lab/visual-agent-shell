// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import {
  ComparisonPanel,
  ComparisonRadar,
  ComparisonBars,
  HARNESS_DATA,
  DIMENSIONS,
  TOOL_COLORS,
} from "../src/renderer/components/ComparisonRadar";

/** 各维度对比图：雷达图 + 柱状图渲染与交互。 */

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ComparisonRadar（雷达图）", () => {
  it("渲染 SVG + 轴标签 + 数据多边形 + 图例", () => {
    const tools = [
      { name: "Claude Code", color: "#4d8dff", scores: HARNESS_DATA["Claude Code"] },
      { name: "Visual Agent Shell", color: "#22c55e", scores: HARNESS_DATA["Visual Agent Shell"] },
    ];
    render(<ComparisonRadar tools={tools} />);
    const svg = screen.getByRole("img", { name: "各维度雷达图" });
    expect(svg).toBeTruthy();
    // 轴标签
    for (const d of DIMENSIONS) {
      expect(screen.getByText(d.label)).toBeTruthy();
    }
    // 图例
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Visual Agent Shell")).toBeTruthy();
    // SVG 内有多边形（数据层）
    expect(svg.querySelectorAll("polygon").length).toBeGreaterThan(2);
  });

  it("空工具列表不渲染", () => {
    const { container } = render(<ComparisonRadar tools={[]} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("ComparisonBars（柱状图）", () => {
  it("渲染标题 + 刻度 + 条形 + 分值", () => {
    const tools = [
      { name: "Claude Code", color: "#4d8dff", scores: HARNESS_DATA["Claude Code"] },
      { name: "Visual Agent Shell", color: "#22c55e", scores: HARNESS_DATA["Visual Agent Shell"] },
    ];
    render(<ComparisonBars tools={tools} dimension="rollback" />);
    expect(screen.getByText("回滚/检查点")).toBeTruthy();
    const svg = screen.getByRole("img", { name: "回滚/检查点对比" });
    expect(svg.querySelectorAll("rect").length).toBe(4); // 2 背景 + 2 数据条
  });
});

describe("ComparisonPanel（主容器）", () => {
  it("默认选中 Claude Code + Visual Agent Shell + Qoder，雷达图模式", () => {
    render(<ComparisonPanel />);
    expect(screen.getByRole("img", { name: "各维度雷达图" })).toBeTruthy();
    // 图例中有这三个工具
    expect(screen.getByText("Claude Code", { selector: ".comparison-legend-item" })).toBeTruthy();
    expect(screen.getByText("Visual Agent Shell", { selector: ".comparison-legend-item" })).toBeTruthy();
  });

  it("切换到柱状图模式显示维度选择器", () => {
    render(<ComparisonPanel />);
    fireEvent.click(screen.getByTitle("柱状图"));
    expect(screen.getByRole("img", { name: /对比/ })).toBeTruthy();
    // 维度下拉存在
    const select = document.querySelector(".comparison-view-switch select") as HTMLSelectElement;
    expect(select).toBeTruthy();
  });

  it("取消所有工具后雷达图消失", () => {
    render(<ComparisonPanel />);
    // 依次取消三个默认选中（用 toggle 按钮选择器避免与图例文字重复匹配）
    for (const name of ["Claude Code", "Visual Agent Shell", "Qoder"]) {
      fireEvent.click(screen.getByText(name, { selector: ".comparison-toggle" }));
    }
    expect(screen.queryByRole("img", { name: "各维度雷达图" })).toBeNull();
  });

  it("数据完整性：7 工具 × 8 维度全部有值（1-5）", () => {
    for (const [name, scores] of Object.entries(HARNESS_DATA)) {
      for (const d of DIMENSIONS) {
        const v = scores[d.key];
        expect(v).toBeGreaterThanOrEqual(1);
        expect(v).toBeLessThanOrEqual(5);
      }
      expect(TOOL_COLORS[name]).toBeTruthy();
    }
  });
});
