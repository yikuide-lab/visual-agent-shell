// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { applyRailGauss, ChatView } from "../src/renderer/components/ChatView";
import { emptySession, useStore, type SessionState } from "../src/renderer/store";
import type { ToolCallState } from "../src/shared/protocol";
import { DEFAULT_SETTINGS_FOR_TEST } from "./helpers";

/** 左侧钢琴轨：回合组 + 子 section、点击跳转、折叠窗扩窗后再跳。 */

function tool(id: string, kind: ToolCallState["kind"], startedAt: number, status: ToolCallState["status"] = "completed"): ToolCallState {
  return { id, title: id, kind, status, startedAt, updatedAt: startedAt, content: [] };
}

function build(overrides: {
  userTurns?: number;
  withTools?: boolean;
  withThoughts?: boolean;
  checkpoints?: number[];
  foldEarly?: boolean;
}): SessionState {
  const s = emptySession("s-rail");
  const turns = overrides.userTurns ?? 3;
  s.checkpoints = (overrides.checkpoints ?? []).map((turnNo) => ({
    turnNo,
    ts: 0,
    files: [] as never[],
  }));
  const fillerPerTurn = overrides.foldEarly ? 40 : 1;
  for (let t = 1; t <= turns; t += 1) {
    const base = t * 10_000;
    s.items.push({ kind: "user", text: `第${t}轮问题`, ts: base });
    if (overrides.withThoughts) {
      s.items.push({ kind: "thought", text: `思考 ${t}`, ts: base + 5 });
    }
    // 工具插在回复前，保证同一回合内可见多个子 section
    if (overrides.withTools) {
      const kinds: ToolCallState["kind"][] =
        t === 1 ? ["read", "edit"] : t === 2 ? ["edit", "execute"] : ["execute", "search"];
      let i = 0;
      for (const k of kinds) {
        const id = `tool-${t}-${k}`;
        s.tools[id] = tool(id, k, base + 20 + i, t === 2 && k === "execute" ? "failed" : "completed");
        s.toolOrder.push(id);
        i += 1;
      }
    }
    for (let f = 0; f < fillerPerTurn; f += 1) {
      s.items.push({ kind: "assistant", text: ` filler ${t}-${f} `, ts: base + 100 + f });
    }
    s.items.push({ kind: "assistant", text: `第${t}轮回答`, ts: base + 500 });
  }
  return s;
}

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  useStore.setState({
    settings: { ...DEFAULT_SETTINGS_FOR_TEST },
    sessions: {},
    sessionOrder: [],
    appNotices: [],
  });
});

