import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { DEFAULT_COLLAB_ACTOR_JID, type CollabEnvelope } from "../../shared/workflow-collab";
import { awfCommunityJid, parseCommunityFeed, type CommunityFeedItem } from "../../shared/awf-community";
import { MessageSquare, Send, Users } from "lucide-react";

type ChatLine = { id: string; from: string; body: string; ts: string; inbound?: boolean };
type CommunityPeer = { jid: string; label: string };

/**
 * ASP Chat — 基于 collab ASP 总线的对话模块（与 WorkflowCollabPanel 总线控制分离）。
 * 武装 focus=aspChat 时占据主列；底层仍挂在当前会话脊柱上。
 * 出站：bus.send；入站：bus.poll 轮询 inbox。
 * 社区：用 AWF 登录身份派生本机 JID，并从社区动态提取可聊联系人。
 */
export function AspChatPanel({ sessionId }: { sessionId: string }) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const session = useStore((s) => s.sessions[sessionId]);
  const reduceSessionMorph = useStore((s) => s.reduceSessionMorph);
  const peerHint = useStore((s) => s.aspChatPeerHint);
  const [loopId, setLoopId] = useState("");
  const [actorJid, setActorJid] = useState(DEFAULT_COLLAB_ACTOR_JID);
  const [peerJid, setPeerJid] = useState("");
  const [peers, setPeers] = useState<CommunityPeer[]>([]);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<ChatLine[]>([]);
  const [status, setStatus] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [authLabel, setAuthLabel] = useState<string>("");
  const cursorRef = useRef<string | null>(null);
  const seenIdsRef = useRef(new Set<string>());
  const actorJidRef = useRef(actorJid);
  // React Compiler: ref 同步放 effect，不在 render 期写 .current。
  // 消费方都在异步回调/事件处理器里（useEffect 轮询、发送事件），读到的是最新 actorJid。
  useEffect(() => {
    actorJidRef.current = actorJid;
  }, [actorJid]);

  const appendEnvelopes = useCallback((envs: CollabEnvelope[]) => {
    if (envs.length === 0) return;
    const me = actorJidRef.current;
    const additions: ChatLine[] = [];
    for (const env of envs) {
      if (seenIdsRef.current.has(env.id)) continue;
      seenIdsRef.current.add(env.id);
      cursorRef.current = env.id;
      if (env.payload.kind !== "message") continue;
      const inbound = env.from_jid !== me;
      additions.push({
        id: env.id,
        from: env.from_jid,
        body: env.payload.body,
        ts: env.timestamp,
        inbound,
      });
    }
    if (additions.length > 0) {
      setMessages((prev) => {
        const known = new Set(prev.map((m) => m.id));
        const fresh = additions.filter((m) => !known.has(m.id));
        return fresh.length ? [...prev, ...fresh] : prev;
      });
    }
  }, []);

  const refreshAsp = useCallback(async () => {
    if (!bridge?.workflowCollab) return;
    const r = await bridge.workflowCollab({ op: "asp.status" });
    if (r.ok && r.asp) {
      setStatus(`${r.asp.mode}${r.asp.connected ? " · connected" : ""}${r.asp.endpoint ? ` · ${r.asp.endpoint}` : ""}`);
    } else {
      setStatus(r.error ?? "asp unavailable");
    }
  }, [bridge]);

  const pollInbox = useCallback(async () => {
    if (!bridge?.workflowCollab) return;
    const r = await bridge.workflowCollab({
      op: "bus.poll",
      afterId: cursorRef.current ?? undefined,
    });
    if (r.ok && Array.isArray(r.envelopes)) {
      appendEnvelopes(r.envelopes);
    }
  }, [appendEnvelopes, bridge]);

  const loadCommunityPeers = useCallback(async () => {
    if (!bridge?.awfProxy) return;
    const r = await bridge.awfProxy({ path: "/api/community/feed?sort=new" });
    if (!r.ok) return;
    const feed = parseCommunityFeed(r.json);
    const byJid = new Map<string, CommunityPeer>();
    for (const item of feed) {
      const identity = item.identity ?? item.author;
      if (!identity) continue;
      const jid = awfCommunityJid(identity);
      if (byJid.has(jid)) continue;
      byJid.set(jid, { jid, label: item.author ?? identity });
    }
    setPeers([...byJid.values()].slice(0, 40));
  }, [bridge]);

  useEffect(() => {
    void refreshAsp();
  }, [refreshAsp]);

  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      if (!bridge?.awfAuth) return;
      const auth = await useStore.getState().refreshAwfAuth();
      if (cancelled || !auth?.hasSession) return;
      const identity = auth.email || auth.displayName;
      if (identity) {
        setActorJid(awfCommunityJid(identity));
        setAuthLabel(auth.displayName || auth.email || "");
      }
    };
    void boot();
    void loadCommunityPeers();
    return () => {
      cancelled = true;
    };
  }, [bridge, loadCommunityPeers]);

  useEffect(() => {
    if (peerHint?.trim()) {
      setPeerJid(peerHint.trim());
      useStore.setState({ aspChatPeerHint: null });
    }
  }, [peerHint]);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      await pollInbox();
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pollInbox]);

  const ensureLoop = async (): Promise<string | null> => {
    if (!bridge?.workflowCollab) return null;
    if (loopId) return loopId;
    const name = session?.meta.title || "asp-community-chat";
    const r = await bridge.workflowCollab({
      op: "loop.start",
      workflowName: name,
      actorJid,
    });
    if (!r.ok || !r.loop?.loopId) {
      setStatus(r.error ?? "loop.start failed");
      return null;
    }
    setLoopId(r.loop.loopId);
    return r.loop.loopId;
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || !bridge?.workflowCollab) return;
    setBusy(true);
    try {
      const id = await ensureLoop();
      if (!id) return;
      const to = peerJid.trim() || "peer@asp.local/chat";
      const r = await bridge.workflowCollab({
        op: "bus.send",
        loopId: id,
        actorJid,
        to_jid: to,
        payload: { kind: "message", body: text, thread_id: sessionId },
      });
      if (!r.ok) {
        setStatus(r.error ?? "send failed");
        return;
      }
      const env = r.envelope as CollabEnvelope | undefined;
      if (env) {
        appendEnvelopes([env]);
      } else {
        const localId = `local-${Date.now()}`;
        seenIdsRef.current.add(localId);
        setMessages((prev) => [
          ...prev,
          {
            id: localId,
            from: actorJid,
            body: text,
            ts: new Date().toISOString(),
          },
        ]);
      }
      setDraft("");
      await pollInbox();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="asp-chat-panel" data-testid="asp-chat-panel">
      <div className="asp-chat-head">
        <div>
          <h2>
            <MessageSquare size={16} /> {t("ASP 社区对话")}
          </h2>
          <p className="asp-chat-hint">
            {t("会话")} {sessionId.slice(0, 8)}… · {status || t("未连接")}
            {authLabel ? ` · ${authLabel}` : ""}
          </p>
        </div>
        <div className="asp-chat-actions">
          <button type="button" className="btn btn-ghost" onClick={() => void refreshAsp()}>
            {t("刷新状态")}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => void loadCommunityPeers()}>
            {t("刷新社区联系人")}
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="asp-chat-reduce"
            onClick={() => reduceSessionMorph(sessionId, "chat")}
          >
            {t("还原为聊天")}
          </button>
        </div>
      </div>
      <div className="asp-chat-meta">
        <label>
          {t("你的社区 JID")}
          <input value={actorJid} onChange={(e) => setActorJid(e.target.value)} title={t("登录 AWF 后自动派生，可手动覆盖")} />
        </label>
        <label>
          Loop
          <input
            value={loopId}
            onChange={(e) => setLoopId(e.target.value)}
            placeholder={t("自动创建或粘贴 loopId")}
          />
        </label>
      </div>
      <div className="asp-chat-meta">
        <label>
          <Users size={12} /> {t("社区联系人")}
          <select
            className="input"
            data-testid="asp-chat-peer-select"
            value={peers.some((p) => p.jid === peerJid) ? peerJid : ""}
            onChange={(e) => {
              if (e.target.value) setPeerJid(e.target.value);
            }}
          >
            <option value="">{t("从社区动态选联系人…")}</option>
            {peers.map((p) => (
              <option key={p.jid} value={p.jid}>
                {p.label} · {p.jid}
              </option>
            ))}
          </select>
        </label>
        <label>
          To
          <input
            value={peerJid}
            onChange={(e) => setPeerJid(e.target.value)}
            placeholder="peer@awf.community/vas"
            data-testid="asp-chat-peer-jid"
          />
        </label>
      </div>
      <div className="asp-chat-log" role="log" data-testid="asp-chat-log">
        {messages.length === 0 && (
          <div className="asp-chat-empty">
            {t("通过 ASP 协议与社区用户交流：登录 AWF 后自动使用社区 JID；可从动态选联系人或粘贴对端 JID。")}
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`asp-chat-msg${m.inbound ? " inbound" : ""}`} data-testid="asp-chat-msg">
            <div className="asp-chat-msg-meta">
              {m.from} · {m.ts}
              {m.inbound ? ` · ${t("入站")}` : ""}
            </div>
            <div className="asp-chat-msg-body">{m.body}</div>
          </div>
        ))}
      </div>
      <div className="asp-chat-composer">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={2}
          placeholder={t("输入 ASP 消息…")}
          data-testid="asp-chat-draft"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !draft.trim()}
          data-testid="asp-chat-send"
          onClick={() => void send()}
        >
          <Send size={13} /> {t("发送")}
        </button>
      </div>
    </div>
  );
}

/** 供测试/调用方：从 feed 条目生成联系人列表（无副作用）。 */
export function communityPeersFromFeed(items: CommunityFeedItem[]): CommunityPeer[] {
  const byJid = new Map<string, CommunityPeer>();
  for (const item of items) {
    const identity = item.identity ?? item.author;
    if (!identity) continue;
    const jid = awfCommunityJid(identity);
    if (!byJid.has(jid)) byJid.set(jid, { jid, label: item.author ?? identity });
  }
  return [...byJid.values()];
}
