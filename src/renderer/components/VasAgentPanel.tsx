import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Cpu,
  Eraser,
  Loader2,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { useStore } from "../store";
import { requestConfirm } from "./ui/ConfirmHost";
import { useTranslation } from "../i18n";
import { ensureKatex, looksLikeMath, renderMarkdown } from "../markdown";
import { PanelResizer, useResizableWidth } from "./Resizable";
import { extractBindProposalJson } from "../../shared/vas-agent-parse";
import {
  applyDomainBindProposalMerged,
  type DomainBindProposal,
} from "../../shared/domain-bind-suggest";
import { type WorkflowSettings } from "../../shared/workflow-settings";
import {
  buildOfflineDomainCatalog,
  type WorkflowDomain,
} from "../../shared/domain-catalog";
import {
  extractUiTuneProposalJson,
  formatUiTuneContext,
  mergeUiTune,
  type UiTuneSettings,
} from "../../shared/ui-tune";
import {
  cloneAwfVasAgentPersonality,
  DEFAULT_PERSONALITY_ID,
  listAwfVasAgentPersonalities,
  mergeVasAgentPatch,
  newLocalPersonalityId,
  personalityDisplayIcon,
  resolveActivePersonality,
  resolveVasAgentPersonalities,
  shareVasAgentPersonalityToAwf,
  type AwfPersonalityListItem,
  type VasAgentPersonality,
} from "../../shared/vas-agent-personality";
import {
  applySubAgentProposal,
  enrichSubAgentProposal,
  extractSubAgentProposalJson,
  formatSubAgentModelContext,
  groupSubAgentsByDomain,
  highlightSearchMatch,
  newSubAgentId,
  removeVasSubAgent,
  resolveActiveSubAgent,
  searchVasAgentHistory,
  upsertVasSubAgent,
  type VasHistorySearchHit,
  type VasSubAgent,
  type VasSubAgentProposal,
} from "../../shared/vas-agent-subagents";
import { VAS_AGENT_SKILLS, type VasAgentSkillId } from "../../shared/vas-agent-skills";
import type { VasAgentSettings } from "../../shared/settings";
import {
  ACTION_ICON,
  HISTORY_COLLAPSE_KEEP,
  LABEL_ICON,
  PRESET_POOLS,
  PRESET_VISIBLE,
  SKILL_ICONS,
  TAB_ICON,
  VasAgentPersonalityGlyph,
  pickRotatedPresets,
  proposalFromJson,
  readHistoryCollapsed,
  readPresetRotation,
  wantsSubAgentContext,
  writeHistoryCollapsed,
  writePresetRotation,
  type ChatMsg,
  type Mode,
  type PersonalityEditDraft,
  type PresetRotationMap,
  type SubAgentEditDraft,
} from "./vas-agent/constants";
import {
  VasAgentSubAgentEditor,
  VasAgentSubAgentsSelector,
} from "./vas-agent/VasAgentSubAgentsSection";
import { VasAgentPersonalitySection } from "./vas-agent/VasAgentPersonalitySection";
import { VasAgentProposals } from "./vas-agent/VasAgentProposals";

/**
 * 壳层 VAS Agent 侧栏：技能 mode（对话 / 绑定 / 巡检 / 微调）× 类人人设个性。
 * 不创建普通会话；LLM 经主进程 vasAgentChat。
 */
