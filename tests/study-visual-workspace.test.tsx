// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StudyReaderWorkspace } from "../src/renderer/components/study/StudyReaderWorkspace";
import { useStore } from "../src/renderer/store";
import { resetStudyKvForTests } from "../src/shared/study-kv";
import type { DesktopBridge } from "../src/shared/bridge";
import type { StudyVisualRequest } from "../src/shared/study-visual";

const MD = [
  "# Sample Paper",
  "",
  "<!-- page 1 -->",
  "",
  "The method reduces error on the benchmark.",
  "",
  "<!-- page 2 -->",
  "",
  "We define alpha as the learning rate. The loss is alpha times the gradient.",
].join("\n");

const reply = (view: string, summary: string) =>
  "```study-visual\n" +
  JSON.stringify({
    view,
    summary,
    nodes: [
      { id: "a", label: "问题", source: "p1", basis: "stated" },
      { id: "b", label: "方法", source: "p2", basis: "stated" },
    ],
    edges: [{ from: "a", to: "b", label: "采用", basis: "stated" }],
  }) +
  "\n```";

let calls: StudyVisualRequest[] = [];

function mount(respond: (req: StudyVisualRequest) => Promise<{ ok: true; text: string } | { ok: false; error: string; canceled?: boolean }>) {
  calls = [];
  const studyVisual = vi.fn(async (req: StudyVisualRequest) => {
    calls.push(req);
    return respond(req);
  });
  useStore.setState({
    bridge: {
      studyVisual,
      exportReadPreview: async () => ({ ok: true, kind: "markdown", text: MD, content: MD }),
    } as unknown as DesktopBridge,
    studyHomeOpen: true,
    studyReader: {
      paths: ["/tmp/papers/sample.md"],
      jobIds: [],
      activePath: "/tmp/papers/sample.md",
      docId: null,
      identifier: null,
    },
    sessions: {},
    activeSessionId: null,
  });
  render(<StudyReaderWorkspace />);
  return { studyVisual };
}

beforeEach(() => {
  resetStudyKvForTests();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("研读工作区中的图解", () => {
  it("全文图解在阅读器内生成，结果显示在右栏，不切换会话", async () => {
    mount(async (req) =>
      req.op === "generate"
        ? { ok: true, text: reply("argument-map", "全文导读") }
        : { ok: true, text: "" },
    );
    fireEvent.click(await screen.findByTestId("study-reader-visual-document"));
    await waitFor(() => expect(screen.getByTestId("study-visual-summary").textContent).toBe("全文导读"));
    expect(screen.getByTestId("study-reader")).toBeTruthy();
    expect(useStore.getState().studyHomeOpen).toBe(true);
    expect(screen.getByTestId("study-rail-visual-tab").getAttribute("aria-selected")).toBe("true");
    const gen = calls.find((c) => c.op === "generate") as Extract<StudyVisualRequest, { op: "generate" }>;
    expect(gen.prompt).toContain("论证脉络");
    expect(gen.prompt).toContain("The method reduces error");

    // 再次点击复用缓存，不再调用模型
    const before = calls.filter((c) => c.op === "generate").length;
    fireEvent.click(screen.getByTestId("study-reader-visual-document"));
    await waitFor(() => expect(screen.getByTestId("study-visual-summary").textContent).toBe("全文导读"));
    expect(calls.filter((c) => c.op === "generate")).toHaveLength(before);
  });

  it("生成中可以取消", async () => {
    let resolveGen: ((v: { ok: false; error: string; canceled: boolean }) => void) | null = null;
    mount((req) => {
      if (req.op === "generate") {
        return new Promise((resolve) => {
          resolveGen = resolve;
        });
      }
      resolveGen?.({ ok: false, error: "已取消生成", canceled: true });
      return Promise.resolve({ ok: true, text: "" });
    });
    fireEvent.click(await screen.findByTestId("study-reader-visual-document"));
    await screen.findByTestId("study-visual-running");
    fireEvent.click(screen.getByTestId("study-visual-cancel"));
    expect(await screen.findByTestId("study-visual-canceled")).toBeTruthy();
    expect(calls.some((c) => c.op === "cancel")).toBe(true);
  });

  it("格式不合格时显示文字说明并允许重新生成", async () => {
    mount(async () => ({ ok: true, text: "无法生成结构化结果" }));
    fireEvent.click(await screen.findByTestId("study-reader-visual-document"));
    expect((await screen.findByTestId("study-visual-fallback")).textContent).toContain("无法生成结构化结果");
    expect(screen.queryByTestId("study-visual-result")).toBeNull();
  });
});
