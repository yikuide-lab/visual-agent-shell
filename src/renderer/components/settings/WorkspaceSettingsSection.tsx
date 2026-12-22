import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Archive,
  BellRing,
  Cpu,
  Database,
  Eraser,
  HardDrive,
  History,
  Layers,
  Recycle,
  Save,
  Server,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useStore } from "../../store";
import { useTranslation } from "../../i18n";
import { workspaceIssueLabel } from "../../i18n-workspace";
import type { KnowledgeSettingsSlice } from "../../../shared/knowledge";
import type { WorkspaceBackendId, WorkspaceSessionInfo, WorkspaceStatus } from "../../../shared/workspace";
import { SettingRow } from "./shared";

export function WorkspaceSettingsSection() {
  const t = useTranslation();
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const bridge = useStore((s) => s.bridge);
  const [pruneMsg, setPruneMsg] = useState("");
  const [wsStatus, setWsStatus] = useState<WorkspaceStatus | null>(null);
  const [lfText, setLfText] = useState("");
  const [wsList, setWsList] = useState<WorkspaceSessionInfo[]>([]);
  const [wsMsg, setWsMsg] = useState("");
  const ws =
    settings?.workspace ?? {
      maxArchives: 200,
      maxArchiveTotalMB: 500,
      maxCheckpointsPerSession: 50,
      maxCheckpointTotalMB: 200,
      autoPrune: true,
      trashRetentionDays: 30,
      remindIntervalHours: 24,
      backend: "passthrough" as const,
    };
  const backend = ws.backend ?? "passthrough";

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    void bridge.workspaceList?.()
      ?.then((r) => {
        if (alive) setWsList(r.workspaces);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    void bridge.workspaceStatus?.({ cwd: settings?.activeProjectPath })
      ?.then((s) => {
        if (alive) setWsStatus(s);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bridge, backend, settings?.activeProjectPath]);

  const backendLabel = (id: WorkspaceBackendId): string =>
    id === "passthrough"
      ? t("共用项目目录")
      : id === "git-worktree"
        ? t("会话独立工作树")
        : t("LayerFS Workspace（实验）");

  const setWs = (patch: Partial<typeof ws>): void => {
    void updateSettings({ workspace: { ...ws, ...patch } });
  };

  const numInput = (label: string, key: keyof typeof ws, min: number, max: number, unit: string, icon: LucideIcon): ReactNode => (
    <SettingRow
      icon={icon}
      name={label}
      desc={`${min} – ${max} ${unit}`}
      control={
        <input
          className="input input-mono ws-num-input"
          type="number"
          min={min}
          max={max}
          value={ws[key] as number}
          onChange={(e) => setWs({ [key]: Number(e.target.value) || min } as Partial<typeof ws>)}
        />
      }
    />
  );

  return (
    <section className="settings-section">
      <h3 className="settings-group-title"><Layers size={14} />{t("会话工作区后端")}</h3>
      <p className="settings-hint">
        {t("新会话使用哪种文件树：共用项目目录、会话独立 git 工作树，或实验性的 LayerFS Workspace。只影响之后新建的会话。")}
      </p>
      <div className="setting-card">
        <SettingRow
          icon={Layers}
          name={t("会话工作区后端")}
          desc={wsStatus ? wsStatus.backends.map((b) => `${backendLabel(b.id)}: ${b.available ? t("后端可用") : t("后端不可用")}`).join(" · ") : ""}
          control={
            <select
              className="input"
              value={backend}
              onChange={(e) => setWs({ backend: e.target.value as WorkspaceBackendId })}
            >
              <option value="passthrough">{t("共用项目目录")}</option>
              <option value="git-worktree">{t("会话独立工作树")}</option>
              <option value="layerfs">{t("LayerFS Workspace（实验）")}</option>
            </select>
          }
        />
        {backend === "git-worktree" && (
          <>
            <SettingRow
              icon={HardDrive}
              name={t("worktree 根目录")}
              desc={t("缺省：应用数据目录下的 worktrees")}
              control={
                <input
                  className="input input-mono ws-input-md"
                  value={ws.worktreeRoot ?? ""}
                  placeholder={t("缺省：应用数据目录下的 worktrees")}
                  onChange={(e) => setWs({ worktreeRoot: e.target.value || undefined })}
                />
              }
            />
            <SettingRow
              icon={Recycle}
              name={t("关闭会话时的 worktree 清理")}
              control={
                <select
                  className="input"
                  value={ws.worktreeCleanup ?? "clean"}
                  onChange={(e) => setWs({ worktreeCleanup: e.target.value as "clean" | "keep" })}
                >
                  <option value="clean">{t("仅清理无改动")}</option>
                  <option value="keep">{t("总是保留")}</option>
                </select>
              }
            />
          </>
        )}
        {backend === "layerfs" && (
          <>
            <SettingRow
              icon={Cpu}
              name={t("LayerFS 可执行文件")}
              desc="LAYERFS_BIN"
              control={
                <input
                  className="input input-mono ws-input-md"
                  value={ws.layerfs?.bin ?? ""}
                  placeholder="layerfs"
                  onChange={(e) => setWs({ layerfs: { ...(ws.layerfs ?? {}), bin: e.target.value || undefined } })}
                />
              }
            />
            <SettingRow
              icon={Database}
              name={t("LayerFS Store 路径")}
              control={
                <input
                  className="input input-mono ws-input-md"
                  value={ws.layerfs?.storePath ?? ""}
                  placeholder="/path/to/store.sqlite"
                  onChange={(e) => setWs({ layerfs: { ...(ws.layerfs ?? {}), storePath: e.target.value || undefined } })}
                />
              }
            />
            <SettingRow
              icon={Layers}
              name={t("LayerFS LayerStack 名")}
              control={
                <input
                  className="input input-mono ws-input-sm"
                  value={ws.layerfs?.layerstack ?? ""}
                  placeholder={t("缺省：应用数据目录下的 worktrees")}
                  onChange={(e) => setWs({ layerfs: { ...(ws.layerfs ?? {}), layerstack: e.target.value || undefined } })}
                />
              }
            />
            <SettingRow
              icon={Layers}
              name={t("基线 Layer id（可选）")}
              desc={t("留空则由 LayerFS 选择默认分支头")}
              control={
                <input
                  className="input input-mono ws-input-md"
                  value={ws.layerfs?.baseLayer ?? ""}
                  onChange={(e) => setWs({ layerfs: { ...(ws.layerfs ?? {}), baseLayer: e.target.value || undefined } })}
                />
              }
            />
            <SettingRow
              icon={HardDrive}
              name={t("LayerFS 挂载根")}
              control={
                <input
                  className="input input-mono ws-input-md"
                  value={ws.layerfs?.mountRoot ?? ""}
                  onChange={(e) => setWs({ layerfs: { ...(ws.layerfs ?? {}), mountRoot: e.target.value || undefined } })}
                />
              }
            />
            <SettingRow
              icon={Cpu}
              name={t("投影方式")}
              control={
                <select
                  className="input"
                  value={ws.layerfs?.projection ?? ""}
                  onChange={(e) =>
                    setWs({
                      layerfs: {
                        ...(ws.layerfs ?? {}),
                        projection: (e.target.value || undefined) as "fuse" | "materialize" | undefined,
                      },
                    })
                  }
                >
                  <option value="">{t("自动")}</option>
                  <option value="fuse">FUSE</option>
                  <option value="materialize">materialize</option>
                </select>
              }
            />
            <SettingRow
              icon={Server}
              name={t("LayerFS 容器名（可选）")}
              desc={t("填写后走 --container，并强制 FUSE；需本机 Docker 可用")}
              control={
                <input
                  className="input input-mono ws-input-sm"
                  value={ws.layerfs?.container ?? ""}
                  placeholder={t("留空 = 宿主投影")}
                  onChange={(e) =>
                    setWs({
                      layerfs: {
                        ...(ws.layerfs ?? {}),
                        container: e.target.value.trim() || undefined,
                      },
                    })
                  }
                />
              }
            />
            <p className="settings-hint ws-hint-mt4">
              {t("自动使用 materialize（宿主真实目录）；FUSE 仅在确认宿主可写时选择。")}
            </p>
            <p className="settings-hint ws-hint-mt4">
              {t("LayerFS Store 是可抛弃的本地缓存，不保证断电/崩溃后耐久；项目备份仍以 git/磁盘为准。")}
            </p>
            <SettingRow
              icon={Server}
              name={t("LayerFS 只读状态（官方 CLI preview 文本）")}
              control={
                <button
                  className="btn btn-ghost"
                  onClick={() => {
                    if (!bridge) return;
                    void bridge.layerfsStatus?.().then((r) => {
                      setLfText(
                        r.ok
                          ? r.text || ""
                          : `${t("后端不可用")} · ${workspaceIssueLabel(t, r.error)}`,
                      );
                    });
                  }}
                >
                  {t("刷新 LayerFS 状态")}
                </button>
              }
            />
            {lfText && (
              <pre className="settings-hint ws-pre-preview">
                {lfText}
              </pre>
            )}
          </>
        )}
        {wsStatus && wsStatus.backends.some((b) => !b.available) && (
          <p className="settings-hint ws-hint-mt4">
            {wsStatus.backends
              .filter((b) => !b.available)
              .map((b) => `${backendLabel(b.id)}: ${t("后端不可用")} · ${workspaceIssueLabel(t, b.reason)}`)
              .join("；")}
          </p>
        )}
      </div>
      <h3 className="settings-group-title"><Layers size={14} />{t("已登记的隔离工作区")}</h3>
      <p className="settings-hint">{t("仅列出已关闭会话；清理只删除无改动的工作树")}</p>
      <div className="setting-card">
        <SettingRow
          icon={Layers}
          name={t("已登记的隔离工作区")}
          control={
            <button
              className="btn btn-ghost"
              onClick={() => {
                if (!bridge) return;
                setWsMsg("");
                void bridge.workspaceList?.().then((r) => setWsList(r.workspaces));
              }}
            >
              {t("刷新")}
            </button>
          }
        />
        {wsList.length === 0 ? (
          <p className="settings-hint">{t("没有已登记的隔离工作区")}</p>
        ) : (
          wsList.map((w) => (
            <div
              key={w.sessionId}
              className="ctx-row ws-row-inline"
            >
              <span className="input-mono ws-shrink-0">
                {backendLabel(w.backend)}
              </span>
              <span
                className="input-mono ws-ellipsis"
                title={`${w.requestedCwd} → ${w.cwd}`}
              >
                {w.requestedCwd} → {w.cwd}
              </span>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  if (!bridge) return;
                  void bridge.workspaceRemove?.(w.sessionId).then((r) => {
                    setWsMsg(r.removed ? t("已清理") : t("已保留（有未提交改动或新提交）"));
                    void bridge.workspaceList?.().then((next) => setWsList(next.workspaces));
                  });
                }}
              >
                {t("清理无改动")}
              </button>
            </div>
          ))
        )}
        {wsMsg && <p className="settings-hint ws-hint-mt6">{wsMsg}</p>}
      </div>
      <h3 className="settings-group-title"><HardDrive size={14} />{t("存储上限")}</h3>
      <p className="settings-hint">{t("超限时从最旧项目开始自动清理。")}</p>
      <div className="setting-card">
        {numInput(t("归档文件数上限"), "maxArchives", 10, 1000, t("条"), Archive)}
        {numInput(t("归档总大小上限"), "maxArchiveTotalMB", 50, 5000, "MB", Database)}
        {numInput(t("检查点回合数/会话"), "maxCheckpointsPerSession", 5, 200, t("回合"), History)}
        {numInput(t("检查点总量上限"), "maxCheckpointTotalMB", 10, 2000, "MB", Save)}
        <SettingRow
          icon={Recycle}
          name={t("超限自动清理")}
          desc={t("超限时从最旧开始移入回收站（关闭则仅提示不处理）")}
          control={
            <input
              type="checkbox"
              className="switch"
              checked={ws.autoPrune}
              onChange={(e) => setWs({ autoPrune: e.target.checked })}
            />
          }
        />
        {numInput(t("回收站保留天数"), "trashRetentionDays", 7, 365, t("天"), Trash2)}
        {numInput(t("回收站提醒间隔"), "remindIntervalHours", 0, 168, t("小时"), BellRing)}
        <p className="settings-hint ws-hint-mt4">
          {t("淘汰与删除的归档先入回收站，超保留期只提醒、绝不自动删除；提醒间隔 0 = 关闭提醒。")}
        </p>
      </div>
      <div className="setting-card">
        <SettingRow
          icon={Eraser}
          name={t("立即清理")}
          desc={t("按当前上限清理：超限的最旧归档将移入回收站")}
          control={
            <button
              className="btn btn-primary"
              onClick={async () => {
                if (!bridge) return;
                const r = await bridge.workspacePrune();
                setPruneMsg(
                  t("已移出 {a} 条归档（入回收站）、{b} 个检查点目录，归档区释放 {mb} MB")
                    .replace("{a}", String(r.prunedArchives))
                    .replace("{b}", String(r.prunedCheckpoints))
                    .replace("{mb}", (r.freedBytes / 1024 / 1024).toFixed(1)),
                );
              }}
            >
              {t("执行淘汰")}
            </button>
          }
        />
        {pruneMsg && <p className="settings-hint ws-hint-mt6">{pruneMsg}</p>}
      </div>
    </section>
  );
}

