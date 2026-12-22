// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  buildReviewTaskRunParams,
  buildReviewTaskSeedPatch,
  detectReviewIntent,
  isReviewTaskKernelCandidate,
  seedlessYamlForReviewPrompt,
} from "../src/shared/workflow-review-intent";

describe("detectReviewIntent", () => {
  it("命中 review当前项目", () => {
    const r = detectReviewIntent("review当前项目");
    expect(r.matched).toBe(true);
    if (r.matched) {
      expect(r.kind).toBe("review");
      expect(r.prompt).toBe("review当前项目");
    }
  });

  it("命中带路径的 review", () => {
    const r = detectReviewIntent("review /tmp/notes.md");
    expect(r.matched).toBe(true);
    if (r.matched) {
      expect(r.target).toBe("/tmp/notes.md");
    }
  });

  it("命中中文检查/探索", () => {
    expect(detectReviewIntent("检查 src/main.ts").matched).toBe(true);
    expect(detectReviewIntent("探索整个代码库").matched).toBe(true);
    const inspect = detectReviewIntent("检查 foo.md");
    expect(inspect.matched && inspect.kind).toBe("inspect");
  });

  it("忽略 YAML 与无关 NL", () => {
    expect(detectReviewIntent("apiVersion: workflow-wise/v1\nkind: Workflow").matched).toBe(false);
    expect(detectReviewIntent("帮我写个 hello world").matched).toBe(false);
    expect(detectReviewIntent("").matched).toBe(false);
  });
});

describe("review task builders", () => {
  it("seedless YAML 含无种子 knobs", () => {
    const yaml = seedlessYamlForReviewPrompt("review当前项目");
    expect(yaml).toContain("vas-dynamic: seedless");
    expect(yaml).toContain("steps: []");
    expect(yaml).toContain("seedless: true");
  });

  it("seed patch 带 kernel/model 的 task 步", () => {
    const patch = buildReviewTaskSeedPatch({
      kernel: "pi",
      model: "openai/gpt-4.1",
      prompt: "review当前项目",
      target: ".",
    });
    expect(patch.add).toHaveLength(1);
    expect(patch.add[0]).toMatchObject({
      id: "review-task",
      type: "task",
      kernel: "pi",
      model: "openai/gpt-4.1",
      inputs: expect.objectContaining({
        kernel: "pi",
        review: true,
        permissionPolicy: "readonly",
      }),
    });
  });

  it("评审任务默认 readonly，可显式 auto", () => {
    const readonly = buildReviewTaskSeedPatch({ kernel: "pi", prompt: "review" });
    expect(readonly.add[0]?.inputs).toMatchObject({ permissionPolicy: "readonly" });
    expect(buildReviewTaskRunParams({ kernel: "pi", prompt: "review" }).reviewTask).toMatchObject({
      permissionPolicy: "readonly",
    });
    const auto = buildReviewTaskSeedPatch({
      kernel: "pi",
      prompt: "review",
      permissionPolicy: "auto",
    });
    expect(auto.add[0]?.inputs).toMatchObject({ permissionPolicy: "auto" });
  });

  it("run params 含 reviewTask", () => {
    const params = buildReviewTaskRunParams({
      kernel: "claude",
      prompt: "review /path/a.md",
      target: "/path/a.md",
    });
    expect(params.reviewTask).toMatchObject({
      kernel: "claude",
      prompt: "review /path/a.md",
      target: "/path/a.md",
      id: "review-task",
    });
    expect(params.problem).toBe("review /path/a.md");
  });

  it("kernel 候选过滤", () => {
    expect(isReviewTaskKernelCandidate("pi")).toBe(true);
    expect(isReviewTaskKernelCandidate("workflow")).toBe(false);
    expect(isReviewTaskKernelCandidate("llm")).toBe(false);
    expect(isReviewTaskKernelCandidate("workflow")).toBe(false);
  });
});
