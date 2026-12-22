/**
 * 会话导出（MD / HTML 共用）：聊天 items + 工具 + 工作流 Run 正文。
 * 工作流内容在 session.workflow.runs，不在 items——顶栏导出若只扫 items 会只剩标题。
 */

import {
  buildWorkflowDelivery,
  type DeliveryStepView,
} from "../shared/workflow-run-delivery";
import { resolveWorkflowUserPrompt } from "../shared/workflow-run-problem";
import type { SessionExportItem } from "./markdown-html-export";

export type SessionExportChatItem = {
  kind: "user" | "assistant" | "thought";
  text: string;
};

export type SessionExportStep = DeliveryStepView & {
  error?: string;
};

export type SessionExportRun = {
  runId: string;
  workflowName?: string;
  status: string;
  error?: string;
  order: string[];
  steps: Record<string, SessionExportStep>;
  params?: Record<string, unknown>;
};

export type SessionExportSource = {
  meta: { title: string; kernel: string; cwd: string };
  items: SessionExportChatItem[];
  tools: Record<string, { title: string; status: string }>;
  toolOrder: string[];
  workflow?: {
    runOrder: string[];
    runs: Record<string, SessionExportRun>;
  };
};

/** 聊天消息 → HTML 导出条目。 */
export function collectSessionExportChatItems(
  items: SessionExportChatItem[],
): SessionExportItem[] {
  return items.map((it) => {
    if (it.kind === "user") return { kind: "user" as const, text: it.text };
    if (it.kind === "assistant") return { kind: "assistant" as const, text: it.text };
    return { kind: "thought" as const, text: it.text };
  });
}

export function collectSessionExportToolLines(source: SessionExportSource): string[] {
  const lines: string[] = [];
  for (const id of source.toolOrder) {
    const t = source.tools[id];
    if (t) lines.push(`${t.title} [${t.status}]`);
  }
  return lines;
}

/**
 * 将工作流各 Run 格式化为 Markdown（问题 / 交付 / 全部步骤产出）。
 * 无 Run 时返回空串。
 */
export function composeSessionWorkflowExportMarkdown(
  workflow: NonNullable<SessionExportSource["workflow"]>,
): string {
  const parts: string[] = [];
  for (const runId of workflow.runOrder) {
    const run = workflow.runs[runId];
    if (!run) continue;
    const name = run.workflowName?.trim() || runId;
    parts.push(`## 工作流 · ${name}`, "");
    parts.push(`- Run: \`${runId}\``);
    parts.push(`- 状态: ${run.status}`);
    if (run.error?.trim()) parts.push(`- 错误: ${run.error.trim()}`);

    const problem = resolveWorkflowUserPrompt(undefined, run.params);
    if (problem) {
      parts.push("", "### 问题", "", problem);
    }

    const delivery = buildWorkflowDelivery({
      order: run.order,
      steps: run.steps,
      workflowName: run.workflowName,
    });
    if (delivery) {
      parts.push("", `### 交付 · ${delivery.title}`, "");
      const body = delivery.text.trim();
      if (body) parts.push(body);
      if (delivery.jsonSummary != null) {
        parts.push(
          "",
          "```json",
          JSON.stringify(delivery.jsonSummary, null, 2),
          "```",
        );
      }
      if (!delivery.unifyOutput && delivery.modelRoute?.trim()) {
        parts.push("", `- 模型: \`${delivery.modelRoute.trim()}\``);
      }
    }

    const stepBlocks: string[] = [];
    for (const stepId of run.order) {
      const step = run.steps[stepId];
      if (!step) continue;
      const out = step.output?.trim();
      const err = step.error?.trim();
      if (!out && !err) continue;
      // 交付步已展开清洗正文时跳过原文，避免重复；无交付时仍导出全部步骤
      if (delivery && stepId === delivery.stepId && out) continue;
      const title = step.title?.trim() || stepId;
      stepBlocks.push(`#### ${title} (\`${stepId}\`)`, "");
      if (err) stepBlocks.push(`错误: ${err}`, "");
      if (out) stepBlocks.push(out, "");
    }
    if (stepBlocks.length > 0) {
      parts.push("", "### 步骤产出", "", ...stepBlocks);
    }
    parts.push("");
  }
  return parts.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 完整会话 Markdown：标题元信息 + 聊天 + 工具 + 工作流。 */
export function composeSessionExportMarkdown(
  source: SessionExportSource,
  exportedAt: string = new Date().toLocaleString(),
): string {
  const lines: string[] = [
    `# ${source.meta.title}`,
    "",
    `- 内核：${source.meta.kernel}`,
    `- 目录：${source.meta.cwd}`,
    `- 导出时间：${exportedAt}`,
    "",
  ];

  for (const it of source.items) {
    if (it.kind === "user") lines.push("## 用户", "", it.text, "");
    else if (it.kind === "assistant") lines.push("## 助手", "", it.text, "");
    else lines.push("<details><summary>思考过程</summary>", "", it.text, "", "</details>", "");
  }

  const toolLines = collectSessionExportToolLines(source);
  if (toolLines.length > 0) {
    lines.push("## 工具调用", "");
    for (const line of toolLines) lines.push(`- \`${line.replace(/`/g, "'")}\``);
    lines.push("");
  }

  if (source.workflow && source.workflow.runOrder.length > 0) {
    const wfMd = composeSessionWorkflowExportMarkdown(source.workflow);
    if (wfMd) lines.push(wfMd, "");
  }

  return lines.join("\n");
}

/**
 * HTML 导出用：聊天条目 + 可选「工作流」markdown 块（作为 assistant 段渲染）。
 */
export function collectSessionExportHtmlPayload(source: SessionExportSource): {
  items: SessionExportItem[];
  toolLines: string[];
} {
  const items = collectSessionExportChatItems(source.items);
  if (source.workflow && source.workflow.runOrder.length > 0) {
    const wfMd = composeSessionWorkflowExportMarkdown(source.workflow);
    if (wfMd.trim()) {
      // 去掉各 Run 的 ## 标题层级冲突：整块作为助手正文渲染
      items.push({ kind: "assistant", text: wfMd });
    }
  }
  return { items, toolLines: collectSessionExportToolLines(source) };
}
