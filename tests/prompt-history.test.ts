import { describe, expect, it } from "vitest";
import { collectSessionPromptHistory } from "../src/renderer/prompt-history";
import { emptySession } from "../src/renderer/store";

describe("collectSessionPromptHistory", () => {
  it("合并 session user + localSent，避免尾部重复", () => {
    const s = emptySession("s1");
    s.items.push({ kind: "user", text: "一问", ts: 1 });
    s.items.push({ kind: "assistant", text: "答", ts: 2 });
    expect(collectSessionPromptHistory(s, ["一问", "二问"])).toEqual(["一问", "二问"]);
  });

  it("补上仅存在于 workflow run 的提问", () => {
    const s = emptySession("s2");
    s.workflow = {
      runs: {
        r1: {
          runId: "r1",
          workflowName: "demo",
          status: "running",
          startedAt: 100,
          params: { prompt: "评审当前项目" },
        } as never,
      },
      runOrder: ["r1"],
    } as never;
    expect(collectSessionPromptHistory(s)).toEqual(["评审当前项目"]);
  });
});
