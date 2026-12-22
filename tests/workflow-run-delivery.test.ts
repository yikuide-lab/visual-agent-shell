import { describe, expect, it } from "vitest";
import {
  buildWorkflowDelivery,
  buildWorkflowFollowUps,
  buildWorkflowFollowUpYaml,
  composeWorkflowFollowUpPrompt,
  formatWorkflowDeliveryMarkdown,
  inferWorkflowFollowUpCapability,
  pickDeliveryStep,
  shouldExportWorkflowAnalysisReport,
  workflowAnalysisReportNoteName,
} from "../src/shared/workflow-run-delivery";
import { finalizeStaleWorkflowRun, type WorkflowRunView } from "../src/renderer/store";

describe("workflow-run-delivery", () => {
  it("优先选取 conclude-report 而非 fact-check", () => {
    const steps = {
      intake: { status: "succeeded", output: "short" },
      "conclude-report": {
        status: "succeeded",
        output: '{"conclusions":["a"],"open_questions":["还需哪些数据？"]}\n\n## 摘要\n核心结论已定。',
      },
      "fact-check": { status: "succeeded", output: "核查通过，细节很多……".repeat(5) },
    };
    const hit = pickDeliveryStep(["intake", "conclude-report", "fact-check"], steps);
    expect(hit?.stepId).toBe("conclude-report");
    const d = buildWorkflowDelivery({ order: ["intake", "conclude-report", "fact-check"], steps });
    expect(d?.stepId).toBe("conclude-report");
    expect(d?.jsonSummary).toMatchObject({ conclusions: ["a"] });
    expect(d?.text).toContain("核心结论");
  });

  it("无汇总节点时回落末条长输出", () => {
    const steps = {
      a: { status: "succeeded", output: "x".repeat(20) },
      b: { status: "succeeded", output: "y".repeat(80), stepType: "llm" },
    };
    expect(pickDeliveryStep(["a", "b"], steps)?.stepId).toBe("b");
  });

  it("follow-ups 吸收 open_questions 并补足到 3 条", () => {
    const delivery = buildWorkflowDelivery({
      order: ["conclude-report"],
      steps: {
        "conclude-report": {
          status: "succeeded",
          output: JSON.stringify({
            open_questions: ["滚动窗口是否稳健？", "是否需要另选基准？"],
          }),
        },
      },
    });
    const qs = buildWorkflowFollowUps({
      problem: "茅台估值分布",
      delivery,
      status: "completed",
    });
    expect(qs.length).toBe(3);
    expect(qs[0]).toContain("滚动窗口");
  });

  it("inferFollowUpCapability：优先交付步骤 capability，否则分析类名 → analysis", () => {
    expect(
      inferWorkflowFollowUpCapability({
        workflowName: "financial-question-analysis",
        order: ["a", "conclude-report"],
        steps: {
          a: { capability: "coding" },
          "conclude-report": { capability: "writing" },
        },
        deliveryStepId: "conclude-report",
      }),
    ).toBe("writing");
    expect(
      inferWorkflowFollowUpCapability({
        workflowName: "financial-question-analysis",
        order: ["intake"],
        steps: { intake: {} },
      }),
    ).toBe("analysis");
  });

  it("buildWorkflowFollowUpYaml 声明 capability 且无钉死 model", () => {
    const yaml = buildWorkflowFollowUpYaml("analysis");
    expect(yaml).toContain("capability: analysis");
    expect(yaml).toContain("follow-up-answer");
    expect(yaml).toContain("$QUESTION");
    expect(yaml).not.toMatch(/^\s*model:/m);
  });

  it("composeWorkflowFollowUpPrompt 注入报告路径与交付正文", () => {
    const delivery = buildWorkflowDelivery({
      order: ["conclude-report"],
      steps: {
        "conclude-report": {
          status: "succeeded",
          output:
            '{"conclusions":["估值偏高"],"confidence":0.4}\n\n## 摘要\n核心结论：当前估值偏高，需验证滚动窗口稳健性。',
        },
      },
    });
    expect(delivery).toBeTruthy();
    const prompt = composeWorkflowFollowUpPrompt({
      question: "基于上轮交付结论，指出置信度最低的三条判断，并说明如何验证",
      reportPath: ".vca/notes/wf-financial-question-analysis-r1.md",
      delivery,
      workflowName: "financial-question-analysis",
      problem: "茅台估值",
    });
    expect(prompt).toContain("指出置信度最低");
    expect(prompt).toContain("不要声称缺少文档");
    expect(prompt).toContain(".vca/notes/wf-financial-question-analysis-r1.md");
    expect(prompt).toContain("茅台估值");
    expect(prompt).toContain("估值偏高");
    expect(prompt).toContain("```json");
  });

  it("financial-question-analysis 应导出 Markdown 报告", () => {
    expect(
      shouldExportWorkflowAnalysisReport({
        workflowName: "financial-question-analysis",
        order: ["conclude-report"],
        steps: {
          "conclude-report": {
            status: "succeeded",
            output: `${"x".repeat(50)}\n\n## 结论\nok`,
          },
        },
        status: "completed",
      }),
    ).toBe(true);
    const name = workflowAnalysisReportNoteName("financial-question-analysis", "run-abc123");
    expect(name).toMatch(/^wf-financial-question-analysis-.*\.md$/);
    expect(name.length).toBeLessThanOrEqual(83);
  });

  it("LLM 包装 {text, modelRoute} 抽出 Markdown 正文，不把 JSON 整包写入", () => {
    const mdBody = "# 分析线 C｜分布与状态特征\n\n结论：实证暂停。";
    const envelope = JSON.stringify({
      text: mdBody,
      modelRoute: "builtin:opencode-go-messages/glm-5.3",
    });
    const delivery = buildWorkflowDelivery({
      order: ["trading-strategy-analyst"],
      steps: {
        "trading-strategy-analyst": {
          status: "succeeded",
          title: "trading-strategy-analyst",
          output: `${envelope}\n\n${envelope}`,
        },
      },
    });
    expect(delivery?.text).toBe(mdBody);
    expect(delivery?.jsonSummary).toBeUndefined();
    expect(delivery?.modelRoute).toBe("builtin:opencode-go-messages/glm-5.3");
    const md = formatWorkflowDeliveryMarkdown({
      workflowName: "financial-question-analysis",
      runId: "run-1791358239553-d48346b4",
      problem: "如何评估均值回归策略是否匹配K线波动",
      delivery: delivery!,
      status: "completed",
    });
    expect(md).toContain("# 分析线 C｜分布与状态特征");
    expect(md).toContain("结论：实证暂停。");
    expect(md).not.toContain("```json");
    expect(md).not.toContain('"modelRoute"');
    expect(md).toContain("builtin:opencode-go-messages/glm-5.3");
  });

  it("formatWorkflowDeliveryMarkdown 含问题与 JSON", () => {
    const delivery = buildWorkflowDelivery({
      order: ["conclude-report"],
      steps: {
        "conclude-report": {
          status: "succeeded",
          output:
            '{"conclusions":["a"]}\n\n## 摘要\n核心结论已定，正文用于满足交付长度门槛。',
        },
      },
    });
    expect(delivery).toBeTruthy();
    const md = formatWorkflowDeliveryMarkdown({
      workflowName: "financial-question-analysis",
      runId: "r1",
      problem: "茅台估值",
      delivery: delivery!,
      status: "completed",
    });
    expect(md).toContain("# financial-question-analysis");
    expect(md).toContain("茅台估值");
    expect(md).toContain("```json");
    expect(md).toContain("核心结论");
  });
});

describe("finalizeStaleWorkflowRun", () => {
  const base = (): WorkflowRunView => ({
    runId: "r1",
    workflowName: "financial-question-analysis",
    status: "running",
    steps: {
      intake: { stepId: "intake", status: "succeeded" },
      "analyze-strategy": { stepId: "analyze-strategy", status: "running" },
    },
    order: ["intake", "analyze-strategy"],
    shared: {},
    sharedUpdates: 0,
    startedAt: 1,
  });

  it("归档中途 running → cancelled，步骤收尾", () => {
    const next = finalizeStaleWorkflowRun(base());
    expect(next.status).toBe("cancelled");
    expect(next.steps["analyze-strategy"]?.status).toBe("cancelled");
  });

  it("全部成功但 run 仍 running → completed", () => {
    const run = base();
    run.steps["analyze-strategy"] = { stepId: "analyze-strategy", status: "succeeded" };
    expect(finalizeStaleWorkflowRun(run).status).toBe("completed");
  });

  it("有失败且无 live 步骤 → failed", () => {
    const run = base();
    run.steps["analyze-strategy"] = { stepId: "analyze-strategy", status: "failed" };
    expect(finalizeStaleWorkflowRun(run).status).toBe("failed");
  });
});
