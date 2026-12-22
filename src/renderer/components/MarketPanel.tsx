import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "../store";
import { BookMarked, Download, ExternalLink, LayoutTemplate, RefreshCw, Share2, Store, Users, Workflow } from "lucide-react";
import { parseCommunityFeed } from "../../shared/awf-community";
import {
  capabilityStatusLabel,
  mergeCapabilityEntries,
  parseCapabilityMarketFeed,
  parseCapabilityMarketTotal,
} from "../../shared/awf-capability-market";
import { hideCommunityShare, withdrawCommunityShare } from "../../shared/awf-publish";
import { parseKnowledgePackList } from "../../shared/awf-knowledge-publish";
import { useTranslation } from "../i18n";
import { useAwfAuth } from "../hooks/useAwfAuth";
import { MarketWorkflowPreview } from "./MarketWorkflowPreview";
import { MarketAuthPanel } from "./market/MarketAuthPanel";
import { MarketCapabilityDetail } from "./market/MarketCapabilityDetail";
import { entriesOf, yamlOf, type ImportKind, type ListEntry, type MarketTab } from "./market/types";

const MARKET_QUERY_DEBOUNCE_MS = 300;

export function MarketPanel() {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const [tab, setTab] = useState<MarketTab>("templates");
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState<string | null>(null);
  const [entries, setEntries] = useState<ListEntry[]>([]);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ListEntry | null>(null);
  const [yamlPreview, setYamlPreview] = useState("");
  const [previewMode, setPreviewMode] = useState<"chart" | "yaml">("chart");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ level: "ok" | "err"; text: string } | null>(null);
  const { auth, signedIn, authUserId, refreshAwfAuth, submitAwfAuth, logoutAwfAuth } = useAwfAuth();
  const [showAuth, setShowAuth] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [capEndpointUrl, setCapEndpointUrl] = useState("");
  const [capSubTitle, setCapSubTitle] = useState("");
  const [capMethod, setCapMethod] = useState<"POST" | "GET" | "PUT" | "PATCH">("POST");
  const [capSubDesc, setCapSubDesc] = useState("");
  const [capAuthToken, setCapAuthToken] = useState("");
  const [marketFilter, setMarketFilter] = useState<"all" | "open" | "mine">("all");
  const [selectingSubId, setSelectingSubId] = useState<number | null>(null);
  const [cancellingReq, setCancellingReq] = useState(false);
  const [marketTotal, setMarketTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [creditsBalance, setCreditsBalance] = useState<number | null>(null);
  const [probingEndpoint, setProbingEndpoint] = useState(false);
  const [probeState, setProbeState] = useState<{
    key: string;
    ok: boolean;
    tone: "ok" | "warn" | "err";
    text: string;
  } | null>(null);

  const forceAuth = useStore((s) => s.awfMarketForceAuth);
  const focusShareId = useStore((s) => s.marketFocusShareId);
  const loadSeq = useRef(0);
  const detailSeq = useRef(0);
  // 搜索输入防抖：停顿 300ms 后才请求，避免逐字打满服务端并清空详情
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const h = window.setTimeout(() => setDebouncedQuery(query), MARKET_QUERY_DEBOUNCE_MS);
    return () => window.clearTimeout(h);
  }, [query]);

  const syncSettings = useCallback(async (): Promise<void> => {
    if (!bridge?.settingsGet) return;
    const next = await bridge.settingsGet();
    useStore.setState({ settings: next });
  }, [bridge]);

  const refreshAuth = useCallback(async (): Promise<void> => {
    const r = await refreshAwfAuth();
    if (!r) return;
    if (r.hasSession) setShowAuth(false);
    else {
      setMarketFilter("all");
      setCreditsBalance(null);
      if (r.email) setEmail(r.email);
    }
  }, [refreshAwfAuth]);

  const refreshCredits = useCallback(async (): Promise<void> => {
    if (!bridge?.awfProxy || !signedIn) {
      setCreditsBalance(null);
      return;
    }
    const r = await bridge.awfProxy({ path: "/api/credits/me?limit=1" }).catch(() => null);
    if (r?.ok && typeof r.json === "object" && r.json !== null) {
      const bal = (r.json as { balance?: unknown }).balance;
      if (typeof bal === "number" && Number.isFinite(bal)) {
        setCreditsBalance(bal);
      }
    }
  }, [bridge, signedIn]);

  useEffect(() => {
    if (signedIn) void refreshCredits();
  }, [signedIn, refreshCredits]);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    if (!forceAuth) return;
    setShowAuth(true);
    useStore.setState({ awfMarketForceAuth: false });
  }, [forceAuth]);

  useEffect(() => {
    if (!focusShareId) return;
    setTab("community");
  }, [focusShareId]);

  const syncUnauthorized = useCallback(
    (status?: number, err?: string): void => {
      if (status === 401 || (err && /无效令牌|invalid\s*token|unauthorized|请先登录|未授权/i.test(err))) {
        void refreshAuth();
        setShowAuth(true);
      }
    },
    [refreshAuth],
  );

  const buildMarketPath = useCallback(
    (q?: string, offset = 0): string => {
      const effectiveMarketFilter = marketFilter === "mine" && !signedIn ? "all" : marketFilter;
      if (signedIn) {
        const qs = new URLSearchParams();
        qs.set("limit", "30");
        if (offset > 0) qs.set("offset", String(offset));
        if (effectiveMarketFilter === "open") qs.set("status", "open");
        else if (effectiveMarketFilter === "mine") qs.set("mine", "true");
        if (q) qs.set("q", q);
        return `/api/capability-requests?${qs.toString()}`;
      }
      const qs = new URLSearchParams();
      if (effectiveMarketFilter === "open") qs.set("status", "open");
      if (q) qs.set("q", q);
      const s = qs.toString();
      return `/api/capability-market/feed${s ? `?${s}` : ""}`;
    },
    [marketFilter, signedIn],
  );

  const load = useCallback(
    async (nextTab: MarketTab, q?: string) => {
      if (!bridge) return;
      // 丢弃过期响应：连续触发时只采纳最后一次请求的结果
      const seq = ++loadSeq.current;
      setLoading(true);
      setOffline(null);
      setMsg(null);
      setMarketTotal(null);
      const catalogQs = new URLSearchParams();
      if (q) catalogQs.set("q", q);
      if (signedIn) catalogQs.set("personalized", "true");
      const catalogQuery = catalogQs.toString();
      const marketPath = buildMarketPath(q);
      const packQs = new URLSearchParams();
      if (q) packQs.set("q", q);
      const packQuery = packQs.toString();
      const path =
        nextTab === "templates"
          ? "/api/templates"
          : nextTab === "catalog"
            ? `/api/catalog${catalogQuery ? `?${catalogQuery}` : ""}`
            : nextTab === "market"
              ? marketPath
              : nextTab === "knowledge"
                ? `/api/knowledge-packs${packQuery ? `?${packQuery}` : ""}`
                : "/api/community/feed?sort=new";
      const r = await bridge.awfProxy({ path });
      if (seq !== loadSeq.current) return;
      if (r.ok) {
        if (nextTab === "market") {
          setEntries(parseCapabilityMarketFeed(r.json));
          setMarketTotal(signedIn ? parseCapabilityMarketTotal(r.json) : null);
        } else if (nextTab === "knowledge") {
          setEntries(
            parseKnowledgePackList(r.json).map((p) => ({
              id: p.id,
              title: p.title,
              summary: p.summary,
              description: p.summary,
              price_credits: p.priceCredits,
              entitled: p.entitled,
              visibility: p.visibility,
              status: p.status,
              team_id: p.teamId,
              license: p.license,
              tags: p.tags,
            })),
          );
        } else if (nextTab === "community") {
          const parsed = parseCommunityFeed(r.json);
          const raw = entriesOf(r.json);
          if (parsed.length === 0) setEntries(raw);
          else {
            setEntries(
              parsed.map((item) => {
                const match = raw.find((e) => String(e.id) === item.id);
                return {
                  ...(match ?? {}),
                  id: item.id,
                  title: item.title || match?.title,
                  ...(item.authorId !== undefined ? { author_id: item.authorId } : {}),
                  author: item.author,
                  author_email: item.identity,
                } as ListEntry;
              }),
            );
          }
        } else {
          setEntries(entriesOf(r.json));
        }
      } else {
        setEntries([]);
        setMarketTotal(null);
        const err = r.error ?? t("无法连接 AWF 平台");
        setOffline(err);
        // 主进程可能已用 refresh 失败并清空 access；同步 UI，避免「已登录」与「无效令牌」并存
        syncUnauthorized(r.status, err);
      }
      setLoading(false);
    },
    [bridge, buildMarketPath, signedIn, syncUnauthorized, t],
  );

  const loadMoreMarket = async (): Promise<void> => {
    if (!bridge?.awfProxy || !signedIn || tab !== "market" || loadingMore) return;
    const seq = loadSeq.current;
    setLoadingMore(true);
    try {
      const q = debouncedQuery.trim() || undefined;
      const r = await bridge.awfProxy({ path: buildMarketPath(q, entries.length) });
      if (seq !== loadSeq.current) return;
      if (r.ok) {
        const more = parseCapabilityMarketFeed(r.json);
        setEntries((prev) => mergeCapabilityEntries(prev, more));
        const total = parseCapabilityMarketTotal(r.json);
        if (total !== null) setMarketTotal(total);
      } else {
        const err = r.error ?? t("无法连接 AWF 平台");
        setMsg({ level: "err", text: err });
        syncUnauthorized(r.status, err);
      }
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    detailSeq.current += 1;
    setSelected(null);
    setYamlPreview("");
  }, [tab]);

  useEffect(() => {
    void load(tab, debouncedQuery.trim() || undefined);
  }, [tab, load, debouncedQuery]);

  const openDetail = async (e: ListEntry) => {
    if (!bridge || e.id === undefined) return;
    const seq = ++detailSeq.current;
    setSelected(e);
    setYamlPreview("");
    setPreviewMode("chart");
    const id = String(e.id);
    if (tab === "templates") {
      const r = await bridge.awfProxy({ path: `/api/templates/${id}` });
      if (seq !== detailSeq.current) return;
      setYamlPreview(r.ok ? yamlOf(r.json) : "");
      if (!r.ok) setMsg({ level: "err", text: r.error ?? t("详情加载失败") });
    } else if (tab === "catalog") {
      const r = await bridge.awfProxy({ path: `/api/catalog/${id}` });
      if (seq !== detailSeq.current) return;
      setYamlPreview(r.ok ? yamlOf(r.json) : "");
      if (!r.ok) setMsg({ level: "err", text: r.error ?? t("公开工作流加载失败") });
    } else if (tab === "market") {
      setCapEndpointUrl("");
      setCapSubTitle(e.capability_key ? `${e.capability_key}` : "");
      setCapMethod("POST");
      setCapSubDesc("");
      setCapAuthToken("");
      setProbeState(null);
      if (signedIn) {
        const r = await bridge.awfProxy({ path: `/api/capability-requests/${id}` });
        if (seq !== detailSeq.current) return;
        if (r.ok && r.json && typeof r.json === "object") {
          setSelected((prev) =>
            prev && String(prev.id) === id ? { ...prev, ...(r.json as ListEntry) } : prev,
          );
        }
      }
    } else if (tab === "knowledge") {
      const r = await bridge.awfProxy({ path: `/api/knowledge-packs/${id}` });
      if (seq !== detailSeq.current) return;
      if (r.ok && r.json && typeof r.json === "object") {
        const j = r.json as Record<string, unknown>;
        setSelected((prev) =>
          prev && String(prev.id) === id
            ? {
                ...prev,
                ...j,
                summary: typeof j.summary === "string" ? j.summary : prev.summary,
                description: typeof j.summary === "string" ? j.summary : prev.description,
                price_credits: typeof j.price_credits === "number" ? j.price_credits : prev.price_credits,
                entitled: j.entitled === true,
                visibility: typeof j.visibility === "string" ? j.visibility : prev.visibility,
                team_id: typeof j.team_id === "number" ? j.team_id : prev.team_id,
                license: typeof j.license === "string" ? j.license : prev.license,
              }
            : prev,
        );
      } else {
        setMsg({ level: "err", text: r.error ?? t("知识包详情加载失败") });
      }
    } else {
      const r = await bridge.awfProxy({ path: `/api/community/shares/${id}` });
      if (seq !== detailSeq.current) return;
      if (r.ok) {
        const y = yamlOf(r.json);
        if (y) setYamlPreview(y);
        else {
          const wfId = (r.json as { workflow_id?: unknown } | undefined)?.workflow_id;
          if (typeof wfId === "number" || typeof wfId === "string") {
            const c = await bridge.awfProxy({ path: `/api/catalog/${wfId}` });
            if (seq !== detailSeq.current) return;
            setYamlPreview(c.ok ? yamlOf(c.json) : "");
            if (!c.ok) {
              setMsg({
                level: "err",
                text: t("该分享未公开 YAML。登录后可尝试获取更多，或请作者将工作流设为公开。"),
              });
            }
          }
        }
      } else {
        setMsg({ level: "err", text: r.error ?? t("分享加载失败") });
      }
    }
  };

  useEffect(() => {
    if (!focusShareId || tab !== "community" || entries.length === 0) return;
    const hit = entries.find((e) => String(e.id) === focusShareId);
    useStore.setState({ marketFocusShareId: null });
    if (hit) void openDetail(hit);
    // openDetail 随 tab/bridge 变；仅在 focusShareId 到达时触发一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusShareId, tab, entries]);

  const importKind = (): ImportKind => (tab === "catalog" ? "catalog" : tab === "community" ? "share" : "template");

  const doInstallKnowledgePack = async (): Promise<void> => {
    if (!bridge?.knowledgeInstallAwfPack || selected?.id === undefined) return;
    if (!signedIn) {
      askLogin(t("安装知识包需要登录 AWF"));
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const packId = typeof selected.id === "number" ? selected.id : Number(selected.id);
      const r = await bridge.knowledgeInstallAwfPack({
        packId,
        priceCredits: typeof selected.price_credits === "number" ? selected.price_credits : 0,
        entitled: selected.entitled === true,
        teamId: selected.team_id,
      });
      if (!r.ok) {
        if (r.needsLogin) askLogin(r.error);
        else setMsg({ level: "err", text: r.error ?? t("安装失败") });
        return;
      }
      await syncSettings();
      const docs = r.refresh.ok ? r.refresh.documents : 0;
      setMsg({
        level: "ok",
        text: t("已安装知识包 #{0}，缓存 {1} 篇")
          .replace("{0}", String(r.packId))
          .replace("{1}", String(docs)),
      });
      void refreshCredits();
    } finally {
      setBusy(false);
    }
  };

  const doImport = async () => {
    if (!bridge || selected?.id === undefined) return;
    const projectCwd = settings?.recentProjects[0]?.path ?? settings?.activeProjectPath ?? "";
    if (!projectCwd) {
      setMsg({ level: "err", text: t("请先在侧栏选择项目目录") });
      return;
    }
    setBusy(true);
    const authorEmail =
      String(selected.author_email || selected.email || selected.owner_email || "").trim() || undefined;
    const authorName =
      String(
        selected.author_name ||
          selected.author ||
          selected.owner_name ||
          selected.display_name ||
          "",
      ).trim() || undefined;
    const r = await bridge.awfImportTemplate({
      kind: importKind(),
      id: String(selected.id),
      templateId: String(selected.id),
      projectCwd,
      ...(authorEmail || authorName
        ? { authorHint: { ...(authorEmail ? { email: authorEmail } : {}), ...(authorName ? { name: authorName } : {}) } }
        : {}),
    });
    setBusy(false);
    setMsg(
      r.ok
        ? { level: "ok", text: t("已导入本地 {0}").replace("{0}", String(r.file)) }
        : { level: "err", text: r.error ?? t("导入失败") },
    );
    if (r.ok) useStore.getState().bumpWorkflowLibrary();
  };

  const askLogin = (reason: string): void => {
    setShowAuth(true);
    setMsg({ level: "err", text: reason });
  };

  const isOwnCommunityShare = (): boolean => {
    if (tab !== "community" || !selected || !signedIn) return false;
    if (authUserId !== undefined && typeof selected.author_id === "number") {
      return selected.author_id === authUserId;
    }
    const mine = (auth?.email || "").trim().toLowerCase();
    if (!mine) return false;
    const author = String(selected.author_email || selected.email || "").trim().toLowerCase();
    return Boolean(author && author === mine);
  };

  const communityShareId = (): number | null => {
    if (!selected || tab !== "community") return null;
    const n = typeof selected.id === "number" ? selected.id : Number(selected.id);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const doHideShare = async () => {
    if (!bridge?.awfProxy) return;
    const id = communityShareId();
    if (id === null) return;
    if (!signedIn) {
      askLogin(t("隐藏发布需要登录 AWF。"));
      return;
    }
    setBusy(true);
    const r = await hideCommunityShare((args) => bridge.awfProxy!(args), id, {
      hidden: true,
      hideFromCatalog: true,
    });
    setBusy(false);
    if (!r.ok) {
      if (r.needsLogin) askLogin(r.error);
      else setMsg({ level: "err", text: r.error });
      return;
    }
    setMsg({ level: "ok", text: t("已隐藏发布（已 Fork 副本不受影响）") });
    void load("community");
  };

  const doWithdrawShare = async () => {
    if (!bridge?.awfProxy) return;
    const id = communityShareId();
    if (id === null) return;
    if (!signedIn) {
      askLogin(t("撤回发布需要登录 AWF。"));
      return;
    }
    setBusy(true);
    const r = await withdrawCommunityShare((args) => bridge.awfProxy!(args), id);
    setBusy(false);
    if (!r.ok) {
      if (r.needsLogin) askLogin(r.error);
      else setMsg({ level: "err", text: r.expired ? t("已超过撤回时限") : r.error });
      return;
    }
    setMsg({ level: "ok", text: t("已撤回发布（已 Fork 副本不受影响）") });
    void load("community");
  };

  const refreshCapabilityRequest = async (id: string, fallbackReq?: ListEntry): Promise<void> => {
    if (!bridge?.awfProxy) return;
    const detailRes = await bridge.awfProxy({ path: `/api/capability-requests/${id}` });
    const updated =
      detailRes.ok && detailRes.json && typeof detailRes.json === "object"
        ? (detailRes.json as ListEntry)
        : fallbackReq;
    if (updated) {
      setSelected((prev) => (prev && String(prev.id) === id ? { ...prev, ...updated } : prev));
      setEntries((prev) => prev.map((it) => (String(it.id) === id ? { ...it, ...updated } : it)));
    }
  };

  const currentProbeKey = `${selected?.id ?? ""}|${capMethod}|${capEndpointUrl.trim()}|${capAuthToken.trim()}`;

  const validateEndpointUrl = (raw: string): boolean => {
    try {
      const u = new URL(raw);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  };

  const probeEndpoint = async (): Promise<{ ok: boolean; text?: string }> => {
    const endpoint = capEndpointUrl.trim();
    if (!endpoint || !validateEndpointUrl(endpoint)) {
      const text = t("请输入有效的 http(s) Endpoint URL");
      setProbeState({ key: currentProbeKey, ok: false, tone: "err", text });
      return { ok: false, text };
    }
    if (!bridge?.awfProbeEndpoint) {
      return { ok: true };
    }
    setProbingEndpoint(true);
    try {
      const authToken = capAuthToken.trim();
      const hasSamplePayload = selected?.sample_payload !== undefined && selected?.sample_payload !== null;
      const body = hasSamplePayload
        ? selected.sample_payload
        : selected?.capability_key
          ? { capability_key: selected.capability_key, probe: true }
          : { probe: true };
      const r = await bridge.awfProbeEndpoint({
        url: endpoint,
        method: capMethod,
        ...(authToken ? { authToken } : {}),
        body,
      });
      if (r.ok) {
        const text = t("连通正常（HTTP {0} · {1}ms）")
          .replace("{0}", String(r.status ?? 200))
          .replace("{1}", String(r.latencyMs ?? 0));
        setProbeState({ key: currentProbeKey, ok: true, tone: "ok", text });
        return { ok: true, text };
      }
      // 无示例载荷时，真实能力端点常因通用探测体缺少业务字段而返回 400/422；此时端点实际可达，放行提交交由服务端沙箱校验
      if (!hasSamplePayload && (r.status === 400 || r.status === 422)) {
        const text = t("端点可达（HTTP {0} · {1}ms，未配置示例载荷，已放行提交）")
          .replace("{0}", String(r.status))
          .replace("{1}", String(r.latencyMs ?? 0));
        setProbeState({ key: currentProbeKey, ok: true, tone: "warn", text });
        return { ok: true, text };
      }
      const text = t("连通性检查未通过：{0}").replace(
        "{0}",
        String(r.error ?? (r.status ? `HTTP ${r.status}` : "error")),
      );
      setProbeState({ key: currentProbeKey, ok: false, tone: "err", text });
      return { ok: false, text };
    } finally {
      setProbingEndpoint(false);
    }
  };

  const doSubmitCapability = async (): Promise<void> => {
    if (!bridge?.awfProxy || !selected || selected.id === undefined) return;
    if (!signedIn) {
      askLogin(t("提交能力实现需要登录 AWF。"));
      return;
    }
    const endpoint = capEndpointUrl.trim();
    const title = capSubTitle.trim() || selected.capability_key || "Capability";
    const description = capSubDesc.trim();
    const authToken = capAuthToken.trim();
    if (!endpoint) return;
    if (!validateEndpointUrl(endpoint)) {
      const text = t("请输入有效的 http(s) Endpoint URL");
      setProbeState({ key: currentProbeKey, ok: false, tone: "err", text });
      setMsg({ level: "err", text });
      return;
    }
    if (bridge.awfProbeEndpoint && !(probeState?.key === currentProbeKey && probeState.ok)) {
      const probed = await probeEndpoint();
      if (!probed.ok) {
        setMsg({ level: "err", text: probed.text ?? t("连通性检查未通过：{0}").replace("{0}", "error") });
        return;
      }
    }
    setBusy(true);
    setMsg(null);
    const id = String(selected.id);
    try {
      const r = await bridge.awfProxy({
        path: `/api/capability-requests/${id}/submissions`,
        method: "POST",
        body: {
          title,
          endpoint_url: endpoint,
          method: capMethod,
          ...(description ? { description } : {}),
          ...(authToken ? { auth_token: authToken } : {}),
        },
      });
      if (r.ok) {
        setCapEndpointUrl("");
        setCapSubDesc("");
        setCapAuthToken("");
        setProbeState(null);
        const payload = r.json as
          | { submission?: { verification_status?: string }; report?: { passed?: boolean; score?: number } }
          | undefined;
        const verText = payload?.report
          ? ` (${payload.report.passed ? "passed" : payload.submission?.verification_status ?? "failed"} · ${payload.report.score ?? 0})`
          : "";
        setMsg({ level: "ok", text: `${t("已提交能力实现")}${verText}` });
        await refreshCapabilityRequest(id);
      } else {
        setMsg({ level: "err", text: r.error ?? t("提交能力失败") });
      }
    } finally {
      setBusy(false);
    }
  };

  const doSelectSubmission = async (submissionId: number): Promise<void> => {
    if (!bridge?.awfProxy || !selected || selected.id === undefined) return;
    if (!signedIn) {
      askLogin(t("选定能力实现需要登录 AWF。"));
      return;
    }
    if ((selected.status ?? "open") !== "open") return;
    const id = String(selected.id);
    setSelectingSubId(submissionId);
    setBusy(true);
    setMsg(null);
    try {
      const r = await bridge.awfProxy({
        path: `/api/capability-requests/${id}/select`,
        method: "POST",
        body: { submission_id: submissionId },
      });
      if (r.ok) {
        setMsg({ level: "ok", text: t("已选定该能力实现") });
        const payload = r.json as
          | { request?: ListEntry; submission?: { id?: number; status?: string } }
          | undefined;
        const fallbackReq: ListEntry | undefined = payload?.request
          ? {
              ...payload.request,
              ...(Array.isArray(selected.submissions) && payload.submission?.id !== undefined
                ? {
                    submissions: selected.submissions.map((s) =>
                      s.id === payload.submission?.id
                        ? { ...s, status: payload.submission.status ?? "selected" }
                        : s,
                    ),
                  }
                : {}),
            }
          : undefined;
        await refreshCapabilityRequest(id, fallbackReq);
        void refreshCredits();
      } else {
        const errText = r.error ?? t("选定能力实现失败");
        setMsg({ level: "err", text: errText });
        syncUnauthorized(r.status, errText);
      }
    } finally {
      setSelectingSubId(null);
      setBusy(false);
    }
  };

  const doCancelRequest = async (): Promise<void> => {
    if (!bridge?.awfProxy || !selected || selected.id === undefined) return;
    if (!signedIn) {
      askLogin(t("取消能力需求需要登录 AWF。"));
      return;
    }
    if ((selected.status ?? "open") !== "open") return;
    const id = String(selected.id);
    setCancellingReq(true);
    setBusy(true);
    setMsg(null);
    try {
      const r = await bridge.awfProxy({
        path: `/api/capability-requests/${id}/cancel`,
        method: "POST",
      });
      if (r.ok) {
        setMsg({ level: "ok", text: t("已取消该能力需求") });
        const fallbackReq = (r.json as { request?: ListEntry } | undefined)?.request;
        await refreshCapabilityRequest(id, fallbackReq);
        void refreshCredits();
      } else {
        const errText = r.error ?? t("取消能力需求失败");
        setMsg({ level: "err", text: errText });
        syncUnauthorized(r.status, errText);
      }
    } finally {
      setCancellingReq(false);
      setBusy(false);
    }
  };

  const openWeb = () => {
    const base = settings?.awf.baseUrl ?? "https://awf.seedwill.com";
    void window.open(base, "_blank", "noopener");
  };

  const submitAuth = async (action: "login" | "register"): Promise<void> => {
    if (!bridge?.awfAuth) return;
    setAuthBusy(true);
    setMsg(null);
    const r = await submitAwfAuth({
      action,
      email,
      password,
      ...(action === "register" && displayName.trim() ? { displayName: displayName.trim() } : {}),
    });
    setAuthBusy(false);
    if (r.ok && r.hasSession) {
      setPassword("");
      setShowAuth(false);
      await syncSettings();
      setMsg({ level: "ok", text: action === "register" ? t("已注册并登录") : t("已登录，可分享与获取更多") });
      void load(tab, debouncedQuery.trim() || undefined);
    } else {
      setMsg({ level: "err", text: r.error ?? t("登录失败") });
    }
  };

  const logout = async (): Promise<void> => {
    if (!bridge?.awfAuth) return;
    setAuthBusy(true);
    await logoutAwfAuth();
    setAuthBusy(false);
    setMarketFilter("all");
    setCreditsBalance(null);
    await syncSettings();
    setMsg({ level: "ok", text: t("已退出。公开模板与共享工作流仍可浏览导入。") });
  };

  const titleOf = (e: ListEntry): string =>
    e.title ?? e.workflow_title ?? e.name ?? (e.id !== undefined ? String(e.id) : t("(未命名)"));

  return (
    <div className="market embedded">
      <div className="market-header">
        <nav className="settings-tabs market-tabs" aria-label={t("市场分区")}>
          {(
            [
              ["templates", t("模板"), LayoutTemplate],
              ["catalog", t("共享"), Share2],
              ["market", t("能力市场"), Store],
              ["knowledge", t("知识包"), BookMarked],
              ["community", t("社区"), Users],
            ] as [MarketTab, string, typeof LayoutTemplate][]
          ).map(([id, label, TabIcon]) => (
            <button
              key={id}
              className={`settings-tab ${tab === id ? "active" : ""}`}
              onClick={() => setTab(id)}
            >
              <TabIcon size={13} />
              {label}
            </button>
          ))}
        </nav>
        <div className="toolbar-actions">
          {tab === "market" && (
            <div className="toolbar-actions" role="group" aria-label={t("能力市场筛选")}>
              {(
                [
                  ["all", t("全部")],
                  ["open", t("开放中")],
                  ...(signedIn ? ([["mine", t("我发起的")]] as const) : []),
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`btn btn-sm ${marketFilter === id ? "btn-primary" : "btn-ghost"}`}
                  aria-pressed={marketFilter === id}
                  onClick={() => setMarketFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {(tab === "catalog" || tab === "market" || tab === "knowledge") && (
            <input
              className="input input-sm"
              placeholder={
                tab === "market"
                  ? t("搜索能力需求…")
                  : tab === "knowledge"
                    ? t("搜索知识包…")
                    : t("搜索公开工作流…")
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          <button
            className="btn btn-ghost btn-sm"
            disabled={loading}
            onClick={() => void load(tab, query.trim() || undefined)}
            title={t("刷新")}
          >
            <RefreshCw size={13} />
          </button>
          <button className="btn btn-ghost btn-sm" onClick={openWeb} title={t("在浏览器打开 AWF Web")}>
            <ExternalLink size={13} /> Web
          </button>
        </div>
      </div>

      <MarketAuthPanel
        signedIn={signedIn}
        auth={auth}
        settings={settings}
        creditsBalance={creditsBalance}
        showAuth={showAuth}
        authBusy={authBusy}
        offline={offline}
        msg={msg}
        email={email}
        password={password}
        displayName={displayName}
        setEmail={setEmail}
        setPassword={setPassword}
        setDisplayName={setDisplayName}
        onToggleShowAuth={() => {
          setShowAuth((v) => !v);
        }}
        onSubmitAuth={submitAuth}
        onLogout={logout}
        onRelogin={async () => {
          await logout();
          setShowAuth(true);
        }}
        onUpdateAwf={(nextAwf) => void updateSettings({ awf: nextAwf })}
      />

      <div className="market-body">
        <div className="market-list">
          {loading && <div className="empty-note">{t("加载中…")}</div>}
          {!loading && entries.length === 0 && !offline && (
            <div className="empty-note empty-note-stack">
              <span className="empty-note-line">
                {tab === "community" ? <Users size={13} /> : tab === "market" ? <Store size={13} /> : tab === "knowledge" ? <BookMarked size={13} /> : tab === "catalog" ? <Workflow size={13} /> : <LayoutTemplate size={13} />}
                <span>{tab === "community" ? t("暂无社区动态") : tab === "market" ? t("暂无能力需求动态") : tab === "knowledge" ? t("暂无知识包") : tab === "catalog" ? t("暂无公开共享工作流") : t("暂无公开模板")}</span>
              </span>
              <span className="empty-note-hint">{t("还没有内容。可从设计器把自己的工作流发布到这里。")}</span>
            </div>
          )}
          {entries.map((e, i) => (
            <div
              key={e.id ?? i}
              className={`market-card ${selected?.id === e.id ? "active" : ""}`}
              onClick={() => void openDetail(e)}
            >
              <div className="skill-row-title">
                {tab === "market" ? <Store size={13} className="market-card-icon" /> : <Workflow size={13} className="market-card-icon" />}
                <span className="skill-name">{titleOf(e)}</span>
                {tab === "catalog" && e.match_reason === "following" && (
                  <span className="badge badge-soft">{t("关注作者")}</span>
                )}
                {tab === "catalog" && e.match_reason === "interest" && (
                  <span className="badge badge-soft">{t("兴趣匹配")}</span>
                )}
                {tab === "catalog" && e.match_reason === "popular" && (
                  <span className="badge badge-soft">{t("热门推荐")}</span>
                )}
                {tab === "market" && e.capability_key && (
                  <span className="badge badge-soft">{e.capability_key}</span>
                )}
                {tab === "market" && e.status && (
                  <span className="badge badge-soft">{capabilityStatusLabel(e.status, t)}</span>
                )}
                {Array.isArray(e.tags) &&
                  e.tags.slice(0, 3).map((tag) => (
                    <span key={tag} className="badge badge-soft">
                      {tag}
                    </span>
                  ))}
              </div>
              {(e.description ?? e.caption) && (
                <div className="muted market-card-desc">{e.description ?? e.caption}</div>
              )}
            </div>
          ))}
          {tab === "market" && signedIn && marketTotal !== null && entries.length < marketTotal && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={loading || loadingMore}
              onClick={() => void loadMoreMarket()}
            >
              {loadingMore ? t("加载中…") : t("加载更多")}
            </button>
          )}
        </div>

        {selected && (
          <div className="market-detail">
            <div className="skill-row-title">
              <span className="skill-name">{titleOf(selected)}</span>
              {tab === "knowledge" ? (
                <button
                  className="btn btn-primary btn-sm"
                  disabled={busy || !bridge?.knowledgeInstallAwfPack}
                  onClick={() => void doInstallKnowledgePack()}
                >
                  <Download size={13} />
                  {busy
                    ? t("安装中…")
                    : selected.entitled
                      ? t("安装到团队缓存")
                      : (selected.price_credits ?? 0) > 0
                        ? t("购买并安装（{0} 积分）").replace("{0}", String(selected.price_credits))
                        : t("免费安装")}
                </button>
              ) : tab !== "market" ? (
                <button className="btn btn-primary btn-sm" disabled={busy} onClick={() => void doImport()}>
                  <Download size={13} />
                  {busy ? t("导入中…") : t("导入到本地项目")}
                </button>
              ) : null}
              {tab === "knowledge" && (
                <p className="muted small">
                  {(selected.visibility ?? "public") +
                    " · " +
                    ((selected.price_credits ?? 0) > 0
                      ? `${selected.price_credits} ${t("积分")}`
                      : t("免费")) +
                    (selected.license ? ` · ${selected.license}` : "")}
                </p>
              )}
              {isOwnCommunityShare() && (
                <>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    title={t("从社区隐藏；已 Fork 的副本不受影响")}
                    onClick={() => void doHideShare()}
                  >
                    {t("隐藏发布")}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={busy}
                    title={t("发布时间窗口内可撤回；已 Fork 的副本不受影响")}
                    onClick={() => void doWithdrawShare()}
                  >
                    {t("撤回发布")}
                  </button>
                </>
              )}
            </div>
            {selected.description && <p className="muted">{selected.description}</p>}
            {tab === "market" && (
              <MarketCapabilityDetail
                selected={selected}
                signedIn={signedIn}
                authUserId={authUserId}
                busy={busy}
                cancellingReq={cancellingReq}
                selectingSubId={selectingSubId}
                probingEndpoint={probingEndpoint}
                probeStatus={probeState?.key === currentProbeKey ? probeState : null}
                canProbeEndpoint={Boolean(bridge?.awfProbeEndpoint)}
                capSubTitle={capSubTitle}
                capEndpointUrl={capEndpointUrl}
                capMethod={capMethod}
                capSubDesc={capSubDesc}
                capAuthToken={capAuthToken}
                setCapSubTitle={setCapSubTitle}
                setCapEndpointUrl={setCapEndpointUrl}
                setCapMethod={setCapMethod}
                setCapSubDesc={setCapSubDesc}
                setCapAuthToken={setCapAuthToken}
                onProbeEndpoint={probeEndpoint}
                onCancelRequest={doCancelRequest}
                onSelectSubmission={doSelectSubmission}
                onSubmitCapability={doSubmitCapability}
              />
            )}
            {yamlPreview && (
              <>
                <div className="market-preview-toggle" role="tablist" aria-label={t("预览模式")}>
                  {(
                    [
                      ["chart", t("图表")],
                      ["yaml", "YAML"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={previewMode === id}
                      className={`market-preview-toggle-btn${previewMode === id ? " active" : ""}`}
                      onClick={() => setPreviewMode(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {previewMode === "chart" ? (
                  <MarketWorkflowPreview yamlText={yamlPreview} />
                ) : (
                  <pre className="market-yaml">{yamlPreview}</pre>
                )}
              </>
            )}
            {tab !== "market" && !yamlPreview && (
              <p className="muted">
                {tab === "community" && !signedIn
                  ? t("公开分享可预览导入；未公开内容需登录后获取更多。")
                  : t("选择条目后可预览 YAML 并导入本地，无需登录。")}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
