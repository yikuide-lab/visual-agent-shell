// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { SessionResultPanel } from "../src/renderer/components/SessionResultPanel";
import { useStore, emptySession } from "../src/renderer/store";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";
import type { DesktopBridge } from "../src/shared/bridge";

/** 会话结果面板：产出文件 / 预览地址列表 + 「总结为 Skill」蒸馏保存流程。 */

function seed(bridge: Partial<DesktopBridge> = {}): void {
  useStore.setState({
    bridge: { ...({} as DesktopBridge), ...bridge } as DesktopBridge,
    connection: "ready",
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    kernels: [],
    sessions: {},
    sessionOrder: [],
    activeSessionId: null,
    appNotices: [],
    noticeLog: [],
    resultPanelOpen: true,
    skillDraft: null,
    creating: false,
  });
}

function seedSession(over: Partial<ReturnType<typeof emptySession>> = {}): void {
  const s = emptySession("s1");
  s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/proj", title: "搭建落地页" };
  useStore.setState({
    sessions: { s1: { ...s, ...over } },
    sessionOrder: ["s1"],
    activeSessionId: "s1",
  });
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SessionResultPanel", () => {
  it("未打开时不渲染；无活动会话时给空态", () => {
    seed();
    useStore.setState({ resultPanelOpen: false });
    const { rerender } = render(<SessionResultPanel />);
    expect(screen.queryByLabelText("会话结果")).toBeNull();
    useStore.setState({ resultPanelOpen: true });
    rerender(<SessionResultPanel />);
    expect(screen.getByLabelText("会话结果")).toBeTruthy();
    expect(screen.getByText("无活动会话")).toBeTruthy();
  });

  it("列出产出文件（含 kind 徽标与 HTML 浏览器预览按钮）与预览地址（本地置顶）", () => {
    seed();
    const s = emptySession("s1");
    s.meta = { ...s.meta, kernel: "llm", cwd: "/tmp/proj", title: "搭建落地页" };
    s.checkpoints = [
      { turnNo: 1, ts: 1, files: [{ path: "index.html", kind: "created" }, { path: "src/app.ts", kind: "snapshot" }] },
    ];
    s.items = [
      { kind: "user", text: "做落地页", ts: 1 },
      { kind: "assistant", text: "完成，预览 http://localhost:5173/ 与 https://example.com/press", ts: 2 },
    ];
    useStore.setState({ sessions: { s1: s }, sessionOrder: ["s1"], activeSessionId: "s1" });
    render(<SessionResultPanel />);
    expect(screen.getByText("产出文件")).toBeTruthy();
    expect(screen.getByText("index.html")).toBeTruthy();
    expect(screen.getByText("新建")).toBeTruthy();
    expect(screen.getByText("修改")).toBeTruthy();
    // HTML 产物额外有「在浏览器打开」入口
    expect(screen.getByTitle("在浏览器打开")).toBeTruthy();
    // URL 列表：本地地址置顶并带徽标
    const urls = Array.from(document.querySelectorAll(".result-row .result-path")).map((el) => el.textContent);
    expect(urls).toContain("http://localhost:5173/");
    expect(urls).toContain("https://example.com/press");
    expect(screen.getByText("本地预览")).toBeTruthy();
    const urlRows = Array.from(document.querySelectorAll(".result-row"))
      .filter((r) => r.textContent?.includes("http"));
    expect(urlRows[0].textContent).toContain("localhost");
  });

  it("关闭会话：「生成本地草稿」直接入草稿，保存走 skillsCreate 并出现成功提示", async () => {
    const skillsCreate = vi.fn(async () => ({ ok: true, path: "/tmp/proj/.agents/skills/lp-draft/SKILL.md" }));
    const skillsList = vi.fn(async () => ({ skills: [] }));
    seed({ skillsCreate, skillsList });
    seedSession({
      closed: true,
      checkpoints: [{ turnNo: 1, ts: 1, files: [{ path: "index.html", kind: "created" }] }],
      items: [{ kind: "user", text: "做落地页", ts: 1 }],
    } as never);
    render(<SessionResultPanel />);
    // 先命名再生成：草稿 frontmatter 使用该名称
    fireEvent.change(screen.getByPlaceholderText("my-skill"), { target: { value: "lp-draft" } });
    // busy/closed 降级文案
    fireEvent.click(screen.getByRole("button", { name: /生成本地草稿/ }));
    await waitFor(() => expect(useStore.getState().skillDraft).not.toBeNull());
    expect(useStore.getState().skillDraft!.content).toContain("index.html");
    // 保存（默认项目级）
    fireEvent.click(screen.getByRole("button", { name: "保存 Skill" }));
    await waitFor(() =>
      expect(skillsCreate).toHaveBeenCalledWith(
        expect.objectContaining({ scope: "project", cwd: "/tmp/proj", name: "lp-draft" }),
      ),
    );
    const content = skillsCreate.mock.calls[0][0].content as string;
    expect(content).toContain("name: lp-draft");
    // 成功提示 + Skills 列表刷新 + 面板内展示目标路径
    await waitFor(() => {
      expect(useStore.getState().appNotices.some((n) => n.level === "info" && n.message.includes("Skill 已保存"))).toBe(true);
    });
    await waitFor(() => expect(skillsList).toHaveBeenCalledWith({ cwd: "/tmp/proj" }));
    expect(screen.getByTitle("打开所在目录")).toBeTruthy();
  });

  it("保存失败：出现 error 通知", async () => {
    const skillsCreate = vi.fn(async () => ({ ok: false, error: "Skill 已存在" }));
    seed({ skillsCreate, skillsList: vi.fn(async () => ({ skills: [] })) });
    seedSession({ closed: true });
    render(<SessionResultPanel />);
    fireEvent.click(screen.getByRole("button", { name: /生成本地草稿/ }));
    await waitFor(() => expect(useStore.getState().skillDraft).not.toBeNull());
    fireEvent.change(screen.getByPlaceholderText("my-skill"), { target: { value: "dup" } });
    fireEvent.click(screen.getByRole("button", { name: "保存 Skill" }));
    await waitFor(() => {
      expect(useStore.getState().appNotices.some((n) => n.level === "error" && n.message.includes("Skill 已存在"))).toBe(true);
    });
  });

  it("活跃会话：点「AI 生成草稿」发送蒸馏 prompt，回合结束后从末条回复提取草稿", async () => {
    const sessionPrompt = vi.fn(async () => ({ ok: true }));
    seed({ sessionPrompt });
    seedSession({
      items: [{ kind: "user", text: "做落地页", ts: 1 }],
    } as never);
    render(<SessionResultPanel />);
    fireEvent.change(screen.getByPlaceholderText("my-skill"), { target: { value: "lp-draft" } });
    fireEvent.click(screen.getByRole("button", { name: /AI 生成草稿/ }));
    // 蒸馏请求经回合管线发出
    await waitFor(() => expect(sessionPrompt).toHaveBeenCalled());
    const sent = sessionPrompt.mock.calls[0][0] as { blocks: { type: string; text: string }[] };
    expect(sent.blocks[0].text).toContain("lp-draft");
    // 模拟回合事件流：助手回复含围栏 SKILL.md → 草稿自动回填
    useStore.getState().handleEvent("s1", { type: "turn.started" } as never);
    useStore.getState().handleEvent("s1", {
      type: "assistant.done",
      text: "```markdown\n---\nname: lp-draft\ndescription: d\n---\n\n# 落地页\n```",
    } as never);
    useStore.getState().handleEvent("s1", { type: "turn.completed" } as never);
    await waitFor(() =>
      expect(useStore.getState().skillDraft?.content).toContain("name: lp-draft"),
    );
  });
});
