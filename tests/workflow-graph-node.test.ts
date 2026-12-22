import { describe, expect, it } from "vitest";
import {
  buildGraphNodeCopy,
  graphTypeMeta,
  splitModelRoute,
  truncateGraphLabel,
} from "../src/shared/workflow-graph-node";

describe("workflow-graph-node", () => {
  it("拆分 provider/model 与长路径路由", () => {
    expect(splitModelRoute("zai-coding-cn/glm-5.3")).toEqual({
      provider: "zai-coding-cn",
      model: "glm-5.3",
    });
    expect(splitModelRoute("builtin:opencode-go-messages/glm-5.3")).toEqual({
      provider: "opencode-go-messages",
      model: "glm-5.3",
    });
    expect(splitModelRoute("fireworks/accounts/fireworks/models/qwen3p8-max")).toEqual({
      provider: "fireworks",
      model: "qwen3p8-max",
    });
  });

  it("LLM 节点展示模型名 + provider 徽章", () => {
    const copy = buildGraphNodeCopy({
      id: "intake",
      type: "llm",
      capability: "analysis",
      modelRoute: "zai-coding-cn/glm-5.3-flash",
    });
    expect(copy.meta.className).toBe("type-llm");
    expect(copy.subtitle).toContain("glm-5.3");
    expect(copy.provider).toBe("zai-coding-cn");
    expect(copy.tip).toContain("zai-coding-cn/glm-5.3-flash");
  });

  it("无路由时回退 capability / 类型标签", () => {
    expect(buildGraphNodeCopy({ id: "plan", type: "llm", capability: "analysis" }).subtitle).toBe(
      "analysis",
    );
    expect(buildGraphNodeCopy({ id: "lint", type: "script" }).subtitle).toBe("脚本");
    expect(graphTypeMeta("approval").badge).toBe("A");
    expect(truncateGraphLabel("abcdefghijklmnop", 8)).toBe("abcdefg…");
  });

  it("task 有 kernel 时副标题显示内核 id", () => {
    const copy = buildGraphNodeCopy({
      id: "coder",
      type: "task",
      capability: "coding",
      kernel: "cursor",
    });
    expect(copy.subtitle).toBe("cursor");
    expect(copy.tip).toContain("kernel:cursor");
  });
});
