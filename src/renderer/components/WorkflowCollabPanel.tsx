import { useCallback, useEffect, useState } from "react";
import {
  ClipboardList,
  Download,
  FileJson,
  HeartPulse,
  Link2,
  Play,
  Radio,
  Shield,
  Upload,
  Users,
} from "lucide-react";
import { useStore } from "../store";
import { CollapsibleCard } from "./CollapsibleCard";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { buildIssueResumeHint, type CollabScope } from "../../shared/collab-scope";
import type { KnowledgeScope } from "../../shared/knowledge";
import type {
  CollabAspMode,
  WorkflowCollabRequest,
  WorkflowCollabResult,
} from "../../shared/workflow-collab";
import type { LoopSummary } from "../../shared/loop-summary";

type CollabTab = "roster" | "heal" | "plan" | "bus" | "scope" | "summary";

type TaskRefRow = {
  id: string;
  updatedAt: string;
  issueId?: string;
  loopId?: string;
  runId?: string;
  workflowRef?: string;
  note?: string;
  collabScope?: CollabScope;
  knowledgeScope?: KnowledgeScope | "all";
};

/**
 * 工作流协作 Loop：加入/邀请/踢人、LLM 规划与自愈、ASP/TLS 总线。
 */
export function WorkflowCollabPanel() {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const [loopId, setLoopId] = useState("");
  const [workflowName, setWorkflowName] = useState("untitled");
  const [jid, setJid] = useState("peer@desktop.local/bot");
  const [slot, setSlot] = useState("s1");
  const [role, setRole] = useState("coder");
  const [hint, setHint] = useState("");
  const [aspMode, setAspMode] = useState<CollabAspMode>("in-process");
  const [aspEndpoint, setAspEndpoint] = useState("tls://127.0.0.1:8443");
  const [toJid, setToJid] = useState("peer@desktop.local/bot");
  const [busBody, setBusBody] = useState("hello");
  const [tab, setTab] = useState<CollabTab>("roster");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [result, setResult] = useState<WorkflowCollabResult | null>(null);
  const [summary, setSummary] = useState<LoopSummary | null>(null);
  // 协作范围编辑器（dezf）：未声明 loop 保持开放兼容
  const [scopeDeclared, setScopeDeclared] = useState(false);
  const [scopeVisibility, setScopeVisibility] = useState<CollabScope["visibility"]>("private");
  const [scopeClaim, setScopeClaim] = useState<CollabScope["claim"]>("owner");
  const [scopePatch, setScopePatch] = useState<CollabScope["patch"]>("owner");
  const [scopeKnowledge, setScopeKnowledge] = useState<Array<KnowledgeScope | "all">>(["project"]);
  const [loops, setLoops] = useState<Array<{ loopId: string; workflowName: string; status: string }>>([]);
  const [attachIssueId, setAttachIssueId] = useState("");
  const [attachRunId, setAttachRunId] = useState("");
  const [attachNote, setAttachNote] = useState("");
  const [taskRefs, setTaskRefs] = useState<TaskRefRow[]>([]);
  const [attachMarker, setAttachMarker] = useState<string | null>(null);
  const [issueResumeHint, setIssueResumeHint] = useState<string | null>(null);
  const projectIssues = useStore((s) => s.projectIssues);
  const focusedRunId = useStore((s) => {
    const sid = s.activeSessionId;
    if (!sid) return "";
    const focus = s.workflowStepFocus;
    if (focus?.sessionId === sid && focus.runId) return focus.runId;
    const runs = s.sessions[sid]?.workflow?.runs;
    if (!runs) return "";
    const ids = Object.keys(runs);
    return ids[ids.length - 1] ?? "";
  });

  const call = async (body: WorkflowCollabRequest) => {
    if (!bridge?.workflowCollab) return null;
    setBusy(true);
    setMsg(null);
    try {
      const r = await bridge.workflowCollab(body);
      setResult(r);
      if (!r.ok) setMsg(r.error ?? t("失败"));
      if (r.loop?.loopId) setLoopId(r.loop.loopId);
      if (r.asp?.mode) setAspMode(r.asp.mode);
      if (r.asp?.endpoint) setAspEndpoint(r.asp.endpoint);
      return r;
    } finally {
      setBusy(false);
    }
  };

  const refreshList = useCallback(async () => {
    if (!bridge?.workflowCollab) return;
    const r = await bridge.workflowCollab({ op: "loop.list" });
    setLoops(r.loops ?? []);
  }, [bridge]);

  const refreshTaskRefs = useCallback(async () => {
    if (!bridge?.workflowTaskref) return;
    const r = await bridge.workflowTaskref({ action: "list" });
    if (r.ok) setTaskRefs((r.refs ?? []) as TaskRefRow[]);
  }, [bridge]);

  useEffect(() => {
    void refreshList();
    void refreshTaskRefs();
    void bridge?.workflowCollab?.({ op: "asp.status" }).then((r) => {
      setResult((prev) => ({ ...(prev ?? { ok: true }), ...r, ok: r.ok }));
      if (r.asp?.mode) setAspMode(r.asp.mode);
      if (r.asp?.endpoint) setAspEndpoint(r.asp.endpoint);
    });
  }, [bridge, refreshList, refreshTaskRefs]);

  useEffect(() => {
    if (focusedRunId && !attachRunId) setAttachRunId(focusedRunId);
  }, [focusedRunId, attachRunId]);

  const resolveIssueHint = useCallback(
    (issueId: string | undefined, runId?: string) => {
      const id = issueId?.trim();
      if (!id) {
        setIssueResumeHint(null);
        return;
      }
      const status = projectIssues?.issues.find((i) => i.id === id)?.status;
      const hint = buildIssueResumeHint({ issueId: id, issueStatus: status, runId });
      setIssueResumeHint(hint?.message ?? null);
    },
    [projectIssues],
  );

  useEffect(() => {
    resolveIssueHint(attachIssueId, attachRunId || undefined);
  }, [attachIssueId, attachRunId, resolveIssueHint]);

  const saveAttach = async () => {
    if (!bridge?.workflowTaskref) return;
    setBusy(true);
    setMsg(null);
    setAttachMarker(null);
    try {
      let collabScope: CollabScope | undefined;
      if (loopId.trim() && bridge.workflowCollab) {
        const lr = await bridge.workflowCollab({ op: "loop.get", loopId: loopId.trim() });
        if (lr.ok && lr.loop?.collabScope) collabScope = lr.loop.collabScope;
      }
      const r = await bridge.workflowTaskref({
        action: "upsert",
        note: attachNote.trim() || undefined,
        ref: {
          ...(attachIssueId.trim() ? { issueId: attachIssueId.trim() } : {}),
          ...(loopId.trim() ? { loopId: loopId.trim() } : {}),
          ...(attachRunId.trim() ? { runId: attachRunId.trim() } : {}),
          ...(workflowName.trim() ? { workflowRef: workflowName.trim() } : {}),
          ...(collabScope ? { collabScope } : {}),
          ...(typeof collabScope?.knowledge === "string"
            ? { knowledgeScope: collabScope.knowledge as KnowledgeScope | "all" }
            : {}),
        },
      });
      if (!r.ok) {
        setMsg(r.error ?? t("失败"));
        return;
      }
      setAttachMarker(r.marker ?? null);
      setMsg(t("已附着任务引用"));
      resolveIssueHint(attachIssueId, attachRunId || undefined);
      await refreshTaskRefs();
    } finally {
      setBusy(false);
    }
  };

  const exportSummary = async () => {
    const id = loopId.trim();
    if (!id || !bridge?.workflowLoopSummaryExport) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await bridge.workflowLoopSummaryExport({ loopId: id });
      if (r.ok) {
        setSummary(r.summary);
        setTab("summary");
        setMsg(t("已导出 loop 摘要"));
      } else if (!r.canceled) {
        setMsg(r.error ?? t("导出失败"));
      }
    } finally {
      setBusy(false);
    }
  };

  const importSummary = async () => {
    if (!bridge?.workflowLoopSummaryImport) return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await bridge.workflowLoopSummaryImport();
      if (r.ok) {
        setSummary(r.summary);
        setLoopId(r.summary.loop.loopId);
        setTab("summary");
        setMsg(
          r.conflict
            ? t("已导入只读副本（本机已有同名 loop，未覆盖）")
            : t("已导入只读副本"),
        );
      } else if (!r.canceled) {
        setMsg(r.error ?? t("导入失败"));
      }
    } finally {
      setBusy(false);
    }
  };

  const applyScopeDraft = (scope: CollabScope | undefined) => {
    setScopeDeclared(!!scope);
    if (!scope) {
      setScopeVisibility("private");
      setScopeClaim("owner");
      setScopePatch("owner");
      setScopeKnowledge(["project"]);
      return;
    }
    setScopeVisibility(scope.visibility);
    setScopeClaim(scope.claim);
    setScopePatch(scope.patch);
    setScopeKnowledge(
      typeof scope.knowledge === "string" ? [scope.knowledge] : [...scope.knowledge],
    );
  };

  const loadScope = async () => {
    const id = loopId.trim();
    if (!id) {
      setMsg(t("请先填写或选择 loopId"));
      return;
    }
    const r = await call({ op: "loop.get", loopId: id });
    if (r?.ok) applyScopeDraft(r.loop?.collabScope);
  };

  const saveScope = async () => {
    const id = loopId.trim();
    if (!id) {
      setMsg(t("请先填写或选择 loopId"));
      return;
    }
    const knowledge: CollabScope["knowledge"] = scopeKnowledge.includes("all")
      ? "all"
      : scopeKnowledge.filter((k): k is KnowledgeScope => k !== "all");
    if (knowledge.length === 0) {
      setMsg(t("至少选择一个知识检索层"));
      return;
    }
    const r = await call({
      op: "loop.updateScope",
      loopId: id,
      collabScope: {
        visibility: scopeVisibility,
        claim: scopeClaim,
        patch: scopePatch,
        knowledge,
      },
    });
    if (r?.ok) {
      applyScopeDraft(r.loop?.collabScope);
      setMsg(t("已保存协作范围"));
    }
  };

  const clearScope = async () => {
    const id = loopId.trim();
    if (!id) {
      setMsg(t("请先填写或选择 loopId"));
      return;
    }
    const r = await call({ op: "loop.updateScope", loopId: id, collabScope: null });
    if (r?.ok) {
      applyScopeDraft(undefined);
      setMsg(t("已清除声明（恢复开放兼容）"));
    }
  };

  const toggleScopeKnowledge = (value: KnowledgeScope | "all") => {
    setScopeKnowledge((prev) => {
      if (value === "all") return prev.includes("all") ? [] : ["all"];
      const withoutAll = prev.filter((k) => k !== "all");
      return withoutAll.includes(value)
        ? withoutAll.filter((k) => k !== value)
        : [...withoutAll, value];
    });
  };

  const refreshTab = async () => {
    const id = loopId.trim();
    if (tab === "bus") {
      await call({ op: "asp.status" });
      return;
    }
    if (tab === "summary") {
      if (!id || !bridge?.workflowLoopSummaryGet) return;
      const r = await bridge.workflowLoopSummaryGet({ loopId: id });
      if (r.ok) setSummary(r.summary);
      else setMsg(r.error ?? t("失败"));
      return;
    }
    if (tab === "scope") {
      await loadScope();
      return;
    }
    if (!id) {
      setMsg(t("请先填写或选择 loopId"));
      return;
    }
    const op = tab === "roster" ? "roster.get" : tab === "heal" ? "healer.pending" : "plan.get";
    await call({ op, loopId: id });
  };

  if (!bridge?.workflowCollab) return null;

  const payload =
    tab === "roster"
      ? result?.roster
      : tab === "heal"
        ? result?.healPlan
        : tab === "plan"
          ? result?.plan
          : tab === "summary"
            ? summary
            : tab === "scope"
              ? (result?.loop ?? null)
              : { asp: result?.asp, envelope: result?.envelope };

  const loopStatusText =
    result?.loop?.status === "running" ? t("运行中") : result?.loop?.status === "closed" ? t("已关闭") : t("未加入");

  return (
    <CollapsibleCard
      icon={Users}
      title={t("协作")}
      className="wf-collab-card"
      desc={t("邀请成员、智能规划与自动恢复；支持本机或远程连接。")}
      summary={loopId.trim() ? `${loopId.trim()} · ${loopStatusText}` : loopStatusText}
      aside={
        <span className={`awf-node-pill ${result?.loop?.status === "running" ? "on" : "off"}`}>
          {loopStatusText}
        </span>
      }
    >

      <div className="awf-node-form">
        <div className="awf-node-row">
          <label className="awf-node-label" htmlFor="wf-collab-id">
            Loop
          </label>
          <input
            id="wf-collab-id"
            className="input awf-node-name"
            value={loopId}
            list="wf-collab-loops"
            placeholder={t("自动生成或选择已有")}
            onChange={(e) => setLoopId(e.target.value)}
            disabled={busy}
          />
          <datalist id="wf-collab-loops">
            {loops.map((l) => (
              <option key={l.loopId} value={l.loopId}>
                {l.workflowName} ({l.status})
              </option>
            ))}
          </datalist>
          <label className="awf-node-label" htmlFor="wf-collab-wf">
            
            {t("工作流")}
          </label>
          <input
            id="wf-collab-wf"
            className="input awf-node-name"
            value={workflowName}
            onChange={(e) => setWorkflowName(e.target.value)}
            disabled={busy}
          />
        </div>
        <div className="awf-node-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() =>
              void call({ op: "loop.start", loopId: loopId.trim() || undefined, workflowName }).then(() => refreshList())
            }
          >
            <Play size={13} />
            
            {t("开始 Loop")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !loopId.trim()}
            onClick={() => void call({ op: "loop.close", loopId: loopId.trim() }).then(() => refreshList())}
          >
            
            {t("离开/关闭")}
          </button>
        </div>

        <div className="awf-node-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !loopId.trim() || !bridge.workflowLoopSummaryExport}
            onClick={() => void exportSummary()}
            title={t("导出摘要 JSON；只含 roster / plan / health，不含密钥或项目文件路径")}
          >
            <Download size={13} />
            {t("导出摘要")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !bridge.workflowLoopSummaryImport}
            onClick={() => void importSummary()}
            title={t("导入另一台机器的 loop 摘要为只读副本，不覆盖本机 loop")}
          >
            <Upload size={13} />
            {t("导入摘要")}
          </button>
        </div>

        <div className="awf-node-row wf-taskref-row">
          <label className="awf-node-label" htmlFor="wf-taskref-issue">
            {t("任务附着")}
          </label>
          <input
            id="wf-taskref-issue"
            className="input awf-node-name"
            value={attachIssueId}
            placeholder={t("beads issueId（可选）")}
            onChange={(e) => setAttachIssueId(e.target.value)}
            disabled={busy}
          />
          <input
            className="input awf-node-name"
            value={attachRunId}
            placeholder={t("runId（可选，默认当前焦点）")}
            onChange={(e) => setAttachRunId(e.target.value)}
            disabled={busy}
          />
          <input
            className="input awf-node-name"
            value={attachNote}
            placeholder={t("备注（可选）")}
            onChange={(e) => setAttachNote(e.target.value)}
            disabled={busy}
          />
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || (!attachIssueId.trim() && !loopId.trim() && !attachRunId.trim())}
            onClick={() => void saveAttach()}
            title={t("把 issue / loop / run 记成本机 VasTaskRef，便于跨会话续跑")}
          >
            <Link2 size={13} />
            {t("附着")}
          </button>
        </div>
        {attachMarker && (
          <p className="muted small" style={{ marginTop: 4 }}>
            {t("可粘贴到 beads 描述")}：<code className="wf-taskref-marker">{attachMarker}</code>
          </p>
        )}
        {issueResumeHint && (
          <p
            className="muted small wf-taskref-issue-hint"
            data-testid="wf-taskref-issue-hint"
            style={{ marginTop: 4 }}
            role="status"
          >
            {issueResumeHint}
          </p>
        )}
        {taskRefs.length > 0 && (
          <ul className="wf-taskref-list muted small">
            {taskRefs.slice(0, 5).map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => {
                    if (r.loopId) setLoopId(r.loopId);
                    if (r.runId) setAttachRunId(r.runId);
                    if (r.issueId) setAttachIssueId(r.issueId);
                    resolveIssueHint(r.issueId, r.runId);
                    setMsg(
                      r.runId
                        ? t("已填入附着；可在工作流面板对该 runId 尝试 resume")
                        : t("已填入附着"),
                    );
                  }}
                >
                  {r.issueId ?? r.loopId ?? r.runId ?? r.id}
                </button>
                {r.runId ? ` · run ${r.runId.slice(0, 10)}` : ""}
                {r.loopId ? ` · loop ${r.loopId}` : ""}
              </li>
            ))}
          </ul>
        )}

        <div className="awf-node-row">
          <label className="awf-node-label" htmlFor="wf-collab-jid">
            JID
          </label>
          <input
            id="wf-collab-jid"
            className="input awf-node-name"
            value={jid}
            onChange={(e) => setJid(e.target.value)}
            disabled={busy}
          />
          <label className="awf-node-label awf-node-label-narrow" htmlFor="wf-collab-slot">
            
            {t("槽位")}
          </label>
          <input
            id="wf-collab-slot"
            className="input awf-node-conc"
            value={slot}
            onChange={(e) => setSlot(e.target.value)}
            disabled={busy}
          />
          <label className="awf-node-label awf-node-label-narrow" htmlFor="wf-collab-role">
            
            {t("角色")}
          </label>
          <input
            id="wf-collab-role"
            className="input awf-node-conc"
            value={role}
            onChange={(e) => setRole(e.target.value)}
            disabled={busy}
          />
        </div>
        <div className="awf-node-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || !loopId.trim()}
            onClick={() => void call({ op: "membership.join", loopId: loopId.trim(), jid, slot, role })}
          >
            
            {t("加入")}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || !loopId.trim()}
            onClick={() => void call({ op: "membership.invite", loopId: loopId.trim(), slot, role })}
          >
            
            {t("邀请槽位")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !loopId.trim()}
            onClick={() => void call({ op: "membership.kick", loopId: loopId.trim(), jid })}
          >
            
            {t("踢出")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !loopId.trim()}
            onClick={() => void call({ op: "membership.leave", loopId: loopId.trim(), jid })}
          >
            
            {t("退出协作")}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy || !loopId.trim()}
            onClick={() => void call({ op: "peer.pause", loopId: loopId.trim(), jid })}
          >
            
            {t("暂停/离线")}
          </button>
        </div>

        <div className="wf-collab-tabs" role="tablist" aria-label={t("协作视图")}>
          {(
            [
              ["roster", t("成员"), Users],
              ["heal", t("自动恢复"), HeartPulse],
              ["plan", t("计划"), ClipboardList],
              ["bus", t("连接"), Radio],
              ["scope", t("协作范围"), Shield],
              ["summary", t("摘要"), FileJson],
            ] as [CollabTab, string, typeof Users][]
          ).map(([id, label, TabIcon]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`workflow-view-tab ${tab === id ? "active" : ""}`}
              onClick={() => {
                setTab(id);
                if (id === "scope") void loadScope();
              }}
            >
              <TabIcon size={13} />
              {label}
            </button>
          ))}
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => void refreshTab()}>
            
            {t("刷新")}
          </button>
          {tab === "heal" && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || !loopId.trim()}
                onClick={() => void call({ op: "healer.evaluate", loopId: loopId.trim() })}
              >
                
                {t("评估 heal")}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy || !loopId.trim()}
                onClick={() => void call({ op: "healer.apply", loopId: loopId.trim() })}
              >
                
                {t("应用 heal")}
              </button>
            </>
          )}
        </div>

        {tab === "plan" && (
          <div className="awf-node-row">
            <label className="awf-node-label" htmlFor="wf-collab-hint">
              
              {t("目标")}
            </label>
            <input
              id="wf-collab-hint"
              className="input awf-node-name"
              value={hint}
              placeholder={t("规划提示（空则用工作流名）")}
              onChange={(e) => setHint(e.target.value)}
              disabled={busy}
            />
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy || !loopId.trim()}
              onClick={() => void call({ op: "plan.evaluate", loopId: loopId.trim(), hint })}
            >
              
              {t("LLM 规划")}
            </button>
          </div>
        )}

        {tab === "bus" && (
          <>
            <div className="awf-node-row">
              <label className="awf-node-label" htmlFor="wf-collab-asp-mode">
                ASP
              </label>
              <select
                id="wf-collab-asp-mode"
                className="select awf-node-name"
                value={aspMode}
                disabled={busy}
                onChange={(e) => setAspMode(e.target.value as CollabAspMode)}
              >
                <option value="in-process">{t("本机回环")}</option>
                <option value="disconnected">{t("断开")}</option>
                <option value="external">{t("远程 TLS/TCP")}</option>
              </select>
              <input
                id="wf-collab-asp-ep"
                className="input awf-node-name"
                value={aspEndpoint}
                placeholder="tls://host:port"
                disabled={busy || aspMode !== "external"}
                onChange={(e) => setAspEndpoint(e.target.value)}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  void call({
                    op: "asp.setMode",
                    aspMode,
                    aspEndpoint: aspMode === "external" ? aspEndpoint : undefined,
                  })
                }
              >
                
                {t("应用总线")}
              </button>
            </div>
            <div className="awf-node-row">
              <label className="awf-node-label" htmlFor="wf-collab-to">
                
                {t("发往")}
              </label>
              <input
                id="wf-collab-to"
                className="input awf-node-name"
                value={toJid}
                onChange={(e) => setToJid(e.target.value)}
                disabled={busy}
              />
              <input
                className="input awf-node-name"
                value={busBody}
                onChange={(e) => setBusBody(e.target.value)}
                disabled={busy}
                aria-label={t("总线消息")}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() =>
                  void call({
                    op: "bus.send",
                    from_jid: jid,
                    to_jid: toJid,
                    body: busBody,
                  })
                }
              >
                
                {t("发送")}
              </button>
            </div>
          </>
        )}

        {tab === "scope" && (
          <>
            <p className="muted small" style={{ marginTop: 4 }}>
              {t(
                "显式 CollabScope 决定成员可见性、认领与写入权限；未声明时保持历史开放行为。",
              )}
            </p>
            <div className="awf-node-row">
              <span className={`awf-node-pill ${scopeDeclared ? "on" : "off"}`}>
                {scopeDeclared ? t("已声明") : t("未声明（开放兼容）")}
              </span>
            </div>
            <div className="awf-node-row">
              <label className="awf-node-label" htmlFor="wf-collab-scope-visibility">
                {t("可见性策略")}
              </label>
              <select
                id="wf-collab-scope-visibility"
                className="select awf-node-name"
                value={scopeVisibility}
                disabled={busy}
                onChange={(e) => setScopeVisibility(e.target.value as CollabScope["visibility"])}
              >
                <option value="private">{t("私有（仅自己）")}</option>
                <option value="project">{t("项目内可见")}</option>
                <option value="team">{t("团队可见")}</option>
                <option value="org">{t("组织可见")}</option>
              </select>
              <label className="awf-node-label" htmlFor="wf-collab-scope-claim">
                {t("认领策略")}
              </label>
              <select
                id="wf-collab-scope-claim"
                className="select awf-node-name"
                value={scopeClaim}
                disabled={busy}
                onChange={(e) => setScopeClaim(e.target.value as CollabScope["claim"])}
              >
                <option value="owner">{t("仅所有者")}</option>
                <option value="roster">{t("名册成员")}</option>
                <option value="team">{t("团队成员")}</option>
                <option value="any-executor">{t("任意执行器")}</option>
              </select>
              <label className="awf-node-label" htmlFor="wf-collab-scope-patch">
                {t("补丁策略")}
              </label>
              <select
                id="wf-collab-scope-patch"
                className="select awf-node-name"
                value={scopePatch}
                disabled={busy}
                onChange={(e) => setScopePatch(e.target.value as CollabScope["patch"])}
              >
                <option value="owner">{t("仅所有者可写")}</option>
                <option value="admin">{t("管理员可写")}</option>
                <option value="roster-writer">{t("名册写者")}</option>
                <option value="deny">{t("禁止写入")}</option>
              </select>
            </div>
            <div className="awf-node-row">
              <span className="awf-node-label">{t("知识检索层")}</span>
              {(
                [
                  ["project", t("项目库（project）")],
                  ["global", t("全局库（global）")],
                  ["team", t("团队缓存（team）")],
                  ["remote", t("远程（未接线）")],
                  ["all", t("全部可用层")],
                ] as Array<[KnowledgeScope | "all", string]>
              ).map(([value, label]) => (
                <label key={value} className="wf-collab-scope-check">
                  <input
                    type="checkbox"
                    checked={scopeKnowledge.includes(value)}
                    disabled={busy}
                    onChange={() => toggleScopeKnowledge(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
            <p className="muted small">
              {t("知识检索层影响讨论咨询注入与 workflow knowledge 步骤。")}
            </p>
            <div className="awf-node-row">
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || !loopId.trim()}
                onClick={() => void saveScope()}
              >
                {t("保存协作范围")}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy || !loopId.trim() || !scopeDeclared}
                onClick={() => void clearScope()}
              >
                {t("清除声明")}
              </button>
            </div>
          </>
        )}

        {msg && <div className="awf-node-msg err">{translateNotice(locale, msg)}</div>}
        {tab === "summary" && (
          <p className="muted small">
            {t("只读视图：不含密钥或项目文件路径；导入不会覆盖本机 loop")}
          </p>
        )}
        <pre className="wf-collab-json">{payload != null ? JSON.stringify(payload, null, 2) : t("暂无数据，点刷新或先开始 Loop")}</pre>
      </div>
    </CollapsibleCard>
  );
}