/** VAS Agent 默认模型：随当前启用套餐的可用模型动态刷新。 */

export function VasAgentModelSelect({
  value,
  onChange,
}: {
  value: string;
  onChange: (model: string) => void;
}) {
  const t = useTranslation();
  const bridge = useStore((s) => s.bridge);
  const providers = useStore((s) => s.settings?.providers);
  const [routes, setRoutes] = useState<Array<{ value: string; label: string }>>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!bridge?.workflowModelRoutes) {
        if (!cancelled) setRoutes([]);
        return;
      }
      try {
        const { routes: next } = await bridge.workflowModelRoutes();
        if (!cancelled) {
          setRoutes(next.map((r) => ({ value: r.value, label: r.label || r.value })));
        }
      } catch {
        if (!cancelled) setRoutes([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bridge, providers]);

  const options = useMemo(() => {
    if (!value || routes.some((r) => r.value === value)) return routes;
    return [{ value, label: `${value}${t("（未知路由）")}` }, ...routes];
  }, [routes, value, t]);

  return (
    <select
      className="select"
      data-testid="settings-vas-agent-model"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      title={t("VAS Agent 默认模型")}
    >
      <option value="">{t("中性（默认）")}</option>
      {options.map((r) => (
        <option key={r.value} value={r.value}>
          {r.label}
        </option>
      ))}
    </select>
  );
}

