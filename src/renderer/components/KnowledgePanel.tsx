import { useEffect, useRef, useState } from "react";
import {
  BookMarked,
  BookOpen,
  FileDown,
  FileText,
  FlaskConical,
  GraduationCap,
  Lightbulb,
  Library,
  Network,
  Plus,
  RefreshCw,
  Save,
  Search,
  Share2,
  StickyNote,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useStore } from "../store";
import { useTranslation } from "../i18n";
import { PanelResizer, useResizableWidth } from "./Resizable";
import { KnowledgeGraphPanel } from "./KnowledgeGraphPanel";
import {
  KNOWLEDGE_CATEGORY_PRESETS,
  KNOWLEDGE_DOMAIN_PRESETS,
  KNOWLEDGE_PRIORITY_MAX,
  type KnowledgeDocument,
  type KnowledgeEmbeddingStatus,
} from "../../shared/knowledge";
import { pathsFromFileList } from "../../shared/local-file-paths";

/**
 * 知识库侧栏：列表 / 新增 Markdown 笔记 / 简单检索预览。
 * 数据经 knowledge IPC；设置见 settings.knowledge。
 */
export function KnowledgePanel() {
  const t = useTranslation();
  const [panelWidth, setPanelWidth] = useResizableWidth("knowledgePanel", 340, 260, 760);
  const open = useStore((s) => s.knowledgeOpen);
  const docs = useStore((s) => s.knowledgeDocs);
  const toggle = useStore((s) => s.toggleKnowledge);
  const refresh = useStore((s) => s.refreshKnowledge);
  const readDoc = useStore((s) => s.readKnowledgeDoc);
  const upsert = useStore((s) => s.upsertKnowledgeDoc);
  const remove = useStore((s) => s.removeKnowledgeDoc);
  const retrievePreview = useStore((s) => s.retrieveKnowledgePreview);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const bridge = useStore((s) => s.bridge);
  const enqueueIngest = useStore((s) => s.enqueueLearningIngest);
  const enqueueStudyPaper = useStore((s) => s.enqueueStudyPaper);
  const openStudyReader = useStore((s) => s.openStudyReader);
  const enqueueSurveyDistill = useStore((s) => s.enqueueSurveyDistill);
  const enqueueResearchDistill = useStore((s) => s.enqueueResearchDistill);
  const annotateKnowledgeDoc = useStore((s) => s.annotateKnowledgeDoc);
  const hasProject = Boolean(settings?.activeProjectPath || settings?.recentProjects?.[0]?.path);
  const ingestInputRef = useRef<HTMLInputElement | null>(null);
  const studyInputRef = useRef<HTMLInputElement | null>(null);

  const [scope, setScope] = useState<"project" | "global">("project");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [tags, setTags] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [priority, setPriority] = useState(0);
  const [category, setCategory] = useState("");
  const [domain, setDomain] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [editId, setEditId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [teamNotice, setTeamNotice] = useState<string | null>(null);
  const [view, setView] = useState<"docs" | "graph">("docs");
  const [embeddingStatus, setEmbeddingStatus] = useState<KnowledgeEmbeddingStatus | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [scholarId, setScholarId] = useState("");
  const [surveyIds, setSurveyIds] = useState<string[]>([]);
  const [annotateAnchor, setAnnotateAnchor] = useState("");
  const [annotateNote, setAnnotateNote] = useState("");
  const [publishTitle, setPublishTitle] = useState("");
  const [publishVisibility, setPublishVisibility] = useState<"private" | "team" | "public">("private");
  const [publishPrice, setPublishPrice] = useState("0");
  const [publishNotice, setPublishNotice] = useState<string | null>(null);

  const kb = settings?.knowledge;
  const injectOn = kb?.injectOnConsult !== false;

  useEffect(() => {
    if (open) void refresh();
  }, [open, refresh]);

  useEffect(() => {
    if (!open) {
      setTitle("");
      setBody("");
      setTags("");
      setEnabled(true);
      setPriority(0);
      setCategory("");
      setDomain("");
      setEditId(null);
      setQuery("");
      setPreview("");
      setError(null);
      setImportNotice(null);
      setEmbeddingStatus(null);
    }
  }, [open]);

  if (!open) return null;

  const filtered = docs.filter((d) => {
    if (scope === "project" || scope === "global") {
      if (d.scope !== scope) return false;
    }
    if (listFilter === "enabled" && d.enabled === false) return false;
    if (listFilter === "disabled" && d.enabled !== false) return false;
    return true;
  });

  const selectDoc = async (d: KnowledgeDocument): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const loaded = await readDoc(d.scope === "global" ? "global" : "project", d.id);
      const meta = loaded?.document ?? d;
      setEditId(d.id);
      setTitle(loaded?.title ?? d.title);
      setBody(loaded?.body ?? "");
      setTags((loaded?.tags ?? d.tags).join(", "));
      setEnabled(meta.enabled !== false);
      setPriority(typeof meta.priority === "number" ? meta.priority : 0);
      setCategory(meta.category ?? "");
      setDomain(meta.domain ?? "");
      setScope(d.scope === "global" ? "global" : "project");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const createDraft = (): void => {
    setEditId(null);
    setTitle("");
    setBody("");
    setTags("");
    setEnabled(true);
    setPriority(0);
    setCategory("");
    setDomain("");
    setError(null);
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const tagList = tags
        .split(/[,，]/)
        .map((x) => x.trim())
        .filter(Boolean);
      const result = await upsert({
        scope,
        title,
        body,
        tags: tagList,
        id: editId ?? undefined,
        enabled,
        priority,
        category: category.trim() || undefined,
        domain: domain.trim() || undefined,
      });
      if (!result.ok) {
        setError(result.error ?? t("保存失败"));
      } else if (result.document) {
        setEditId(result.document.id);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const onDelete = async (): Promise<void> => {
    if (!editId) return;
    setBusy(true);
    try {
      await remove(scope, editId);
      createDraft();
    } finally {
      setBusy(false);
    }
  };

  const onRetrieve = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = await retrievePreview(query, scope);
      setPreview(result.context || t("（无命中）"));
      setEmbeddingStatus(result.embedding ?? null);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const refreshTeam = async (): Promise<void> => {
    if (!bridge?.knowledgeTeamRefresh) return;
    setBusy(true);
    setError(null);
    setTeamNotice(null);
    try {
      const r = await bridge.knowledgeTeamRefresh();
      if (r.ok) {
        setTeamNotice(t("团队知识缓存已更新：{0} 篇").replace("{0}", String(r.documents)));
        await refresh();
      } else {
        setError(r.notConfigured ? t("未配置团队知识包来源") : (r.error ?? t("团队知识缓存拉取失败")));
      }
    } finally {
      setBusy(false);
    }
  };

  const publishToAwf = async (): Promise<void> => {
    if (!bridge?.knowledgePublishAwf) return;
    setBusy(true);
    setError(null);
    setPublishNotice(null);
    try {
      const price = Number(publishPrice);
      const r = await bridge.knowledgePublishAwf({
        scope,
        studyOnly: true,
        title: publishTitle.trim() || t("研读知识包"),
        visibility: publishVisibility,
        priceCredits: Number.isFinite(price) && price >= 0 ? price : 0,
        license: "all-rights-reserved",
        publish: true,
      });
      if (!r.ok) {
        setError(r.needsLogin ? t("请先登录 AWF 平台账号") : (r.error ?? t("发布失败")));
        return;
      }
      setPublishNotice(
        t("已发布到 AWF：#{0}（{1}，{2} 积分）")
          .replace("{0}", String(r.packId))
          .replace("{1}", r.visibility)
          .replace("{2}", String(r.priceCredits)),
      );
    } finally {
      setBusy(false);
    }
  };

  const importNotes = async (): Promise<void> => {
    if (!bridge?.knowledgeImportNotes) return;
    setBusy(true);
    setError(null);
    setImportNotice(null);
    try {
      const r = await bridge.knowledgeImportNotes({ scope });
      if (!r.ok) {
        setError(r.error ?? t("笔记导入失败"));
        return;
      }
      if (r.total === 0) {
        setImportNotice(t("没有找到可导入的笔记"));
        return;
      }
      setImportNotice(
        t("笔记导入完成：新增 {0}，更新 {1}，跳过 {2}，失败 {3}")
          .replace("{0}", String(r.imported))
          .replace("{1}", String(r.updated))
          .replace("{2}", String(r.skipped))
          .replace("{3}", String(r.failed)),
      );
      await refresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const collectLocalPaths = (files: FileList | null): string[] =>
    pathsFromFileList(files, bridge?.getPathForFile?.bind(bridge));

  const importAndLearn = async (files: FileList | null): Promise<void> => {
    const paths = collectLocalPaths(files);
    if (paths.length === 0) {
      setError(t("无法读取本地路径（请用桌面端选择文件）"));
      return;
    }
    setBusy(true);
    setError(null);
    setImportNotice(null);
    try {
      const r = await enqueueIngest({ scope, paths });
      if (!r.ok) {
        setError(r.error ?? t("导入学习失败"));
        return;
      }
      setImportNotice(t("已加入学习队列：解析后写入知识库"));
    } finally {
      setBusy(false);
      if (ingestInputRef.current) ingestInputRef.current.value = "";
    }
  };

  const studyPaperFiles = async (files: FileList | null): Promise<void> => {
    const paths = collectLocalPaths(files);
    if (paths.length === 0) {
      setError(t("无法读取本地路径（请用桌面端选择文件）"));
      return;
    }
    setBusy(true);
    setError(null);
    setImportNotice(null);
    try {
      const r = await enqueueStudyPaper({ scope, paths });
      if (!r.ok) {
        setError(r.error ?? t("研读失败"));
        return;
      }
      setImportNotice(t("已加入研读队列：结构化后生成读后卡待确认"));
      openStudyReader({ paths, jobId: r.jobId });
    } finally {
      setBusy(false);
      if (studyInputRef.current) studyInputRef.current.value = "";
    }
  };

  const studyByIdentifier = async (): Promise<void> => {
    const identifier = scholarId.trim();
    if (!identifier) {
      setError(t("请填写 DOI / arXiv / URL"));
      return;
    }
    setBusy(true);
    setError(null);
    setImportNotice(null);
    try {
      const r = await enqueueStudyPaper({ scope, identifier });
      if (!r.ok) {
        setError(r.error ?? t("研读失败"));
        return;
      }
      setImportNotice(t("已加入研读队列：拉取元数据后生成读后卡"));
      setScholarId("");
      openStudyReader({ identifier, jobId: r.jobId });
    } finally {
      setBusy(false);
    }
  };

  const patchKnowledge = (patch: Partial<NonNullable<typeof kb>>): void => {
    void updateSettings({
      knowledge: { ...kb, ...patch },
    });
  };

  return (
    <aside className="notes-panel" style={{ width: panelWidth }} aria-label={t("知识库面板")}>
      <PanelResizer
        width={panelWidth}
        setWidth={setPanelWidth}
        side="right"
        min={260}
        max={760}
        defaultWidth={340}
        label={`Resize ${t("知识库面板")}`}
      />
      <div className="drawer-head">
        <span className="file-panel-title">
          <BookMarked size={14} /> {t("知识库")}
        </span>
        <span className="file-panel-actions">
          <input
            ref={ingestInputRef}
            type="file"
            accept=".md,.markdown,.txt,.text,.html,.htm,.pdf"
            multiple
            hidden
            data-testid="knowledge-learn-input"
            onChange={(e) => void importAndLearn(e.target.files)}
          />
          <input
            ref={studyInputRef}
            type="file"
            accept=".md,.markdown,.txt,.text,.html,.htm,.pdf"
            hidden
            data-testid="knowledge-study-input"
            onChange={(e) => void studyPaperFiles(e.target.files)}
          />
          <button
            className="btn btn-ghost btn-icon"
            title={t("导入并学习")}
            disabled={busy || !bridge?.learningEnqueue || (scope === "project" && !hasProject)}
            data-testid="knowledge-learn-import"
            onClick={() => ingestInputRef.current?.click()}
          >
            <GraduationCap size={13} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            title={t("研读论文")}
            disabled={busy || !bridge?.learningEnqueue || (scope === "project" && !hasProject)}
            data-testid="knowledge-study-import"
            onClick={() => studyInputRef.current?.click()}
          >
            <Library size={13} />
          </button>
          <button
            className="btn btn-ghost btn-icon"
            title={t("从笔记导入")}
            disabled={busy || !bridge?.knowledgeImportNotes || (scope === "project" && !hasProject)}
            onClick={() => void importNotes()}
          >
            <FileDown size={13} />
          </button>
          <button className="btn btn-ghost btn-icon" title={t("新建文档")} onClick={createDraft}>
            <Plus size={13} />
          </button>
          <button className="btn btn-ghost btn-icon" title={t("刷新")} onClick={() => void refresh()}>
            <RefreshCw size={13} />
          </button>
          <button className="btn btn-ghost btn-icon" title={t("关闭面板")} onClick={toggle}>
            <X size={14} />
          </button>
        </span>
      </div>

      <div className="kb-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={view === "docs"}
          className={`kb-tab ${view === "docs" ? "active" : ""}`}
          onClick={() => setView("docs")}
        >
          <FileText size={12} aria-hidden /> {t("知识条目")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "graph"}
          className={`kb-tab ${view === "graph" ? "active" : ""}`}
          onClick={() => setView("graph")}
        >
          <Network size={12} /> {t("图谱视图")}
        </button>
      </div>

      {view === "docs" ? (
      <div className="notes-body">
        <div className="notes-editor" style={{ flex: "0 0 auto", paddingBottom: 0 }}>
          <label className="setting-inline" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
            <input
              type="checkbox"
              className="switch"
              checked={injectOn}
              onChange={(e) => patchKnowledge({ injectOnConsult: e.target.checked })}
            />
            {t("讨论咨询时注入知识库")}
          </label>
          <div style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
            <span className="muted">{t("作用域")}</span>
            <select
              className="input"
              style={{ flex: 1, fontSize: 12, padding: "2px 6px" }}
              value={scope}
              onChange={(e) => setScope(e.target.value === "global" ? "global" : "project")}
            >
              <option value="project">{t("项目")}</option>
              <option value="global">{t("全局")}</option>
            </select>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              title={t("刷新团队缓存")}
              disabled={busy || !bridge?.knowledgeTeamRefresh}
              onClick={() => void refreshTeam()}
            >
              <RefreshCw size={13} />
            </button>
          </div>
          <div className="kb-research-tools" data-testid="kb-publish-awf" style={{ marginTop: 8 }}>
            <div className="muted small" style={{ marginBottom: 4 }}>
              <Share2 size={12} style={{ verticalAlign: "middle", marginRight: 4 }} />
              {t("发布研读知识包到 AWF（不含全文 PDF）")}
            </div>
            <div className="kb-research-row">
              <input
                className="input"
                placeholder={t("知识包标题")}
                value={publishTitle}
                onChange={(e) => setPublishTitle(e.target.value)}
                disabled={busy}
              />
              <select
                className="input"
                style={{ maxWidth: 100, fontSize: 12 }}
                value={publishVisibility}
                onChange={(e) => {
                  const v = e.target.value;
                  setPublishVisibility(v === "public" || v === "team" ? v : "private");
                }}
                disabled={busy}
              >
                <option value="private">{t("私有")}</option>
                <option value="team">{t("团队")}</option>
                <option value="public">{t("公开")}</option>
              </select>
              <input
                className="input"
                style={{ maxWidth: 72 }}
                title={t("积分定价（0=免费）")}
                value={publishPrice}
                onChange={(e) => setPublishPrice(e.target.value)}
                disabled={busy}
              />
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy || !bridge?.knowledgePublishAwf}
                data-testid="knowledge-publish-awf"
                onClick={() => void publishToAwf()}
              >
                <Upload size={12} /> {t("发布")}
              </button>
            </div>
          </div>
          {publishNotice ? <div className="muted small">{publishNotice}</div> : null}
          {teamNotice ? <div className="muted small">{teamNotice}</div> : null}
          {importNotice ? <div className="muted small">{importNotice}</div> : null}
          {!hasProject && scope === "project" ? (
            <div className="notes-empty">{t("请先选择项目目录以使用项目知识库")}</div>
          ) : null}

          <div className="kb-research-tools" data-testid="kb-research-tools">
            <div className="kb-research-row">
              <input
                className="input"
                placeholder={t("DOI / arXiv / URL")}
                value={scholarId}
                onChange={(e) => setScholarId(e.target.value)}
                disabled={busy}
                data-testid="knowledge-scholar-id"
              />
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy || !bridge?.learningEnqueue || (scope === "project" && !hasProject)}
                data-testid="knowledge-study-id"
                onClick={() => void studyByIdentifier()}
              >
                <BookOpen size={12} aria-hidden />
                {t("研读")}
              </button>
            </div>
            <div className="kb-research-row">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy || surveyIds.length === 0}
                data-testid="knowledge-survey"
                title={t("多选文献后生成综述草稿")}
                onClick={() => {
                  setBusy(true);
                  setError(null);
                  void enqueueSurveyDistill({
                    documentIds: surveyIds,
                    title: t("文献综述"),
                  })
                    .then((r) => {
                      if (!r.ok) setError(r.error ?? t("综述失败"));
                      else setImportNotice(t("已生成综述草稿，请在顶栏确认"));
                    })
                    .finally(() => setBusy(false));
                }}
              >
                <Library size={12} /> {t("综述")} ({surveyIds.length})
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                data-testid="knowledge-hypothesis"
                onClick={() => {
                  setBusy(true);
                  void enqueueResearchDistill({
                    kind: "distill-hypothesis",
                    title: title.trim() || t("研究假设"),
                    excerpt: body.slice(0, 4000) || undefined,
                    createBeadsIssue: true,
                  })
                    .then((r) => {
                      if (!r.ok) setError(r.error ?? t("假设卡失败"));
                      else setImportNotice(t("已生成假设卡草稿，请在顶栏确认"));
                    })
                    .finally(() => setBusy(false));
                }}
              >
                <Lightbulb size={12} /> {t("假设卡")}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                data-testid="knowledge-experiment"
                onClick={() => {
                  setBusy(true);
                  void enqueueResearchDistill({
                    kind: "distill-experiment",
                    title: title.trim() || t("实验设计"),
                    excerpt: body.slice(0, 4000) || undefined,
                    createBeadsIssue: true,
                  })
                    .then((r) => {
                      if (!r.ok) setError(r.error ?? t("实验设计失败"));
                      else setImportNotice(t("已生成实验设计草稿，请在顶栏确认"));
                    })
                    .finally(() => setBusy(false));
                }}
              >
                <FlaskConical size={12} /> {t("实验设计")}
              </button>
            </div>
          </div>
        </div>

        <div className="kb-list-filters">
          <select
            className="input"
            aria-label={t("列表筛选")}
            value={listFilter}
            onChange={(e) => {
              const v = e.target.value;
              setListFilter(v === "enabled" || v === "disabled" ? v : "all");
            }}
          >
            <option value="all">{t("全部条目")}</option>
            <option value="enabled">{t("仅启用")}</option>
            <option value="disabled">{t("仅停用")}</option>
          </select>
        </div>

        <div className="notes-list">
          {filtered.length === 0 ? (
            <div className="notes-empty">{t("暂无知识文档")}</div>
          ) : (
            filtered.map((d) => (
              <div key={`${d.scope}:${d.id}`} className="kb-list-row">
                <label className="kb-survey-check" title={t("纳入综述")}>
                  <input
                    type="checkbox"
                    checked={surveyIds.includes(d.id)}
                    onChange={(e) => {
                      setSurveyIds((prev) =>
                        e.target.checked ? [...prev, d.id] : prev.filter((x) => x !== d.id),
                      );
                    }}
                    data-testid={`knowledge-survey-check-${d.id}`}
                  />
                </label>
                <button
                  type="button"
                  className={`notes-item ${editId === d.id ? "selected" : ""}${d.enabled === false ? " is-disabled" : ""}`}
                  onClick={() => void selectDoc(d)}
                >
                  <span className="notes-item-name">
                    {d.title}
                    {d.enabled === false ? (
                      <span className="kb-doc-badge muted"> {t("已停用")}</span>
                    ) : null}
                    {typeof d.priority === "number" && d.priority > 0 ? (
                      <span className="kb-doc-badge muted"> P{d.priority}</span>
                    ) : null}
                  </span>
                  <span className="notes-item-size">
                    {[d.category, d.domain, d.scope].filter(Boolean).join(" · ")}
                  </span>
                </button>
              </div>
            ))
          )}
        </div>

        <div className="notes-editor">
          <div className="notes-editor-head">
            <input
              className="input notes-name"
              placeholder={t("标题")}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              disabled={busy}
            />
            <button className="btn btn-ghost btn-icon" title={t("保存")} disabled={busy} onClick={() => void save()}>
              <Save size={13} />
            </button>
            <button
              className="btn btn-ghost btn-icon"
              title={t("删除")}
              disabled={busy || !editId}
              onClick={() => void onDelete()}
            >
              <Trash2 size={13} />
            </button>
          </div>
          <div className="kb-doc-meta" data-testid="kb-doc-meta">
            <label className="setting-inline">
              <input
                type="checkbox"
                className="switch"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                disabled={busy}
              />
              {t("启用（参与检索）")}
            </label>
            <label className="kb-meta-field">
              <span className="muted small">{t("优先级")}</span>
              <input
                className="input"
                type="number"
                min={0}
                max={KNOWLEDGE_PRIORITY_MAX}
                value={priority}
                aria-label={t("优先级")}
                onChange={(e) => setPriority(Number(e.target.value) || 0)}
                disabled={busy}
              />
            </label>
            <label className="kb-meta-field">
              <span className="muted small">{t("类别")}</span>
              <input
                className="input"
                list="kb-category-presets"
                placeholder={t("类别（如 api）")}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                disabled={busy}
              />
              <datalist id="kb-category-presets">
                {KNOWLEDGE_CATEGORY_PRESETS.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </label>
            <label className="kb-meta-field">
              <span className="muted small">{t("领域")}</span>
              <input
                className="input"
                list="kb-domain-presets"
                placeholder={t("领域（如 backend）")}
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                disabled={busy}
              />
              <datalist id="kb-domain-presets">
                {KNOWLEDGE_DOMAIN_PRESETS.map((d) => (
                  <option key={d} value={d} />
                ))}
              </datalist>
            </label>
          </div>
          <input
            className="input"
            style={{ fontSize: 12 }}
            placeholder={t("标签（逗号分隔）")}
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            disabled={busy}
          />
          <textarea
            className="notes-textarea"
            placeholder={t("Markdown 正文…")}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            disabled={busy}
          />
          {editId ? (
            <div className="kb-annotate" data-testid="knowledge-annotate">
              <div className="kb-research-row">
                <input
                  className="input"
                  placeholder={t("锚点（如 s0-abstract / p12）")}
                  value={annotateAnchor}
                  onChange={(e) => setAnnotateAnchor(e.target.value)}
                  disabled={busy}
                  data-testid="knowledge-annotate-anchor"
                />
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy || !annotateNote.trim()}
                  data-testid="knowledge-annotate-save"
                  onClick={() => {
                    setBusy(true);
                    setError(null);
                    void annotateKnowledgeDoc({
                      scope,
                      docId: editId,
                      anchor: annotateAnchor,
                      note: annotateNote,
                    })
                      .then(async (r) => {
                        if (!r.ok) {
                          setError(r.error ?? t("批注失败"));
                          return;
                        }
                        setAnnotateNote("");
                        setImportNotice(t("批注已写入文档"));
                        const loaded = await readDoc(scope, editId);
                        if (loaded) setBody(loaded.body);
                      })
                      .finally(() => setBusy(false));
                  }}
                >
                  <StickyNote size={12} /> {t("添加批注")}
                </button>
              </div>
              <textarea
                className="input"
                rows={3}
                placeholder={t("批注内容…")}
                value={annotateNote}
                onChange={(e) => setAnnotateNote(e.target.value)}
                disabled={busy}
                data-testid="knowledge-annotate-note"
              />
            </div>
          ) : null}
          {error ? <div className="muted" style={{ color: "var(--red)", fontSize: 12 }}>{error}</div> : null}

          <div className="notes-editor-head">
            <input
              className="input notes-name"
              placeholder={t("检索预览关键词")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              disabled={busy}
            />
            <button
              className="btn btn-ghost btn-icon"
              title={t("检索预览")}
              disabled={busy || !query.trim()}
              onClick={() => void onRetrieve()}
            >
              <Search size={13} />
            </button>
          </div>
          {embeddingStatus?.enabled ? (
            <div className="muted small">
              {embeddingStatus.applied
                ? t("混合检索已启用")
                : embeddingStatus.fallback === "not-configured"
                  ? t("向量检索未配置，已回落 BM25")
                  : embeddingStatus.fallback === "unsupported"
                    ? t("本地向量检索尚未可用，已回落 BM25")
                    : t("向量检索不可用，已回落 BM25")}
            </div>
          ) : null}
          {preview ? (
            <pre
              className="notes-textarea"
              style={{ flex: "0 0 120px", whiteSpace: "pre-wrap", overflow: "auto", fontSize: 11 }}
            >
              {preview}
            </pre>
          ) : null}
        </div>
      </div>
      ) : (
        <KnowledgeGraphPanel hasProject={hasProject} />
      )}
    </aside>
  );
}
