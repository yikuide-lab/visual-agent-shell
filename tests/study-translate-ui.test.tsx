// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StudyTranslateBar } from "../src/renderer/components/study/StudyTranslateBar";
import { useStore } from "../src/renderer/store";
import { readStudyTranslations, writeStudyTranslations } from "../src/shared/study-reader";
import { resetStudyKvForTests } from "../src/shared/study-kv";
import type { DesktopBridge } from "../src/shared/bridge";
import type {
  StudyTranslateRequest,
  StudyTranslateResult,
  TranslateJobState,
  TranslateProgressEvent,
} from "../src/shared/study-translate";

const BLOCKS = Array.from({ length: 4 }, (_, i) => ({
  id: `p1-b${i}`,
  page: 1,
  source: `A research paragraph number ${i} about transformers.`,
}));

const st = (over: Partial<TranslateJobState> = {}): TranslateJobState => ({
  docKey: "doc",
  status: "running",
  total: 4,
  done: 1,
  skipped: 0,
  updatedAt: 1,
  ...over,
});

let handler: ((ev: TranslateProgressEvent) => void) | null = null;
let calls: StudyTranslateRequest[] = [];

function mount(opts: { existing?: TranslateJobState; pages?: number; translations?: Record<string, string> }) {
  calls = [];
  handler = null;
  const studyTranslate = vi.fn(async (req: StudyTranslateRequest): Promise<StudyTranslateResult> => {
    calls.push(req);
    if (req.op === "get") {
      return opts.existing
        ? { ok: true, state: opts.existing, translations: opts.translations ?? {} }
        : { ok: false, error: "no-job" };
    }
    if (req.op === "start") return { ok: true, state: st({ done: 0 }) };
    if (req.op === "pause") return { ok: true, state: st({ status: "paused" }) };
    if (req.op === "resume") return { ok: true, state: st({ status: "running" }) };
    return { ok: false, error: "x" };
  });
  useStore.setState({
    bridge: {
      studyTranslate,
      onStudyTranslateEvent: (h: (ev: TranslateProgressEvent) => void) => {
        handler = h;
        return () => {
          handler = null;
        };
      },
    } as unknown as DesktopBridge,
  });
  render(<StudyTranslateBar docKey="doc" blocks={BLOCKS} pages={opts.pages ?? 30} kernel="llm" cwd="/tmp/p" />);
  return { studyTranslate };
}

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  resetStudyKvForTests();
});
afterEach(cleanup);

describe("StudyTranslateBar", () => {
  it("页数在阈值内且无任务 → 自动开始（只一次）", async () => {
    mount({ pages: 50 });
    await waitFor(() => expect(calls.filter((c) => c.op === "start")).toHaveLength(1));
    const start = calls.find((c) => c.op === "start") as Extract<StudyTranslateRequest, { op: "start" }>;
    expect(start.docKey).toBe("doc");
    expect(start.blocks).toHaveLength(4);
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.filter((c) => c.op === "start")).toHaveLength(1);
  });

  it("超过阈值 → 不自动，只显示手动按钮；手动点击才开始", async () => {
    mount({ pages: 51 });
    const btn = await screen.findByTestId("study-translate-start");
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.some((c) => c.op === "start")).toBe(false);
    fireEvent.click(btn);
    await waitFor(() => expect(calls.some((c) => c.op === "start")).toBe(true));
  });

  it("阈值设为 0（全部手动）→ 不自动；选择会被记住", async () => {
    mount({ pages: 10 });
    await waitFor(() => expect(calls.some((c) => c.op === "start")).toBe(true)); // 默认 50 → 自动
    cleanup();
    mount({ pages: 10 });
    fireEvent.change(screen.getByTestId("study-translate-threshold"), { target: { value: "0" } });
    cleanup();
    mount({ pages: 10 });
    await screen.findByTestId("study-translate-start");
    await new Promise((r) => setTimeout(r, 30));
    expect(calls.some((c) => c.op === "start")).toBe(false);
    expect((screen.getByTestId("study-translate-threshold") as HTMLSelectElement).value).toBe("0");
  });

  it("已有（暂停的）任务 → 不自动；可继续；载入时合并已译内容", async () => {
    writeStudyTranslations("doc", { "p1-b0": "手改译文" });
    mount({ existing: st({ status: "paused" }), translations: { "p1-b0": "机器译文", "p1-b1": "机器译文1" } });
    const resume = await screen.findByTestId("study-translate-resume");
    expect(calls.some((c) => c.op === "start")).toBe(false);
    // 手改优先，只补缺失块
    expect(readStudyTranslations("doc")).toEqual({ "p1-b0": "手改译文", "p1-b1": "机器译文1" });
    fireEvent.click(resume);
    await waitFor(() => expect(calls.some((c) => c.op === "resume")).toBe(true));
    await screen.findByTestId("study-translate-pause");
  });

  it("按块流式：事件到达即更新进度并写入译文", async () => {
    mount({ existing: st() });
    await screen.findByTestId("study-translate-pause");
    expect(screen.getByTestId("study-translate-progress").textContent).toContain("1/4");
    act(() => {
      handler?.({ docKey: "doc", state: st({ done: 3 }), updates: { "p1-b1": "译1", "p1-b2": "译2" } });
    });
    expect(screen.getByTestId("study-translate-progress").textContent).toContain("3/4");
    expect(readStudyTranslations("doc")).toEqual({ "p1-b1": "译1", "p1-b2": "译2" });
    // 其他文档的事件忽略
    act(() => {
      handler?.({ docKey: "other", state: st({ done: 4 }), updates: { "p1-b3": "x" } });
    });
    expect(readStudyTranslations("doc")["p1-b3"]).toBeUndefined();
  });

  it("失败态显示重试入口，点击走 resume", async () => {
    mount({ existing: st({ status: "failed", error: "boom" }) });
    const retry = await screen.findByTestId("study-translate-retry");
    expect(screen.getByTestId("study-translate-error").getAttribute("title")).toBe("boom");
    fireEvent.click(retry);
    await waitFor(() => expect(calls.some((c) => c.op === "resume")).toBe(true));
  });
});
