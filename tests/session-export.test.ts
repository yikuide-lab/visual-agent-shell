import { describe, expect, it } from "vitest";
import {
  collectSessionExportHtmlPayload,
  composeSessionExportMarkdown,
  composeSessionWorkflowExportMarkdown,
  type SessionExportSource,
} from "../src/renderer/session-export";

function workflowOnlySource(overrides?: Partial<SessionExportSource>): SessionExportSource {
  return {
    meta: {
      title: "工作流 · brain_dev",
      kernel: "workflow",
      cwd: "/tmp/brain_dev",
    },
    items: [],
    tools: {},
    toolOrder: [],
    workflow: {
      runOrder: ["run-1"],
      runs: {
        "run-1": {
          runId: "run-1",
          workflowName: "financial-analysis",
          status: "completed",
          order: ["intake", "conclude-report"],
          steps: {
            intake: {
              stepId: "intake",
              title: "收集",
              status: "succeeded",
              output: "原始素材很长很长——用于步骤产出回归。",
            },
            "conclude-report": {
              stepId: "conclude-report",
              title: "结论报告",
              status: "succeeded",
              // ≥40 字以满足 delivery 选取门槛
              output: JSON.stringify({
                text: "# 结论\n\n市场偏多，建议关注成交量。本段用于验收会话导出正文。",
                modelRoute: "gpt-test",
              }),
            },
          },
          params: { problem: "分析本周行情" },
        },
      },
    },
    ...overrides,
  };
}

describe("session-export", () => {
  it("workflow-only session markdown includes problem, delivery body, and other steps", () => {
    const md = composeSessionExportMarkdown(workflowOnlySource(), "now");
    expect(md).toContain("# 工作流 · brain_dev");
    expect(md).toContain("## 工作流 · financial-analysis");
    expect(md).toContain("### 问题");
    expect(md).toContain("分析本周行情");
    expect(md).toContain("### 交付 · 结论报告");
    expect(md).toContain("市场偏多，建议关注成交量");
    expect(md).toContain("### 步骤产出");
    expect(md).toContain("原始素材很长很长");
    // 回归：不能只剩标题元信息
    expect(md.length).toBeGreaterThan(200);
  });

  it("chat session markdown still exports user/assistant text", () => {
    const md = composeSessionExportMarkdown(
      {
        meta: { title: "闲聊", kernel: "pi", cwd: "/tmp" },
        items: [
          { kind: "user", text: "你好" },
          { kind: "assistant", text: "你好，有什么可以帮你？" },
        ],
        tools: { t1: { title: "read", status: "done" } },
        toolOrder: ["t1"],
      },
      "now",
    );
    expect(md).toContain("## 用户");
    expect(md).toContain("你好");
    expect(md).toContain("## 助手");
    expect(md).toContain("你好，有什么可以帮你？");
    expect(md).toContain("## 工具调用");
    expect(md).toContain("read [done]");
  });

  it("HTML payload embeds workflow markdown when items are empty", () => {
    const { items, toolLines } = collectSessionExportHtmlPayload(workflowOnlySource());
    expect(toolLines).toEqual([]);
    expect(items.length).toBe(1);
    expect(items[0]?.kind).toBe("assistant");
    if (items[0]?.kind === "assistant") {
      expect(items[0].text).toContain("分析本周行情");
      expect(items[0].text).toContain("市场偏多");
    }
  });

  it("composeSessionWorkflowExportMarkdown returns empty when no runs", () => {
    expect(
      composeSessionWorkflowExportMarkdown({ runOrder: [], runs: {} }),
    ).toBe("");
  });
});
