import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { requestConfirm } from "./ui/ConfirmHost";
import * as YAML from "yaml";
import { parseWorkflow, validateWorkflow } from "../../../resources/workflow-engine/engine/models.js";
import {
  type ConceptualStepPatch,
  extractConceptualSteps,
  removeConceptualStep,
  renameConceptualStep,
  stepHasPhysicalModelPin,
  stripPhysicalModelsFromYaml,
  upsertConceptualStep,
} from "../../shared/workflow-cdm";
import {
  addBlankStepToYaml,
  connectEdgeInYaml,
  disconnectEdgeInYaml,
  PALETTE_TYPE_LABEL,
  type PaletteStepType,
} from "../../shared/workflow-canvas";
import { addCapabilityToolToYaml } from "../../shared/workflow-tool-nodes";
import type { CapabilityToolEntry } from "../../shared/capability-tool-catalog";
import {
  checkToolDrop,
  dropTargetKind,
  type DropSuggestion,
  type DropTarget,
  type ToolDropCompatResult,
} from "../../shared/workflow-tool-compat";
import {
  clearDropSuppressions,
  isDropSuppressed,
  readDropSuppressions,
  suppressDrop,
} from "../../shared/workflow-drop-prefs";
import { evaluateResourceGrant, type ManagedGrantPolicy, type ResourceGrantLayer } from "../../shared/resource-grants";
import { parseWorkflowGrants } from "../workflow-grant-preflight";
import { ToolDropDialog } from "./ToolDropDialog";
import {
  issuesFromAwfValidateJson,
  mergeLiveValidation,
  validateWorkflowYamlLive,
  type LiveValidation,
} from "../workflow-live-validate";
import {
  defaultWorkflowSettings,
  pruneUnavailableBindingModels,
  type WorkflowModelRoute,
  type WorkflowSettings,
} from "../../shared/workflow-settings";
import { pruneUnavailableModelProfileRoutes } from "../../shared/model-profiles";
import {
  readSupervisorConfig,
  writeSupervisorConfig,
} from "../../shared/workflow-supervisor-config";
import { WorkflowSupervisorPanel } from "./WorkflowSupervisorPanel";
import {
  BookmarkPlus,
  Globe,
  ChevronLeft,
  Copy,
  FilePlus2,
  Layers,
  Maximize2,
  Minimize2,
  Pencil,
  PictureInPicture2,
  Play,
  Redo2,
  RefreshCw,
  Route,
  Save,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Undo2,
} from "lucide-react";
import { translateNotice, useLocale, useTranslation } from "../i18n";
import { WorkflowAiDesignPanel } from "./WorkflowAiDesignPanel";
import { WorkflowManualCanvas } from "./WorkflowManualCanvas";
import { WorkflowInspectorShell } from "./WorkflowInspectorShell";
import { StepInspector } from "./workflow-design/StepInspector";
import { PwfStepInspector } from "./workflow-design/PwfStepInspector";
import { WorkflowNamePicker } from "./workflow-design/WorkflowNamePicker";
import {
  WORKFLOW_DOMAIN_MIXED,
  cloneWorkflowYaml,
  ensureWorkflowUid,
  readWorkflowDomain,
  readWorkflowUid,
  renameWorkflowYaml,
  setWorkflowDomain,
} from "../../shared/workflow-identity";
import { type WorkflowCatalogSnapshot } from "../../shared/workflow-catalog";
import {
  catalogRolesFromMissing,
  findMissingWorkflowRoles,
  mergeRolesIntoCatalogLocal,
  type MissingWorkflowRole,
} from "../../shared/workflow-role-validate";
import { publishWorkflowToCommunity } from "../../shared/awf-publish";
import { renderReasonParts } from "../../shared/route-suggest";
import { WorkflowNamePromptModal } from "./WorkflowNamePromptModal";
import { WorkflowProblemPromptModal } from "./WorkflowProblemPromptModal";
import { workflowNeedsRunProblem } from "../../shared/workflow-run-problem";
import { workflowDocumentSlots } from "../../shared/workflow-attachments";

/** 设计次级 chrome 卷起偏好（轻量 localStorage，对齐 VAS history collapse） */
const SIDE_COLLAPSE_KEY = "vas.wfDesign.sideCollapsed";
const PALETTE_COLLAPSE_KEY = "vas.wfDesign.paletteCollapsed";

function readBoolPref(key: string, fallback = false): boolean {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === "1";
  } catch {
    return fallback;
  }
}

function writeBoolPref(key: string, value: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, value ? "1" : "0");
  } catch {
    /* ignore */
  }
}

type LayerView = "cdm" | "pdm";

/** full：项目列表 + 编辑区；editor：仅编辑区（宿主自备工作流选择） */
export type WorkflowDesignLayout = "full" | "editor";

export interface WorkflowDesignControlProps {
  /** 布局变体；默认 full */
  layout?: WorkflowDesignLayout;
  className?: string;
  /** 是否消费全局 deep-link（预检修复 / 拓扑「设计」导航）；默认 true */
  consumeDeepLinks?: boolean;
  /** 打开「节点配置」时的回调；默认关闭独立设计窗并切到节点配置页 */
  onOpenMachine?: () => void;
}

const LIVE_VALIDATE_MS = 350;

/**
 * 可复用的工作流设计控件：概念/运行图画布、节点检查器、保存运行与辅助设计。
 * 独立设计窗口（及兼容别名 WorkflowDesignerPanel）共用本控件；用 layout / consumeDeepLinks 适配场景。
 */
