// @vitest-environment jsdom
import { describe, expect, it, beforeEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AspChatPanel } from "../src/renderer/components/AspChatPanel";
import { useStore, emptySession } from "../src/renderer/store";
import { DEFAULT_COLLAB_ACTOR_JID } from "../src/shared/workflow-collab";
import { createDefaultMorph } from "../src/shared/shell-morph";

beforeEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AspChatPanel", () => {
  it("发送本地消息并轮询入站信封", async () => {
    const envelopes: Array<{
      id: string;
      from_jid: string;
      to_jid: string;
      timestamp: string;
      payload: { kind: "message"; body: string };
    }> = [];
    const workflowCollab = vi.fn(async (args: { op: string; afterId?: string; payload?: { body?: string } }) => {
      if (args.op === "asp.status") {
        return { ok: true, asp: { mode: "in-process", connected: true } };
      }
      if (args.op === "loop.start") {
        return {
          ok: true,
          loop: {
            loopId: "loop1",
            workflowName: "asp-chat",
            status: "running",
            createdAt: new Date().toISOString(),
            adminJid: DEFAULT_COLLAB_ACTOR_JID,
          },
        };
      }
      if (args.op === "bus.send") {
        const env = {
          id: `out-${envelopes.length + 1}`,
          from_jid: DEFAULT_COLLAB_ACTOR_JID,
          to_jid: "peer@asp.local/chat",
          timestamp: new Date().toISOString(),
          payload: { kind: "message" as const, body: args.payload?.body ?? "" },
        };
        envelopes.push(env);
        // 模拟对端回环入站
        envelopes.push({
          id: `in-${envelopes.length + 1}`,
          from_jid: "peer@asp.local/chat",
          to_jid: DEFAULT_COLLAB_ACTOR_JID,
          timestamp: new Date().toISOString(),
          payload: { kind: "message", body: `echo:${args.payload?.body ?? ""}` },
        });
        return { ok: true, envelope: env };
      }
      if (args.op === "bus.poll") {
        const after = args.afterId;
        const idx = after ? envelopes.findIndex((e) => e.id === after) : -1;
        return { ok: true, envelopes: idx >= 0 ? envelopes.slice(idx + 1) : envelopes.slice() };
      }
      return { ok: false, error: `unknown ${args.op}` };
    });

    const s = emptySession("s-asp");
    useStore.setState({
      sessions: { "s-asp": s },
      sessionOrder: ["s-asp"],
      activeSessionId: "s-asp",
      sessionMorph: { "s-asp": createDefaultMorph("s-asp") },
      bridge: { workflowCollab } as never,
    });

    render(<AspChatPanel sessionId="s-asp" />);
    expect(screen.getByTestId("asp-chat-panel")).toBeTruthy();

    fireEvent.change(screen.getByTestId("asp-chat-draft"), { target: { value: "hello asp" } });
    fireEvent.click(screen.getByTestId("asp-chat-send"));

    await waitFor(() => {
      const bodies = Array.from(document.querySelectorAll(".asp-chat-msg-body")).map((el) => el.textContent);
      expect(bodies).toContain("hello asp");
      expect(bodies.some((b) => b?.startsWith("echo:"))).toBe(true);
    });

    expect(workflowCollab.mock.calls.some((c) => c[0]?.op === "bus.poll")).toBe(true);
    expect(workflowCollab.mock.calls.some((c) => c[0]?.op === "bus.send")).toBe(true);
  });
});
