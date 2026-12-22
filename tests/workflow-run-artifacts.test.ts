import { describe, expect, it } from "vitest";
import { extractWorkflowArtifacts } from "../src/shared/workflow-run-artifacts";

describe("extractWorkflowArtifacts", () => {
  it("从步骤 JSON 抽出文件列表、网址与结构化对象", () => {
    const artifacts = extractWorkflowArtifacts({
      order: ["write"],
      steps: {
        write: {
          status: "succeeded",
          output: JSON.stringify(
            {
              files: ["docs/report.md", "preview/index.html"],
              url: "https://example.com/out",
              summary: "ok",
            },
            null,
            2,
          ),
        },
      },
      shared: {},
    });
    expect(artifacts.some((a) => a.kind === "file" && a.value === "docs/report.md")).toBe(true);
    expect(artifacts.some((a) => a.kind === "file" && a.value === "preview/index.html")).toBe(true);
    expect(artifacts.some((a) => a.kind === "url" && a.value === "https://example.com/out")).toBe(true);
    const json = artifacts.find((a) => a.kind === "json" && a.source === "write");
    expect(json?.data).toMatchObject({ summary: "ok" });
  });

  it("从纯文本与 shared 抽出路径和链接", () => {
    const artifacts = extractWorkflowArtifacts({
      order: ["note"],
      steps: {
        note: {
          output: "写到 ./out/notes.md 见 http://127.0.0.1:8787/ui",
        },
      },
      shared: { report_path: "artifacts/board.html" },
    });
    expect(artifacts.some((a) => a.kind === "file" && a.value === "./out/notes.md")).toBe(true);
    expect(artifacts.some((a) => a.kind === "url" && a.value.includes("127.0.0.1"))).toBe(true);
    expect(artifacts.some((a) => a.kind === "file" && a.value === "artifacts/board.html")).toBe(true);
  });
});