export function WorkflowDesignControl({
  layout = "full",
  className,
  consumeDeepLinks = true,
  onOpenMachine,
}: WorkflowDesignControlProps = {}) {
  const t = useTranslation();
  const locale = useLocale();
  const bridge = useStore((s) => s.bridge);
  const activeSessionId = useStore((s) => s.activeSessionId);
  const sessions = useStore((s) => s.sessions);
  const settings = useStore((s) => s.settings);
  const workflowLibraryTick = useStore((s) => s.workflowLibraryTick);
  const workflowSettingsTick = useStore((s) => s.workflowSettingsTick);
  const bumpWorkflowLibrary = useStore((s) => s.bumpWorkflowLibrary);
  const startArmedWorkflow = useStore((s) => s.startArmedWorkflow);
  const designFocus = useStore((s) => s.workflowDesignFocus);
  const setWorkflowDesignFocus = useStore((s) => s.setWorkflowDesignFocus);
  const designTarget = useStore((s) => s.workflowDesignTarget);
  const setWorkflowDesignTarget = useStore((s) => s.setWorkflowDesignTarget);
  const designStepTarget = useStore((s) => s.workflowDesignStepTarget);
  const setWorkflowDesignStepTarget = useStore((s) => s.setWorkflowDesignStepTarget);
  const designLayerTarget = useStore((s) => s.workflowDesignLayerTarget);
  const setWorkflowDesignLayerTarget = useStore((s) => s.setWorkflowDesignLayerTarget);
  const designInlineYaml = useStore((s) => s.workflowDesignInlineYaml);
  const setWorkflowDesignInlineYaml = useStore((s) => s.setWorkflowDesignInlineYaml);
  /** 当前编辑作用域：project=项目库，global=全局库 */
  const designScope = useStore((s) => s.workflowDesignScopeTarget);
  const setWorkflowStudioPage = useStore((s) => s.setWorkflowStudioPage);
  const setWorkflowDesignDirty = useStore((s) => s.setWorkflowDesignDirty);
  const setWorkflowDesignLeaveHandler = useStore((s) => s.setWorkflowDesignLeaveHandler);
  const capabilityToolCatalog = useStore((s) => s.capabilityToolCatalog);
  const capabilityToolCatalogLoading = useStore((s) => s.capabilityToolCatalogLoading);
  const refreshCapabilityToolCatalog = useStore((s) => s.refreshCapabilityToolCatalog);
  const showProjectList = layout === "full";
  const openMachine = onOpenMachine ?? (() => {
    setWorkflowStudioPage("machine");
  });
  const tr = useTranslation();
  const typeLabel = useCallback(
    (type: PaletteStepType) => tr(PALETTE_TYPE_LABEL[type]),
    [tr],
  );
  const session = activeSessionId ? sessions[activeSessionId] : undefined;
  const runActive = !!session?.workflow?.runs
    && Object.values(session.workflow.runs).some(
      (r) => r.status === "running" || r.status === "awaiting_gate" || r.status === "awaiting_input" || r.status === "pending",
    );
  const cwd =
    settings?.activeProjectPath ?? session?.meta.cwd ?? settings?.recentProjects?.[0]?.path;

  const [names, setNames] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState("");
  const [newName, setNewName] = useState("");
  const [view, setView] = useState<LayerView>("cdm");
  const [selectedStep, setSelectedStep] = useState<string | null>(null);
  const [selectionBias, setSelectionBias] = useState<"left" | "right" | null>(null);
  const [inspectorDockWidth, setInspectorDockWidth] = useState(220);
  const [inspectorPlacement, setInspectorPlacement] = useState<"dock" | "float">("dock");
  const [publishBusy, setPublishBusy] = useState(false);
  const [saveGlobalBusy, setSaveGlobalBusy] = useState(false);
  const [wfSettings, setWfSettings] = useState<WorkflowSettings>(defaultWorkflowSettings);
  /** null=尚未拉到本机路由（不按白名单过滤）；[]=已确认无可用模型 */
  const [availableModelRoutes, setAvailableModelRoutes] = useState<string[] | null>(null);
  const [yamlOpen, setYamlOpen] = useState(false);
  const [live, setLive] = useState<LiveValidation | null>(null);
  const [sideCollapsed, setSideCollapsed] = useState(() => readBoolPref(SIDE_COLLAPSE_KEY));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [paletteCollapsed, setPaletteCollapsed] = useState(() =>
    readBoolPref(PALETTE_COLLAPSE_KEY),
  );
  const setSideCollapsedPersist = useCallback((next: boolean) => {
    setSideCollapsed(next);
    writeBoolPref(SIDE_COLLAPSE_KEY, next);
  }, []);
  const setPaletteCollapsedPersist = useCallback((next: boolean) => {
    setPaletteCollapsed(next);
    writeBoolPref(PALETTE_COLLAPSE_KEY, next);
  }, []);
  const [aiOpen, setAiOpen] = useState(false);
  /** 无头：启动后不切换活动会话 / 不抢拓扑 */
  const [runHeadless, setRunHeadless] = useState(false);
  const [wfCatalog, setWfCatalog] = useState<WorkflowCatalogSnapshot | null>(null);
  /** 本机步骤模型固定（仅运行视图；不进入 YAML） */
  const [stepPins, setStepPins] = useState<Record<string, string>>({});
  /** 连续拖放时避免闭包读到旧 pins（state 更新是异步的）。 */
  const stepPinsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    stepPinsRef.current = stepPins;
  }, [stepPins]);
  const [grantSnap, setGrantSnap] = useState<{
    layers: ResourceGrantLayer[];
    managed: ManagedGrantPolicy | null;
  } | null>(null);
  const [dropPrompt, setDropPrompt] = useState<null | {
    tool: CapabilityToolEntry;
    target: DropTarget;
    compat: ToolDropCompatResult;
  }>(null);
  const [suppressedDropCount, setSuppressedDropCount] = useState(
    () => readDropSuppressions().size,
  );
  const [roleValidatePrompt, setRoleValidatePrompt] = useState<MissingWorkflowRole[] | null>(null);
  /** Electron 无 window.prompt：用弹窗收集重命名 / 复制名称 */
  const [namePrompt, setNamePrompt] = useState<
    null | { kind: "rename" | "copy"; draft: string }
  >(null);
  /** YAML 含 $PROBLEM 等占位时，运行前收集问题 */
  const [problemPromptOpen, setProblemPromptOpen] = useState(false);
  const historyRef = useRef<{ stack: string[]; index: number }>({ stack: [""], index: 0 });
  const pickerRef = useRef<HTMLDivElement>(null);
  const workflowDomain = useMemo(() => readWorkflowDomain(content), [content]);
  const contentUid = useMemo(() => readWorkflowUid(content), [content]);
  // React Compiler: 撤销/重做可用性存 state，render 期不读 ref。
  // bumpHist 在每次改动 history 后同步快照，顺带触发重渲染。
  const [histPos, setHistPos] = useState({ index: 0, len: 1 });
  const bumpHist = (): void => {
    const h = historyRef.current;
    setHistPos({ index: h.index, len: h.stack.length });
  };

  const focusManual = designFocus === "manual";

  useEffect(() => {
    if (designFocus) setSideCollapsedPersist(true);
  }, [designFocus, setSideCollapsedPersist]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [pickerOpen]);

  useEffect(() => {
    return () => setWorkflowDesignFocus(null);
  }, [setWorkflowDesignFocus]);

  const refresh = useCallback(async () => {
    if (!bridge || !cwd || !bridge.automationWorkflows) return;
    const r = await bridge.automationWorkflows(cwd);
    setNames(r.names);
  }, [bridge, cwd]);

  useEffect(() => {
    void refresh();
  }, [refresh, workflowLibraryTick]);

  const updateSettings = useStore((s) => s.updateSettings);

  const syncPhysicalBindings = useCallback(async () => {
    if (!bridge?.workflowSettingsGet) return;
    const next = await bridge.workflowSettingsGet();
    // 无 modelRoutes API 时不按空白名单误删绑定（旧桥接 / 测试桩）
    if (typeof bridge.workflowModelRoutes !== "function") {
      setAvailableModelRoutes(null);
      setWfSettings(next);
      return [] as string[];
    }
    const routeResult = await bridge.workflowModelRoutes();
    const routeValues = ((routeResult?.routes ?? []) as WorkflowModelRoute[]).map(
      (r) => r.value,
    );
    setAvailableModelRoutes(routeValues);
    const allowed = new Set(routeValues);
    const { settings: pruned, removed } = pruneUnavailableBindingModels(next, allowed);
    if (removed.length > 0 && settings?.modelProfiles) {
      const prunedProfiles = pruneUnavailableModelProfileRoutes(
        settings.modelProfiles,
        allowed,
      );
      if (prunedProfiles.changed && prunedProfiles.modelProfiles) {
        await updateSettings({ modelProfiles: prunedProfiles.modelProfiles });
      }
    }
    if (removed.length > 0 && bridge.workflowSettingsSet) {
      const saved = await bridge.workflowSettingsSet(pruned);
      setWfSettings(saved);
      return removed;
    }
    setWfSettings(pruned);
    return removed;
  }, [bridge, settings, updateSettings]);

  const reloadPhysicalBindings = useCallback(async () => {
    if (view !== "pdm") return;
    const removed = (await syncPhysicalBindings()) ?? [];
    setMsg(
      removed.length > 0
        ? t("已剔除 {0} 条失效路由并刷新运行视图").replace("{0}", String(removed.length))
        : t("已更新运行视图：能力与模型映射已重新应用"),
    );
  }, [view, syncPhysicalBindings, t]);

  useEffect(() => {
    void syncPhysicalBindings();
  }, [syncPhysicalBindings, workflowLibraryTick, workflowSettingsTick]);

  const refreshWfCatalog = useCallback(async () => {
    if (!bridge?.workflowCatalogGet) return;
    try {
      const res = await bridge.workflowCatalogGet();
      if (res?.catalog) setWfCatalog(res.catalog);
    } catch {
      /* ignore */
    }
  }, [bridge]);

  useEffect(() => {
    void refreshWfCatalog();
  }, [refreshWfCatalog, workflowLibraryTick, workflowSettingsTick]);

  // 能力工具目录：打开工作流时拉一次；设置/目录变化后失效重拉。
  useEffect(() => {
    if (!selected) return;
    const domains = (wfCatalog?.domains ?? []).map((d) => ({ id: d.id, title: d.title }));
    void refreshCapabilityToolCatalog({ cwd, domains });
  }, [
    selected,
    cwd,
    wfCatalog,
    workflowLibraryTick,
    workflowSettingsTick,
    refreshCapabilityToolCatalog,
  ]);

  // 本机步骤 pin：只读快照；改动经 persistStepPins 写入 userData，不碰 YAML。
  useEffect(() => {
    if (!selected || !bridge?.workflowStepPinsGet) {
      setStepPins({});
      return;
    }
    let cancelled = false;
    void bridge
      .workflowStepPinsGet({ uid: contentUid, name: selected, scope: designScope })
      .then((r) => {
        if (!cancelled && r?.ok) setStepPins(r.pins ?? {});
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selected, contentUid, designScope, bridge]);

  const persistStepPins = useCallback(
    async (next: Record<string, string>) => {
      stepPinsRef.current = next;
      setStepPins(next);
      if (!bridge?.workflowStepPinsSet) return;
      await bridge
        .workflowStepPinsSet({
          uid: contentUid,
          name: selected,
          scope: designScope,
          pins: next,
        })
        .catch(() => undefined);
    },
    [bridge, contentUid, selected, designScope],
  );

  // 分层授权快照：拖放时提示「未授权」，不在 UI 侧做拦截判定。
  useEffect(() => {
    if (!bridge?.resourceGrantLayers || !cwd) return;
    let cancelled = false;
    void bridge
      .resourceGrantLayers({ cwd })
      .then((snap) => {
        if (!cancelled) setGrantSnap({ layers: snap.layers, managed: snap.managed });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge, cwd, selected, workflowLibraryTick]);

  useEffect(() => {
    if (!selected) {
      setLive(null);
      return;
    }
    const handle = window.setTimeout(() => {
      const local = validateWorkflowYamlLive(content);
      let withRoles = local;
      if (wfCatalog && !local.parseError) {
        const missing = findMissingWorkflowRoles(content, wfCatalog);
        if (missing.length > 0) {
          const roleIssues = missing.flatMap((m) =>
            m.stepIds.map((stepId) => ({
              path: `spec.steps.${stepId}.role`,
              message: `角色「${m.roleId}」不在目录中；可在设计器点「验证角色」创建到本机`,
              severity: "warning" as const,
              stepId,
            })),
          );
          withRoles = mergeLiveValidation(local, roleIssues);
        }
      }
      setLive(withRoles);
      const proxy = bridge?.awfProxy;
      if (!settings?.awf?.baseUrl || !proxy || local.parseError) return;
      void proxy({
        path: "/api/workflows/validate",
        method: "POST",
        body: { yaml_text: content },
      }).then((r) => {
        if (!r.ok) return;
        const extra = issuesFromAwfValidateJson(r.json);
        if (extra.length === 0) return;
        setLive((prev) => mergeLiveValidation(prev ?? withRoles, extra));
      }).catch(() => undefined);
    }, LIVE_VALIDATE_MS);
    return () => window.clearTimeout(handle);
  }, [content, selected, bridge, settings?.awf?.baseUrl, wfCatalog]);

  const open = useCallback(
    async (name: string, opts?: { discard?: boolean }): Promise<boolean> => {
      if (!bridge || !cwd) return false;
      if (dirty && selected && selected !== name && !opts?.discard) {
        if (!(await requestConfirm({ message: t("有未保存改动，确定丢弃并打开「{0}」？").replace("{0}", name), danger: true }))) {
          return false;
        }
      }
      setSelected(name);
      setMsg("");
      setSelectedStep(null);
      try {
        // 全局作用域：从 userData/workflow-global 读；project：项目库（rcvq）
        const r =
          designScope === "global"
            ? await bridge.workflowGlobalRead?.({ name })
            : await bridge.workflowFileRead({ cwd, name });
        if (!r || !r.ok) {
          setContent("");
          setMsg(r?.error ?? t("读取失败"));
          return false;
        }
        const text = r.content ?? "";
        setContent(text);
        setDirty(false);
        historyRef.current = { stack: [text], index: 0 };
        bumpHist();
        return true;
      } catch (err) {
        setContent("");
        setMsg(t("读取失败：{0}").replace("{0}", String(String((err as Error)?.message ?? err))));
        return false;
      }
    },
    [bridge, cwd, t, dirty, selected, designScope],
  );

  // deep-link：启动前校验「去修复」/拓扑「设计」→ 打开工作流并选中步骤（多实例时仅指定宿主消费）
  useEffect(() => {
    if (!consumeDeepLinks) return;
    if (!designTarget && !designInlineYaml) return;
    if (!bridge || !cwd) return;
    const name = designTarget;
    const stepId = designStepTarget;
    const layer = designLayerTarget;
    const inline = designInlineYaml;
    setWorkflowDesignTarget(null);
    setWorkflowDesignStepTarget(null);
    setWorkflowDesignLayerTarget(null);
    setWorkflowDesignInlineYaml(null);
    void (async () => {
      let ok = false;
      if (name) ok = await open(name, { discard: true });
      if (!ok && inline) {
        const seedName = name ?? "draft";
        setSelected(seedName);
        setContent(inline);
        setDirty(true);
        setMsg(t("已载入启动前校验时的内联 YAML（尚未保存）"));
        setSelectedStep(null);
        historyRef.current = { stack: [inline], index: 0 };
        bumpHist();
        ok = true;
      }
      if (!ok) return;
      if (layer) setView(layer);
      if (stepId) setSelectedStep(stepId);
    })();
  }, [
    consumeDeepLinks,
    designTarget,
    designInlineYaml,
    designStepTarget,
    designLayerTarget,
    bridge,
    cwd,
    open,
    setWorkflowDesignTarget,
    setWorkflowDesignStepTarget,
    setWorkflowDesignLayerTarget,
    setWorkflowDesignInlineYaml,
    t,
  ]);

  const save = useCallback(async (): Promise<boolean> => {
    if (!bridge || !cwd || !selected) return false;
    try {
      const stripped = stripPhysicalModelsFromYaml(content);
      const body = stripped.yaml;
      const parsed = await parseWorkflow(body);
      const v = validateWorkflow(parsed);
      if (!v.ok) {
        setMsg(t("校验失败：{0}").replace("{0}", String(v.errors.map((e) => `${e.path}: ${t(e.message)}`).join("；").slice(0, 200))));
        return false;
      }
      const ensured = ensureWorkflowUid(body);
      const toSave = ensured.yaml;
      // 全局作用域保存到 userData/workflow-global；project 存项目库（rcvq）
      const r =
        designScope === "global"
          ? await bridge.workflowGlobalSave?.({ name: selected, content: toSave })
          : await bridge.workflowFileSave({ cwd, name: selected, content: toSave });
      if (!r || !r.ok) {
        setMsg(t("保存失败：{0}").replace("{0}", String(r?.error ?? t("未知错误"))));
        return false;
      }
      // 首次保存会补 uid：先把草稿期按 name 存的 step pin 迁到 uid 键，
      // 再 setContent 触发 pin 重新拉取，避免「拉到空表覆盖乐观状态」。
      const savedUid = readWorkflowUid(toSave);
      let pinNote = "";
      if (savedUid && savedUid !== contentUid && bridge?.workflowStepPinsSet) {
        const pins = stepPinsRef.current;
        let migrated = true;
        if (Object.keys(pins).length > 0) {
          const written = await bridge.workflowStepPinsSet({
            uid: savedUid,
            name: selected,
            scope: designScope,
            pins,
          });
          migrated = written?.ok !== false;
        }
        if (migrated) {
          // 迁移成功后清掉旧 name key；失败则保留，避免丢 pin。
          await bridge
            .workflowStepPinsSet({ name: selected, scope: designScope, pins: {} })
            .catch(() => undefined);
        } else {
          pinNote = t("步骤模型固定迁移失败，已保留本机草稿键");
        }
      }
      setContent(toSave);
      setDirty(false);
      historyRef.current = { stack: [toSave], index: 0 };
      bumpHist();
      const stripNote =
        stripped.strippedIds.length > 0
          ? t("已剥离步骤物理模型：{0}").replace("{0}", stripped.strippedIds.join("、"))
          : "";
      setMsg([t("已保存"), stripNote, pinNote].filter(Boolean).join(" · "));
      return true;
    } catch (err) {
      setMsg(t("解析失败：{0}").replace("{0}", String(String((err as Error)?.message ?? err))));
      return false;
    }
  }, [bridge, cwd, selected, content, t, designScope, contentUid]);

  const saveRef = useRef(save);
  const contentRef = useRef(content);
  // React Compiler: ref 镜像同步放 effect，不在 render 期写 .current。
  useEffect(() => {
    saveRef.current = save;
    contentRef.current = content;
  }, [save, content]);

  useEffect(() => {
    setWorkflowDesignDirty(dirty);
    return () => setWorkflowDesignDirty(false);
  }, [dirty, setWorkflowDesignDirty]);

  useEffect(() => {
    setWorkflowDesignLeaveHandler({
      save: () => saveRef.current(),
      discard: () => {
        setDirty(false);
        setWorkflowDesignDirty(false);
      },
    });
    return () => setWorkflowDesignLeaveHandler(null);
  }, [setWorkflowDesignLeaveHandler, setWorkflowDesignDirty]);

  const stripPinnedModelsNow = () => {
    const stripped = stripPhysicalModelsFromYaml(content);
    if (stripped.strippedIds.length === 0) {
      setMsg(t("没有可剥离的物理模型字段"));
      return;
    }
    applyYaml(stripped.yaml);
    setMsg(t("已剥离步骤物理模型：{0}").replace("{0}", stripped.strippedIds.join("、")));
  };

  /**
   * 存为全局工作流：落到 userData/workflow-global，
   * 之后可在任意项目直接运行（库面板「全局工作流」tab），无需先复制进项目。
   */
  const saveAsGlobal = async () => {
    if (!bridge?.workflowGlobalSave || !selected) return;
    setSaveGlobalBusy(true);
    try {
      const r = await bridge.workflowGlobalSave({ name: selected, content });
      setMsg(
        r.ok
          ? t("已存为全局工作流：{0}").replace("{0}", String(selected))
          : t("存全局失败：{0}").replace("{0}", String(r.error ?? t("未知错误"))),
      );
      if (r.ok) bumpWorkflowLibrary();
    } catch (err) {
      setMsg(t("存全局失败：{0}").replace("{0}", String(String((err as Error)?.message ?? err))));
    } finally {
      setSaveGlobalBusy(false);
    }
  };

  const saveAsTemplate = async () => {
    if (!bridge?.workflowTemplateSave || !selected) return;
    try {
      const r = await bridge.workflowTemplateSave({
        yaml: content,
        name: selected,
        sourceWorkflowName: selected,
      });
      setMsg(r.ok ? t("已存为我的模板 {0}").replace("{0}", String(r.template?.id ?? selected)) : t("存模板失败：{0}").replace("{0}", String(r.error ?? t("未知错误"))));
      if (r.ok) bumpWorkflowLibrary();
    } catch (err) {
      setMsg(t("存模板失败：{0}").replace("{0}", String(String((err as Error)?.message ?? err))));
    }
  };

  const copyAsNew = () => {
    if (!bridge || !cwd || !selected) return;
    setNamePrompt({ kind: "copy", draft: `${selected}-copy` });
  };

  /** 重命名当前工作流文件（保留 uid；改 metadata.name）。 */
  const renameWorkflow = () => {
    if (!bridge || !selected) return;
    setNamePrompt({ kind: "rename", draft: selected });
  };

  const submitNamePrompt = async (name: string) => {
    const prompt = namePrompt;
    setNamePrompt(null);
    if (!prompt || !bridge || !selected) return;
    if (prompt.kind === "rename") {
      if (name === selected) {
        setMsg(t("名称未更改"));
        return;
      }
      const nextContent = renameWorkflowYaml(content, name);
      try {
        const r =
          designScope === "global"
            ? await bridge.workflowGlobalRename?.({ from: selected, to: name, content: nextContent })
            : cwd
              ? await bridge.workflowFileRename?.({ cwd, from: selected, to: name, content: nextContent })
              : { ok: false as const, error: t("请先选择项目目录") };
        if (!r?.ok) {
          setMsg(t("重命名失败：{0}").replace("{0}", String(r?.error ?? t("未知错误"))));
          return;
        }
        setSelected(name);
        setContent(nextContent);
        setDirty(false);
        setMsg(t("已重命名为 {0}").replace("{0}", name));
        bumpWorkflowLibrary();
        await refresh();
      } catch (err) {
        setMsg(t("重命名失败：{0}").replace("{0}", String(String((err as Error)?.message ?? err))));
      }
      return;
    }
    // copy
    if (!cwd) return;
    const next = cloneWorkflowYaml(content, name);
    try {
      const r = await bridge.workflowFileSave({ cwd, name, content: next });
      setMsg(
        r.ok
          ? t("已复制为 {0}").replace("{0}", name)
          : t("复制失败：{0}").replace("{0}", String(r.error ?? t("未知错误"))),
      );
      if (r.ok) {
        bumpWorkflowLibrary();
        await refresh();
        await open(name, { discard: true });
      }
    } catch (err) {
      setMsg(t("复制失败：{0}").replace("{0}", String(String((err as Error)?.message ?? err))));
    }
  };

  const remove = async () => {
    if (!bridge || !cwd || !selected) return;
    if (!(await requestConfirm({ message: t("确认删除 {0}.yaml？该操作不可恢复。").replace("{0}", String(selected)), danger: true }))) return;
    const r =
      designScope === "global" && bridge.workflowGlobalDelete
        ? await bridge.workflowGlobalDelete({ name: selected })
        : await bridge.workflowFileDelete({ cwd, name: selected });
    setMsg(r.ok ? t("已删除") : t("删除失败：{0}").replace("{0}", String(r.error ?? t("未知错误"))));
    if (r.ok) {
      setSelected(null);
      setContent("");
      void refresh();
    }
  };

  const create = async () => {
    if (!bridge || !cwd || !newName.trim()) return;
    const name = newName.trim().replace(/\.ya?ml$/, "");
    if (!/^[a-z0-9][a-z0-9-_]{0,63}$/i.test(name)) {
      setMsg(t("名称需以字母数字开头，仅含字母/数字/-/_"));
      return;
    }
    const scaffold = `apiVersion: workflow-wise/v1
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
    const r = await bridge.workflowFileSave({ cwd, name, content: scaffold });
    setMsg(r.ok ? t("已创建概念工作流") : t("失败：{0}").replace("{0}", String(r.error)));
    if (r.ok) {
      setNewName("");
      await refresh();
      await open(name);
    }
  };

  const launchRun = async (prompt?: string, params?: Record<string, string>) => {
    if (!cwd || !selected) return;
    // 设计器已自做问题/附件闸门 → skipProblemGate，避免与全局弹窗重复
    const common = {
      cwd,
      skipProblemGate: true as const,
      scope: designScope,
      ...(runHeadless ? { headless: true as const } : {}),
      ...(prompt ? { prompt } : {}),
      ...(params ? { params } : {}),
    };
    // 全局作用域：正文不在项目库，按名寻址会失败 —— 内联传入当前编辑内容
    const r =
      designScope === "global"
        ? await startArmedWorkflow({
            workflowName: selected,
            yaml: content,
            ...common,
          })
        : await startArmedWorkflow({
            workflowName: selected,
            ...common,
          });
    setMsg(
      r.ok
        ? runHeadless
          ? t("已在后台启动：{0}").replace("{0}", String(selected))
          : t("已启动 Run：{0}").replace("{0}", String(r.runId))
        : t("启动失败：{0}").replace("{0}", String(r.error ?? t("未知错误"))),
    );
  };

  const runStart = async () => {
    if (!cwd || !selected) return;
    if (dirty) {
      setMsg(t("请先保存再运行"));
      return;
    }
    if (workflowNeedsRunProblem(content) || workflowDocumentSlots(content).length > 0) {
      setProblemPromptOpen(true);
      return;
    }
    await launchRun();
  };

  const parsed = useMemo(() => {
    try {
      return YAML.parse(content);
    } catch {
      return undefined;
    }
  }, [content]);
  const steps = useMemo(() => extractConceptualSteps(parsed), [parsed]);
  /** 运行视图叠加本机 pin；概念图不显示物理模型。 */
  const displaySteps = useMemo(
    () =>
      view === "pdm"
        ? steps.map((s) =>
            stepPins[s.id] ? { ...s, modelPin: stepPins[s.id] } : s,
          )
        : steps,
    [steps, stepPins, view],
  );
  const supervisorConfig = useMemo(() => readSupervisorConfig(parsed ?? content), [parsed, content]);
  const current = displaySteps.find((s) => s.id === selectedStep) ?? null;
  // dock：画布已被 flex 挤窄，只需少量内边距；float：按选中偏向预留对侧遮挡边距
  const inspectorPad =
    !current
      ? { left: 0, right: 0 }
      : inspectorPlacement === "dock"
        ? { left: 24, right: 24 }
        : selectionBias === "right"
          ? { left: 260, right: 24 }
          : { left: 24, right: Math.max(240, inspectorDockWidth + 24) };

  const publishToCommunity = useCallback(async () => {
    if (!bridge?.awfProxy || !selected) return;
    if (dirty) {
      const ok = await save();
      if (!ok) return;
    }
    let publisher: { email?: string; displayName?: string } | undefined;
    if (typeof bridge.awfAuth === "function") {
      const auth = await useStore.getState().refreshAwfAuth();
      if (!auth?.hasSession) {
        setMsg(t("发布到社区需要登录 AWF。"));
        useStore.setState({
          workflowOpen: true,
          workflowStudioPage: "market",
          awfMarketForceAuth: true,
          marketOpen: false,
          dashboardOpen: false,
          kernelHubOpen: false,
          settingsOpen: false,
        });
        return;
      }
      publisher = {
        ...(auth.email ? { email: auth.email } : {}),
        ...(auth.displayName ? { displayName: auth.displayName } : {}),
      };
    }
    setPublishBusy(true);
    setMsg("");
    try {
      const r = await publishWorkflowToCommunity(
        (args) => bridge.awfProxy!(args),
        {
          name: selected,
          title: selected,
          yamlText: content,
          caption: t("来自 Visual Agent Shell 桌面发布"),
          publisher,
        },
      );
      if (r.ok) {
        if ((r.uidAdded || r.provenanceAdded) && r.yamlText !== content) {
          setContent(r.yamlText);
          setDirty(true);
          // 补写的 uid / 发布者元数据立即落盘
          if (cwd && bridge.workflowFileSave) {
            const w = await bridge.workflowFileSave({ cwd, name: selected, content: r.yamlText });
            if (w.ok) setDirty(false);
          }
        }
        setMsg(
          t("已发布到 AWF 社区（工作流 #{0}，编号 {1}）")
            .replace("{0}", String(r.workflowId))
            .replace("{1}", r.uid),
        );
      } else if (r.needsLogin) {
        setMsg(r.error);
        useStore.setState({
          workflowOpen: true,
          workflowStudioPage: "market",
          awfMarketForceAuth: true,
        });
      } else {
        setMsg(r.error);
      }
    } finally {
      setPublishBusy(false);
    }
  }, [bridge, selected, dirty, save, content, cwd, t]);
  const physicalLeaks = steps.filter((s) => stepHasPhysicalModelPin(s)).map((s) => s.id);

  const applyYaml = (next: string, record = true) => {
    setContent(next);
    setDirty(true);
    if (!record) return;
    const h = historyRef.current;
    const stack = h.stack.slice(0, h.index + 1);
    if (stack[stack.length - 1] === next) return;
    stack.push(next);
    historyRef.current = { stack: stack.slice(-50), index: Math.min(stack.length - 1, 49) };
    bumpHist();
  };

  const changeWorkflowDomain = (value: string) => {
    const next =
      value === ""
        ? setWorkflowDomain(content, undefined)
        : setWorkflowDomain(content, value);
    if (next !== content) applyYaml(next);
  };

  const validateRoles = async () => {
    if (!bridge?.workflowCatalogGet) {
      setMsg(t("目录不可用"));
      return;
    }
    let catalog = wfCatalog;
    if (!catalog) {
      const res = await bridge.workflowCatalogGet();
      catalog = res?.catalog ?? null;
      if (catalog) setWfCatalog(catalog);
    }
    if (!catalog) {
      setMsg(t("目录不可用"));
      return;
    }
    const missing = findMissingWorkflowRoles(content, catalog);
    if (missing.length === 0) {
      setMsg(t("全部角色均在目录中"));
      setRoleValidatePrompt(null);
      return;
    }
    setRoleValidatePrompt(missing);
  };

  const confirmCreateMissingRoles = async () => {
    if (!roleValidatePrompt?.length || !bridge?.workflowCatalogLocalGet || !bridge.workflowCatalogLocalSet) {
      setRoleValidatePrompt(null);
      return;
    }
    try {
      const localRes = await bridge.workflowCatalogLocalGet();
      if (!localRes.ok) {
        setMsg(t("创建角色失败：{0}").replace("{0}", String(localRes.error ?? t("未知错误"))));
        return;
      }
      const roles = catalogRolesFromMissing(roleValidatePrompt);
      const merged = mergeRolesIntoCatalogLocal(localRes.local, roles);
      const saved = await bridge.workflowCatalogLocalSet(merged);
      if (!saved.ok) {
        setMsg(t("创建角色失败：{0}").replace("{0}", String(saved.error ?? t("未知错误"))));
        return;
      }
      if (saved.catalog) setWfCatalog(saved.catalog);
      setMsg(
        t("已创建 {0} 个本机角色：{1}")
          .replace("{0}", String(roles.length))
          .replace("{1}", roles.map((r) => r.id).join("、")),
      );
      setRoleValidatePrompt(null);
    } catch (err) {
      setMsg(t("创建角色失败：{0}").replace("{0}", String(String((err as Error)?.message ?? err))));
    }
  };

  const canUndo = histPos.index > 0;
  const canRedo = histPos.index < histPos.len - 1;

  const undoYaml = () => {
    const h = historyRef.current;
    if (h.index <= 0) return;
    const index = h.index - 1;
    historyRef.current = { ...h, index };
    setContent(h.stack[index] ?? "");
    setDirty(true);
    bumpHist();
  };

  const redoYaml = () => {
    const h = historyRef.current;
    if (h.index >= h.stack.length - 1) return;
    const index = h.index + 1;
    historyRef.current = { ...h, index };
    setContent(h.stack[index] ?? "");
    setDirty(true);
    bumpHist();
  };

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = t("离开页面前请保存工作流改动");
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty, t]);

  const patchStep = (patch: ConceptualStepPatch) => {
    applyYaml(upsertConceptualStep(content, patch));
    setSelectedStep(patch.id);
  };

  const renameStep = (fromId: string, toId: string): string | null => {
    const r = renameConceptualStep(content, fromId, toId);
    if (!r.ok) {
      if (r.reason === "empty") return t("名称不能为空");
      if (r.reason === "invalid") return t("仅支持小写字母、数字与连字符（如 plan-1）");
      if (r.reason === "duplicate") return t("名称已存在");
      if (r.reason === "missing") return t("节点不存在");
      return null;
    }
    applyYaml(r.yaml);
    setSelectedStep(r.id);
    setMsg("");
    return null;
  };

  const addType = (type: PaletteStepType) => {
    const r = addBlankStepToYaml(content, type, selected ?? "untitled");
    applyYaml(r.yaml);
    setSelectedStep(r.id);
  };

  /** 能力工具落点：模型 → 固定到 LLM/任务节点（或新建 LLM 节点后固定）；其余 → use/knowledge/task。 */
  const compatMessage = (compat: ToolDropCompatResult): string =>
    compat.template
      ? t(compat.template).replace(/\{(\d)\}/g, (_m, idx: string) => compat.params[Number(idx)] ?? "")
      : "";

  const applyCapabilityTool = (
    entry: CapabilityToolEntry,
    targetStepId?: string,
    forceNew = false,
  ) => {
    if (entry.kind === "model") {
      const model = entry.modelRoute ?? entry.id;
      if (targetStepId && !forceNew) {
        const target = steps.find((s) => s.id === targetStepId);
        if (target && (target.type === "llm" || target.type === "task")) {
          void persistStepPins({ ...stepPinsRef.current, [targetStepId]: model });
          setSelectedStep(targetStepId);
          setMsg(
            t("已将模型 {0} 固定到节点 {1}（仅本机运行视图，不写入 YAML）")
              .replace("{0}", model)
              .replace("{1}", targetStepId),
          );
          return;
        }
      }
      const created = addCapabilityToolToYaml(content, entry, {
        cwd,
        ...(forceNew && targetStepId ? { targetStepId } : {}),
        declareGrant: false,
      });
      applyYaml(created.yaml);
      void persistStepPins({ ...stepPinsRef.current, [created.id]: model });
      setSelectedStep(created.id);
      setMsg(
        t("已新建 LLM 节点 {0} 并固定模型 {1}（仅本机运行视图）")
          .replace("{0}", created.id)
          .replace("{1}", model),
      );
      return;
    }
    const r = addCapabilityToolToYaml(content, entry, {
      cwd,
      ...(targetStepId ? { targetStepId } : {}),
      declareGrant: true,
    });
    applyYaml(r.yaml);
    setSelectedStep(r.id);
    setMsg(
      r.grantAdded
        ? t("已添加节点 {0}，并在 spec.grants 声明资源需求").replace("{0}", r.id)
        : t("已添加节点 {0}").replace("{0}", r.id),
    );
  };

  const declaredGrantUris = useMemo(
    () => (parseWorkflowGrants(content) ?? []).map((g) => g.resource),
    [content],
  );

  /** 拖拽悬停与落点共用同一判定（纯函数；content 变化时才重算声明集）。 */
  const compatForTool = useCallback(
    (entry: CapabilityToolEntry, targetStepId?: string): ToolDropCompatResult => {
      const targetStep = targetStepId ? steps.find((s) => s.id === targetStepId) : undefined;
      const target: DropTarget = targetStep
        ? { kind: "node", step: targetStep }
        : { kind: "canvas" };
      return checkToolDrop({
        tool: entry,
        target,
        steps,
        workflowDomain,
        declaredGrantUris,
        ...(grantSnap
          ? {
              isGranted: (uri: string) =>
                evaluateResourceGrant(uri, grantSnap.layers, grantSnap.managed).allowed,
            }
          : {}),
      });
    },
    [steps, workflowDomain, declaredGrantUris, grantSnap],
  );

  /** 拖放/点击入口：先判定，再决定直接应用还是弹适配反馈。 */
  const requestCapabilityTool = (entry: CapabilityToolEntry, targetStepId?: string) => {
    const targetStep = targetStepId ? steps.find((s) => s.id === targetStepId) : undefined;
    const target: DropTarget = targetStep
      ? { kind: "node", step: targetStep }
      : { kind: "canvas" };
    const compat = compatForTool(entry, targetStepId);
    if (compat.level === "ok") {
      applyCapabilityTool(entry, targetStepId);
      return;
    }
    if (isDropSuppressed(compat.code, entry.kind, dropTargetKind(target))) {
      if (compat.level === "warn") {
        applyCapabilityTool(entry, targetStepId);
        setMsg(
          t("已按「同种情况不再提示」继续：{0}").replace("{0}", compatMessage(compat)),
        );
      } else {
        setMsg(t("已阻止：{0}").replace("{0}", compatMessage(compat)));
      }
      return;
    }
    setDropPrompt({ tool: entry, target, compat });
  };

  const handleDropChoice = async (suggestion: DropSuggestion, suppress: boolean) => {
    if (!dropPrompt) return;
    const { tool, target, compat } = dropPrompt;
    if (suppress) {
      suppressDrop(compat.code, tool.kind, dropTargetKind(target));
      setSuppressedDropCount(readDropSuppressions().size);
    }
    setDropPrompt(null);
    const targetId = target.kind === "node" ? target.step.id : undefined;
    if (suggestion.id === "cancel") return;
    if (suggestion.id === "open-settings") {
      useStore.setState({ settingsOpen: true });
      return;
    }
    if (suggestion.id === "open-machine") {
      setWorkflowStudioPage("machine");
      return;
    }
    if (suggestion.id === "grant-project") {
      const uri = suggestion.uri ?? tool.uri ?? tool.id;
      const r = await bridge?.resourceGrantEnsure?.({ scope: "project", cwd, uri });
      if (!r?.ok) {
        setMsg(t("授权失败：{0}").replace("{0}", String(r?.error ?? t("未知错误"))));
        return;
      }
      if (bridge?.resourceGrantLayers && cwd) {
        void bridge
          .resourceGrantLayers({ cwd })
          .then((snap) => setGrantSnap({ layers: snap.layers, managed: snap.managed }))
          .catch(() => undefined);
      }
      applyCapabilityTool(tool, targetId);
      return;
    }
    if (suggestion.id === "add-after") {
      applyCapabilityTool(
        tool,
        targetId,
        tool.kind === "model" &&
          target.kind === "node" &&
          target.step.type !== "llm" &&
          target.step.type !== "task",
      );
      return;
    }
    if (suggestion.id === "keep") {
      applyCapabilityTool(tool, targetId);
      return;
    }
    // add-solo / add-and-focus / 其他 apply
    applyCapabilityTool(tool, suggestion.id === "add-and-focus" ? targetId : undefined);
  };

  const confirmRemoveStep = useCallback(
    async (stepId: string): Promise<boolean> => {
      const msgTpl = tr("确认删除步骤「{id}」？该操作不可恢复。");
      return requestConfirm({ message: msgTpl.replace("{id}", stepId), danger: true });
    },
    [tr],
  );

  const removeStep = useCallback(
    async (stepId: string) => {
      if (!(await confirmRemoveStep(stepId))) return;
      applyYaml(removeConceptualStep(content, stepId));
      setSelectedStep(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applyYaml 仅依赖稳定 setter 与 ref，不列为依赖（列入会破坏 React Compiler 手工记忆化保留）
    [confirmRemoveStep, content],
  );

  // 概念设计：选中节点后 Delete / Backspace 确认删除（输入框内不触发）
  useEffect(() => {
    if (view !== "cdm" || !selectedStep) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']")) {
        return;
      }
      event.preventDefault();
      removeStep(selectedStep);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, selectedStep, removeStep]);

  const connect = (sourceId: string, targetId: string): boolean => {
    const r = connectEdgeInYaml(content, sourceId, targetId);
    if (!r.ok) {
      setMsg(r.reason === "cycle" ? t("该连线会形成环，已忽略") : t("无法连接：缺少节点"));
      return false;
    }
    applyYaml(r.yaml);
    setMsg("");
    return true;
  };

  if (!cwd) return <div className="cockpit-empty">{t("需要先打开一个项目目录")}</div>;

  const liveErrors = (live?.issues ?? []).filter((i) => i.severity === "error");
  const liveOk = live != null && live.ok;

  return (
    <div
      className={[
        "wf-designer",
        "wf-design-control",
        focusManual ? "is-focus-manual" : "",
        sideCollapsed || !showProjectList ? "side-collapsed" : "",
        !showProjectList ? "layout-editor" : "layout-full",
        className ?? "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-testid="wf-designer"
      data-layout={layout}
    >
      {showProjectList && !sideCollapsed ? (
        <div className="wf-designer-side">
          <div className="wf-designer-side-head">
            <span>{t("项目 YAML")}</span>
            <div className="wf-designer-side-actions">
              <button className="btn btn-ghost btn-icon" title={t("刷新")} onClick={() => void refresh()}>
                <RefreshCw size={12} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                title={t("向左卷起项目列表")}
                aria-label={t("向左卷起项目列表")}
                aria-expanded
                data-testid="wf-designer-side-toggle"
                onClick={() => setSideCollapsedPersist(true)}
              >
                <ChevronLeft size={14} />
              </button>
            </div>
          </div>
          <div className="wf-designer-list">
            {names.length === 0 && <div className="cockpit-empty">{t(".vca/workflows 为空")}</div>}
            {names.map((n) => (
              <button key={n} className={`wf-designer-item${selected === n ? " active" : ""}`} onClick={() => void open(n)}>
                {n}
              </button>
            ))}
          </div>
          <div className="wf-designer-new">
            <input
              className="input"
              placeholder={t("新名称")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button className="btn btn-ghost btn-icon" title={t("新建概念工作流")} onClick={() => void create()}>
              <FilePlus2 size={14} />
            </button>
          </div>
        </div>
      ) : null}

      <div className="wf-designer-main">
        {selected === null && !(showProjectList && sideCollapsed) ? (
          <div className="cockpit-empty">
            {showProjectList
              ? t("左侧选择一个 .vca/workflows/*.yaml 开始编辑")
              : t("请从拓扑图或项目库打开一个工作流开始编辑")}
          </div>
        ) : selected === null ? (
          <>
            <div className="wf-designer-toolbar">
              <WorkflowNamePicker
                selected={null}
                names={names}
                open={pickerOpen}
                setOpen={setPickerOpen}
                pickerRef={pickerRef}
                sideCollapsed={sideCollapsed}
                onPick={(n) => {
                  setPickerOpen(false);
                  void open(n);
                }}
                onExpandSide={() => {
                  setPickerOpen(false);
                  setSideCollapsedPersist(false);
                }}
              />
            </div>
            <div className="cockpit-empty">{t("打开工作流列表")}</div>
          </>
        ) : (
          <>
            <div className="wf-designer-toolbar" data-testid="wf-designer-toolbar">
              {showProjectList ? (
                <WorkflowNamePicker
                  selected={selected}
                  names={names}
                  open={pickerOpen}
                  setOpen={setPickerOpen}
                  pickerRef={pickerRef}
                  sideCollapsed={sideCollapsed}
                  scope={designScope}
                  onPick={(n) => {
                    setPickerOpen(false);
                    void open(n);
                  }}
                  onExpandSide={() => {
                    setPickerOpen(false);
                    setSideCollapsedPersist(false);
                  }}
                />
              ) : (
                <span className="wf-designer-name">{selected}</span>
              )}
              <label className="wf-designer-domain" title={t("工作流领域：约束节点可选角色")}>
                <span className="wf-designer-domain-label">{t("领域")}</span>
                <select
                  className="select"
                  data-testid="wf-workflow-domain"
                  value={workflowDomain ?? ""}
                  disabled={!selected}
                  onChange={(e) => changeWorkflowDomain(e.target.value)}
                >
                  <option value="">{t("默认（不约束）")}</option>
                  <option value={WORKFLOW_DOMAIN_MIXED}>{t("混合领域")}</option>
                  {(wfCatalog?.domains ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {t(d.title)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="wf-designer-toolbar-actions" role="toolbar" aria-label={t("工作流设计操作")}>
                <button
                  type="button"
                  className="btn btn-primary btn-icon"
                  title={t("校验并保存")}
                  aria-label={t("保存")}
                  onClick={() => void save()}
                >
                  <Save size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  data-testid="wf-validate-roles"
                  title={t("对照目录检查步骤角色；缺失时可创建到本机")}
                  aria-label={t("验证角色")}
                  disabled={!selected}
                  onClick={() => void validateRoles()}
                >
                  <ShieldCheck size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  data-testid="wf-design-undo"
                  title={t("撤销设计改动")}
                  aria-label={t("撤销设计改动")}
                  disabled={!canUndo}
                  onClick={undoYaml}
                >
                  <Undo2 size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  data-testid="wf-design-redo"
                  title={t("重做设计改动")}
                  aria-label={t("重做设计改动")}
                  disabled={!canRedo}
                  onClick={redoYaml}
                >
                  <Redo2 size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("复制为新工作流")}
                  aria-label={t("复制")}
                  onClick={() => copyAsNew()}
                >
                  <Copy size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("重命名工作流（保留编号 uid）")}
                  aria-label={t("重命名")}
                  data-testid="wf-rename-workflow"
                  disabled={!selected}
                  onClick={() => renameWorkflow()}
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("存为全局工作流，可在任意项目直接运行")}
                  aria-label={t("存为全局")}
                  data-testid="wf-save-as-global"
                  disabled={saveGlobalBusy}
                  onClick={() => void saveAsGlobal()}
                >
                  <Globe size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("存入我的模板库，不覆盖内置")}
                  aria-label={t("存为模板")}
                  onClick={() => void saveAsTemplate()}
                >
                  <BookmarkPlus size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("上传并分享到 AWF 社区广场（需登录）")}
                  aria-label={publishBusy ? t("发布中…") : t("发布到社区")}
                  data-testid="wf-publish-community"
                  disabled={publishBusy}
                  onClick={() => void publishToCommunity()}
                >
                  <Share2 size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`btn btn-ghost btn-icon${runHeadless ? " on" : ""}`}
                  title={t("后台运行（不切换当前视图）")}
                  aria-label={t("后台运行")}
                  aria-pressed={runHeadless}
                  data-testid="wf-run-headless"
                  onClick={() => setRunHeadless((v) => !v)}
                >
                  <PictureInPicture2 size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={
                    workflowNeedsRunProblem(content)
                      ? t("启动前需输入问题（YAML 含 $PROBLEM 等占位）")
                      : runHeadless
                        ? t("后台运行（不切换当前视图）")
                        : t("启动（缺少绑定时会先确认模型）")
                  }
                  aria-label={t("运行")}
                  data-testid="wf-run-start"
                  onClick={() => void runStart()}
                >
                  <Play size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={t("删除")}
                  aria-label={t("删除")}
                  onClick={() => void remove()}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
                {view === "pdm" && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    title={t("重新加载本机能力与模型绑定，并更新运行视图路由标签")}
                    aria-label={t("更新运行视图")}
                    data-testid="wf-reload-physical-bindings"
                    onClick={() => void reloadPhysicalBindings()}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-ghost btn-icon${aiOpen ? " on" : ""}`}
                  title={t("用自然语言生成或改写概念工作流")}
                  aria-label={t("辅助设计")}
                  data-testid="wf-ai-toggle"
                  onClick={() => setAiOpen((v) => !v)}
                >
                  <Sparkles size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  title={focusManual ? t("还原手工设计") : t("最大化手工设计")}
                  aria-label={focusManual ? t("还原手工设计") : t("最大化手工设计")}
                  data-testid="wf-manual-maximize"
                  onClick={() => setWorkflowDesignFocus(focusManual ? null : "manual")}
                >
                  {focusManual ? (
                    <Minimize2 size={14} aria-hidden="true" />
                  ) : (
                    <Maximize2 size={14} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
            {/* 辅助设计在最大化时仍可打开；仅卷起校验条 / YAML 源码以腾出画布 */}
            <WorkflowAiDesignPanel
              yaml={content}
              open={aiOpen}
              onApply={(next) => {
                applyYaml(next);
                setMsg(t("已应用 AI 设计草稿（未保存）"));
              }}
            />
            {(dirty || selected || (!focusManual && live)) && (
              <div className="wf-designer-meta" data-testid="wf-designer-meta">
                {dirty && <span className="wf-designer-dirty">{t("有未保存改动")}</span>}
                {selected && (
                  <span
                    className="wf-designer-uid"
                    title={`${t("工作流编号（只读）")}: ${readWorkflowUid(content) ?? "—"}`}
                    data-testid="wf-designer-uid"
                  >
                    <span className="wf-designer-uid-k">{t("编号")}</span>
                    <code className="wf-designer-uid-v">{readWorkflowUid(content) ?? "—"}</code>
                  </span>
                )}
                {selected && (
                  <WorkflowSupervisorPanel
                    config={supervisorConfig}
                    workflowNames={names}
                    runActive={runActive}
                    stepCount={steps.length}
                    onChange={(next) => applyYaml(writeSupervisorConfig(content, next))}
                  />
                )}
                {!focusManual && live && (
                  <div
                    className={`wf-live-validate ${liveOk ? "ok" : "bad"}`}
                    role="status"
                    data-testid="wf-live-validate"
                  >
                    {liveOk
                      ? t("动态校验通过")
                      : t("动态校验失败（{0}）：{1}")
                          .replace("{0}", String(liveErrors.length))
                          .replace(
                            "{1}",
                            String(
                              liveErrors
                                .map((e) => {
                                  const msg = e.messageParts?.length
                                    ? renderReasonParts(e.messageParts, t)
                                    : t(e.message);
                                  return `${e.path}: ${msg}`;
                                })
                                .join(t("；"))
                                .slice(0, 280),
                            ),
                          )}
                  </div>
                )}
              </div>
            )}
            {!focusManual && physicalLeaks.length > 0 && (
              <div className="wf-designer-msg" data-testid="wf-physical-model-leak">
                {t("步骤")} {physicalLeaks.join("、")}{" "}
                {t("YAML 中写了物理模型；概念图已隐藏，运行视图优先用能力绑定。保存或点下方按钮可剥离。")}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  data-testid="wf-strip-physical-models"
                  onClick={stripPinnedModelsNow}
                >
                  {t("立即剥离物理模型")}
                </button>
              </div>
            )}
            <div
              className={`wf-manual-block wf-layer-arc${focusManual ? " is-maximized" : ""}`}
              data-view={view}
              data-testid="wf-layer-arc"
            >
              <div
                className="welcome-seat-tabs welcome-mode-tabs wf-layer-arc-tabs"
                role="tablist"
                aria-label={t("概念设计或运行视图")}
                data-testid="wf-layer-tabs"
              >
                <button
                  type="button"
                  role="tab"
                  id="wf-layer-tab-cdm"
                  aria-label={t("概念设计")}
                  aria-selected={view === "cdm"}
                  aria-controls="wf-layer-panel"
                  className={`welcome-seat-tab welcome-mode-tab wf-layer-arc-tab wf-layer-arc-tab--cdm${view === "cdm" ? " active" : ""}`}
                  data-testid="wf-layer-tab-cdm"
                  title={t("概念设计：编排步骤、角色与依赖；不写入本机模型路由")}
                  onClick={() => setView("cdm")}
                >
                  <Layers size={15} strokeWidth={2} aria-hidden="true" />
                  <span className="welcome-mode-tab-copy" aria-hidden="true">
                    <span className="welcome-mode-tab-label">{t("概念设计")}</span>
                    <span className="welcome-mode-tab-sub">{t("编排步骤与依赖")}</span>
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  id="wf-layer-tab-pdm"
                  aria-label={t("运行视图")}
                  aria-selected={view === "pdm"}
                  aria-controls="wf-layer-panel"
                  className={`welcome-seat-tab welcome-mode-tab wf-layer-arc-tab wf-layer-arc-tab--pdm${view === "pdm" ? " active" : ""}`}
                  data-testid="wf-layer-tab-pdm"
                  title={t("运行视图：按本机能力绑定查看模型路由与重试策略")}
                  onClick={() => setView("pdm")}
                >
                  <Route size={15} strokeWidth={2} aria-hidden="true" />
                  <span className="welcome-mode-tab-copy" aria-hidden="true">
                    <span className="welcome-mode-tab-label">{t("运行视图")}</span>
                    <span className="welcome-mode-tab-sub">{t("本机模型绑定")}</span>
                  </span>
                </button>
              </div>
              <div
                role="tabpanel"
                id="wf-layer-panel"
                aria-labelledby={view === "cdm" ? "wf-layer-tab-cdm" : "wf-layer-tab-pdm"}
                className={`wf-layer-arc-panel wf-manual-workspace${current ? " has-inspector" : ""}`}
              >
                <WorkflowManualCanvas
                  steps={displaySteps}
                  view={view}
                  settings={wfSettings}
                  availableRouteValues={availableModelRoutes}
                  selectedId={selectedStep}
                  onSelect={setSelectedStep}
                  readOnly={view === "pdm"}
                  stepErrorIds={live?.stepErrorIds}
                  edgeErrorKeys={live?.edgeErrorKeys}
                  onAddType={addType}
                  onConnect={connect}
                  onDisconnect={(from, to) => applyYaml(disconnectEdgeInYaml(content, from, to))}
                  paletteCollapsed={paletteCollapsed}
                  onPaletteCollapsedChange={setPaletteCollapsedPersist}
                  inspectorPad={inspectorPad}
                  onSelectionBias={setSelectionBias}
                  toolCatalog={capabilityToolCatalog}
                  toolCatalogLoading={capabilityToolCatalogLoading}
                  toolDomains={(wfCatalog?.domains ?? []).map((d) => ({ id: d.id, title: d.title }))}
                  workflowDomain={workflowDomain}
                  suppressedDropCount={suppressedDropCount}
                  onResetDropSuppressions={() => {
                    clearDropSuppressions();
                    setSuppressedDropCount(0);
                    setMsg(t("已恢复全部拖放适配提示"));
                  }}
                  onAddTool={requestCapabilityTool}
                  resolveDropLevel={(entry, targetStepId) =>
                    compatForTool(entry, targetStepId).level
                  }
                  onRefreshTools={() =>
                    void refreshCapabilityToolCatalog({
                      cwd,
                      domains: (wfCatalog?.domains ?? []).map((d) => ({ id: d.id, title: d.title })),
                    })
                  }
                />
                {current ? (
                  <WorkflowInspectorShell
                    label={view === "cdm" ? t("节点编辑") : t("物理节点细节")}
                    onClose={() => setSelectedStep(null)}
                    selectionBias={selectionBias}
                    onDockWidthChange={setInspectorDockWidth}
                    onPlacementChange={setInspectorPlacement}
                  >
                    {view === "cdm" ? (
                      <StepInspector
                        current={current}
                        onPatch={patchStep}
                        onRename={(nextId) => renameStep(current.id, nextId)}
                        onRemove={() => removeStep(current.id)}
                        typeLabel={typeLabel}
                        catalog={wfCatalog}
                        workflowDomain={workflowDomain}
                        cwd={cwd}
                      />
                    ) : (
                      <PwfStepInspector
                        current={current}
                        settings={wfSettings}
                        availableRouteValues={availableModelRoutes}
                        onPatch={patchStep}
                        onOpenMachine={openMachine}
                        onClearPin={(stepId) => {
                          const next = { ...stepPinsRef.current };
                          delete next[stepId];
                          void persistStepPins(next);
                        }}
                      />
                    )}
                  </WorkflowInspectorShell>
                ) : null}
              </div>
            </div>
            {view === "pdm" && (
              <p className="wf-designer-msg wf-designer-msg--pdm-hint">
                {t("运行视图：点击节点查看解析细节。模型路由来自本机能力绑定（勿写入 YAML）；重试与失败策略可按节点覆盖机器默认，并可恢复默认。改绑定请到「节点配置」或点「更新运行视图」。")}
              </p>
            )}
            {!focusManual && (
              <>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setYamlOpen((v) => !v)}
                >
                  {yamlOpen ? t("收起 YAML") : t("展开 YAML 源码")}
                </button>
                {yamlOpen && (
                  <textarea
                    className="input input-mono wf-designer-editor"
                    value={content}
                    onChange={(e) => {
                      applyYaml(e.target.value);
                    }}
                  />
                )}
              </>
            )}
            {msg && <div className="wf-designer-msg">{translateNotice(locale, msg)}</div>}
          </>
        )}
      </div>
      <ToolDropDialog
        open={dropPrompt !== null}
        tool={dropPrompt?.tool ?? null}
        compat={dropPrompt?.compat ?? null}
        onChoose={(suggestion, suppress) => void handleDropChoice(suggestion, suppress)}
        onClose={() => setDropPrompt(null)}
      />
      {namePrompt && (
        <WorkflowNamePromptModal
          title={namePrompt.kind === "rename" ? t("重命名工作流") : t("复制名称")}
          initialValue={namePrompt.draft}
          confirmLabel={namePrompt.kind === "rename" ? t("重命名") : t("复制")}
          testId={namePrompt.kind === "rename" ? "wf-rename-prompt" : "wf-copy-prompt"}
          onCancel={() => setNamePrompt(null)}
          onConfirm={(name) => void submitNamePrompt(name)}
        />
      )}
      {problemPromptOpen && selected && (
        <WorkflowProblemPromptModal
          workflowName={selected}
          needsProblem={workflowNeedsRunProblem(content)}
          slots={workflowDocumentSlots(content)}
          onCancel={() => setProblemPromptOpen(false)}
          onConfirm={(problem, params) => {
            setProblemPromptOpen(false);
            void launchRun(problem || undefined, params);
          }}
        />
      )}
      {roleValidatePrompt && (
        <div
          className="modal-mask"
          role="presentation"
          data-testid="wf-role-validate-modal"
          onClick={() => setRoleValidatePrompt(null)}
        >
          <div
            className="modal wf-bind-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="wf-role-validate-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="wf-role-validate-title">{t("验证角色")}</h3>
            <p className="setting-desc">
              {t("以下角色不在目录中。是否自动创建到本机目录（catalog-local）？")}
            </p>
            <ul className="wf-settings-bind-list" data-testid="wf-role-validate-missing">
              {roleValidatePrompt.map((m) => (
                <li key={m.roleId} className="wf-settings-bind-row">
                  <span className="wf-library-row-id">{m.roleId}</span>
                  <span className="setting-desc">
                    {t("步骤")} {m.stepIds.join(", ")} · {t("领域")} {m.domainIds.join(", ")}
                  </span>
                </li>
              ))}
            </ul>
            <div className="modal-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setRoleValidatePrompt(null)}>
                {t("仅报告，不创建")}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="wf-role-validate-create"
                onClick={() => void confirmCreateMissingRoles()}
              >
                {t("创建到本机目录")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