describe("会话片段钢琴轨", () => {
  it("回合组内拆出子 section，并按类型/状态着色", () => {
    const s = build({ userTurns: 3, withTools: true, withThoughts: true, checkpoints: [1] });
    render(<ChatView session={s} />);
    const turnEls = Array.from(document.querySelectorAll(".chat-rail-turn")) as HTMLElement[];
    expect(turnEls).toHaveLength(3);
    expect(turnEls[0].className).toMatch(/has-cp/);
    expect(turnEls[1].className).toMatch(/failed/);

    const secs = Array.from(document.querySelectorAll(".chat-rail-sec")) as HTMLElement[];
    // 每轮至少：prompt + thought + 2 tools + reply
    expect(secs.length).toBeGreaterThanOrEqual(3 * 4);
    const kinds = secs.map((el) => el.getAttribute("data-kind"));
    expect(kinds).toContain("prompt");
    expect(kinds).toContain("thought");
    expect(kinds).toContain("edit");
    expect(kinds).toContain("exec");
    expect(kinds).toContain("reply");
    expect(secs.some((el) => el.getAttribute("data-status") === "failed")).toBe(true);
    expect(document.querySelector(".tool-timeline")).toBeNull();
  });

  it("点击回合标记 → 跳到该轮提问；点击工具 section → 跳到工具卡", () => {
    const s = build({ userTurns: 3, withTools: true });
    render(<ChatView session={s} />);
    fireEvent.click(screen.getByTestId("chat-rail-key-2"));
    const row = document.querySelector('[data-rail-idx="2"]');
    expect(row).toBeTruthy();
    expect(row!.className).toContain("msg-row user");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ block: "center" }),
    );

    vi.mocked(Element.prototype.scrollIntoView).mockClear();
    fireEvent.click(screen.getByTestId("chat-rail-sec-tool-tool-2-edit"));
    const toolCard = document.querySelector("#tool-tool-2-edit");
    expect(toolCard).toBeTruthy();
    expect(toolCard?.getAttribute("data-rail-sec")).toBe("tool-tool-2-edit");
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ block: "center" }),
    );
    expect(screen.getByTestId("chat-rail-arrow")).toBeTruthy();
    expect(document.querySelector(".chat-rail-sec.pinned")).toBeTruthy();
    expect(toolCard?.classList.contains("rail-flash") || toolCard?.getAttribute("data-rail-flash") === "1").toBe(true);
    expect(toolCard?.getAttribute("data-rail-pin")).toBe("1");
  });

  it("跳转目标居中显示", () => {
    const s = build({ userTurns: 3, withTools: true });
    render(<ChatView session={s} />);
    fireEvent.click(screen.getByTestId("chat-rail-sec-turn-2-prompt"));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith(
      expect.objectContaining({ block: "center" }),
    );
    const prompt = document.querySelector('[data-rail-sec="turn-2-prompt"]');
    expect(prompt?.getAttribute("data-rail-pin")).toBe("1");
  });

  it("片段被折叠窗口挡住 → 先扩窗再跳", async () => {
    const s = build({ userTurns: 3, foldEarly: true });
    render(<ChatView session={s} />);
    expect(document.querySelector('[data-rail-idx="1"]')).toBeNull();
    expect(document.querySelector(".timeline-spacer")).toBeTruthy();
    fireEvent.click(screen.getByTestId("chat-rail-key-1"));
    await waitFor(() => expect(document.querySelector('[data-rail-idx="1"]')).toBeTruthy());
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector(".timeline-spacer")).toBeNull());
  });

  it("少于 2 个回合且子段很少时不显示钢琴轨", () => {
    const s = build({ userTurns: 1 });
    render(<ChatView session={s} />);
    expect(document.querySelector(".chat-rail")).toBeNull();
  });

  it("hover 高斯放大：中心为波峰，邻键逐次下降", () => {
    const s = build({ userTurns: 3, withTools: true });
    render(<ChatView session={s} />);
    const rail = screen.getByTestId("chat-rail");
    const keys = Array.from(rail.querySelectorAll<HTMLElement>("[data-rail-key]"));
    expect(keys.length).toBeGreaterThan(6);
    keys.forEach((el, i) => {
      el.getBoundingClientRect = () =>
        ({
          top: 100 + i * 20,
          bottom: 120 + i * 20,
          height: 20,
          left: 0,
          right: 30,
          width: 30,
          x: 0,
          y: 100 + i * 20,
          toJSON: () => ({}),
        }) as DOMRect;
    });
    const mid = Math.floor(keys.length / 2);
    applyRailGauss(rail, 100 + mid * 20 + 10);
    expect(rail.classList.contains("gauss-active")).toBe(true);
    const boosts = keys.map((el) => Number(el.dataset.boost));
    expect(boosts[mid]).toBeGreaterThan(boosts[mid - 1]!);
    expect(boosts[mid - 1]!).toBeGreaterThan(boosts[mid - 2]!);
    expect(boosts[mid]).toBeGreaterThan(boosts[mid + 1]!);
    expect(boosts[mid + 1]!).toBeGreaterThan(boosts[mid + 2]!);
    expect(keys[mid]!.classList.contains("gauss-hot")).toBe(true);
    // 离开后复位
    applyRailGauss(rail, null);
    expect(rail.classList.contains("gauss-active")).toBe(false);
    expect(keys.every((el) => Number(el.dataset.boost) === 1)).toBe(true);
  });
});