/** 向量检索设置：本地草稿 + 单次保存，避免逐字段 onBlur 与其它设置更新竞争覆盖。 */

export function EmbeddingSettingsRow({ knowledge }: { knowledge?: KnowledgeSettingsSlice }) {
  const t = useTranslation();
  const updateSettings = useStore((s) => s.updateSettings);
  const bridge = useStore((s) => s.bridge);
  const [draft, setDraft] = useState(() => knowledge?.embedding ?? {});
  const [saved, setSaved] = useState(false);
  const savedRef = useRef(knowledge?.embedding);
  const provider = draft.provider ?? "remote";
  const [models, setModels] = useState<
    import("../../../shared/embedding-catalog").EmbeddingModelStatus[]
  >([]);
  /** 主进程模型根（默认 ~/.vas/kb-models）；列表 IPC 带回 */
  const [modelsRootDir, setModelsRootDir] = useState<string>("");
  const [progress, setProgress] = useState<
    import("../../../shared/embedding-catalog").EmbeddingDownloadProgress | null
  >(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [probeMsg, setProbeMsg] = useState<string | null>(null);

  useEffect(() => {
    const incoming = knowledge?.embedding;
    if (JSON.stringify(incoming ?? {}) !== JSON.stringify(savedRef.current ?? {})) {
      savedRef.current = incoming;
      setDraft(incoming ?? {});
      setSaved(false);
    }
  }, [knowledge?.embedding]);

  const expectedModelPath = useCallback(
    (catalogId: string): string | undefined => {
      if (!modelsRootDir || !catalogId) return undefined;
      const sep = modelsRootDir.includes("\\") ? "\\" : "/";
      return `${modelsRootDir.replace(/[/\\]$/, "")}${sep}${catalogId}`;
    },
    [modelsRootDir],
  );

  const refreshModels = useCallback(async () => {
    if (!bridge?.knowledgeEmbeddingModelList) return;
    try {
      const res = await bridge.knowledgeEmbeddingModelList();
      setModels(res.models ?? []);
      if (typeof res.rootDir === "string" && res.rootDir.trim()) {
        setModelsRootDir(res.rootDir.trim());
      }
    } catch {
      setModels([]);
    }
  }, [bridge]);

  useEffect(() => {
    if (provider !== "local") return;
    void refreshModels();
  }, [provider, refreshModels]);

  useEffect(() => {
    if (!bridge?.onKnowledgeEmbeddingModelProgress) return;
    return bridge.onKnowledgeEmbeddingModelProgress((p) => {
      setProgress(p);
      if (p.phase === "done" || p.phase === "cancelled" || p.phase === "error") {
        setBusyId(null);
        setJobId(null);
        void refreshModels();
        if (p.phase === "done" && p.catalogId) {
          const installed = expectedModelPath(p.catalogId);
          if (installed) {
            setDraft((prev) => ({
              ...prev,
              provider: "local",
              catalogId: p.catalogId,
              localModelPath: installed,
            }));
            setSaved(false);
          }
        }
      }
    });
  }, [bridge, refreshModels, expectedModelPath]);

  const save = (): void => {
    void updateSettings({ knowledge: { ...knowledge, embedding: draft } });
    savedRef.current = draft;
    setSaved(true);
  };

  const selectCatalog = (catalogId: string): void => {
    const row = models.find((m) => m.catalogId === catalogId);
    setDraft({
      ...draft,
      provider: "local",
      catalogId,
      model: row?.modelId ?? draft.model,
      localModelPath: row?.modelPath ?? expectedModelPath(catalogId) ?? draft.localModelPath,
    });
    setSaved(false);
    setProbeMsg(null);
  };

  const startDownload = async (catalogId: string): Promise<void> => {
    if (!bridge?.knowledgeEmbeddingModelDownload) return;
    setBusyId(catalogId);
    setProbeMsg(null);
    setProgress({
      jobId: "",
      catalogId,
      phase: "queued",
      received: 0,
    });
    const res = await bridge.knowledgeEmbeddingModelDownload({ catalogId });
    if (!res.ok) {
      setBusyId(null);
      setProgress({
        jobId: "",
        catalogId,
        phase: "error",
        received: 0,
        error: res.error ?? "download failed",
      });
      return;
    }
    if (res.jobId) setJobId(res.jobId);
  };

  const cancelDownload = async (): Promise<void> => {
    if (!jobId || !bridge?.knowledgeEmbeddingModelCancel) return;
    await bridge.knowledgeEmbeddingModelCancel({ jobId });
  };

  const runProbe = async (catalogId: string): Promise<void> => {
    if (!bridge?.knowledgeEmbeddingModelProbe) return;
    setProbeMsg(t("探针运行中…"));
    const res = await bridge.knowledgeEmbeddingModelProbe({ catalogId });
    if (res.ok) {
      setProbeMsg(t("模型已就绪（探针通过）"));
      const row = models.find((m) => m.catalogId === catalogId);
      setDraft((prev) => ({
        ...prev,
        provider: "local",
        catalogId,
        model: row?.modelId ?? prev.model,
        localModelPath: res.modelPath,
      }));
      void refreshModels();
    } else {
      setProbeMsg(`${t("探针失败")}：${res.error}`);
      void refreshModels();
    }
  };

  const progressPct =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((100 * progress.received) / progress.total))
      : null;

  return (
    <SettingRow
      icon={Database}
      name={t("向量检索（可选）")}
      desc={t("启用后知识库检索按 BM25 + 向量混合排序；未配置或调用失败自动回落 BM25。")}
      searchKey="向量检索（可选）"
      keywords={["embedding", "vector", "rag", "local", "remote", "onnx", "download"]}
      wide
      control={
        <div className="kb-embedding-settings" data-testid="kb-embedding-settings">
          <label className="setting-inline">
            <input
              type="checkbox"
              className="switch"
              checked={draft.enabled === true}
              onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
            />
            {t("启用")}
          </label>
          <select
            className="input"
            aria-label={t("Embedding 后端")}
            value={provider}
            onChange={(e) => {
              const next = e.target.value === "local" ? "local" : "remote";
              setDraft({ ...draft, provider: next });
            }}
          >
            <option value="remote">{t("远程模型（API）")}</option>
            <option value="local">{t("本地模型")}</option>
          </select>
          {provider === "remote" ? (
            <>
              <input
                className="input"
                placeholder="https://api.openai.com/v1"
                aria-label={t("Embedding 接口地址")}
                value={draft.endpoint ?? ""}
                onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
              />
              <input
                className="input"
                placeholder="text-embedding-3-small"
                aria-label={t("Embedding 模型")}
                value={draft.model ?? ""}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              />
              <input
                className="input"
                type="password"
                placeholder="sk-…"
                aria-label={t("Embedding API Key（可选）")}
                value={draft.apiKey ?? ""}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
              />
            </>
          ) : (
            <div className="kb-embedding-local" data-testid="kb-embedding-local-catalog">
              <p className="muted small">{t("推荐模型（可选下载，不随安装包捆绑）")}</p>
              <ul className="kb-embedding-catalog">
                {(models.length > 0
                  ? models
                  : (
                      [
                        {
                          catalogId: "minilm-l6-v2",
                          modelId: "Xenova/all-MiniLM-L6-v2",
                          name: "all-MiniLM-L6-v2 (量化)",
                          dim: 384,
                          license: "Apache-2.0",
                          approxBytes: 23_000_000,
                          languages: "英语为主；短句语义检索",
                          installed: false,
                        },
                        {
                          catalogId: "multilingual-e5-small",
                          modelId: "Xenova/multilingual-e5-small",
                          name: "multilingual-e5-small (量化)",
                          dim: 384,
                          license: "MIT",
                          approxBytes: 34_000_000,
                          languages: "多语言（含中文）；通用语义检索",
                          installed: false,
                        },
                      ] as import("../../../shared/embedding-catalog").EmbeddingModelStatus[]
                    )
                ).map((row) => {
                  const selected = draft.catalogId === row.catalogId;
                  const downloading = busyId === row.catalogId;
                  return (
                    <li
                      key={row.catalogId}
                      className={`kb-embedding-catalog-item${selected ? " is-selected" : ""}`}
                      data-testid={`kb-embedding-catalog-${row.catalogId}`}
                    >
                      <label className="kb-embedding-catalog-select">
                        <input
                          type="radio"
                          name="kb-embedding-catalog"
                          checked={selected}
                          onChange={() => selectCatalog(row.catalogId)}
                        />
                        <span>
                          <strong>{row.name}</strong>
                          <span className="muted small">
                            {" "}
                            · {Math.round(row.approxBytes / (1024 * 1024))} MB · {row.license} · dim{" "}
                            {row.dim}
                          </span>
                          <br />
                          <span className="muted small">{row.languages}</span>
                          {row.installed ? (
                            <span className="muted small">
                              {" "}
                              · {row.probeOk ? t("已就绪") : t("已下载")}
                            </span>
                          ) : (
                            <span className="muted small"> · {t("未下载")}</span>
                          )}
                        </span>
                      </label>
                      <div className="kb-embedding-catalog-actions">
                        {!row.installed ? (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            disabled={Boolean(busyId)}
                            onClick={() => void startDownload(row.catalogId)}
                          >
                            {downloading ? t("下载中…") : t("下载")}
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              disabled={Boolean(busyId)}
                              onClick={() => void startDownload(row.catalogId)}
                            >
                              {t("重新下载")}
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost"
                              disabled={Boolean(busyId)}
                              onClick={() => void runProbe(row.catalogId)}
                            >
                              {t("可用性测试")}
                            </button>
                          </>
                        )}
                        {downloading && jobId ? (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => void cancelDownload()}
                          >
                            {t("取消")}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {progress && (progress.phase === "downloading" || progress.phase === "verifying" || progress.phase === "finalizing" || progress.phase === "queued") ? (
                <div className="kb-embedding-progress" data-testid="kb-embedding-progress">
                  <div className="muted small">
                    {progress.phase}
                    {progress.file ? ` · ${progress.file}` : ""}
                    {progressPct !== null
                      ? ` · ${progressPct}%`
                      : ` · ${(progress.received / (1024 * 1024)).toFixed(1)} MB`}
                  </div>
                  <progress
                    max={100}
                    value={progressPct ?? undefined}
                    className="ws-full-width"
                  />
                </div>
              ) : null}
              {progress?.phase === "error" ? (
                <p className="muted small" data-testid="kb-embedding-download-error">
                  {t("下载失败")}：{progress.error}
                  {progress.catalogId ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => void startDownload(progress.catalogId)}
                      >
                        {t("重试")}
                      </button>
                    </>
                  ) : null}
                </p>
              ) : null}
              {progress?.phase === "cancelled" ? (
                <p className="muted small">{t("已取消下载")}</p>
              ) : null}
              {probeMsg ? (
                <p className="muted small" data-testid="kb-embedding-probe-msg">
                  {probeMsg}
                </p>
              ) : null}
              <input
                className="input"
                placeholder={
                  expectedModelPath(draft.catalogId ?? "minilm-l6-v2") ??
                  "~/.vas/kb-models/<model-id>"
                }
                aria-label={t("本地模型路径")}
                value={draft.localModelPath ?? ""}
                onChange={(e) => setDraft({ ...draft, localModelPath: e.target.value })}
              />
              <p className="muted small" data-testid="kb-embedding-models-root">
                {t("模型下载目录")}
                {": "}
                <code>{modelsRootDir || "~/.vas/kb-models"}</code>
                {" · "}
                {t("不存在时下载会自动创建")}
              </p>
              <p className="muted small" data-testid="kb-embedding-local-note">
                {t(
                  "选择推荐模型并下载后可跑可用性测试；未下载或探针失败时检索回落 BM25。权重不随安装包捆绑。",
                )}
              </p>
            </div>
          )}
          <div className="kb-embedding-actions">
            <button type="button" className="btn btn-ghost" onClick={save}>
              {t("保存")}
            </button>
            {saved ? <span className="muted small">{t("已保存")}</span> : null}
          </div>
        </div>
      }
    />
  );
}

