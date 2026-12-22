import { useCallback, useEffect, useState } from "react";
import { useStore } from "../store";
import { requestConfirm } from "./ui/ConfirmHost";
import type { WorkflowTemplate } from "../../shared/ipc";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FolderOpen,
  Layers,
  Loader2,
  Pencil,
  PenLine,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Trash2,
  Workflow,
  X,
  ChartNoAxesColumn,
  Globe,
  Play,
  Unlink,
} from "lucide-react";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import type { WorkflowUsageRow } from "../../shared/workflow-usage-stats";
import { setWorkflowEnabled } from "../../shared/workflow-identity";
import { WorkflowNamePromptModal } from "./WorkflowNamePromptModal";

/** promoted = 同名全局副本存在（merge 列表里 project.shadowed；promote=copy 语义） */
type LibraryEntry = { name: string; enabled: boolean; promoted?: boolean };

type RowActionState = "idle" | "loading" | "ok" | "error";
type LibraryTab = "projects" | "globals" | "templates" | "usage";

const NEW_WORKFLOW_SCAFFOLD = (name: string): string => `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: ${name}
spec:
  steps:
    - id: plan
      type: llm
      capability: analysis
      prompt: Plan the work for $PROBLEM
    - id: act
      type: task
      capability: coding
      deps: [plan]
    - id: approve
      type: approval
      deps: [act]
      question: Accept?
      options: [approved, rejected]
      pass: [approved]
`;

/** 在已有项目名中挑下一个 untitled / untitled-N（避免覆盖）。 */
export function nextUntitledWorkflowName(existing: string[]): string {
  const taken = new Set(existing);
  if (!taken.has("untitled")) return "untitled";
  let i = 2;
  while (taken.has(`untitled-${i}`)) i += 1;
  return `untitled-${i}`;
}

/**
 * 工作流库管理：项目 `.vca/workflows/` 列表 + 内置/我的模板加入项目。
 * 设计编辑经 openWorkflowDesigner 进入工作室设计模式（无独立常空设计页签）。
 * 右上工具栏为纯 icon tab：新建 / 项目列表 / 模板 / 使用统计；主区只展示当前 tab。
 */
