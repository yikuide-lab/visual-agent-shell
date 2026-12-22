import { describe, expect, it } from "vitest";
import {
  canStartAssistRun,
  countRunningAssistSessions,
  lastUnansweredQuestion,
  nextStudyAssistTitle,
  pickStudyAssistKernel,
  STUDY_ASSIST_MAX_RUNNING,
} from "../src/shared/study-assist-sessions";

const sr = { assistSessionIds: ["a", "b", "c", "d", "e"] };
const busy = (...ids: string[]) =>
  Object.fromEntries(["a", "b", "c", "d", "e", "x"].map((id) => [id, { busy: ids.includes(id) }]));

describe("并发上限", () => {
  it("统计只算助读会话，且可排除自己", () => {
    expect(countRunningAssistSessions(sr, busy("a", "b", "x"))).toBe(2); // x 不是助读会话
    expect(countRunningAssistSessions(sr, busy("a", "b"), "a")).toBe(1);
    expect(countRunningAssistSessions(null, busy("a"))).toBe(0);
  });
  it("最多 4 个同时运行；第 5 个被拒", () => {
    expect(STUDY_ASSIST_MAX_RUNNING).toBe(4);
    const four = busy("a", "b", "c", "d");
    expect(canStartAssistRun(sr, four, "e")).toBe(false);
    expect(canStartAssistRun(sr, busy("a", "b", "c"), "e")).toBe(true);
  });
  it("已在运行的会话再发问题：进队列，不占新名额", () => {
    expect(canStartAssistRun(sr, busy("a", "b", "c", "d"), "a")).toBe(true);
  });
  it("未注册为助读会话的 id 也按其他会话数判断", () => {
    expect(canStartAssistRun(sr, busy("a", "b", "c", "d"), "x")).toBe(false);
  });
});

describe("lastUnansweredQuestion（重启后可重试、不自动重发）", () => {
  const u = (text: string) => ({ kind: "user" as const, text });
  const a = (text: string) => ({ kind: "assistant" as const, text });
  const th = (text: string) => ({ kind: "thought" as const, text });
  it("最后一问没有回答 → 返回问题", () => {
    expect(lastUnansweredQuestion({ busy: false, items: [u("q1"), a("r1"), u("q2")] })).toBe("q2");
    expect(lastUnansweredQuestion({ busy: false, items: [u("q2"), th("思考中")] })).toBe("q2");
    expect(lastUnansweredQuestion({ busy: false, items: [u("q2"), a("   ")] })).toBe("q2");
  });
  it("已回答 / 运行中 / 空会话 → null", () => {
    expect(lastUnansweredQuestion({ busy: false, items: [u("q"), a("r")] })).toBeNull();
    expect(lastUnansweredQuestion({ busy: true, items: [u("q")] })).toBeNull();
    expect(lastUnansweredQuestion({ busy: false, items: [] })).toBeNull();
    expect(lastUnansweredQuestion({ busy: false, items: [u("  ")] })).toBeNull();
  });
});

describe("标题与内核", () => {
  it("重名加序号", () => {
    expect(nextStudyAssistTitle("论文A", [])).toBe("研读 · 论文A");
    expect(nextStudyAssistTitle("论文A", ["研读 · 论文A"])).toBe("研读 · 论文A (2)");
    expect(nextStudyAssistTitle("论文A", ["研读 · 论文A", "研读 · 论文A (2)"])).toBe("研读 · 论文A (3)");
    expect(nextStudyAssistTitle("  ", [])).toBe("研读 · 文献");
  });
  it("内核选择顺序", () => {
    const ks = [
      { kernel: "workflow", available: true },
      { kernel: "llm", available: false },
      { kernel: "claude", available: true },
      { kernel: "pi", available: true },
    ];
    expect(pickStudyAssistKernel("pi", ks)).toBe("pi");
    expect(pickStudyAssistKernel("llm", ks)).toBe("claude"); // 默认不可用 → 第一个可用非 workflow
    expect(pickStudyAssistKernel("workflow", ks)).toBe("claude");
    expect(pickStudyAssistKernel(undefined, [{ kernel: "workflow", available: true }])).toBe("workflow");
    expect(pickStudyAssistKernel(undefined, [])).toBe("llm");
  });
});
