// @vitest-environment node
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPromptSubstMap,
  composePrompt,
  resolveSubstValue,
  substWorkflowText,
  buildPromptSubstRoots,
} from "../resources/workflow-engine/engine/prompt-subst.js";

const TEMPLATES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../resources/workflow-templates",
);

describe("prompt-subst", () => {
  it("用 prompt/problem 填充 $QUESTION / $PROBLEM / $PROMPT 别名", () => {
    const map = buildPromptSubstMap({ prompt: "茅台 2024 年收益率分布？" }, null);
    expect(map.QUESTION).toBe("茅台 2024 年收益率分布？");
    expect(map.PROBLEM).toBe("茅台 2024 年收益率分布？");
    expect(map.PROMPT).toBe("茅台 2024 年收益率分布？");
    expect(map.CONTEXT).toBe("");
    expect(map.ARTIFACTS).toBe("");

    const text = substWorkflowText(
      "输入：用户原始问题 = $QUESTION；可选背景 = $CONTEXT；可选材料清单 = $ARTIFACTS。",
      { prompt: "茅台 2024 年收益率分布？" },
      null,
    );
    expect(text).toContain("茅台 2024 年收益率分布？");
    expect(text).not.toContain("$QUESTION");
    expect(text).not.toContain("$CONTEXT");
    expect(text).not.toContain("$ARTIFACTS");
  });

  it("支持 {{param}}、$step-id 与 $step.field / .output 约定", () => {
    const composed = composePrompt(
      {
        prompt:
          "问题={{prompt}}\n上游=$intake\n规划=$data-plan\n结构=$review-structure.output\n修订=$revise.revised_document\n未声明=$UNKNOWN",
      },
      {
        params: { prompt: "hello" },
        stepOutputs: {
          intake: { problem_type: "empirical" },
          "data-plan": { sources: ["yahoo"] },
          "review-structure": { text: "结构问题 A", modelRoute: "x" },
          revise: { revised_document: "修订后正文", change_log: "改了标题" },
        },
      },
    );
    expect(composed).toContain("问题=hello");
    expect(composed).toContain('"problem_type": "empirical"');
    expect(composed).toContain("结构=结构问题 A");
    expect(composed).toContain("修订=修订后正文");
    expect(composed).toContain("$UNKNOWN");
  });

  it("task.inputs 占位符进入 ## Inputs 分区", () => {
    const composed = composePrompt(
      {
        inputs: {
          document: "$DOCUMENT",
          review_report: "$synthesize.output",
        },
      },
      {
        params: { DOCUMENT: "原文…" },
        stepOutputs: { synthesize: { text: "综合报告" } },
      },
    );
    expect(composed).toContain("## Inputs");
    expect(composed).toContain("原文…");
    expect(composed).toContain("综合报告");
    expect(composed).not.toContain("$DOCUMENT");
  });

  it("显式 CONTEXT/ARTIFACTS 不被空串覆盖", () => {
    const map = buildPromptSubstMap(
      { problem: "q", CONTEXT: "背景A", ARTIFACTS: "file.csv" },
      null,
    );
    expect(map.CONTEXT).toBe("背景A");
    expect(map.ARTIFACTS).toBe("file.csv");
  });

  it("脚本局部变量 $file 不被误替换", () => {
    const text = substWorkflowText(
      'file="out.md"\ncat > "$file" <<\'EOF\'\n$compose-doc\nEOF\n',
      {},
      { "compose-doc": { text: "# 建议书" } },
    );
    expect(text).toContain('"$file"');
    expect(text).toContain("# 建议书");
    expect(text).not.toContain("$compose-doc");
  });
});

describe("bundled workflow templates placeholder coverage", () => {
  /** 脚本局部变量 / 环境已由 shell 或其它机制提供，不要求进 subst roots */
  const SHELL_LOCAL_OK = new Set(["file", "lines", "ts"]);

  it("每个 $占位符都能被 params/step 约定解析或为已知可选空键", () => {
    const files = fs.readdirSync(TEMPLATES).filter((n) => n.endsWith(".yaml"));
    const unresolved: string[] = [];

    for (const file of files) {
      const yaml = fs.readFileSync(path.join(TEMPLATES, file), "utf8");
      const stepIds = [...yaml.matchAll(/^\s*-\s*id:\s*([A-Za-z0-9_-]+)/gm)].map((m) => m[1]);
      const placeholders = [...yaml.matchAll(/\$([A-Za-z_][\w.-]*)/g)].map((m) => m[1]);
      const mustache = [...yaml.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]);

      const fakeParams = {
        prompt: "sample-question",
        DOCUMENT: "doc.md",
        AUDIENCE: "engineers",
        STANDARDS: "ISO",
        BRANCH: "main",
        settledStepId: "plan",
        outcome: "ok",
        settleError: "",
        topologyJson: "{}",
      };
      const fakeOuts: Record<string, unknown> = {};
      for (const id of stepIds) {
        fakeOuts[id] = { text: `out:${id}`, output: `out:${id}`, revised_document: "rev", change_log: "log" };
      }
      const roots = buildPromptSubstRoots(fakeParams, fakeOuts);

      for (const key of [...placeholders, ...mustache]) {
        if (SHELL_LOCAL_OK.has(key)) continue;
        const value = resolveSubstValue(roots, key);
        if (value === undefined) unresolved.push(`${file}: $${key}`);
      }
    }

    expect(unresolved).toEqual([]);
  });
});
