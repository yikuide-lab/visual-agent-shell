// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import { ensureKatex } from "../src/renderer/markdown";
import {
  composeWorkflowExportMarkdown,
  deriveReportTitle,
  exportWorkflowTextOutput,
  previewFromExport,
} from "../src/renderer/output-export";
import type { DesktopBridge } from "../src/shared/bridge";

vi.mock("../src/renderer/markdown-html-export", async () => {
  const actual = await vi.importActual<typeof import("../src/renderer/markdown-html-export")>(
    "../src/renderer/markdown-html-export",
  );
  return {
    ...actual,
    downloadTextFile: vi.fn(),
  };
});

describe("output-export", () => {
  beforeAll(async () => {
    await ensureKatex();
  });

  it("deriveReportTitle prefers markdown heading then first line", () => {
    expect(deriveReportTitle("## 季度复盘\n\n正文", "fb")).toBe("季度复盘");
    expect(deriveReportTitle("第一行问题描述\n第二行", "fb")).toBe("第一行问题描述");
    expect(deriveReportTitle("")).toBe("workflow-output");
    expect(deriveReportTitle(undefined, "fallback")).toBe("fallback");
    const long = `${"很长的问题标题".repeat(12)}结尾`;
    expect(deriveReportTitle(long).endsWith("…")).toBe(true);
    expect(deriveReportTitle(long).length).toBeLessThanOrEqual(61);
  });

  it("composeWorkflowExportMarkdown includes question and body sections", () => {
    const md = composeWorkflowExportMarkdown({
      title: "报告标题",
      question: "用户想了解什么？",
      body: "## 结论\n\n通过。",
    });
    expect(md).toContain("# 报告标题");
    expect(md).toContain("## 问题");
    expect(md).toContain("用户想了解什么？");
    expect(md).toContain("## 产出");
    expect(md).toContain("## 结论");
  });

  it("composeWorkflowExportMarkdown omits question section when empty", () => {
    const md = composeWorkflowExportMarkdown({
      title: "t",
      body: "only body",
    });
    expect(md).not.toContain("## 问题");
    expect(md).toContain("## 产出");
    expect(md).toContain("only body");
  });

  it("previewFromExport builds in-memory states for md/html", () => {
    const md = previewFromExport({
      format: "md",
      title: "t",
      markdown: "# hi",
      path: "/tmp/a.md",
    });
    expect(md).toEqual({
      kind: "markdown",
      title: "t",
      content: "# hi",
      path: "/tmp/a.md",
    });
    const html = previewFromExport({
      format: "html",
      title: "t",
      markdown: "# hi",
      html: "<html></html>",
      path: "/tmp/a.html",
    });
    expect(html?.kind).toBe("html");
    expect(html?.content).toContain("<html>");
  });

  it("exportWorkflowTextOutput embeds question and derives title", async () => {
    const exportSaveText = vi.fn(async (args: { content: string; defaultPath: string }) => ({
      ok: true as const,
      path: `/tmp/${args.defaultPath}`,
    }));
    const bridge = { exportSaveText } as unknown as DesktopBridge;
    const r = await exportWorkflowTextOutput({
      question: "## 调研任务\n\n请分析竞品",
      markdown: "交付正文段落",
      format: "md",
      bridge,
    });
    expect(r.ok).toBe(true);
    expect(exportSaveText).toHaveBeenCalled();
    const saved = exportSaveText.mock.calls[0]![0]!.content as string;
    expect(saved).toContain("# 调研任务");
    expect(saved).toContain("## 问题");
    expect(saved).toContain("请分析竞品");
    expect(saved).toContain("## 产出");
    expect(saved).toContain("交付正文段落");
    expect(exportSaveText.mock.calls[0]![0]!.defaultPath).toMatch(/调研任务/);
  });

  it("exportWorkflowTextOutput falls back to download for html without bridge", async () => {
    const { downloadTextFile } = await import("../src/renderer/markdown-html-export");
    const r = await exportWorkflowTextOutput({
      question: "短问题",
      markdown: "## Hello\n\nworld",
      format: "html",
      bridge: null,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.format).toBe("html");
      expect(r.preview?.kind).toBe("html");
      expect(r.preview?.title).toBe("短问题");
      expect(r.preview?.content).toMatch(/<!DOCTYPE html>/i);
      expect(r.preview?.content).toContain("短问题");
      expect(r.preview?.content).toContain("report-sheet");
      expect(r.preview?.content).toContain("--bg-0: #ffffff");
      expect(r.preview?.content).not.toContain("--bg-0: #0a0e14");
      expect(r.preview?.content).toContain("Hello");
    }
    expect(downloadTextFile).toHaveBeenCalled();
  });

  it("exportWorkflowTextOutput uses bridge.exportSaveText when available", async () => {
    const exportSaveText = vi.fn(async () => ({
      ok: true as const,
      path: "/tmp/out.md",
    }));
    const bridge = { exportSaveText } as unknown as DesktopBridge;
    const r = await exportWorkflowTextOutput({
      fallbackTitle: "delivery",
      markdown: "# x",
      format: "md",
      bridge,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.path).toBe("/tmp/out.md");
      expect(r.preview?.path).toBe("/tmp/out.md");
    }
    expect(exportSaveText).toHaveBeenCalledWith(
      expect.objectContaining({
        filters: [{ name: "Markdown", extensions: ["md"] }],
      }),
    );
    const content = exportSaveText.mock.calls[0]![0]!.content as string;
    expect(content).toContain("# delivery");
    expect(content).toContain("# x");
  });

  it("exportWorkflowTextOutput pdf requires bridge", async () => {
    const r = await exportWorkflowTextOutput({
      title: "delivery",
      markdown: "hi",
      format: "pdf",
      bridge: null,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/PDF/);
  });
});