export function VasAgentPanel() {
  const t = useTranslation();
  const [panelWidth, setPanelWidth] = useResizableWidth("vasAgentPanel", 380, 280, 720);
  const open = useStore((s) => s.vasAgentOpen);
  const toggle = useStore((s) => s.toggleVasAgent);
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const notify = useStore((s) => s.notify);
  const bumpWorkflowSettings = useStore((s) => s.bumpWorkflowSettings);
  /** 焦点 Run → 主进程可经 taskref/loop 解析 CollabScope.knowledge */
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

  const modeHint = useStore((s) => s.vasAgentModeHint);
  const [mode, setMode] = useState<Mode>("chat");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [proposal, setProposal] = useState<DomainBindProposal | null>(null);
  const [tuneProposal, setTuneProposal] = useState<UiTuneSettings | null>(null);
  const [subAgentProposal, setSubAgentProposal] = useState<VasSubAgentProposal | null>(null);
  const [lastModel, setLastModel] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const [historyCollapsed, setHistoryCollapsed] = useState(readHistoryCollapsed);
  const [presetRotation, setPresetRotation] = useState<PresetRotationMap>(readPresetRotation);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<VasHistorySearchHit[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [jumpIndex, setJumpIndex] = useState<number | null>(null);

  useEffect(() => {
    writeHistoryCollapsed(historyCollapsed);
  }, [historyCollapsed]);

  useEffect(() => {
    writePresetRotation(presetRotation);
  }, [presetRotation]);

  const advancePresetRotation = useCallback((skillId: VasAgentSkillId) => {
    setPresetRotation((prev) => {
      const pool = PRESET_POOLS[skillId];
      const cur = prev[skillId] ?? 0;
      const next = pool.length > 0 ? (cur + PRESET_VISIBLE) % pool.length : 0;
      return { ...prev, [skillId]: next };
    });
  }, []);

  const [editOpen, setEditOpen] = useState(false);
  const [editDraft, setEditDraft] = useState<PersonalityEditDraft | null>(null);
  const [subEditOpen, setSubEditOpen] = useState(false);
  const [subEditDraft, setSubEditDraft] = useState<SubAgentEditDraft | null>(null);
  /** AWF 公共领域（IPC 缓存；失败回落内置） */
  const [domainOptions, setDomainOptions] = useState<WorkflowDomain[]>(() =>
    buildOfflineDomainCatalog().domains,
  );
  const [awfOpen, setAwfOpen] = useState(false);
  const [awfBusy, setAwfBusy] = useState(false);
  const [awfError, setAwfError] = useState<string | null>(null);
  const [awfItems, setAwfItems] = useState<AwfPersonalityListItem[]>([]);
  const [modelRoutes, setModelRoutes] = useState<Array<{ value: string; label: string }>>([]);

  const defaultModel = settings?.vasAgent?.defaultModel ?? "";
  const subAgents = useMemo(() => settings?.vasAgent?.subAgents ?? [], [settings?.vasAgent?.subAgents]);
  const activeSubAgent = useMemo(
    () => resolveActiveSubAgent(subAgents, settings?.vasAgent?.activeSubAgentId),
    [subAgents, settings?.vasAgent?.activeSubAgentId],
  );
  const personalities = useMemo(
    () => resolveVasAgentPersonalities(settings?.vasAgent?.personalities),
    [settings?.vasAgent?.personalities],
  );
  const activePersonality = useMemo(
    () =>
      resolveActivePersonality(
        settings?.vasAgent?.personalities,
        settings?.vasAgent?.activePersonalityId,
      ),
    [settings?.vasAgent?.personalities, settings?.vasAgent?.activePersonalityId],
  );

  const saveVasAgent = useCallback(
    async (patch: Partial<VasAgentSettings>) => {
      const next = mergeVasAgentPatch(
        (settings?.vasAgent ?? {}) as VasAgentSettings & Record<string, unknown>,
        patch as Partial<VasAgentSettings & Record<string, unknown>>,
      );
      await useStore.getState().updateSettings({ vasAgent: next });
    },
    [settings?.vasAgent],
  );

  const persistUserPersonalities = useCallback(
    async (list: VasAgentPersonality[], activeId?: string) => {
      const stored = list.filter((p) => p.source !== "builtin");
      await saveVasAgent({
        personalities: stored,
        activePersonalityId: activeId ?? settings?.vasAgent?.activePersonalityId ?? DEFAULT_PERSONALITY_ID,
      });
    },
    [saveVasAgent, settings?.vasAgent?.activePersonalityId],
  );

  useEffect(() => {
    if (!open || !modeHint) return;
    setMode(modeHint);
    useStore.setState({ vasAgentModeHint: null });
  }, [open, modeHint]);

  useEffect(() => {
    if (!open || !bridge?.workflowModelRoutes) return;
    let cancelled = false;
    void (async () => {
      try {
        const { routes } = await bridge.workflowModelRoutes();
        if (!cancelled) {
          setModelRoutes(routes.map((r) => ({ value: r.value, label: r.label || r.value })));
        }
      } catch {
        if (!cancelled) setModelRoutes([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, bridge, settings?.providers]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      try {
        const result = await bridge?.domainCatalogGet?.();
        if (cancelled) return;
        if (result?.cache?.domains?.length) {
          setDomainOptions(result.cache.domains);
          return;
        }
      } catch {
        /* offline / IPC 缺失 → 内置 */
      }
      if (!cancelled) setDomainOptions(buildOfflineDomainCatalog().domains);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, bridge]);

  const domainTitleById = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of domainOptions) m.set(d.id, d.title || d.id);
    return m;
  }, [domainOptions]);

  const subAgentGroups = useMemo(
    () => groupSubAgentsByDomain(subAgents, domainOptions.map((d) => d.id)),
    [subAgents, domainOptions],
  );

  const activeSubId = mode === "chat" ? activeSubAgent?.id : undefined;

  const loadHistory = useCallback(async () => {
    if (!bridge?.vasAgentHistory) return;
    const { messages: hist } = await bridge.vasAgentHistory({
      mode,
      subAgentId: activeSubId,
    });
    setMessages(hist.filter((m) => m.role !== "system"));
    setJumpIndex(null);
  }, [bridge, mode, activeSubId]);

  useEffect(() => {
    if (!open) return;
    void loadHistory();
  }, [open, mode, activeSubId, loadHistory]);

  const runGlobalSearch = useCallback(
    async (q: string) => {
      setSearchQuery(q);
      if (!q.trim() || !bridge?.vasAgentHistoryAll) {
        setSearchHits([]);
        return;
      }
      try {
        const { threads } = await bridge.vasAgentHistoryAll();
        setSearchHits(searchVasAgentHistory(threads, q));
      } catch {
        setSearchHits([]);
      }
    },
    [bridge],
  );

  const setPanelModel = useCallback(
    async (model: string) => {
      const next = model.trim();
      await saveVasAgent({ defaultModel: next || undefined });
      setLastModel("");
    },
    [saveVasAgent],
  );

  useEffect(() => {
    if (!open) return;
    const needsMath = messages.some(
      (m) => m.role === "assistant" && looksLikeMath(m.content),
    );
    if (needsMath) void ensureKatex();
  }, [open, messages]);

  const buildBindContext = useCallback(async (): Promise<string> => {
    if (!bridge?.workflowSettingsGet) return "";
    const wf = await bridge.workflowSettingsGet();
    const routes = (await bridge.workflowModelRoutes?.())?.routes ?? [];
    const bindings = wf.capabilityBindings ?? [];
    const routeBinds = wf.routeBindings ?? [];
    const lines = [
      "【本机工作流绑定上下文】",
      `defaultDomain=${wf.defaultDomain ?? "general"} defaultRole=${wf.defaultRole ?? wf.defaultCapability ?? ""}`,
      `capabilityBindings=${bindings.length} routeBindings=${routeBinds.length}`,
      "现有 capability 绑定：",
      ...bindings.slice(0, 40).map(
        (b) =>
          `- ${b.capability}@${b.difficulty ?? "standard"} → ${(b.models ?? []).join(" | ") || "(空)"}`,
      ),
      "可用模型路由（截断）：",
      ...routes.slice(0, 40).map((r) => `- ${r.value}`),
    ];
    const providers = settings?.providers ?? {};
    for (const e of Object.values(providers)) {
      if (!e?.enabled) continue;
      const pri = e.plan?.usagePriority;
      const ui = e.plan?.usageIntent;
      lines.push(
        `套餐 ${e.id}: priority=${pri ?? "中性"} prefer=${(ui?.preferFor ?? []).join(",") || "-"} note=${ui?.note ?? "-"}`,
      );
    }
    const cat = buildOfflineDomainCatalog();
    lines.push(`领域目录（离线）：${cat.domains.map((d) => d.id).join(", ")}`);
    return lines.join("\n");
  }, [bridge, settings?.providers]);

  const buildScanContext = useCallback(async (): Promise<string> => {
    const projects = settings?.recentProjects ?? [];
    if (!bridge?.projectIssuesBatch) {
      const lines = ["【最近项目】", ...projects.map((p) => `- ${p.path}`)];
      return lines.join("\n");
    }
    const { results } = await bridge.projectIssuesBatch({
      cwds: projects.map((p) => p.path),
    });
    const lines = ["【最近项目任务事实包】"];
    for (const row of results) {
      lines.push(`\n## ${row.name}\npath: ${row.cwd}`);
      if (!row.result.ok) {
        lines.push(`error: ${row.result.error ?? "失败"}`);
        continue;
      }
      const issues = row.result.issues;
      const closed = issues.filter((i) => i.status === "closed").length;
      const inProg = issues.filter(
        (i) => i.status === "in-progress" || i.status === "in_progress",
      ).length;
      lines.push(
        `total=${issues.length} open=${issues.length - closed} in_progress=${inProg} closed=${closed}`,
      );
      for (const i of issues
        .filter((x) => x.status !== "closed")
        .sort((a, b) => a.priority - b.priority)
        .slice(0, 12)) {
        lines.push(`- [P${i.priority}][${i.status}] ${i.id} ${i.title}`);
      }
    }
    return lines.join("\n");
  }, [bridge, settings?.recentProjects]);

  const send = async (text: string, opts?: { reset?: boolean }) => {
    const q = text.trim();
    if (!q || !bridge?.vasAgentChat || busy) return;
    setBusy(true);
    setError(null);
    setProposal(null);
    setTuneProposal(null);
    setSubAgentProposal(null);
    setMessages((m) => [...m, { role: "user", content: q }]);
    setInput("");
    try {
      let context: string | undefined;
      if (mode === "bind") context = await buildBindContext();
      if (mode === "scan") context = await buildScanContext();
      if (mode === "tune") context = formatUiTuneContext(settings?.ui?.tune);
      if (mode === "agents" || (mode === "chat" && wantsSubAgentContext(q))) {
        const routes = (await bridge.workflowModelRoutes?.())?.routes ?? [];
        context = formatSubAgentModelContext(settings?.providers, routes, subAgents);
      }
      const modelForTurn =
        defaultModel ||
        (mode === "chat"
          ? activeSubAgent?.preferredModel || activeSubAgent?.preferredModels?.[0]
          : undefined) ||
        undefined;
      const result = await bridge.vasAgentChat({
        mode,
        text: q,
        context,
        model: modelForTurn,
        reset: opts?.reset,
        subAgentId: activeSubId,
        ...(mode === "chat" && focusedRunId ? { runId: focusedRunId } : {}),
      });
      if (!result.ok) {
        setError(result.error);
        setMessages((m) => m.slice(0, -1));
        return;
      }
      setLastModel(result.model);
      setMessages(result.messages.filter((m) => m.role !== "system"));
      if (mode === "bind") {
        setProposal(proposalFromJson(extractBindProposalJson(result.reply)));
      }
      if (mode === "tune") {
        setTuneProposal(extractUiTuneProposalJson(result.reply));
      }
      if (mode === "chat" || mode === "agents") {
        const rawProposal = extractSubAgentProposalJson(result.reply);
        setSubAgentProposal(
          rawProposal ? enrichSubAgentProposal(subAgents, rawProposal) : null,
        );
      }
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
      setMessages((m) => m.slice(0, -1));
    } finally {
      setBusy(false);
    }
  };

  const resetChat = async () => {
    if (!bridge?.vasAgentReset) return;
    await bridge.vasAgentReset({ mode, subAgentId: activeSubId });
    setMessages([]);
    setProposal(null);
    setTuneProposal(null);
    setSubAgentProposal(null);
    setError(null);
  };

  const setActiveSubAgentId = async (id: string) => {
    await saveVasAgent({
      activeSubAgentId: id.trim() || undefined,
    });
  };

  const applySubAgentProposalConfirm = async () => {
    if (!subAgentProposal) return;
    setBusy(true);
    setError(null);
    try {
      const existingIds = new Set(subAgents.map((s) => s.id));
      const next = applySubAgentProposal(subAgents, subAgentProposal);
      const proposed = subAgentProposal.subAgents;
      const allUpdates =
        proposed.length > 0 && proposed.every((p) => existingIds.has(p.id));
      const activate = allUpdates
        ? proposed[0]?.id
        : next[next.length - 1]?.id;
      await saveVasAgent({
        subAgents: next,
        ...(activate ? { activeSubAgentId: activate } : {}),
      });
      notify("info", allUpdates ? t("子代理已更新") : t("已创建子代理"));
      setSubAgentProposal(null);
      setMode("chat");
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const openEditSubAgent = () => {
    if (!activeSubAgent) return;
    setSubEditDraft({
      id: activeSubAgent.id,
      name: activeSubAgent.name,
      rolePrompt: activeSubAgent.rolePrompt,
      description: activeSubAgent.description ?? "",
      role: activeSubAgent.role ?? "",
      icon: activeSubAgent.icon ?? "",
      preferredModel: activeSubAgent.preferredModel ?? activeSubAgent.preferredModels?.[0] ?? "",
      tags: (activeSubAgent.tags ?? []).join(", "),
      domain: activeSubAgent.domain ?? "",
    });
    setSubEditOpen(true);
  };

  const openCreateSubAgentEditor = () => {
    setSubEditDraft({
      name: t("自定义子代理"),
      rolePrompt: "",
      description: "",
      role: "",
      icon: "",
      preferredModel: "",
      tags: "",
      domain: "",
    });
    setSubEditOpen(true);
  };

  const saveEditSubAgent = async () => {
    if (!subEditDraft) return;
    const name = subEditDraft.name.trim();
    const rolePrompt = subEditDraft.rolePrompt.trim();
    if (!name || !rolePrompt) {
      setError(t("子代理名称与角色提示不能为空"));
      return;
    }
    const tags = subEditDraft.tags
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const id = subEditDraft.id?.trim() || newSubAgentId();
    const domain = subEditDraft.domain.trim();
    const entry: VasSubAgent = {
      id,
      name,
      rolePrompt,
      ...(subEditDraft.description.trim()
        ? { description: subEditDraft.description.trim() }
        : {}),
      ...(subEditDraft.role.trim() ? { role: subEditDraft.role.trim() } : {}),
      ...(subEditDraft.icon.trim() ? { icon: subEditDraft.icon.trim().slice(0, 8) } : {}),
      ...(subEditDraft.preferredModel.trim().includes("/")
        ? { preferredModel: subEditDraft.preferredModel.trim() }
        : {}),
      ...(tags.length ? { tags } : {}),
      ...(domain ? { domain } : {}),
    };
    const next = upsertVasSubAgent(subAgents, entry);
    await saveVasAgent({
      subAgents: next,
      activeSubAgentId: id,
    });
    setSubEditOpen(false);
    setSubEditDraft(null);
    notify("info", subEditDraft.id ? t("子代理已更新") : t("子代理已保存"));
  };

  const deleteActiveSubAgent = async () => {
    if (!activeSubAgent) return;
    if (!(await requestConfirm({ message: t("确定删除当前子代理？"), danger: true }))) return;
    const deletedId = activeSubAgent.id;
    const next = removeVasSubAgent(subAgents, deletedId);
    await saveVasAgent({
      subAgents: next,
      activeSubAgentId: undefined,
    });
    setSubEditOpen(false);
    setSubEditDraft(null);
    if (bridge?.vasAgentReset) {
      await bridge.vasAgentReset({ mode: "chat", subAgentId: deletedId });
    }
    notify("info", t("子代理已删除"));
  };

  const jumpToSearchHit = async (hit: VasHistorySearchHit) => {
    const nextMode = (
      hit.mode === "bind" ||
      hit.mode === "scan" ||
      hit.mode === "tune" ||
      hit.mode === "chat" ||
      hit.mode === "agents"
        ? hit.mode
        : "chat"
    ) as Mode;
    setMode(nextMode);
    if (hit.subAgentId) {
      await saveVasAgent({ activeSubAgentId: hit.subAgentId });
    } else if (nextMode === "chat") {
      await saveVasAgent({ activeSubAgentId: undefined });
    }
    setHistoryCollapsed(false);
    setJumpIndex(hit.messageIndex);
    setSearchOpen(false);
  };

  const visibleMessages = useMemo(() => {
    if (!historyCollapsed || messages.length <= HISTORY_COLLAPSE_KEEP) return messages;
    return messages.slice(-HISTORY_COLLAPSE_KEEP);
  }, [messages, historyCollapsed]);

  const hiddenCount = Math.max(0, messages.length - visibleMessages.length);
  const visibleStartIndex = messages.length - visibleMessages.length;
  /** 不足 KEEP+1 条时卷起无意义；禁用态用 title 说明（外层 wrap 保证 disabled 按钮也能 hover） */
  const historyFoldDisabled = messages.length <= HISTORY_COLLAPSE_KEEP;
  const historyFoldTitle = historyFoldDisabled
    ? t("消息不超过 {0} 条时无需展开或卷起历史").replace(
        "{0}",
        String(HISTORY_COLLAPSE_KEEP),
      )
    : historyCollapsed
      ? t("展开历史")
      : t("卷起历史");

  useEffect(() => {
    if (jumpIndex != null) {
      const el = listRef.current?.querySelector(`[data-msg-index="${jumpIndex}"]`);
      if (el && "scrollIntoView" in el) {
        (el as HTMLElement).scrollIntoView({ block: "center" });
      }
      return;
    }
    if (listRef.current && typeof listRef.current.scrollTo === "function") {
      listRef.current.scrollTo({ top: listRef.current.scrollHeight });
    }
  }, [messages, busy, jumpIndex, visibleMessages]);

  const applyProposal = async (overwrite: boolean) => {
    if (!proposal || !bridge?.workflowSettingsGet || !bridge.workflowSettingsSet) return;
    setBusy(true);
    setError(null);
    try {
      const wf = await bridge.workflowSettingsGet();
      const merged = applyDomainBindProposalMerged(wf, proposal, {
        mode: overwrite ? "overwrite" : "fillEmpty",
      });
      const saved = await bridge.workflowSettingsSet({
        ...wf,
        capabilityBindings: merged.capabilityBindings,
        routeBindings: merged.routeBindings,
      } satisfies WorkflowSettings);
      bumpWorkflowSettings();
      void saved;
      notify(
        "info",
        overwrite ? t("已按提案覆盖写入能力绑定") : t("已按提案填充空槽绑定"),
      );
      setProposal(null);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const applyTuneProposal = async () => {
    if (!tuneProposal || !settings) return;
    setBusy(true);
    setError(null);
    try {
      const next = mergeUiTune(settings.ui.tune, tuneProposal);
      await useStore.getState().updateSettings({
        ui: { ...settings.ui, tune: next } as typeof settings.ui,
      });
      notify("info", t("已应用界面微调提案"));
      setTuneProposal(null);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const setActivePersonality = async (id: string) => {
    await saveVasAgent({ activePersonalityId: id || DEFAULT_PERSONALITY_ID });
  };

  const openCreatePersonality = () => {
    setEditDraft({
      name: t("自定义个性"),
      systemPrompt: "",
      description: "",
      icon: "✨",
    });
    setEditOpen(true);
  };

  const openEditPersonality = () => {
    if (activePersonality.source === "builtin") {
      // 内置：另存为本地副本再编辑
      setEditDraft({
        name: `${activePersonality.name} (${t("副本")})`,
        systemPrompt: activePersonality.systemPrompt,
        description: activePersonality.description ?? "",
        icon: activePersonality.icon ?? "",
      });
    } else {
      setEditDraft({
        id: activePersonality.id,
        name: activePersonality.name,
        systemPrompt: activePersonality.systemPrompt,
        description: activePersonality.description ?? "",
        icon: activePersonality.icon ?? "",
      });
    }
    setEditOpen(true);
  };

  const saveEditPersonality = async () => {
    if (!editDraft) return;
    const name = editDraft.name.trim();
    const systemPrompt = editDraft.systemPrompt.trim();
    if (!name || !systemPrompt) {
      setError(t("个性名称与提示词不能为空"));
      return;
    }
    const icon = personalityDisplayIcon({ icon: editDraft.icon });
    const description = editDraft.description.trim() || undefined;
    const existing = personalities.filter((p) => p.source !== "builtin");
    let next: VasAgentPersonality[];
    let activeId: string;
    const buildLocal = (id: string, source: "local" | "awf", awfId?: string): VasAgentPersonality => ({
      id,
      name,
      systemPrompt,
      source,
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
      ...(awfId ? { awfId } : {}),
    });
    if (editDraft.id) {
      activeId = editDraft.id;
      const prev = existing.find((p) => p.id === editDraft.id);
      const entry = buildLocal(
        editDraft.id,
        prev?.source === "awf" ? "awf" : "local",
        prev?.awfId,
      );
      next = existing.some((p) => p.id === editDraft.id)
        ? existing.map((p) => (p.id === editDraft.id ? entry : p))
        : [...existing, entry];
    } else {
      activeId = newLocalPersonalityId();
      next = [...existing, buildLocal(activeId, "local")];
    }
    await persistUserPersonalities(next, activeId);
    setEditOpen(false);
    setEditDraft(null);
    notify("info", t("个性已保存"));
  };

  const deleteActivePersonality = async () => {
    if (activePersonality.source === "builtin") {
      setError(t("内置个性不可删除"));
      return;
    }
    if (!(await requestConfirm({ message: t("确定删除当前个性？"), danger: true }))) return;
    const next = personalities.filter(
      (p) => p.source !== "builtin" && p.id !== activePersonality.id,
    );
    await persistUserPersonalities(next, DEFAULT_PERSONALITY_ID);
    notify("info", t("个性已删除"));
  };

  const loadAwfLibrary = async () => {
    if (!bridge?.awfProxy) {
      setAwfError(t("当前版本不支持 AWF 代理"));
      return;
    }
    setAwfBusy(true);
    setAwfError(null);
    try {
      const r = await listAwfVasAgentPersonalities((args) => bridge.awfProxy!(args));
      if (!r.ok) {
        setAwfItems([]);
        setAwfError(
          r.unavailable
            ? t("AWF 个性库暂不可用（平台未提供接口或未配置）")
            : r.needsLogin
              ? t("请先登录 AWF 平台账号")
              : r.error,
        );
        return;
      }
      setAwfItems(r.items);
      if (r.items.length === 0) {
        setAwfError(t("个性库为空"));
      }
    } catch (err) {
      setAwfError(String((err as Error)?.message ?? err));
    } finally {
      setAwfBusy(false);
    }
  };

  const openAwfLibrary = () => {
    setAwfOpen(true);
    void loadAwfLibrary();
  };

  const cloneFromAwf = async (item: AwfPersonalityListItem) => {
    if (!bridge?.awfProxy) return;
    setAwfBusy(true);
    setAwfError(null);
    try {
      const r = await cloneAwfVasAgentPersonality((args) => bridge.awfProxy!(args), item);
      if (!r.ok) {
        setAwfError(
          r.unavailable
            ? t("AWF 个性库暂不可用（平台未提供接口或未配置）")
            : r.needsLogin
              ? t("请先登录 AWF 平台账号")
              : r.error,
        );
        return;
      }
      const existing = personalities.filter((p) => p.source !== "builtin");
      const withoutDup = existing.filter(
        (p) => p.id !== r.personality.id && p.awfId !== r.personality.awfId,
      );
      await persistUserPersonalities([...withoutDup, r.personality], r.personality.id);
      setAwfOpen(false);
      notify("info", t("已从 AWF 克隆个性"));
    } catch (err) {
      setAwfError(String((err as Error)?.message ?? err));
    } finally {
      setAwfBusy(false);
    }
  };

  const shareActiveToAwf = async () => {
    if (!bridge?.awfProxy) {
      setError(t("当前版本不支持 AWF 代理"));
      return;
    }
    if (activePersonality.source === "builtin") {
      setError(t("请先将内置个性另存为自定义再分享"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await shareVasAgentPersonalityToAwf((args) => bridge.awfProxy!(args), activePersonality);
      if (!r.ok) {
        setError(
          r.unavailable
            ? t("AWF 个性库暂不可用（平台未提供接口或未配置）")
            : r.needsLogin
              ? t("请先登录 AWF 平台账号")
              : r.error,
        );
        return;
      }
      const existing = personalities.filter((p) => p.source !== "builtin");
      const next = existing.map((p) =>
        p.id === activePersonality.id ? { ...p, awfId: r.awfId, source: "awf" as const } : p,
      );
      await persistUserPersonalities(next, activePersonality.id);
      notify("info", t("个性已分享到 AWF"));
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
    } finally {
      setBusy(false);
    }
  };

  const activeSkill = useMemo(
    () => VAS_AGENT_SKILLS.find((s) => s.id === mode) ?? VAS_AGENT_SKILLS[0]!,
    [mode],
  );

  const chips = useMemo(() => {
    const pool = PRESET_POOLS[mode];
    const start = presetRotation[mode] ?? 0;
    return pickRotatedPresets(pool, start, PRESET_VISIBLE).map((key) => t(key));
  }, [mode, presetRotation, t]);

  if (!open) return null;

  return (
    <aside
      className="notes-panel vas-agent-panel"
      style={{ width: panelWidth }}
      data-testid="vas-agent-panel"
      aria-label={t("VAS Agent（壳层助手）")}
    >
      <PanelResizer
        width={panelWidth}
        setWidth={setPanelWidth}
        side="right"
        min={280}
        max={720}
        defaultWidth={380}
        label={`Resize ${t("VAS Agent（壳层助手）")}`}
      />
      <div className="drawer-head">
        <span className="file-panel-title">
          <VasAgentPersonalityGlyph icon={activePersonality.icon} size={14} /> {t("VAS Agent")}
          <span className="vas-agent-role-badge muted">{t("壳层助手")}</span>
        </span>
        <span className="file-panel-actions">
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("清空对话")}
            onClick={() => void resetChat()}
            disabled={busy}
          >
            <Eraser size={ACTION_ICON} aria-hidden />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            title={t("关闭面板")}
            onClick={toggle}
            data-testid="vas-agent-close"
          >
            <X size={ACTION_ICON} aria-hidden />
          </button>
        </span>
      </div>

      <div className="vas-agent-skills" data-testid="vas-agent-skills">
        <div className="vas-agent-skills-label muted">
          <Sparkles size={LABEL_ICON} aria-hidden />
          <span>{t("技能")}</span>
        </div>
        <div className="vas-agent-skills-chrome">
          <div className="vas-agent-modes" role="tablist" aria-label={t("技能")}>
            {VAS_AGENT_SKILLS.map((skill) => {
              const SkillIcon = SKILL_ICONS[skill.id];
              const label = t(skill.name);
              const tip = `${label} — ${t(skill.description)}`;
              return (
                <button
                  key={skill.id}
                  type="button"
                  role="tab"
                  className={`btn btn-ghost btn-icon vas-agent-mode-tab${mode === skill.id ? " is-active" : ""}`}
                  aria-selected={mode === skill.id}
                  aria-controls="vas-agent-skill-config"
                  aria-label={label}
                  title={tip}
                  data-testid={`vas-agent-mode-${skill.id}`}
                  onClick={() => {
                    setMode(skill.id);
                    setProposal(null);
                    setTuneProposal(null);
                    setSubAgentProposal(null);
                  }}
                >
                  <SkillIcon size={TAB_ICON} aria-hidden />
                </button>
              );
            })}
          </div>
          <div className="vas-agent-skill-arc" data-testid="vas-agent-skill-arc">
            <div
              className="vas-agent-skill-arc-title"
              data-testid="vas-agent-skill-arc-title"
              title={t(activeSkill.description)}
            >
              {t(activeSkill.name)}
            </div>
          </div>
        </div>

        <div
          className="vas-agent-skill-config"
          id="vas-agent-skill-config"
          role="tabpanel"
          data-testid="vas-agent-skill-config"
          aria-label={t(activeSkill.name)}
        >
          <div className="vas-agent-model-row" data-testid="vas-agent-model-row">
            <label className="vas-agent-personality-label" htmlFor="vas-agent-model-select">
              <Cpu size={LABEL_ICON} aria-hidden />
              <span>{t("模型")}</span>
            </label>
            <select
              id="vas-agent-model-select"
              className="input"
              data-testid="vas-agent-model-select"
              value={defaultModel}
              disabled={busy}
              title={t("切换讨论所用模型，无需进入设置")}
              onChange={(e) => void setPanelModel(e.target.value)}
            >
              <option value="">{t("跟随路由默认")}</option>
              {defaultModel && !modelRoutes.some((r) => r.value === defaultModel) ? (
                <option value={defaultModel}>{defaultModel}</option>
              ) : null}
              {modelRoutes.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            {lastModel ? (
              <span className="vas-agent-model-used muted" title={t("本轮实际路由")}>
                {lastModel}
              </span>
            ) : null}
          </div>

          <VasAgentSubAgentsSelector
            activeSubAgent={activeSubAgent}
            subAgentGroups={subAgentGroups}
            domainTitleById={domainTitleById}
            busy={busy}
            mode={mode}
            onSelectSubAgent={setActiveSubAgentId}
            onOpenCreate={openCreateSubAgentEditor}
            onOpenEdit={openEditSubAgent}
            onSpawnByChat={() => {
              setMode("agents");
              setInput(t("根据套餐意愿创建文案、开发、调研子代理"));
            }}
            onDeleteActive={deleteActiveSubAgent}
          />
        </div>
      </div>

      {subEditOpen && subEditDraft && (
        <VasAgentSubAgentEditor
          subEditDraft={subEditDraft}
          setSubEditDraft={setSubEditDraft}
          domainOptions={domainOptions}
          modelRoutes={modelRoutes}
          onSave={saveEditSubAgent}
          onCancel={() => {
            setSubEditOpen(false);
            setSubEditDraft(null);
          }}
        />
      )}

      <VasAgentPersonalitySection
        personalities={personalities}
        activePersonality={activePersonality}
        busy={busy}
        hasAwfProxy={Boolean(bridge?.awfProxy)}
        editOpen={editOpen}
        editDraft={editDraft}
        setEditDraft={setEditDraft}
        onCloseEdit={() => {
          setEditOpen(false);
          setEditDraft(null);
        }}
        onSelectPersonality={setActivePersonality}
        onOpenCreate={openCreatePersonality}
        onOpenEdit={openEditPersonality}
        onDeleteActive={deleteActivePersonality}
        onSaveEdit={saveEditPersonality}
        awfOpen={awfOpen}
        awfBusy={awfBusy}
        awfError={awfError}
        awfItems={awfItems}
        onOpenAwfLibrary={openAwfLibrary}
        onCloseAwfLibrary={() => setAwfOpen(false)}
        onRefreshAwfLibrary={loadAwfLibrary}
        onCloneFromAwf={cloneFromAwf}
        onShareActiveToAwf={shareActiveToAwf}
      />

      <div className="vas-agent-history-toolbar" data-testid="vas-agent-history-toolbar">
        <span
          className="vas-agent-history-collapse-wrap"
          data-testid="vas-agent-history-collapse-wrap"
          title={historyFoldTitle}
        >
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            data-testid="vas-agent-history-collapse"
            title={historyFoldTitle}
            aria-label={historyFoldTitle}
            aria-expanded={!historyCollapsed}
            aria-controls="vas-agent-messages"
            onClick={() => setHistoryCollapsed((c) => !c)}
            disabled={historyFoldDisabled}
          >
            {historyCollapsed ? (
              <ChevronDown size={TAB_ICON} aria-hidden />
            ) : (
              <ChevronUp size={TAB_ICON} aria-hidden />
            )}
            <span>
              {historyCollapsed
                ? hiddenCount > 0
                  ? t("展开历史（{0}）").replace("{0}", String(hiddenCount))
                  : t("展开历史")
                : t("卷起历史")}
            </span>
          </button>
        </span>
        <button
          type="button"
          className={`btn btn-ghost btn-sm${searchOpen ? " is-active" : ""}`}
          data-testid="vas-agent-history-search-toggle"
          title={t("全局搜索历史")}
          aria-expanded={searchOpen}
          onClick={() => {
            setSearchOpen((o) => !o);
            if (searchOpen) {
              setSearchQuery("");
              setSearchHits([]);
            }
          }}
        >
          <Search size={TAB_ICON} aria-hidden />
          <span>{t("搜索")}</span>
        </button>
      </div>

      {searchOpen && (
        <div className="vas-agent-history-search" data-testid="vas-agent-history-search">
          <input
            className="input"
            data-testid="vas-agent-history-search-input"
            value={searchQuery}
            placeholder={t("搜索全部历史对话…")}
            onChange={(e) => void runGlobalSearch(e.target.value)}
          />
          {searchHits.length > 0 && (
            <ul className="vas-agent-search-hits">
              {searchHits.map((hit, i) => (
                <li key={`${hit.threadKey}-${hit.messageIndex}-${i}`}>
                  <button
                    type="button"
                    className="vas-agent-search-hit"
                    data-testid={`vas-agent-search-hit-${i}`}
                    onClick={() => void jumpToSearchHit(hit)}
                  >
                    <span className="muted">
                      {hit.subAgentId
                        ? `${t("子代理")} · ${hit.subAgentId}`
                        : hit.mode}
                    </span>
                    <span
                      dangerouslySetInnerHTML={{
                        __html: highlightSearchMatch(hit.snippet, searchQuery),
                      }}
                    />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {searchQuery.trim() && searchHits.length === 0 && (
            <div className="muted vas-agent-search-empty">{t("无匹配")}</div>
          )}
        </div>
      )}

      <div
        className="vas-agent-messages"
        id="vas-agent-messages"
        ref={listRef}
        data-testid="vas-agent-messages"
      >
        {messages.length === 0 && (
          <div className="vas-agent-empty">
            <Sparkles size={18} />
            <p>
              {mode === "bind"
                ? t("多轮澄清后可生成绑定提案，确认后写入本机工作流设置。")
                : mode === "scan"
                  ? t("将扫描设置中的最近项目（recentProjects）并生成报告。")
                  : mode === "tune"
                    ? t("描述期望的疏密/字号/控件观感，确认后写入 settings.ui.tune。")
                    : mode === "agents"
                      ? t("结合套餐意愿与模型偏置，建议专业化子代理；确认后写入本机。")
                      : t("壳层助手：不占用会话列表。可对话创建子代理。")}
            </p>
            <div className="vas-agent-chips" data-testid="vas-agent-chips">
              {chips.map((c, i) => (
                <button
                  key={`${mode}-${presetRotation[mode] ?? 0}-${i}`}
                  type="button"
                  className="btn btn-ghost btn-sm vas-agent-chip"
                  data-testid={`vas-agent-chip-${i}`}
                  disabled={busy}
                  onClick={() => void send(c)}
                >
                  <ArrowLeft size={11} className="vas-agent-chip-arrow" aria-hidden />
                  <span>{c}</span>
                </button>
              ))}
              <button
                type="button"
                className="btn btn-ghost btn-icon vas-agent-chips-rotate"
                data-testid="vas-agent-chips-rotate"
                title={t("换一批预设问题")}
                aria-label={t("换一批预设问题")}
                disabled={busy}
                onClick={() => advancePresetRotation(mode)}
              >
                <RefreshCw size={TAB_ICON} aria-hidden />
              </button>
            </div>
          </div>
        )}
        {hiddenCount > 0 && (
          <button
            type="button"
            className="vas-agent-history-folded muted"
            data-testid="vas-agent-history-folded"
            title={t("展开历史")}
            onClick={() => setHistoryCollapsed(false)}
          >
            <ChevronDown size={TAB_ICON} aria-hidden />
            {t("已卷起 {0} 条历史").replace("{0}", String(hiddenCount))}
          </button>
        )}
        {visibleMessages.map((m, vi) => {
          const i = visibleStartIndex + vi;
          const highlight = jumpIndex === i;
          if (m.role === "assistant") {
            return (
              <div
                key={`${m.role}-${i}`}
                className={`vas-agent-bubble vas-agent-assistant md-body${highlight ? " is-search-hit" : ""}`}
                data-testid="vas-agent-msg-assistant"
                data-msg-index={i}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(m.content) }}
              />
            );
          }
          return (
            <div
              key={`${m.role}-${i}`}
              className={`vas-agent-bubble vas-agent-${m.role}${highlight ? " is-search-hit" : ""}`}
              data-testid={`vas-agent-msg-${m.role}`}
              data-msg-index={i}
            >
              <pre>{m.content}</pre>
            </div>
          );
        })}
        {busy && (
          <div className="vas-agent-busy">
            <Loader2 size={ACTION_ICON} className="spin" aria-hidden /> {t("思考中…")}
          </div>
        )}
      </div>

      <VasAgentProposals
        proposal={proposal}
        tuneProposal={tuneProposal}
        subAgentProposal={subAgentProposal}
        busy={busy}
        onApplyProposal={applyProposal}
        onDismissProposal={() => setProposal(null)}
        onApplyTuneProposal={applyTuneProposal}
        onDismissTuneProposal={() => setTuneProposal(null)}
        onApplySubAgentProposal={applySubAgentProposalConfirm}
        onDismissSubAgentProposal={() => setSubAgentProposal(null)}
      />

      {error && <div className="setting-desc error">{error}</div>}

      <form
        className="vas-agent-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
      >
        <textarea
          className="input"
          rows={2}
          value={input}
          disabled={busy || !bridge?.vasAgentChat}
          placeholder={
            !bridge?.vasAgentChat
              ? t("当前版本不支持 VAS Agent（请重启应用）")
              : t("输入消息…")
          }
          data-testid="vas-agent-input"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(input);
            }
          }}
        />
        <button
          type="submit"
          className="btn btn-primary btn-icon"
          disabled={busy || !input.trim() || !bridge?.vasAgentChat}
          title={t("发送")}
          data-testid="vas-agent-send"
        >
          <Send size={ACTION_ICON} aria-hidden />
        </button>
      </form>
    </aside>
  );
}