export function WorkflowLibraryPanel() {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const notify = useStore((s) => s.notify);
  const bumpWorkflowLibrary = useStore((s) => s.bumpWorkflowLibrary);
  const openWorkflowDesigner = useStore((s) => s.openWorkflowDesigner);
  const pickFolder = useStore((s) => s.pickFolder);

  const projectCwd =
    settings?.activeProjectPath ?? settings?.recentProjects[0]?.path ?? "";

  const [templates, setTemplates] = useState<WorkflowTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [tplState, setTplState] = useState<Record<string, RowActionState>>({});
  const [expanded, setExpanded] = useState(true);
  const [activeTab, setActiveTab] = useState<LibraryTab>("projects");
  const [lastAction, setLastAction] = useState<{ level: "ok" | "err"; text: string } | null>(null);
  const [usage, setUsage] = useState<WorkflowUsageRow[]>([]);
  /** 项目 .vca/workflows 条目（含 enabled）：派生「已加入项目」的事实依据 */
  const [projectEntries, setProjectEntries] = useState<LibraryEntry[]>([]);
  const [globalEntries, setGlobalEntries] = useState<LibraryEntry[]>([]);
  const projectNames = projectEntries.map((e) => e.name);
  const globalNames = globalEntries.map((e) => e.name);
  const [globState, setGlobState] = useState<Record<string, RowActionState>>({});
  const [projState, setProjState] = useState<Record<string, RowActionState>>({});
  /** Electron 无 window.prompt：库内重命名用弹窗 */
  const [renamePrompt, setRenamePrompt] = useState<null | { scope: "project" | "global"; from: string }>(
    null,
  );
  const workflowLibraryTick = useStore((s) => s.workflowLibraryTick);

  // 行状态是本组件的 useState——切 tab 页组件重挂载即丢，已加入会「恢复原状」。
  // 修复：最终状态 = 本次会话的瞬时行状态（loading/error 优先）∪ 项目库派生态（名字已存在 = ok），
  // 派生态跨重挂载、跨应用重启都成立。
  /** 项目 + 全局库名单（含 enabled） */
  const refreshLibraryEntries = useCallback(async () => {
    if (!bridge?.workflowScopedList || !projectCwd) {
      setProjectEntries([]);
      setGlobalEntries([]);
      return;
    }
    try {
      const r = await bridge.workflowScopedList({ cwd: projectCwd });
      setProjectEntries(
        r.workflows
          .filter((w) => w.scope === "project")
          .map((w) => ({
            name: w.name,
            enabled: w.enabled !== false,
            // shadowed=true ⇒ 全局库有同名副本（提升/存为全局后的常态）
            promoted: w.shadowed === true,
          })),
      );
      // 合并列表里只取 global 且未被项目同名遮蔽的（遮蔽的在项目 tab 以「已提升」呈现）
      setGlobalEntries(
        r.workflows
          .filter((w) => w.scope === "global")
          .map((w) => ({ name: w.name, enabled: w.enabled !== false })),
      );
    } catch {
      // 列表拉取失败保持上次结果，不清空派生态
    }
  }, [bridge, projectCwd]);

  useEffect(() => {
    void refreshLibraryEntries();
  }, [refreshLibraryEntries, workflowLibraryTick]);

  useEffect(() => {
    if (!bridge?.workflowUsageStats || !projectCwd) {
      setUsage([]);
      return;
    }
    void bridge.workflowUsageStats({ cwd: projectCwd }).then((r) => {
      if (r.ok) setUsage(r.rows);
    });
  }, [bridge, projectCwd, workflowLibraryTick]);

  const reload = useCallback(async () => {
    if (!bridge) return;
    setLoading(true);
    try {
      const tpl = await (bridge.workflowTemplatesList?.() ?? Promise.resolve({ templates: [] as WorkflowTemplate[] }));
      setTemplates(tpl.templates);
      void refreshLibraryEntries();
    } finally {
      setLoading(false);
    }
  }, [bridge, refreshLibraryEntries]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const setRow = useCallback((setMap: typeof setTplState, key: string, next: RowActionState) => {
    setMap((prev) => ({ ...prev, [key]: next }));
  }, []);

  const selectTab = useCallback((tab: LibraryTab) => {
    setExpanded(true);
    setActiveTab(tab);
  }, []);

  const applyTemplate = useCallback(
    async (id: string) => {
      if (!bridge?.workflowTemplateApply) return;
      if (!projectCwd) {
        setLastAction({ level: "err", text: t("请先选择项目目录，再应用模板") });
        notify("warning", t("请先选择项目目录，再应用模板"));
        return;
      }
      setRow(setTplState, id, "loading");
      try {
        const r = await bridge.workflowTemplateApply({ id, cwd: projectCwd });
        if (!r.ok) {
          setRow(setTplState, id, "error");
          const text = r.error ?? t("应用模板失败：{0}").replace("{0}", String(id));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        setRow(setTplState, id, "ok");
        const text = t("已复制到本项目「{0}」").replace("{0}", String(id));
        setLastAction({ level: "ok", text });
        notify("info", text);
        bumpWorkflowLibrary();
      } catch (err) {
        setRow(setTplState, id, "error");
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [bridge, projectCwd, notify, bumpWorkflowLibrary, setRow, t],
  );

  // 全局工作流：运行（本项目 cwd 内联跑）与复制进项目
  const startArmedGlobalWorkflow = useStore((st) => st.startArmedGlobalWorkflow);

  const runGlobalWorkflow = useCallback(
    async (name: string, opts?: { headless?: boolean }) => {
      if (!projectCwd) {
        const text = t("请先选择项目目录，再运行全局工作流");
        setLastAction({ level: "err", text });
        notify("warning", text);
        return;
      }
      setRow(setGlobState, name, "loading");
      const r = await startArmedGlobalWorkflow({
        name,
        cwd: projectCwd,
        ...(opts?.headless ? { headless: true } : {}),
      });
      // 需输入问题：全局弹窗已打开，不算失败
      if (r.needsInput) {
        setRow(setGlobState, name, "idle");
        return;
      }
      if (!r.ok) {
        setRow(setGlobState, name, "error");
        const text = r.error ?? t("运行失败：{0}").replace("{0}", String(name));
        setLastAction({ level: "err", text });
        notify("warning", text);
        return;
      }
      setRow(setGlobState, name, "ok");
      const text = opts?.headless
        ? t("已在后台启动：{0}").replace("{0}", String(name))
        : t("已启动全局工作流：{0}").replace("{0}", String(name));
      setLastAction({ level: "ok", text });
      notify("info", text);
    },
    [projectCwd, startArmedGlobalWorkflow, notify, setRow, t],
  );

  const copyGlobalToProject = useCallback(
    async (name: string) => {
      if (!projectCwd) {
        const text = t("请先选择项目目录，再应用模板");
        setLastAction({ level: "err", text });
        notify("warning", text);
        return;
      }
      setRow(setGlobState, name, "loading");
      try {
        if (!bridge?.workflowGlobalCopyToProject) return;
        const r = await bridge.workflowGlobalCopyToProject({ name, cwd: projectCwd });
        if (!r.ok) {
          setRow(setGlobState, name, "error");
          const text = r.error ?? t("应用模板失败：{0}").replace("{0}", String(name));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        setRow(setGlobState, name, "ok");
        const text = t("已复制到本项目「{0}」").replace("{0}", String(name));
        setLastAction({ level: "ok", text });
        notify("info", text);
        bumpWorkflowLibrary();
      } catch (err) {
        setRow(setGlobState, name, "error");
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [bridge, projectCwd, notify, bumpWorkflowLibrary, setRow, t],
  );

  /**
   * 提升为全局：复制进 userData/workflow-global，保留项目副本（与设计器「存为全局」同语义）。
   * 全局已有同名时 confirm 覆盖。检测依据：项目行 promoted（shadowed）或全局可见名单。
   */
  const promoteToGlobal = useCallback(
    async (name: string) => {
      if (!projectCwd || !bridge?.workflowFileRead || !bridge.workflowGlobalSave) {
        const text = t("请先选择项目目录，再应用模板");
        setLastAction({ level: "err", text });
        notify("warning", text);
        return;
      }
      const alreadyPromoted = projectEntries.some((e) => e.name === name && e.promoted);
      if (alreadyPromoted || globalNames.includes(name)) {
        const ok = await requestConfirm({
          message: t("全局库已有同名「{0}」，确认覆盖？").replace(/\{0\}/g, String(name)),
          danger: true,
        });
        if (!ok) return;
      } else {
        const ok = await requestConfirm(
          t("将「{0}」复制到全局库并保留项目副本？").replace(/\{0\}/g, String(name)),
        );
        if (!ok) return;
      }
      setRow(setProjState, name, "loading");
      try {
        const read = await bridge.workflowFileRead({ cwd: projectCwd, name });
        if (!read.ok || typeof read.content !== "string") {
          setRow(setProjState, name, "error");
          const text = read.error ?? t("提升失败：{0}").replace("{0}", String(name));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        const r = await bridge.workflowGlobalSave({ name, content: read.content });
        if (!r.ok) {
          setRow(setProjState, name, "error");
          const text = r.error ?? t("提升失败：{0}").replace("{0}", String(name));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        setRow(setProjState, name, "ok");
        const text = t("已提升为全局工作流：{0}").replace("{0}", String(name));
        setLastAction({ level: "ok", text });
        notify("info", text);
        bumpWorkflowLibrary();
      } catch (err) {
        setRow(setProjState, name, "error");
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [bridge, projectCwd, projectEntries, globalNames, notify, bumpWorkflowLibrary, setRow, t],
  );

  /**
   * 取消提升：只删全局库同名副本（promote=copy 的对偶），项目副本不动。
   * 若全局与项目正文不同，警告后再删（独立编辑过的全局副本不可静默丢掉）。
   */
  const cancelPromoteFromGlobal = useCallback(
    async (name: string) => {
      if (!projectCwd || !bridge?.workflowGlobalDelete) {
        const text = t("请先选择项目目录，再应用模板");
        setLastAction({ level: "err", text });
        notify("warning", text);
        return;
      }
      setRow(setProjState, name, "loading");
      try {
        let diverged = false;
        if (bridge.workflowFileRead && bridge.workflowGlobalRead) {
          const [proj, glob] = await Promise.all([
            bridge.workflowFileRead({ cwd: projectCwd, name }),
            bridge.workflowGlobalRead({ name }),
          ]);
          if (
            proj.ok &&
            typeof proj.content === "string" &&
            glob.ok &&
            typeof glob.content === "string" &&
            proj.content.trim() !== glob.content.trim()
          ) {
            diverged = true;
          }
        }
        const confirmMsg = diverged
          ? t(
              "全局副本「{0}」已与项目不同（可能已独立编辑）。仍删除全局副本？项目副本不受影响。",
            ).replace(/\{0\}/g, String(name))
          : t("确认取消提升「{0}」？将从全局库删除副本，项目副本保留。").replace(
              /\{0\}/g,
              String(name),
            );
        if (!(await requestConfirm({ message: confirmMsg, danger: true }))) {
          setRow(setProjState, name, "idle");
          return;
        }
        const r = await bridge.workflowGlobalDelete({ name });
        if (!r.ok) {
          setRow(setProjState, name, "error");
          const text = r.error ?? t("取消提升失败：{0}").replace("{0}", String(name));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        setRow(setProjState, name, "ok");
        const text = t("已取消提升为全局：{0}").replace("{0}", String(name));
        setLastAction({ level: "ok", text });
        notify("info", text);
        bumpWorkflowLibrary();
      } catch (err) {
        setRow(setProjState, name, "error");
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [bridge, projectCwd, notify, bumpWorkflowLibrary, setRow, t],
  );

  const setEntryEnabled = useCallback(
    async (scope: "project" | "global", name: string, enabled: boolean) => {
      if (!bridge) return;
      if (scope === "project" && !projectCwd) {
        const text = t("请先选择项目目录，再应用模板");
        setLastAction({ level: "err", text });
        notify("warning", text);
        return;
      }
      const setMap = scope === "project" ? setProjState : setGlobState;
      setRow(setMap, name, "loading");
      try {
        const read =
          scope === "global"
            ? await bridge.workflowGlobalRead({ name })
            : await bridge.workflowFileRead({ cwd: projectCwd, name });
        if (!read.ok || typeof read.content !== "string") {
          setRow(setMap, name, "error");
          const text = read.error ?? t("更新启用状态失败：{0}").replace("{0}", String(name));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        const next = setWorkflowEnabled(read.content, enabled);
        const write =
          scope === "global"
            ? await bridge.workflowGlobalSave({ name, content: next })
            : await bridge.workflowFileSave({ cwd: projectCwd, name, content: next });
        if (!write.ok) {
          setRow(setMap, name, "error");
          const text = write.error ?? t("更新启用状态失败：{0}").replace("{0}", String(name));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        setRow(setMap, name, "ok");
        const text = enabled
          ? t("已启用工作流：{0}").replace("{0}", String(name))
          : t("已禁用工作流：{0}").replace("{0}", String(name));
        setLastAction({ level: "ok", text });
        notify("info", text);
        bumpWorkflowLibrary();
      } catch (err) {
        setRow(setMap, name, "error");
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [bridge, projectCwd, notify, bumpWorkflowLibrary, setRow, t],
  );

  const unapplyTemplate = useCallback(
    async (id: string) => {
      if (!bridge?.workflowFileDelete) return;
      if (!projectCwd) {
        setLastAction({ level: "err", text: t("请先选择项目目录，再应用模板") });
        notify("warning", t("请先选择项目目录，再应用模板"));
        return;
      }
      const confirmText = t("确认取消应用「{0}」？将从本项目删除 .vca/workflows/{0}.yaml")
        .replace(/\{0\}/g, String(id));
      if (!(await requestConfirm({ message: confirmText, danger: true }))) return;
      setRow(setTplState, id, "loading");
      try {
        const r = await bridge.workflowFileDelete({ cwd: projectCwd, name: id });
        if (!r.ok) {
          setRow(setTplState, id, "error");
          const text = r.error ?? t("取消应用失败：{0}").replace("{0}", String(id));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        setRow(setTplState, id, "idle");
        const text = t("已从本项目移除「{0}」").replace("{0}", String(id));
        setLastAction({ level: "ok", text });
        notify("info", text);
        bumpWorkflowLibrary();
      } catch (err) {
        setRow(setTplState, id, "error");
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [bridge, projectCwd, notify, bumpWorkflowLibrary, setRow, t],
  );

  const deleteTemplate = useCallback(
    async (id: string) => {
      if (!bridge?.workflowTemplateDelete) return;
      setRow(setTplState, id, "loading");
      try {
        const r = await bridge.workflowTemplateDelete({ id });
        if (!r.ok) {
          setRow(setTplState, id, "error");
          const text = r.error ?? t("删除模板失败：{0}").replace("{0}", String(id));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        setLastAction({ level: "ok", text: t("已删除我的模板 {0}").replace("{0}", String(id)) });
        notify("info", t("已删除我的模板 {0}").replace("{0}", String(id)));
        await reload();
      } catch (err) {
        setRow(setTplState, id, "error");
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [bridge, notify, setRow, reload, t],
  );

  const openRenamePrompt = useCallback((scope: "project" | "global", from: string) => {
    setRenamePrompt({ scope, from });
  }, []);

  const submitRenamePrompt = useCallback(
    async (to: string) => {
      const prompt = renamePrompt;
      setRenamePrompt(null);
      if (!prompt || !bridge) return;
      if (to === prompt.from) {
        const text = t("名称未更改");
        setLastAction({ level: "err", text });
        notify("warning", text);
        return;
      }
      try {
        const r =
          prompt.scope === "global"
            ? await bridge.workflowGlobalRename?.({ from: prompt.from, to })
            : projectCwd
              ? await bridge.workflowFileRename?.({ cwd: projectCwd, from: prompt.from, to })
              : { ok: false as const, error: t("请先选择项目目录") };
        if (!r?.ok) {
          const text = r?.error ?? t("重命名失败：{0}").replace("{0}", String(prompt.from));
          setLastAction({ level: "err", text });
          notify("warning", text);
          return;
        }
        const text = t("已重命名为 {0}").replace("{0}", String(to));
        setLastAction({ level: "ok", text });
        notify("info", text);
        bumpWorkflowLibrary();
        await refreshLibraryEntries();
      } catch (err) {
        const text = String((err as Error)?.message ?? err);
        setLastAction({ level: "err", text });
        notify("warning", text);
      }
    },
    [
      renamePrompt,
      bridge,
      projectCwd,
      notify,
      bumpWorkflowLibrary,
      refreshLibraryEntries,
      t,
    ],
  );

  /**
   * 新建：直接进入库内设计模式，载入脚手架 YAML（dirty）。
   * 不用 window.prompt——Electron 渲染进程不支持，会立刻返回 null，表现为「点击无响应」。
   * 命名在侧栏「新名称」或保存时处理；此处自动避开已有 untitled*。
   */
  const createWorkflow = useCallback(() => {
    if (!projectCwd) {
      setLastAction({ level: "err", text: t("请先选择项目目录，再应用模板") });
      notify("warning", t("请先选择项目目录，再应用模板"));
      return;
    }
    const name = nextUntitledWorkflowName(projectNames);
    openWorkflowDesigner({
      name,
      stepId: null,
      layer: "cdm",
      inlineYaml: NEW_WORKFLOW_SCAFFOLD(name),
    });
  }, [projectCwd, projectNames, notify, openWorkflowDesigner, t]);

  if (!bridge) return null;

  const mineCount = templates.filter((tpl) => tpl.builtin === false).length;

  return (
    <>
    <section className={`wf-library${expanded ? "" : " collapsed"}`}>
      <header className="wf-library-head">
        <button
          type="button"
          className="wf-library-toggle"
          aria-expanded={expanded}
          aria-controls="wf-library-body"
          title={expanded ? t("卷起工作流库") : t("展开工作流库")}
          aria-label={expanded ? t("卷起工作流库") : t("展开工作流库")}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>
            <h3>
              <Workflow size={14} />  {t("工作流库")}
            </h3>
            {expanded ? (
              <p className="wf-library-hint">
                <code>.vca/workflows/</code>
                {projectCwd ? ` · ${projectCwd.split("/").pop()}` : t(" · 未选项目")}
              </p>
            ) : (
              <p className="wf-library-hint">
                {t("项目工作流")} {projectNames.length}
                {templates.length > 0 ? ` · ${t("模板")} ${templates.length}${t("（我的")} ${mineCount}）` : ""}
                {projectCwd ? ` · ${projectCwd.split("/").pop()}` : ""}
              </p>
            )}
          </span>
        </button>
        <div className="wf-library-head-actions" role="toolbar" aria-label={t("工作流库")}>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            data-testid="wf-library-new-workflow"
            title={t("新建工作流")}
            aria-label={t("新建工作流")}
            disabled={!projectCwd}
            onClick={createWorkflow}
          >
            <FilePlus2 size={13} />
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon${activeTab === "projects" ? " is-on" : ""}`}
            data-testid="wf-library-projects-tab"
            title={projectNames.length > 0 ? `${t("项目工作流列表")} (${projectNames.length})` : t("项目工作流列表")}
            aria-label={projectNames.length > 0 ? `${t("项目工作流列表")} (${projectNames.length})` : t("项目工作流列表")}
            aria-pressed={activeTab === "projects"}
            onClick={() => selectTab("projects")}
          >
            <Workflow size={13} />
            {projectNames.length > 0 ? <span className="wf-library-corner-badge">{projectNames.length}</span> : null}
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon${activeTab === "globals" ? " is-on" : ""}`}
            data-testid="wf-library-globals-tab"
            title={globalNames.length > 0 ? `${t("全局工作流（可直接运行）")} (${globalNames.length})` : t("全局工作流（可直接运行）")}
            aria-label={globalNames.length > 0 ? `${t("全局工作流（可直接运行）")} (${globalNames.length})` : t("全局工作流（可直接运行）")}
            aria-pressed={activeTab === "globals"}
            onClick={() => selectTab("globals")}
          >
            <Globe size={13} />
            {globalNames.length > 0 ? <span className="wf-library-corner-badge">{globalNames.length}</span> : null}
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon${activeTab === "templates" ? " is-on" : ""}`}
            data-testid="wf-library-templates-toggle"
            title={templates.length > 0 ? `${t("模板列表")} (${templates.length})` : t("模板列表")}
            aria-label={templates.length > 0 ? `${t("模板列表")} (${templates.length})` : t("模板列表")}
            aria-pressed={activeTab === "templates"}
            onClick={() => selectTab("templates")}
          >
            <Layers size={13} />
            {templates.length > 0 ? <span className="wf-library-corner-badge">{templates.length}</span> : null}
          </button>
          <button
            type="button"
            className={`btn btn-ghost btn-icon${activeTab === "usage" ? " is-on" : ""}`}
            data-testid="wf-library-usage-badge"
            title={usage.length > 0 ? `${t("使用统计")} (${usage.length})` : t("使用统计")}
            aria-label={usage.length > 0 ? `${t("使用统计")} (${usage.length})` : t("使用统计")}
            aria-pressed={activeTab === "usage"}
            onClick={() => selectTab("usage")}
          >
            <ChartNoAxesColumn size={13} />
            {usage.length > 0 ? <span className="wf-library-corner-badge">{usage.length}</span> : null}
          </button>
        </div>
      </header>

      {expanded ? (
        <div id="wf-library-body">
          {!projectCwd && (
            <div className="wf-library-banner">
              <span>{t("请先在侧栏选择或浏览一个项目目录，才能应用 / 导入。")}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                data-testid="wf-library-pick-project"
                onClick={() => void pickFolder()}
              >
                <FolderOpen size={12} aria-hidden />
                {t("选择项目目录")}
              </button>
            </div>
          )}
          {lastAction ? (
            <div
              className={`wf-library-banner ${lastAction.level === "ok" ? "ok" : "warn"}`}
              role="status"
              aria-live="polite"
              data-testid="wf-library-action"
            >
              <span>{translateNotice(locale, lastAction.text)}</span>
              <button type="button" className="btn btn-ghost btn-icon" title={t("关闭")} aria-label={t("关闭操作结果")} onClick={() => setLastAction(null)}>
                <X size={13} />
              </button>
            </div>
          ) : null}

          {activeTab === "projects" ? (
            <div className="wf-library-card" data-testid="wf-project-workflows">
              <div className="wf-library-card-head">
                <span>
                  <Workflow size={13} /> {t("项目工作流")}
                  <span className="wf-library-count">{projectNames.length}</span>
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  data-testid="wf-library-refresh"
                  title={t("刷新库列表")}
                  aria-label={t("刷新库列表")}
                  disabled={loading}
                  onClick={() => {
                    void reload();
                    void refreshLibraryEntries();
                  }}
                >
                  <RefreshCw size={13} className={loading ? "spin" : undefined} />
                </button>
              </div>
              {projectEntries.length === 0 ? (
                <div className="wf-library-empty">
                  <div>{t("暂无项目工作流。可新建或从模板加入。")}</div>
                  <div className="wf-library-empty-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={!projectCwd}
                      onClick={createWorkflow}
                    >
                      <FilePlus2 size={12} aria-hidden />
                      {t("新建工作流")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => selectTab("templates")}
                    >
                      <Layers size={12} aria-hidden />
                      {t("模板列表")}
                    </button>
                  </div>
                </div>
              ) : (
                <ul className="wf-library-list">
                  {projectEntries.map(({ name, enabled, promoted }) => (
                    <li
                      key={name}
                      className={`wf-library-row${enabled ? "" : " is-disabled"}`}
                      data-testid={`wf-project-row-${name}`}
                      data-enabled={enabled ? "true" : "false"}
                      data-promoted={promoted ? "true" : "false"}
                    >
                      <div className="wf-library-row-main">
                        <button
                          type="button"
                          className="wf-library-row-id wf-library-row-open"
                          title={t("在工作室设计页打开此工作流")}
                          onClick={() => openWorkflowDesigner({ name, layer: "cdm", scope: "project" })}
                        >
                          {name}
                        </button>
                        <span className="wf-library-badge">
                          {enabled ? t("已启用") : t("已禁用")}
                        </span>
                        {promoted ? (
                          <span
                            className="wf-library-badge promoted"
                            data-testid={`wf-project-promoted-badge-${name}`}
                          >
                            {t("已提升为全局")}
                          </span>
                        ) : null}
                      </div>
                      <div className="wf-library-row-actions">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          title={t("打开设计器")}
                          onClick={() => openWorkflowDesigner({ name, layer: "cdm", scope: "project" })}
                        >
                          <PenLine size={12} /> {t("设计")}
                        </button>
                        {promoted ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title={t("取消提升为全局工作流（从全局库删除副本，保留项目副本）")}
                            data-testid={`wf-project-cancel-promote-${name}`}
                            disabled={projState[name] === "loading"}
                            onClick={() => void cancelPromoteFromGlobal(name)}
                          >
                            <Unlink size={12} /> {t("取消提升为全局")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title={t("提升为全局工作流（复制到全局库，保留项目副本）")}
                            data-testid={`wf-project-promote-${name}`}
                            disabled={projState[name] === "loading"}
                            onClick={() => void promoteToGlobal(name)}
                          >
                            <Globe size={12} /> {t("提升为全局")}
                          </button>
                        )}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          className={`btn btn-ghost btn-sm${enabled ? " is-active" : ""}`}
                          title={
                            enabled
                              ? t("禁用此工作流（选择器中隐藏，库内仍可见）")
                              : t("启用此工作流")
                          }
                          data-testid={`wf-project-enabled-${name}`}
                          disabled={projState[name] === "loading"}
                          onClick={() => void setEntryEnabled("project", name, !enabled)}
                        >
                          {enabled ? <Power size={12} /> : <PowerOff size={12} />}{" "}
                          {enabled ? t("已启用") : t("已禁用")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          title={t("重命名工作流（保留编号 uid）")}
                          data-testid={`wf-project-rename-${name}`}
                          onClick={() => openRenamePrompt("project", name)}
                        >
                          <Pencil size={12} /> {t("重命名")}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {activeTab === "usage" ? (
            <div className="wf-library-card" data-testid="wf-usage-stats">
              <div className="wf-library-card-head">
                <span>
                  <ChartNoAxesColumn size={13} /> {t("使用统计")}
                  <span className="wf-library-count">{usage.length}</span>
                </span>
              </div>
              {usage.length === 0 ? (
                <div className="wf-library-empty">{t("暂无工作流运行记录")}</div>
              ) : (
                <ul className="wf-library-list">
                  {usage.map((row) => (
                    <li key={row.workflowName} className="wf-library-row">
                      <div className="wf-library-row-main">
                        <button
                          type="button"
                          className="wf-library-row-id wf-library-row-open"
                          title={t("在工作室设计页打开此工作流")}
                          onClick={() => openWorkflowDesigner({ name: row.workflowName, layer: "cdm" })}
                        >
                          {row.workflowName}
                        </button>
                        <span className="wf-library-badge">
                          {row.runs} {t("次运行")} · {row.completed}/{row.failed}
                          {row.cancelled ? ` · ${t("取消")} ${row.cancelled}` : ""}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {activeTab === "globals" ? (
            <div className="wf-library-card" data-testid="wf-global-workflows">
              <div className="wf-library-card-head">
                <span>
                  <Globe size={13} /> {t("全局工作流")}
                  <span className="wf-library-count">{globalNames.length}</span>
                </span>
              </div>
              {globalEntries.length === 0 ? (
                <div className="wf-library-empty">{t("暂无全局工作流。在项目工作流里「提升为全局」或「存为全局」即可放进来。")}</div>
              ) : (
                <ul className="wf-library-list">
                  {globalEntries.map(({ name, enabled }) => (
                    <li
                      key={name}
                      className={`wf-library-row${enabled ? "" : " is-disabled"}`}
                      data-testid={`wf-global-row-${name}`}
                      data-enabled={enabled ? "true" : "false"}
                    >
                      <div className="wf-library-row-main">
                        <button
                          type="button"
                          className="wf-library-row-id wf-library-row-open"
                          title={t("在工作室设计页编辑此全局工作流")}
                          data-testid={`wf-global-open-${name}`}
                          onClick={() => openWorkflowDesigner({ name, layer: "cdm", scope: "global" })}
                        >
                          <Globe size={12} /> {name}
                        </button>
                        <span className="wf-library-badge">
                          {t("全局 · 可跨项目运行")}
                          {" · "}
                          {enabled ? t("已启用") : t("已禁用")}
                        </span>
                      </div>
                      <span className="wf-library-row-actions">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          title={t("在本项目里运行此全局工作流")}
                          aria-label={t("运行").replace("{0}", String(name))}
                          data-testid={`wf-global-run-${name}`}
                          disabled={!enabled || globState[name] === "loading"}
                          onClick={() => void runGlobalWorkflow(name)}
                        >
                          {globState[name] === "loading" ? <Loader2 size={13} className="spin" /> : <Play size={13} />} {t("运行")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          title={t("后台运行（不切换当前视图）")}
                          aria-label={t("后台运行")}
                          data-testid={`wf-global-run-bg-${name}`}
                          disabled={!enabled || globState[name] === "loading"}
                          onClick={() => void runGlobalWorkflow(name, { headless: true })}
                        >
                          <Play size={12} aria-hidden />
                          {t("后台运行")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          title={t("复制到本项目")}
                          aria-label={t("复制到本项目").replace("{0}", String(name))}
                          data-testid={`wf-global-copy-${name}`}
                          disabled={globState[name] === "loading"}
                          onClick={() => void copyGlobalToProject(name)}
                        >
                          <FilePlus2 size={13} /> {t("复制到本项目")}
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          className={`btn btn-ghost btn-sm${enabled ? " is-active" : ""}`}
                          title={
                            enabled
                              ? t("禁用此工作流（选择器中隐藏，库内仍可见）")
                              : t("启用此工作流")
                          }
                          data-testid={`wf-global-enabled-${name}`}
                          disabled={globState[name] === "loading"}
                          onClick={() => void setEntryEnabled("global", name, !enabled)}
                        >
                          {enabled ? <Power size={13} /> : <PowerOff size={13} />}{" "}
                          {enabled ? t("已启用") : t("已禁用")}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          title={t("重命名工作流（保留编号 uid）")}
                          data-testid={`wf-global-rename-${name}`}
                          disabled={globState[name] === "loading"}
                          onClick={() => openRenamePrompt("global", name)}
                        >
                          <Pencil size={13} /> {t("重命名")}
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}

          {activeTab === "templates" ? (
            <div className="wf-library-grid wf-library-grid-single">
              <div className="wf-library-card" data-testid="wf-library-templates">
                <div className="wf-library-card-head">
                  <span>
                    <Layers size={13} />  {t("模板")}
                    <span className="wf-library-count">{templates.length}</span>
                  </span>
                </div>
                {loading && templates.length === 0 ? (
                  <div className="wf-library-empty">{t("加载中…")}</div>
                ) : templates.length === 0 ? (
                  <div className="wf-library-empty">{t("无模板。可在设计器把当前 YAML 存为我的模板。")}</div>
                ) : (
                  <ul className="wf-library-list">
                    {templates.map((tpl) => {
                      const st = tplState[tpl.id] ?? (projectNames.includes(tpl.id) ? "ok" : "idle");
                      const mine = tpl.builtin === false;
                      return (
                        <li key={tpl.id} className={`wf-library-row st-${st}`}>
                          <div className="wf-library-row-main" title={tpl.description || tpl.id}>
                            <span className="wf-library-row-id">{tpl.name ?? tpl.id}</span>
                            <span className={`wf-library-badge${mine ? " mine" : ""}`}>{mine ? t("我的") : t("内置")}</span>
                          </div>
                          <div className="wf-library-row-actions">
                            {mine ? (
                              <button
                                type="button"
                                className="btn btn-ghost btn-icon"
                                title={t("从我的模板删除")}
                                aria-label={t("删除模板 {0}").replace("{0}", String(tpl.id))}
                                disabled={st === "loading"}
                                onClick={() => void deleteTemplate(tpl.id)}
                              >
                                <Trash2 size={12} />
                              </button>
                            ) : null}
                            <ActionButton
                              state={st}
                              idleLabel={t("加入项目")}
                              busyLabel={t("处理中…")}
                              doneLabel={t("取消应用")}
                              doneTitle={t("已加入项目")}
                              disabled={!projectCwd || st === "loading"}
                              onClick={() => void applyTemplate(tpl.id)}
                              onDoneClick={() => void unapplyTemplate(tpl.id)}
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
    {renamePrompt && (
      <WorkflowNamePromptModal
        title={t("重命名工作流")}
        initialValue={renamePrompt.from}
        confirmLabel={t("重命名")}
        testId="wf-library-rename-prompt"
        onCancel={() => setRenamePrompt(null)}
        onConfirm={(name) => void submitRenamePrompt(name)}
      />
    )}
    </>
  );
}

function ActionButton({
  state,
  idleLabel,
  busyLabel,
  doneLabel,
  doneTitle,
  disabled,
  onClick,
  onDoneClick,
}: {
  state: RowActionState;
  idleLabel: string;
  busyLabel: string;
  doneLabel: string;
  doneTitle?: string;
  disabled?: boolean;
  onClick: () => void;
  onDoneClick?: () => void;
}) {
  const t = useTranslation();
  if (state === "ok") {
    return (
      <button
        type="button"
        className="btn btn-sm wf-action-ok"
        title={doneTitle ?? t("再次{0}").replace("{0}", String(idleLabel))}
        aria-label={doneLabel}
        onClick={onDoneClick ?? onClick}
      >
        <Check size={12} /> {doneLabel}
      </button>
    );
  }
  if (state === "error") {
    return (
      <button type="button" className="btn btn-sm wf-action-err" onClick={onClick}>
        <RefreshCw size={12} aria-hidden />
        {t("重试")}
      </button>
    );
  }
  if (state === "loading") {
    return (
      <button type="button" className="btn btn-sm" disabled aria-busy="true">
        <Loader2 size={12} className="spin" /> {busyLabel}
      </button>
    );
  }
  return (
    <button type="button" className="btn btn-sm btn-primary" disabled={disabled} onClick={onClick}>
      <Plus size={12} aria-hidden />
      {idleLabel}
    </button>
  );
}
