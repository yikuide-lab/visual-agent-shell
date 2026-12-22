import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import type { KernelId } from "../../shared/protocol";
import { Check, ChevronDown, Folder, Plus, Search, Shapes, X } from "lucide-react";
import { useTranslation } from "../i18n";
import { formatShortcut } from "../shortcuts";
import type { ScopedWorkflow } from "../../shared/workflow-scope";

/**
 * 会话启动器（D1-C）：新建会话 + 项目目录 + 形态模板。
 * 内核与模型选型统一在 Welcome 或 Composer 座位弹层修改。
 */
export function SessionStarter({
  effectiveKernel,
  onStart,
  creating,
  availableKernels,
  llmModel,
}: {
  effectiveKernel: KernelId | null;
  onKernelChange?: (k: KernelId) => void;
  onStart: (opts?: { templateId?: string }) => void;
  creating: boolean;
  availableKernels: { kernel: KernelId; label: string; available: boolean; hint?: string }[];
  /** 直连模型内核时的 providerId/modelId */
  llmModel?: string;
  llmRoutes?: { id: string; label: string }[];
  onLlmModelChange?: (model: string) => void;
}) {
  const tr = useTranslation();
  const settings = useStore((s) => s.settings);
  const bridge = useStore((s) => s.bridge);
  const pickFolder = useStore((s) => s.pickFolder);
  const setPaletteOpen = useStore((s) => s.setPaletteOpen);

  const projects = useMemo(() => settings?.recentProjects ?? [], [settings]);
  const currentProject = settings?.activeProjectPath ?? projects[0]?.path ?? "";
  const currentKernel = availableKernels.find((k) => k.kernel === effectiveKernel);
  const projName = currentProject ? currentProject.split("/").pop() ?? currentProject : tr("选择目录");
  const isLlm = effectiveKernel === "llm";

  const [menu, setMenu] = useState<"project" | "template" | null>(null);
  const [templateId, setTemplateId] = useState("");
  const templateLabel = templateId.startsWith("global:")
    ? `${templateId.slice("global:".length)}${tr("（全局）")}`
    : templateId;
  const [workflows, setWorkflows] = useState<ScopedWorkflow[]>([]);
  const workflowLibraryTick = useStore((s) => s.workflowLibraryTick);
  const projRef = useRef<HTMLButtonElement>(null);
  const templateRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null);
  /** 目录已不存在（被移动/删除）的项目路径——菜单打开时经主进程 fs 校验 */
  const [missingDirs, setMissingDirs] = useState<Set<string>>(new Set());

  // 项目菜单打开时逐个校验目录存在性；失效项禁用并允许从列表移除
  useEffect(() => {
    if (menu !== "project" || !bridge?.projectGitInfo) return;
    let alive = true;
    void Promise.all(
      projects.map(async (p) => ({
        path: p.path,
        ok: (await bridge.projectGitInfo({ cwd: p.path })).ok,
      })),
    ).then((res) => {
      if (alive) setMissingDirs(new Set(res.filter((r) => !r.ok).map((r) => r.path)));
    });
    return () => {
      alive = false;
    };
  }, [menu, bridge, projects]);

  useEffect(() => {
    if (menu !== "template") return;
    if (!bridge?.workflowScopedList || !currentProject) {
      setWorkflows([]);
      return;
    }
    let cancelled = false;
    void bridge.workflowScopedList({ cwd: currentProject }).then((r) => {
      if (!cancelled) {
        // 含他项目提升的全局库条目；禁用项不进形态模板菜单
        setWorkflows((r.workflows ?? []).filter((w) => w.enabled !== false));
      }
    }).catch(() => {
      if (!cancelled) setWorkflows([]);
    });
    return () => {
      cancelled = true;
    };
  }, [menu, bridge, currentProject, workflowLibraryTick]);

  useLayoutEffect(() => {
    if (!menu) return;
    const trig = (menu === "project" ? projRef.current : templateRef.current)?.getBoundingClientRect();
    if (!trig) return;
    const width = 300;
    setPos({
      left: Math.max(8, Math.min(trig.left, window.innerWidth - width - 8)),
      top: trig.bottom + 6,
      width,
    });
  }, [menu]);

  // 外点 / Esc 关闭（同 KernelSelect 弹层模式）
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent): void => {
      if (
        !menuRef.current?.contains(e.target as Node) &&
        !projRef.current?.contains(e.target as Node) &&
        !templateRef.current?.contains(e.target as Node)
      ) {
        setMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const selectProject = (path: string): void => {
    useStore.getState().updateSettings({
      activeProjectPath: path,
      recentProjects: projects.map((p) => (p.path === path ? { ...p, lastOpenedAt: Date.now() } : p)),
    });
    setMenu(null);
  };

  /** 从最近列表移除失效目录（不删文件）；若它是当前指针则一并清除指针 */
  const removeProject = (path: string): void => {
    const rest = projects.filter((p) => p.path !== path);
    setMissingDirs((prev) => {
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
    useStore.getState().updateSettings({
      recentProjects: rest,
      ...(currentProject === path ? { activeProjectPath: "" } : {}),
    });
  };

  const canCreate =
    availableKernels.length > 0 &&
    !creating &&
    !!currentProject &&
    (!isLlm || Boolean(llmModel));

  return (
    <div className="session-starter">
      <div className="starter-main-row">
        <button
          className="btn btn-primary starter-new-btn"
          disabled={!canCreate}
          data-testid="starter-start-session"
          title={`${tr("新建会话")} (${formatShortcut("mod+N")}) · ${currentProject || tr("先选目录")} · ${tr("内核")} ${tr(currentKernel?.label ?? effectiveKernel ?? "")}${isLlm && llmModel ? ` · ${llmModel}` : ""}`}
          onClick={() => onStart({ templateId: templateId || undefined })}
        >
          <Plus size={14} /> {creating ? tr("创建中…") : tr("新建会话")}
        </button>
        <button
          className="btn btn-ghost btn-icon"
          title={`${tr("搜索")}：${tr("全局命令面板")} (${formatShortcut("mod+K")})`}
          onClick={() => setPaletteOpen(true)}
        >
          <Search size={14} />
        </button>
      </div>
      <div className="starter-param-row" data-testid="starter-compose">
        <button
          ref={projRef}
          type="button"
          className={`starter-capsule ${menu === "project" ? "open" : ""}`}
          title={currentProject || tr("选择项目目录")}
          onClick={() => setMenu(menu === "project" ? null : "project")}
        >
          <Folder size={12} />
          <span className="starter-capsule-label">{projName}</span>
          <ChevronDown size={11} className="starter-caret" />
        </button>
        {/* 形态模板不常显：图标召唤，选中后才露出名称 */}
        <button
          ref={templateRef}
          type="button"
          className={`starter-morph-summon${menu === "template" ? " open" : ""}${templateId ? " armed" : ""}`}
          data-testid="starter-morph-summon"
          title={
            templateId
              ? `${tr("形态模板")}：${templateLabel}`
              : tr("可选：记住模板，稍后武装（不自动运行）")
          }
          aria-label={tr("形态模板（可选）")}
          onClick={() => setMenu(menu === "template" ? null : "template")}
        >
          <Shapes size={12} />
          {templateId ? <span className="starter-morph-summon-label">{templateLabel}</span> : null}
        </button>
      </div>

      {menu && pos && (
        <div ref={menuRef} className="starter-menu" style={{ left: pos.left, top: pos.top, width: pos.width }}>
          {menu === "project" ? (
            <>
              <div className="starter-menu-title">{tr("项目目录")}</div>
              {projects.map((p) => {
                const missing = missingDirs.has(p.path);
                return (
                  <div key={p.path} className="starter-menu-row">
                    <button
                      className={`starter-menu-item ${p.path === currentProject ? "selected" : ""}`}
                      title={missing ? `${p.path}（${tr("目录已丢失")}）` : p.path}
                      disabled={missing}
                      onClick={() => selectProject(p.path)}
                    >
                      {p.icon ? <span>{p.icon}</span> : <Folder size={12} />}
                      <span className="starter-menu-label">
                        {p.displayName ?? p.path.split("/").pop() ?? p.path}
                        {missing && <span className="starter-menu-missing">（{tr("目录已丢失")}）</span>}
                      </span>
                      {p.path === currentProject && !missing && <Check size={12} />}
                    </button>
                    {missing && (
                      <button
                        className="starter-menu-remove"
                        title={tr("从列表移除（不删除文件）")}
                        onClick={() => removeProject(p.path)}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                );
              })}
              <div className="starter-menu-sep" />
              <button
                className="starter-menu-item"
                title={tr("浏览选择新目录")}
                onClick={() => {
                  setMenu(null);
                  void pickFolder();
                }}
              >
                <Plus size={12} />
                <span className="starter-menu-label">{tr("选择目录…")}</span>
              </button>
            </>
          ) : (
            <>
              <div className="starter-menu-title">{tr("形态模板（可选）")}</div>
              <button
                className={`starter-menu-item ${!templateId ? "selected" : ""}`}
                onClick={() => {
                  setTemplateId("");
                  setMenu(null);
                }}
              >
                <span className="starter-menu-label">{tr("纯聊天")}</span>
                {!templateId && <Check size={12} />}
              </button>
              {workflows.map((w) => {
                const id = w.scope === "global" ? `global:${w.name}` : w.name;
                return (
                  <button
                    key={`${w.scope}:${w.name}`}
                    className={`starter-menu-item ${templateId === id ? "selected" : ""}`}
                    title={
                      w.scope === "global"
                        ? tr("全局工作流：定义在本机，可在任意项目运行")
                        : undefined
                    }
                    onClick={() => {
                      setTemplateId(id);
                      setMenu(null);
                    }}
                  >
                    <span className="starter-menu-label">
                      {w.name}
                      {w.scope === "global" ? tr("（全局）") : ""}
                    </span>
                    {templateId === id && <Check size={12} />}
                  </button>
                );
              })}
              {workflows.length === 0 && (
                <div className="starter-menu-empty">{tr("暂无项目或全局工作流")}</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
