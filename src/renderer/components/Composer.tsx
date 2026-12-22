import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useStore, usagePercent } from "../store";
import type { SessionState } from "../store";
import type { PromptDispatchMode } from "../../shared/shell";
import {
  resolveShellUiTarget,
  type MergedSlashCommand,
} from "../../shared/plugin-commands";
import { kernelVisual } from "./KernelChips";
import { useTranslation } from "../i18n";
import { permissionOptionButtonClass, permissionOptionLabel } from "../permission-labels";
import { formatShortcutsInText } from "../shortcuts";
import { kernelDisplayName } from "../../shared/kernels";
import {
  caretOnFirstLine,
  caretOnLastLine,
  isArrowDown,
  isArrowUp,
  isComposerInput,
  isPageDown,
  isPageUp,
} from "../page-nav";
import { collectSessionPromptHistory } from "../prompt-history";
import { continueMarkdownItem } from "../composer-markdown";
import { placeComposerPopup, type ComposerPopupPlace } from "../composer-popup-place";
import { MorphToolbar } from "./MorphToolbar";
import {
  AtFileComplete,
  getMergedSlashCommands,
  SlashCommandComplete,
  type SlashAction,
} from "./composer/ComposerCompletions";
import { ComposerSeatPopup } from "./composer/ComposerSeatPopup";
import type { ScopedWorkflow, WorkflowScope } from "../../shared/workflow-scope";
import {
  attachmentParamsFromSlots,
  workflowDocumentSlots,
  type WorkflowDocSlot,
} from "../../shared/workflow-attachments";
import { parseWorkflowParamsJson } from "../../shared/workflow-param-form";
import type { KernelId } from "../../shared/protocol";
import {
  defaultIntentRouteProfiles,
  detectIntentFromText,
  findIntentProfile,
  intentHasBoundModel,
  resolveIntentModel,
  sanitizeIntentRouteSettings,
} from "../../shared/intent-routes";
import type { WorkflowRouteBinding } from "../../shared/workflow-settings";
import {
  Bot,
  ChevronDown,
  Compass,
  CornerDownLeft as _CornerDownLeft,
  FileText,
  GitBranch,
  ListPlus,
  Lock,
  Paperclip,
  RotateCcw,
  Send,
  Shield,
  ShieldCheck,
  Square,
  SquareTerminal,
  Workflow as WorkflowIcon,
  Zap,
  X,
} from "lucide-react";

/** 输入区自适应高度上限（超出内滚） */
const MAX_INPUT_HEIGHT = 240;
/** 超过该字符数才显示计数（避免短输入时的噪音） */
const COUNT_THRESHOLD = 120;
/** 附件上限：单文件 64KB、总数 5 个 */
const MAX_ATTACH_BYTES = 64 * 1024;
const MAX_ATTACH_FILES = 5;
const EMPTY_PROMPT_HISTORY: string[] = [];

type PermissionMode = "default" | "auto-accept" | "readonly";
const PERMISSION_LABEL: Record<PermissionMode, string> = {
  default: "默认（请求时弹窗）",
  "auto-accept": "自动接受编辑",
  readonly: "只读（拒绝写入）",
};

type PopupKind =
  | "context"
  | "permission"
  | "model"
  | "kernel"
  | "mode"
  | "workflow"
  | "seat"
  | "intent"
  | "atfile"
  | null;
type SeatTab = "chat" | "workflow";

interface Attachment {
  path: string;
  content: string;
}

export function Composer({ session }: { session: SessionState }) {
  const t = useTranslation();
  const sendMessage = useStore((s) => s.sendMessage);
  const startArmedWorkflow = useStore((s) => s.startArmedWorkflow);
  const startArmedGlobalWorkflow = useStore((s) => s.startArmedGlobalWorkflow);
  const designAndRunWorkflow = useStore((s) => s.designAndRunWorkflow);
  const [designRunning, setDesignRunning] = useState(false);
  const cancelActive = useStore((s) => s.cancelActive);
  const restartSession = useStore((s) => s.restartSession);
  const rememberSessionPrompt = useStore((s) => s.rememberSessionPrompt);
  const storedPromptHistory = useStore(
    (s) => s.promptHistoryBySession[session.meta.sessionId] ?? EMPTY_PROMPT_HISTORY,
  );
  const creating = useStore((s) => s.creating);
  const setModel = useStore((s) => s.setModel);
  const setMode = useStore((s) => s.setMode);
  const setPermissionMode = useStore((s) => s.setPermissionMode);
  const permissionModes = useStore((s) => s.permissionModes);
  const respondPermission = useStore((s) => s.respondPermission);
  const setPermissionDetailOpen = useStore((s) => s.setPermissionDetailOpen);
  const pendingPermissions = session.permissions ?? [];
  const activePermReq = pendingPermissions[0];
  const gitSnap = useStore((s) => s.gitByCwd[session.meta.cwd]);
  const kernels = useStore((s) => s.kernels);
  const bridge = useStore((s) => s.bridge);
  const settings = useStore((s) => s.settings);
  const updateSettings = useStore((s) => s.updateSettings);
  const intentSettings = sanitizeIntentRouteSettings(settings?.intentRoutes);
  const intentProfiles =
    intentSettings.profiles?.length > 0
      ? intentSettings.profiles.filter((p) => p.enabled !== false)
      : defaultIntentRouteProfiles();
  const activeIntentId = intentSettings.activeIntentId;

  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // 提示词历史浏览：-1 = 编辑草稿；≥0 = 正查看某条已发送提示词
  const [histIdx, setHistIdx] = useState(-1);
  const draftRef = useRef("");
  /** 发送成功即入列，不依赖内核是否立刻回 user.message */
  const [localSent, setLocalSent] = useState<string[]>([]);
  // @ 文件引用：当前光标处 @ 后的过滤词（null = 不在引用态）
  const [atQuery, setAtQuery] = useState<string | null>(null);
  // / 斜杠命令：行首 / 后的过滤词（null = 不在命令态）
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [popup, setPopup] = useState<PopupKind>(null);
  const [popupPos, setPopupPos] = useState<ComposerPopupPlace | null>(null);
  const [popupError, setPopupError] = useState<string | null>(null);
  // 文件浏览弹层状态（cwd 相对路径 → 条目缓存）
  const [browseDir, setBrowseDir] = useState("");
  const [browseEntries, setBrowseEntries] = useState<{ name: string; type: "file" | "dir" }[] | null>(null);
  // 工作流弹层状态（项目库 + 全局库）
  const [workflowEntries, setWorkflowEntries] = useState<ScopedWorkflow[] | null>(null);
  const [workflowParams, setWorkflowParams] = useState("{}");
  const [selectedWorkflowScope, setSelectedWorkflowScope] = useState<WorkflowScope>("project");

  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const areaKeyListenerRef = useRef<((e: KeyboardEvent) => void) | null>(null);
  const popupAnchor = useRef<HTMLElement | null>(null);
  const histIdxRef = useRef(-1);
  const textRef = useRef("");
  const historyRef = useRef<string[]>([]);
  const sessionRef = useRef(session);
  const localSentRef = useRef<string[]>(localSent);
  const storedHistoryRef = useRef<string[]>(storedPromptHistory);
  const emptyHistoryNotifiedRef = useRef(false);
  const notifyRef = useRef<(msg: string) => void>(() => {});
  const navEventRef = useRef<Event | null>(null);
  /** 座位弹层内草稿内核（胶囊下拉）；确认模型或显式切换时才 restart */
  const [seatDraftKernel, setSeatDraftKernel] = useState<KernelId>(
    session.meta.kernel as KernelId,
  );
  const atQueryRef = useRef<string | null>(null);
  const slashQueryRef = useRef<string | null>(null);
  const workflowSettingsTick = useStore((s) => s.workflowSettingsTick);
  /** undefined = 尚未载入；空数组 = 无绑定。未绑意图灰色不可选。 */
  const [intentRouteBindings, setIntentRouteBindings] = useState<
    WorkflowRouteBinding[] | undefined
  >(undefined);

  const sessionId = session.meta.sessionId;
  const permissionMode: PermissionMode = permissionModes[sessionId] ?? "default";
  const isWorkflowKernel =
    session.meta.kernel === "workflow";
  const compactContext = useStore((s) => s.compactContext);
  const terminalOpen = useStore((s) => s.terminalOpen);
  const toggleTerminal = useStore((s) => s.toggleTerminal);
  /** 武装工作流（null = 普通聊天）；对齐 dsh seat arm，与内核/模型互斥 */
  const [selectedWorkflow, setSelectedWorkflow] = useState<string | null>(null);
  const [seatRefreshing, setSeatRefreshing] = useState(false);
  const [docSlots, setDocSlots] = useState<WorkflowDocSlot[]>([]);
  const [wfFiles, setWfFiles] = useState<Attachment[]>([]);
  const [seatBrowse, setSeatBrowse] = useState(false);
  const armed = selectedWorkflow !== null;
  const [seatTab, setSeatTab] = useState<SeatTab>("chat");

  // 本会话已发送的用户提示词（时间正序；↑ / PageUp 往更早）
  const promptHistory = useMemo(
    () => collectSessionPromptHistory(session, localSent, storedPromptHistory),
    [session, localSent, storedPromptHistory],
  );

  // React Compiler: ref 镜像用 layout（早于 paint/按键）。
  // history 在按键时由 collectSessionPromptHistory 现场重算，ref 仅作快路径。
  useLayoutEffect(() => {
    histIdxRef.current = histIdx;
    textRef.current = text;
    historyRef.current = promptHistory;
    atQueryRef.current = atQuery;
    slashQueryRef.current = slashQuery;
    sessionRef.current = session;
    localSentRef.current = localSent;
    storedHistoryRef.current = storedPromptHistory;
  }, [histIdx, text, promptHistory, atQuery, slashQuery, session, localSent, storedPromptHistory]);

  // 冷启动/恢复：把已有 user 气泡灌进 store 历史，避免仅依赖 localSent
  useEffect(() => {
    if (storedPromptHistory.length > 0) return;
    for (const it of session.items) {
      if (it.kind === "user" && it.text.trim()) {
        rememberSessionPrompt(sessionId, it.text);
      }
    }
    // 仅在切入会话时播种
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (promptHistory.length > 0) emptyHistoryNotifiedRef.current = false;
  }, [promptHistory.length]);

  // 切会话：退出历史浏览，丢掉草稿快照
  useEffect(() => {
    setHistIdx(-1);
    histIdxRef.current = -1;
    draftRef.current = "";
    setLocalSent([]);
  }, [sessionId]);

  // 高度自适应统一入口：值变化 / 挂载 / 窗口尺寸变化都校准
  const autoSize = (): void => {
    const el = areaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_INPUT_HEIGHT)}px`;
  };
  useEffect(autoSize, [text]);
  useEffect(() => {
    window.addEventListener("resize", autoSize);
    return () => window.removeEventListener("resize", autoSize);
  }, []);

  // 弹层定位（fixed，防裁剪）。工具行在底部时向上展开，底边贴住芯片。
  useLayoutEffect(() => {
    if (!popup) return;
    const place = (): void => {
      const rect = popupAnchor.current?.getBoundingClientRect();
      if (!rect) return;
      const seatLike = popup === "seat" || popup === "workflow" || popup === "kernel" || popup === "model";
      setPopupPos(
        placeComposerPopup(
          { left: rect.left, top: rect.top, bottom: rect.bottom },
          { width: window.innerWidth, height: window.innerHeight },
          seatLike ? 360 : 300,
        ),
      );
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [popup]);

  // 点击外部 / Esc 关闭弹层
  useEffect(() => {
    if (!popup) return;
    const onDown = (e: MouseEvent): void => {
      const target = e.target as HTMLElement;
      if (!target.closest(".composer-popup") && !target.closest(".composer-chip")) {
        setPopup(null);
      }
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setPopup(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [popup]);

  useEffect(() => {
    const onOpenSeat = (e: Event) => {
      const btn = document.querySelector<HTMLElement>('.composer-chip.seat[data-anchor="workflow"]');
      if (!btn) return;
      e.preventDefault();
      btn.click();
    };
    window.addEventListener("vas:open-seat-picker", onOpenSeat);
    return () => window.removeEventListener("vas:open-seat-picker", onOpenSeat);
  }, []);

  const openPopup = (
    kind: Exclude<PopupKind, null>,
    anchor: HTMLElement,
    opts?: { seatTab?: SeatTab },
  ): void => {
    popupAnchor.current = anchor;
    setPopupError(null);
    if (popup === kind) {
      setPopup(null);
      return;
    }
    if (opts?.seatTab) setSeatTab(opts.seatTab);
    if (kind === "seat" || kind === "kernel" || kind === "model") {
      setSeatDraftKernel(session.meta.kernel as KernelId);
    }
    setPopup(kind);
    if (kind === "context") {
      setBrowseDir("");
      setBrowseEntries(null);
      void loadBrowse("");
    }
    if (kind === "workflow" || kind === "seat") {
      setWorkflowEntries(null);
      void loadWorkflows();
    }
  };


  const loadBrowse = async (dir: string): Promise<void> => {
    if (!bridge || !sessionId) return;
    try {
      const { entries } = await bridge.fsList({ sessionId, path: dir });
      setBrowseDir(dir);
      setBrowseEntries(entries);
    } catch (err) {
      setPopupError(String(err));
    }
  };

  const loadWorkflows = async (): Promise<void> => {
    if (!bridge || !sessionId) return;
    const cwd = session.meta.cwd;
    try {
      if (bridge.workflowScopedList && cwd) {
        const r = await bridge.workflowScopedList({ cwd });
        setWorkflowEntries((r.workflows ?? []).filter((w) => w.enabled !== false));
        return;
      }
      // 旧桥接回落：仅项目库
      const { entries } = await bridge.fsList({ sessionId, path: ".vca/workflows" });
      setWorkflowEntries(
        entries
          .filter((e) => e.type === "file" && e.name.endsWith(".yaml"))
          .map((e) => ({
            name: e.name.replace(/\.yaml$/, ""),
            scope: "project" as const,
            cwd,
            effective: true,
            shadowed: false,
            enabled: true,
          })),
      );
    } catch {
      setWorkflowEntries([]);
    }
  };

  /** 设置变更后手工刷新：设置目录、内核探测、工作流列表、意图路由绑定。 */
  const refreshSeatLists = async (): Promise<void> => {
    if (seatRefreshing) return;
    setSeatRefreshing(true);
    try {
      if (bridge?.settingsGet) {
        const next = await bridge.settingsGet();
        useStore.setState({ settings: next });
      }
      if (bridge?.kernelList) {
        const nextKernels = await bridge.kernelList();
        useStore.setState({ kernels: nextKernels });
      }
      if (bridge?.workflowSettingsGet) {
        try {
          const wf = await bridge.workflowSettingsGet();
          setIntentRouteBindings(wf.routeBindings ?? []);
        } catch {
          /* 保留上次绑定 */
        }
      }
      setWorkflowEntries(null);
      await loadWorkflows();
    } finally {
      setSeatRefreshing(false);
    }
  };

  useEffect(() => {
    if (!selectedWorkflow || !bridge) {
      setDocSlots([]);
      setSeatBrowse(false);
      return;
    }
    let cancelled = false;
    const cwd = session.meta.cwd;
    void (async () => {
      const file =
        selectedWorkflowScope === "global" && bridge.workflowGlobalRead
          ? await bridge.workflowGlobalRead({ name: selectedWorkflow })
          : bridge.workflowFileRead
            ? await bridge.workflowFileRead({ cwd, name: selectedWorkflow })
            : { ok: false as const };
      if (cancelled) return;
      const yaml = file.ok && "content" in file && typeof file.content === "string" ? file.content : "";
      setDocSlots(workflowDocumentSlots(yaml));
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedWorkflow, selectedWorkflowScope, session.meta.cwd, bridge]);

  // 侧栏「自动化」按钮 → 打开本会话的工作流选择器（store 计数器请求）。
  // 输入框回填（编辑已发送消息 / 分支草稿）：按 seq 去重消费
  const prefill = useStore((s) => s.composerPrefill);
  const prefillSeen = useRef(0);
  useEffect(() => {
    if (prefill.seq === 0 || prefill.seq === prefillSeen.current) return;
    prefillSeen.current = prefill.seq;
    if (!prefill.text) return;
    setText(prefill.text);
    histIdxRef.current = -1;
    setHistIdx(-1);
    draftRef.current = "";
    setAttachments(prefill.attachments?.length ? [...prefill.attachments] : []);
    requestAnimationFrame(() => {
      const el = areaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }, [prefill]);

  // 再次提问：武装原工作流 + 可选其余 JSON 参数
  const workflowArm = useStore((s) => s.composerWorkflowArm);
  const workflowArmSeen = useRef(0);
  useEffect(() => {
    if (workflowArm.seq === 0 || workflowArm.seq === workflowArmSeen.current) return;
    workflowArmSeen.current = workflowArm.seq;
    if (!workflowArm.workflowName) return;
    setSelectedWorkflow(workflowArm.workflowName);
    setSelectedWorkflowScope("project");
    setWorkflowParams(workflowArm.paramsJson?.trim() ? workflowArm.paramsJson : "{}");
    setSeatTab("workflow");
  }, [workflowArm]);

  // wfRequest 变化才执行动作（seen 计数去重）；openPopup 是当次渲染闭包，
  // 依赖数组刻意不收它——收了会因每次渲染新建而频繁重跑（body 有去重，无害）。
  const wfRequest = useStore((s) => s.workflowPickerRequest);
  const wfRequestSeen = useRef(0);
  useEffect(() => {
    if (wfRequest === 0 || wfRequest === wfRequestSeen.current) return;
    wfRequestSeen.current = wfRequest;
    const anchor =
      document.querySelector<HTMLElement>('[data-anchor="workflow"]') ??
      document.querySelector<HTMLElement>(".composer-chip");
    if (anchor) openPopup("seat", anchor, { seatTab: "workflow" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wfRequest]);

  const attachWorkflowFile = async (path: string): Promise<void> => {
    if (!bridge || !sessionId) return;
    if (wfFiles.length >= MAX_ATTACH_FILES) {
      setPopupError(t("附件上限 {0} 个").replace("{0}", String(MAX_ATTACH_FILES)));
      return;
    }
    try {
      const { content } = await bridge.fsReadFile({ sessionId, path });
      if (content.length > MAX_ATTACH_BYTES) {
        setPopupError(t("文件超过 64KB，未附加：{0}").replace("{0}", String(path)));
        return;
      }
      setWfFiles((prev) => (prev.some((file) => file.path === path) ? prev : [...prev, { path, content }]));
      setPopupError(null);
    } catch (err) {
      setPopupError(String(err));
    }
  };

  const attachFile = async (path: string): Promise<void> => {
    if (!bridge || !sessionId) return;
    if (attachments.length >= MAX_ATTACH_FILES) {
      setPopupError(t("附件上限 {0} 个").replace("{0}", String(MAX_ATTACH_FILES)));
      return;
    }
    try {
      const { content } = await bridge.fsReadFile({ sessionId, path });
      if (content.length > MAX_ATTACH_BYTES) {
        setPopupError(t("文件超过 64KB，未附加：{0}").replace("{0}", String(path)));
        return;
      }
      setAttachments((prev) => (prev.some((a) => a.path === path) ? prev : [...prev, { path, content }]));
      setPopup(null);
    } catch (err) {
      setPopupError(String(err));
    }
  };

  /** 执行 slash 命令动作（纯前端操作，不发给内核）。 */
  const executeSlashAction = (action: SlashAction): void => {
    const st = useStore.getState();
    switch (action) {
      case "compact": void compactContext(); break;
      case "clear": setText(""); setAttachments([]); break;
      case "export": st.exportActiveSession(); break;
      case "export-html": void st.exportActiveSessionHtml(); break;
      case "rewind": {
        // 触发最后一个检查点的预览弹窗（如果有）
        const cps = session.checkpoints;
        if (cps.length > 0) {
          // 找到最后一个有检查点的 user 回合按钮并点击
          document.querySelectorAll<HTMLButtonElement>(".rewind-btn").forEach((b) => b.click());
          // 打开最后一个的预览
          const last = cps[cps.length - 1];
          pushLocalError(t("请点击第 {0} 回合旁的 ↩ 按钮查看 diff 预览").replace("{0}", String(last.turnNo)));
        } else {
          pushLocalError(t("本会话没有可回滚的检查点"));
        }
        break;
      }
      case "dashboard": st.toggleDashboard(); break;
      case "settings": st.toggleSettings(); break;
      case "notes": st.toggleNotes(); break;
      case "files": st.toggleFilePanel(); break;
      case "terminal": st.toggleTerminal(); break;
      case "log": st.toggleRawLog(); break;
      case "market": st.toggleMarket(); break;
      case "new": void st.newSessionQuick(); break;
      case "model": {
        const chip = document.querySelector<HTMLElement>('[data-anchor="workflow"]');
        if (chip) openPopup("seat", chip, { seatTab: "chat" });
        break;
      }
      case "permission": {
        // 打开权限 chip 弹层
        const chip = document.querySelector<HTMLElement>(t("[title^=\"会话权限模式\"]"));
        chip?.click();
        break;
      }
      case "context": {
        // 打开上下文弹层（模拟点击 📎 按钮）
        const chip = document.querySelector<HTMLElement>(t("[title^=\"添加文件上下文\"]"));
        chip?.click();
        break;
      }
      case "usage": {
        const u = session.usage;
        if (u) {
          const pct = u.contextWindow ? Math.round((u.usedTokens / u.contextWindow) * 100) : 0;
          pushLocalError(t("上下文 {0}/{1} tokens ({2}%) · 模型 {3}").replace("{0}", String(u.usedTokens)).replace("{1}", String(u.contextWindow ?? "?")).replace("{2}", String(pct)).replace("{3}", String(session.currentModel ?? t("默认"))));
        } else {
          pushLocalError(t("暂无用量数据（需连接可用的内核）"));
        }
        break;
      }
      case "fork": {
        void st.createSession({ kernel: session.meta.kernel, cwd: session.meta.cwd });
        pushLocalError(t("已创建同内核的新会话（未迁移本地对话记录）"));
        break;
      }
      case "ab": st.toggleDashboard(); pushLocalError(t("请在驾驶舱顶部打开「A/B 对照」")); break;
      case "steward":
        if (st.settings?.ui.stewardScan === true) void st.runStewardScan();
        else pushLocalError(t("AI 管家巡检未启用：到「设置 → 模块」开启"));
        break;
      case "morph": {
        // 可审计 patch：只提出建议，经 MorphPatchModal 确认后才 apply
        st.proposeMorphPatch(
          sessionId,
          { modules: ["chat", "designer"], focus: "designer" },
          t("斜杠 /morph 建议武装设计器"),
        );
        break;
      }
      case "policy": {
        const cur = st.permissionModes[sessionId] ?? "default";
        const next =
          cur === "default" ? "auto-accept" : cur === "auto-accept" ? "readonly" : "default";
        st.proposePolicyPatch(
          sessionId,
          { permissionMode: next },
          t("斜杠 /policy 建议切换权限模式"),
        );
        break;
      }
      case "workflow": {
        const chip = document.querySelector<HTMLElement>('[data-anchor="workflow"]');
        if (chip) openPopup("seat", chip, { seatTab: "workflow" });
        break;
      }
      case "help": {
        const { merged } = getMergedSlashCommands();
        const lines = merged.map((c) => {
          const alias = c.alias?.length ? ` (${c.alias.map((a) => "/" + a).join(", ")})` : "";
          const src = c.subtitle ? ` · ${c.subtitle}` : "";
          return `/${c.name}${alias} — ${c.kind === "builtin" ? t(c.desc) : c.desc}${src}`;
        });
        pushLocalError(t("可用命令：\n{0}").replace("{0}", String(lines.join("\n"))));
        break;
      }
    }
  };

  const runPluginSlash = (cmd: NonNullable<MergedSlashCommand["plugin"]>): void => {
    if (cmd.action === "shell-ui") {
      const target = resolveShellUiTarget(cmd.args);
      if (target) executeSlashAction(target as SlashAction);
      return;
    }
    const body = cmd.args.join(" ").trim();
    if (cmd.submit && body) {
      setText("");
      histIdxRef.current = -1;
      setHistIdx(-1);
      draftRef.current = "";
      setAttachments([]);
      setSlashQuery(null);
      void useStore.getState().sendText(body);
      return;
    }
    setText(body);
    setSlashQuery(null);
    areaRef.current?.focus();
  };

  const livePromptHistory = (): string[] => {
    const live = collectSessionPromptHistory(
      sessionRef.current,
      localSentRef.current,
      storedHistoryRef.current,
    );
    historyRef.current = live;
    return live;
  };

  const browsePromptHistory = (dir: "up" | "down", ev?: Event): boolean => {
    const native = ev ?? null;
    if (native && navEventRef.current === native) return true;
    const history = livePromptHistory();
    let idx = histIdxRef.current;
    let nextText: string | null;
    if (dir === "up") {
      if (history.length === 0) {
        if (!emptyHistoryNotifiedRef.current) {
          emptyHistoryNotifiedRef.current = true;
          notifyRef.current(t("暂无历史提问可回溯（先发送一条后再按 ↑）"));
        }
        return false;
      }
      if (idx < 0) draftRef.current = textRef.current;
      const next = idx < 0 ? history.length - 1 : Math.max(0, idx - 1);
      idx = next;
      nextText = history[next] ?? "";
      setText(nextText);
    } else {
      if (idx < 0) return false;
      const next = idx + 1;
      if (next >= history.length) {
        idx = -1;
        nextText = draftRef.current;
        setText(nextText);
      } else {
        idx = next;
        nextText = history[next] ?? "";
        setText(nextText);
      }
    }
    if (native) navEventRef.current = native;
    histIdxRef.current = idx;
    setHistIdx(idx);
    setAtQuery(null);
    setSlashQuery(null);
    const placed = nextText ?? "";
    queueMicrotask(() => {
      const el = areaRef.current;
      if (!el) return;
      const len = placed.length;
      try {
        el.focus();
        el.setSelectionRange(len, len);
      } catch {
        /* jsdom / 未聚焦时忽略 */
      }
    });
    return true;
  };

  const browsePromptHistoryRef = useRef(browsePromptHistory);
  const composerOwnsEvent = (e: KeyboardEvent): boolean => {
    const el = areaRef.current;
    if (!el) return false;
    if (e.target === el || document.activeElement === el) return true;
    return isComposerInput(e.target) || isComposerInput(document.activeElement);
  };

  /** 处理 ↑↓ / Page：不因 isComposing 早退（Electron IME 常残留 composing，会永久吞掉方向键）。 */
  const handleHistoryKeyEvent = (e: KeyboardEvent | ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    if (e.defaultPrevented) return false;
    const native = "nativeEvent" in e ? e.nativeEvent : e;

    const pageNav = isPageUp(native) || isPageDown(native);
    const arrowNav = isArrowUp(native) || isArrowDown(native);
    if (!pageNav && !arrowNav) return false;

    if (arrowNav) {
      if (atQueryRef.current !== null || slashQueryRef.current !== null) return false;
      const el = areaRef.current;
      if (!el) return false;
      const browsing = histIdxRef.current >= 0;
      if (isArrowUp(native)) {
        if (!browsing && !caretOnFirstLine(el)) return false;
        if (!browsePromptHistoryRef.current("up", native)) return false;
      } else {
        if (!browsing || !caretOnLastLine(el)) return false;
        if (!browsePromptHistoryRef.current("down", native)) return false;
      }
      e.preventDefault();
      e.stopPropagation();
      if ("stopImmediatePropagation" in native) native.stopImmediatePropagation();
      return true;
    }

    if (!browsePromptHistoryRef.current(isPageUp(native) ? "up" : "down", native)) return false;
    e.preventDefault();
    e.stopPropagation();
    if ("stopImmediatePropagation" in native) native.stopImmediatePropagation();
    return true;
  };

  const historyKeyHandlerRef = useRef(handleHistoryKeyEvent);
  useLayoutEffect(() => {
    browsePromptHistoryRef.current = browsePromptHistory;
    historyKeyHandlerRef.current = handleHistoryKeyEvent;
  });

  // window 捕获：焦点在输入框时兜底（Electron 偶发不走 React 合成事件）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!composerOwnsEvent(e)) return;
      historyKeyHandlerRef.current(e);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  /** textarea 挂载时绑原生捕获监听（稳定 callback ref，避免每渲染拆绑） */
  const setComposerAreaRef = useCallback((el: HTMLTextAreaElement | null): void => {
    const prev = areaRef.current;
    const prevListener = areaKeyListenerRef.current;
    if (prev && prevListener) {
      prev.removeEventListener("keydown", prevListener, true);
    }
    areaRef.current = el;
    if (!el) {
      areaKeyListenerRef.current = null;
      return;
    }
    const onKey = (e: KeyboardEvent): void => {
      historyKeyHandlerRef.current(e);
    };
    areaKeyListenerRef.current = onKey;
    el.addEventListener("keydown", onKey, true);
  }, []);

  const applyRouteModel = async (
    profile: { domain: string; difficulty: string; role: string; label?: string; id?: string },
  ): Promise<boolean> => {
    let routeBindings = undefined as
      | import("../../shared/workflow-settings").WorkflowRouteBinding[]
      | undefined;
    try {
      if (bridge?.workflowSettingsGet) {
        const wf = await bridge.workflowSettingsGet();
        routeBindings = wf.routeBindings;
      }
    } catch {
      /* ignore */
    }
    const model = resolveIntentModel(profile as import("../../shared/intent-routes").IntentRouteProfile, routeBindings);
    if (!model) {
      pushLocalError(
        t("意图「{0}」未匹配到 routeBindings 模型，请先在工作流设置里绑定")
          .replace("{0}", profile.label ?? profile.id ?? `${profile.domain}@${profile.difficulty}@${profile.role}`),
      );
      return false;
    }
    void setModel(model);
    return true;
  };

  const intentIsBound = (profile: { domain: string; difficulty: string; role: string }): boolean =>
    intentRouteBindings !== undefined &&
    intentHasBoundModel(profile as import("../../shared/intent-routes").IntentRouteProfile, intentRouteBindings);

  const applyIntentModel = async (
    intentId: string,
    opts?: { silent?: boolean },
  ): Promise<boolean> => {
    const profile = findIntentProfile(intentSettings, intentId);
    if (!profile) return false;
    if (!intentIsBound(profile)) {
      if (!opts?.silent) {
        pushLocalError(
          t("意图「{0}」未匹配到 routeBindings 模型，请先在工作流设置里绑定")
            .replace("{0}", profile.label ?? profile.id),
        );
      }
      return false;
    }
    return applyRouteModel(profile);
  };

  /** JEV 分类 → 默认领域×难度×角色 选模；失败按配置回落关键词。 */
  const applyJevOrKeywordRoute = async (text: string): Promise<void> => {
    const clf = intentSettings.classifier;
    if (clf?.enabled && clf.model.includes("/") && bridge?.intentClassifyDifficulty) {
      try {
        const res = await bridge.intentClassifyDifficulty({
          text,
          model: clf.model,
        });
        if (res.ok) {
          let domain = "general";
          let role = "coding";
          try {
            if (bridge.workflowSettingsGet) {
              const wf = await bridge.workflowSettingsGet();
              domain = (wf.defaultDomain || "general").toLowerCase();
              role = (wf.defaultRole || wf.defaultCapability || "coding").toLowerCase();
            }
          } catch {
            /* ignore */
          }
          await applyRouteModel({
            id: "jev",
            label: t("JEV 分类"),
            domain,
            difficulty: res.difficulty,
            role,
          });
          return;
        }
        if (clf.fallbackKeywords === false) {
          pushLocalError(res.error || t("JEV 难度分类失败"));
          return;
        }
      } catch (err) {
        if (clf.fallbackKeywords === false) {
          pushLocalError(err instanceof Error ? err.message : t("JEV 难度分类失败"));
          return;
        }
      }
    }
    if (intentSettings.autoDetect === true) {
      const guessed = detectIntentFromText(text, intentProfiles);
      if (guessed) await applyIntentModel(guessed, { silent: true });
    }
  };

  const setActiveIntent = (nextId: string | undefined): void => {
    void (async () => {
      if (nextId) {
        const profile = findIntentProfile(intentSettings, nextId);
        if (!profile || !intentIsBound(profile)) return;
      }
      await updateSettings({
        intentRoutes: sanitizeIntentRouteSettings({
          ...intentSettings,
          activeIntentId: nextId,
        }),
      });
      if (nextId) await applyIntentModel(nextId);
    })();
  };

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      if (!bridge?.workflowSettingsGet) {
        if (!cancelled) setIntentRouteBindings([]);
        return;
      }
      try {
        const wf = await bridge.workflowSettingsGet();
        if (!cancelled) setIntentRouteBindings(wf.routeBindings ?? []);
      } catch {
        if (!cancelled) setIntentRouteBindings([]);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [bridge, workflowSettingsTick]);

  const submit = async (mode: PromptDispatchMode = session.busy ? "queue" : "prompt"): Promise<void> => {
    const value = text.trim();
    if ((!value && attachments.length === 0 && !armed)) return;
    if (session.busy && mode === "prompt") mode = "queue";
    // 意图 / JEV 难度分流（未武装工作流时）；手动点选优先
    if (!armed && !selectedWorkflow && value) {
      if (activeIntentId) {
        await applyIntentModel(activeIntentId, { silent: true });
      } else if (intentSettings.classifier?.enabled || intentSettings.autoDetect === true) {
        await applyJevOrKeywordRoute(value);
      }
    }
    // Slash 命令拦截：内置 / 插件命令不发给内核（插件无 JS，仅 prompt / shell-ui）
    if (value.startsWith("/")) {
      const cmdName = value.slice(1).split(/\s/)[0]?.toLowerCase() ?? "";
      const { merged } = getMergedSlashCommands();
      const hit = merged.find(
        (c) => c.name === cmdName || c.alias?.includes(cmdName),
      );
      if (hit?.kind === "builtin" && hit.builtinAction) {
        setText("");
        histIdxRef.current = -1;
        setHistIdx(-1);
        draftRef.current = "";
        setAttachments([]);
        setSlashQuery(null);
        executeSlashAction(hit.builtinAction as SlashAction);
        return;
      }
      if (hit?.kind === "plugin" && hit.plugin) {
        setText("");
        histIdxRef.current = -1;
        setHistIdx(-1);
        draftRef.current = "";
        setAttachments([]);
        setSlashQuery(null);
        runPluginSlash(hit.plugin);
        return;
      }
      // 未识别 slash：透传给内核（内核可能有自己的 / 命令）
    }
    // 武装工作流：任意内核会话可发送（非 workflow 核会复用/新建真核会话）
    if (selectedWorkflow) {
      let params: Record<string, unknown> | undefined;
      try {
        const raw = parseWorkflowParamsJson(workflowParams || "{}");
        const fromFiles = attachmentParamsFromSlots(docSlots, wfFiles);
        const merged = { ...fromFiles, ...raw };
        params = Object.keys(merged).length > 0 ? merged : undefined;
      } catch {
        pushLocalError(t("参数不是合法 JSON"));
        return;
      }
      // 武装发送允许空草稿（仅靠参数或附件）；有草稿或普通附件则注入 prompt/problem
      const attachPrefix =
        attachments.length > 0
          ? attachments.map((a) => `## 上下文：${a.path}\n\n${a.content}`).join("\n\n")
          : "";
      const draft = [attachPrefix, value].filter(Boolean).join("\n\n");
      if (!draft && !params) {
        pushLocalError(t("请输入任务描述，或填写启动参数"));
        return;
      }
      setText("");
      histIdxRef.current = -1;
      setHistIdx(-1);
      draftRef.current = "";
      setAttachments([]);
      setWfFiles([]);
      setSeatBrowse(false);
      const result =
        selectedWorkflowScope === "global"
          ? await startArmedGlobalWorkflow({
              name: selectedWorkflow,
              params,
              prompt: draft || undefined,
              cwd: session.meta.cwd,
            })
          : await startArmedWorkflow({
              workflowName: selectedWorkflow,
              params,
              prompt: draft || undefined,
              cwd: session.meta.cwd,
            });
      if (result.needsInput) return;
      if (!result.ok) {
        setText((prev) => (prev ? prev : draft));
        return;
      }
      if (draft) {
        setLocalSent((prev) => (prev[prev.length - 1] === draft ? prev : [...prev, draft]));
        rememberSessionPrompt(sessionId, draft);
      }
      // 成功后解除武装（对齐 dsh clear arm）
      setSelectedWorkflow(null);
      setSelectedWorkflowScope("project");
      return;
    }
    // 常规发送（含附件多块）；review 意图确认已下沉到 store 的 sendMessage/sendText。
    if (!value && attachments.length === 0) return;
    setText("");
    histIdxRef.current = -1;
    setHistIdx(-1);
    draftRef.current = "";
    const ok = await sendMessage(value, attachments.length > 0 ? attachments : undefined, { mode });
    if (!ok) {
      setText((prev) => (prev ? prev : value)); // 草稿恢复
    } else {
      setAttachments([]);
      if (value) {
        setLocalSent((prev) => (prev[prev.length - 1] === value ? prev : [...prev, value]));
        rememberSessionPrompt(sessionId, value);
      }
    }
  };

  const [localError, setLocalError] = useState<string | null>(null);
  const pushLocalError = (msg: string): void => {
    setLocalError(msg);
    setTimeout(() => setLocalError(null), 2600);
  };
  useLayoutEffect(() => {
    notifyRef.current = pushLocalError;
  });

  const showCount = text.length > COUNT_THRESHOLD;
  const canClear = (text.length > 0 || attachments.length > 0) && !session.busy && !session.closed;

  const morphFocus = useStore((s) => s.sessionMorph[sessionId]?.focus ?? "chat");
  /** 非对话焦点：输入区隐藏（回聊入口在状态栏） */
  const morphDegraded = morphFocus !== "chat" && morphFocus !== "aspChat";

  if (morphDegraded) {
    return (
      <footer
        className="composer composer--morph-degraded"
        data-testid="composer-morph-degraded"
        aria-hidden
      />
    );
  }

  return (
    <footer className="composer">
      <MorphToolbar sessionId={session.meta.sessionId} />
      {session.meta.archived ? (
        <div className="composer-banner">
          {isWorkflowKernel
            ? t("历史工作流（只读记录，引擎未连接）")
            : t("历史会话（只读记录，未连接内核）")}{" "}
          <button
            className="btn btn-ghost composer-restart"
            disabled={creating}
            title={
              isWorkflowKernel
                ? t("重新连接工作流引擎；历史运行保持不变，之后可启动新运行")
                : session.meta.kernelSessionId
                  ? t("启动内核并恢复上下文，继续对话")
                  : t("未找到可恢复的会话，将新建会话（仅迁移本地对话记录）")
            }
            onClick={() => void restartSession(session.meta.sessionId)}
          >
            <RotateCcw size={12} />{" "}
            {creating
              ? t("恢复中…")
              : isWorkflowKernel
                ? t("恢复会话")
                : t("恢复上下文")}
          </button>
        </div>
      ) : session.closed ? (
        <div className="composer-banner">
          
          {t("会话已结束（内核已退出）")}{" "}
          <button
            className="btn btn-ghost composer-restart"
            disabled={creating}
            title={t("在同一项目目录重启会话；内核支持时将尝试恢复历史上下文")}
            onClick={() => void restartSession(session.meta.sessionId)}
          >
            <RotateCcw size={12} /> {creating ? t("重启中…") : t("重启会话")}
          </button>
        </div>
      ) : null}
      {activePermReq && (
        <div
          className="composer-permission-bar"
          data-testid="composer-permission-bar"
          role="region"
          aria-label={t("待授权")}
        >
          <span className="composer-permission-main">
            <span className="dot warn" aria-hidden="true" />
            {pendingPermissions.length > 1 && (
              <span className="composer-permission-queue">1/{pendingPermissions.length}</span>
            )}
            <span className="composer-permission-title">{activePermReq.title}</span>
          </span>
          <div className="composer-permission-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              data-testid="composer-permission-detail"
              onClick={() => setPermissionDetailOpen(true)}
            >
              {t("查看详情")}
            </button>
            {activePermReq.options.map((o) => (
              <button
                key={o.optionId}
                type="button"
                className={permissionOptionButtonClass(o.kind, "btn-sm")}
                onClick={() => void respondPermission(session.meta.sessionId, activePermReq.id, o.optionId)}
              >
                {permissionOptionLabel(o, t)}
              </button>
            ))}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void respondPermission(session.meta.sessionId, activePermReq.id, null)}
            >
              {t("取消")}
            </button>
          </div>
        </div>
      )}
      <div className={`composer-box ${session.closed ? "closed" : ""}`}>
        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((a) => (
              <span key={a.path} className="composer-attach-chip" title={t("{0}（{1} 字符）").replace("{0}", String(a.path)).replace("{1}", String(a.content.length))}>
                <FileText size={11} />
                <span className="composer-attach-path">{a.path}</span>
                <button
                  className="composer-attach-remove"
                  title={t("移除附件")}
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.path !== a.path))}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={setComposerAreaRef}
          className="composer-input"
          placeholder={
            session.busy
              ? t("正在回复，请稍候或点击停止")
              : session.closed
                ? t("会话已结束，重启后可继续输入")
                : armed
                  ? t("已选用「{0}」：输入任务说明后点「启动」（可切回普通对话）").replace("{0}", String(selectedWorkflow))
                  : isWorkflowKernel
                    ? t("输入自然语言任务将走无种子动态图；也可粘贴 YAML 或在工具栏选用已有工作流")
                    : t("输入任务… (Ctrl+Enter 发送 · @ 引用文件)")
          }
          rows={2}
          value={text}
          disabled={session.closed}
          data-composer-input="1"
          onKeyDownCapture={(e) => {
            handleHistoryKeyEvent(e);
          }}
          onChange={(e) => {
            if (histIdxRef.current >= 0) {
              histIdxRef.current = -1;
              setHistIdx(-1);
            }
            setText(e.target.value);
            const val = e.target.value;
            const cursor = e.target.selectionStart ?? val.length;
            const before = val.slice(0, cursor);
            // @ 文件引用检测
            const atMatch = before.match(/@([\w\-./]*)$/);
            if (atMatch) {
              setAtQuery(atMatch[1]);
              setSlashQuery(null);
              return;
            }
            setAtQuery(null);
            // / 斜杠命令检测：行首 / 后跟字母
            const slashMatch = before.match(/^\/([\w-]*)$/);
            if (slashMatch) {
              setSlashQuery(slashMatch[1]);
            } else {
              setSlashQuery(null);
            }
          }}
          onKeyDown={(e) => {
            if (!e.nativeEvent.defaultPrevented) {
              handleHistoryKeyEvent(e);
            }
            if (e.key !== "Enter" || e.nativeEvent.isComposing || e.defaultPrevented) return;
            if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
              e.preventDefault();
              void submit();
              return;
            }
            if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
            const area = e.currentTarget;
            const continued = continueMarkdownItem(area.value, area.selectionStart, area.selectionEnd);
            if (!continued) return;
            e.preventDefault();
            if (histIdxRef.current >= 0) {
              histIdxRef.current = -1;
              setHistIdx(-1);
            }
            textRef.current = continued.text;
            setText(continued.text);
            setAtQuery(null);
            setSlashQuery(null);
            queueMicrotask(() => {
              const el = areaRef.current;
              if (!el) return;
              el.focus();
              el.setSelectionRange(continued.cursor, continued.cursor);
            });
          }}
          aria-keyshortcuts="Control+Enter Meta+Enter"
        />
        {/* Slash 命令补全 */}
        {slashQuery !== null && !session.closed && (
          <SlashCommandComplete
            query={slashQuery}
            onPick={(cmd) => {
              setText(`/${cmd} `);
              setSlashQuery(null);
              areaRef.current?.focus();
            }}
            onClose={() => setSlashQuery(null)}
          />
        )}
        {/* @ 文件引用补全（由 atQuery 驱动，非 popup 系统） */}
        {atQuery !== null && !session.closed && (
          <AtFileComplete
            query={atQuery}
            sessionId={sessionId}
            onPick={(path) => {
              // 把 @query 替换为 @path
              const cursor = areaRef.current?.selectionStart ?? text.length;
              const before = text.slice(0, cursor);
              const after = text.slice(cursor);
              const atIdx = before.lastIndexOf("@");
              if (atIdx >= 0) {
                setText(before.slice(0, atIdx) + `@${path} ` + after);
              }
              setAtQuery(null);
              areaRef.current?.focus();
            }}
            onClose={() => setAtQuery(null)}
          />
        )}
        <div className="composer-toolbar">
          <div className="composer-controls">
          {gitSnap?.ok && (gitSnap.dirty || gitSnap.insertions + gitSnap.deletions > 0) ? (
              <button
                type="button"
                className="composer-chip"
                title={t("工作区变更")}
                onClick={() => {
                  const ws = session.meta.workspaceId;
                  if (ws) useStore.getState().setWorkspaceFileTab(ws, "changes");
                  const st = useStore.getState();
                  if (!st.filePanelOpen) st.toggleFilePanel();
                }}
              >
                <GitBranch size={12} /> +{gitSnap.insertions} −{gitSnap.deletions}
              </button>
          ) : null}
          <button
            type="button"
            className="composer-chip"
            disabled={session.closed}
            title={t("添加文件上下文（附加为提示词内容块）")}
            onClick={(e) => openPopup("context", e.currentTarget)}
          >
            <Paperclip size={12} />  {t("上下文")}
          </button>
          <span className="composer-sep" aria-hidden="true" />
          <button
            type="button"
            className="composer-chip"
            disabled={session.closed}
            title={t("会话权限模式：{0}").replace("{0}", String(t(PERMISSION_LABEL[permissionMode])))}
            onClick={(e) => openPopup("permission", e.currentTarget)}
          >
            {permissionMode === "readonly" ? (
              <Lock size={12} />
            ) : permissionMode === "auto-accept" ? (
              <ShieldCheck size={12} />
            ) : (
              <Shield size={12} />
            )}
            {permissionMode === "default" ? t("权限") : permissionMode === "auto-accept" ? t("自动接受") : t("只读")}
            <ChevronDown size={11} />
          </button>
          {(() => {
            // 对齐 dsh 统一 seat：对话（内核+模型）与工作流二选一
            const kv = kernelVisual(session.meta.kernel);
            const KIcon = kv.icon;
            const modelLabel = session.currentModel
              ? (session.currentModel.includes("/")
                ? session.currentModel.split("/").pop()!
                : session.currentModel)
              : null;
            const caption = armed
              ? t("工作流: {0}").replace(
                  "{0}",
                  selectedWorkflowScope === "global"
                    ? `${t("全局")} · ${String(selectedWorkflow)}`
                    : String(selectedWorkflow),
                )
              : `${t(kernelDisplayName(session.meta.kernel, kernels))}${modelLabel ? ` · ${modelLabel}` : ""}`;
            return (
              <button
                type="button"
                className={`composer-chip seat${armed ? " armed" : ""}`}
                data-anchor="workflow"
                disabled={creating || (session.closed && !session.meta.archived)}
                title={
                  armed
                    ? t("已选用「{0}」：发送即启动该工作流（将取消当前内核/模型选择）").replace("{0}", String(selectedWorkflow))
                    : t("选择对话内核/模型，或改选工作流启动（二者只能选一）")
                }
                onClick={(e) => {
                  openPopup("seat", e.currentTarget, {
                    seatTab: armed ? "workflow" : "chat",
                  });
                }}
              >
                {armed ? (
                  <WorkflowIcon size={12} />
                ) : (
                  <KIcon size={12} style={{ color: kv.color }} />
                )}
                <span className="composer-chip-label">{caption}</span>
                <ChevronDown size={11} />
              </button>
            );
          })()}
          <span className="composer-sep" aria-hidden="true" />
          {!armed && intentProfiles.length > 0 && (
            <div
              className="composer-intent-group"
              data-testid="composer-intent-group"
              data-mode="dropdown"
            >
              {(() => {
                const cur = activeIntentId
                  ? intentProfiles.find((x) => x.id === activeIntentId)
                  : undefined;
                const label = cur ? t(cur.label ?? cur.id) : t("未固定");
                const title = cur
                  ? t("意图 {0} → {1}@{2}@{3}")
                      .replace("{0}", t(cur.label ?? cur.id))
                      .replace("{1}", cur.domain)
                      .replace("{2}", cur.difficulty)
                      .replace("{3}", cur.role)
                  : t("意图分流");
                return (
                  <button
                    type="button"
                    className={`composer-chip intent${activeIntentId ? " active" : ""}`}
                    data-testid="composer-intent-select"
                    aria-label={t("意图分流")}
                    aria-haspopup="listbox"
                    disabled={session.closed || creating}
                    title={title}
                    onClick={(e) => openPopup("intent", e.currentTarget)}
                  >
                    <Compass size={12} />
                    {label}
                    <ChevronDown size={11} />
                  </button>
                );
              })()}
            </div>
          )}
          {/* 仅多种模式时可切换；Workflow 等单模式内核不上报「假切换」以免误导 */}
          {session.modes.length > 1 && !armed && (
            <button
              type="button"
              className="composer-chip"
              disabled={session.closed || creating}
              title={t("切换模式（由内核提供的会话行为预设）")}
              onClick={(e) => openPopup("mode", e.currentTarget)}
            >
              <Bot size={12} /> {(() => { const m = session.modes.find((x) => x.id === session.currentMode); return m ? t(m.name ?? m.id) : t("默认模式"); })()}
              <ChevronDown size={11} />
            </button>
          )}
          {/* 上下文用量指示 + compact */}
          {(() => {
            const pct = usagePercent(session);
            if (pct === null) return null;
            const level = pct >= 80 ? "danger" : pct >= 60 ? "warn" : "ok";
            return (
              <>
                <span
                  className={`composer-usage u-${level}`}
                  title={t("上下文 {0}% 已用（{1} / {2} tokens）").replace("{0}", String(pct)).replace("{1}", String(session.usage?.usedTokens ?? 0)).replace("{2}", String(session.usage?.contextWindow ?? "?"))}
                >
                  <span className="composer-usage-bar">
                    <span className="composer-usage-fill" style={{ width: `${pct}%` }} />
                  </span>
                  {pct}%
                </span>
                {pct >= 60 && (
                  <button
                    type="button"
                    className="composer-chip compact"
                    disabled={session.busy || session.closed}
                    title={t("压缩上下文：让内核把对话历史压缩为执行摘要，释放窗口空间")}
                    onClick={() => void compactContext()}
                  >
                    <Zap size={12} />  {t("压缩")}
                  </button>
                )}
              </>
            );
          })()}
          <button
            className={`composer-tool-btn ${terminalOpen ? "on" : ""}`}
            title={formatShortcutsInText(terminalOpen ? t("隐藏命令窗口 (⌘`)") : t("展开命令窗口 (⌘`)"))}
            aria-label={terminalOpen ? t("隐藏命令窗口") : t("展开命令窗口")}
            aria-pressed={terminalOpen}
            onClick={toggleTerminal}
          >
            <SquareTerminal size={12} />
          </button>
          </div>
          <div className="composer-actions">
          {showCount && (
            <span className="composer-count" title={t("当前草稿字符数")}>
              {text.length}
            </span>
          )}
          {canClear && (
            <button
              className="btn btn-ghost btn-icon"
              title={t("清空草稿与附件")}
              onClick={() => {
                setText("");
                setAttachments([]);
              }}
            >
              <X size={13} />
            </button>
          )}
          {session.busy ? (
            <>
              <button className="btn btn-danger" onClick={() => void cancelActive()}>
                <Square size={12} />  {t("停止")}
              </button>
              <button
                className="btn btn-ghost"
                disabled={session.closed || (!text.trim() && attachments.length === 0)}
                title={t("排队到本轮结束后发送")}
                onClick={() => void submit("queue")}
              >
                <ListPlus size={12} /> {t("排队")}
              </button>
              {session.meta.kernelCaps?.steer ? (
                <button
                  className="btn btn-ghost"
                  disabled={session.closed || (!text.trim() && attachments.length === 0)}
                  title={t("插入当前回合")}
                  onClick={() => void submit("steer")}
                >
                  <Zap size={12} /> {t("插入")}
                </button>
              ) : null}
            </>
          ) : (() => {
            const canSubmit = !session.closed && (armed || Boolean(text.trim()) || attachments.length > 0);
            return (
              <button
                type="button"
                className={`btn btn-primary${canSubmit ? " btn-cta-solid" : ""}`}
                data-testid="composer-send"
                disabled={!canSubmit}
                onClick={() => void submit()}
              >
                <Send size={13} /> {armed ? t("启动") : t("发送")}
              </button>
            );
          })()}
          </div>
        </div>
        {localError && <div className="composer-error">{localError}</div>}
      </div>
      {popup && popupPos && (
        <div
          className="composer-popup"
          style={{
            left: popupPos.left,
            top: popupPos.top,
            bottom: popupPos.bottom,
            width: popupPos.width,
            maxHeight: popupPos.maxHeight,
          }}
        >
          {popup === "context" && (
            <div>
              <div className="composer-popup-title">{t("添加文件上下文（")}{attachments.length}/{MAX_ATTACH_FILES}）</div>
              <div className="composer-breadcrumb">
                <button onClick={() => void loadBrowse("")}>{t("项目根")}</button>
                {browseDir.split("/").map((seg, i, arr) => (
                  <span key={i}>
                    {" / "}
                    <button onClick={() => void loadBrowse(arr.slice(0, i + 1).join("/"))}>{seg}</button>
                  </span>
                ))}
              </div>
              <div className="composer-file-list">
                {browseEntries === null && <div className="composer-empty">{t("加载中…")}</div>}
                {browseEntries?.length === 0 && <div className="composer-empty">{t("空目录")}</div>}
                {browseEntries?.map((e) => (
                  <button
                    key={e.name}
                    className="composer-file-row"
                    title={e.type === "dir" ? t("进入 {0}").replace("{0}", String(e.name)) : t("附加 {0}（≤64KB）").replace("{0}", String(e.name))}
                    onClick={() => (e.type === "dir" ? void loadBrowse(browseDir ? `${browseDir}/${e.name}` : e.name) : void attachFile(browseDir ? `${browseDir}/${e.name}` : e.name))}
                  >
                    {e.type === "dir" ? "📁" : "📄"} {e.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {popup === "permission" && (
            <div>
              <div className="composer-popup-title">{t("会话权限模式")}</div>
              {(["default", "auto-accept", "readonly"] as const).map((m) => (
                <button
                  key={m}
                  className={`composer-select-row ${permissionMode === m ? "selected" : ""}`}
                  onClick={() => {
                    void setPermissionMode(sessionId, m);
                    setPopup(null);
                  }}
                >
                  {m === "readonly" ? <Lock size={12} /> : m === "auto-accept" ? <ShieldCheck size={12} /> : <Shield size={12} />}
                  {t(PERMISSION_LABEL[m])}
                </button>
              ))}
              <div className="composer-popup-note">{t("只读：自动拒绝写入请求并拦截本应用的文件写入；自动接受：自动批准请求。")}</div>
            </div>
          )}
          {popup === "intent" && (
            <div>
              <div className="composer-popup-title">{t("意图分流")}</div>
              <button
                type="button"
                className={`composer-select-row ${!activeIntentId ? "selected" : ""}`}
                onClick={() => {
                  setActiveIntent(undefined);
                  setPopup(null);
                }}
              >
                <Compass size={12} />
                {t("未固定")}
              </button>
              {intentProfiles.map((p) => {
                const bound = intentIsBound(p);
                const title = bound
                  ? t("意图 {0} → {1}@{2}@{3}")
                      .replace("{0}", t(p.label ?? p.id))
                      .replace("{1}", p.domain)
                      .replace("{2}", p.difficulty)
                      .replace("{3}", p.role)
                  : t("意图「{0}」未匹配到 routeBindings 模型，请先在工作流设置里绑定").replace(
                      "{0}",
                      t(p.label ?? p.id),
                    );
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`composer-select-row ${activeIntentId === p.id ? "selected" : ""}${bound ? "" : " unbound"}`}
                    data-testid={`composer-intent-${p.id}`}
                    disabled={!bound}
                    title={title}
                    onClick={() => {
                      if (!bound) return;
                      setActiveIntent(p.id);
                      setPopup(null);
                    }}
                  >
                    <Compass size={12} />
                    {t(p.label ?? p.id)}
                  </button>
                );
              })}
            </div>
          )}
          {(popup === "seat" || popup === "workflow" || popup === "kernel" || popup === "model") && (
            <ComposerSeatPopup
              session={session}
              sessionId={sessionId}
              kernels={kernels}
              settings={settings}
              creating={creating}
              armed={armed}
              seatTab={seatTab}
              setSeatTab={setSeatTab}
              seatDraftKernel={seatDraftKernel}
              setSeatDraftKernel={setSeatDraftKernel}
              selectedWorkflow={selectedWorkflow}
              setSelectedWorkflow={setSelectedWorkflow}
              selectedWorkflowScope={selectedWorkflowScope}
              setSelectedWorkflowScope={setSelectedWorkflowScope}
              workflowEntries={workflowEntries}
              workflowParams={workflowParams}
              setWorkflowParams={setWorkflowParams}
              text={text}
              setText={setText}
              docSlots={docSlots}
              wfFiles={wfFiles}
              setWfFiles={setWfFiles}
              seatBrowse={seatBrowse}
              setSeatBrowse={setSeatBrowse}
              browseDir={browseDir}
              browseEntries={browseEntries}
              loadBrowse={loadBrowse}
              attachWorkflowFile={attachWorkflowFile}
              designRunning={designRunning}
              setDesignRunning={setDesignRunning}
              designAndRunWorkflow={designAndRunWorkflow}
              restartSession={async (sid, opts) => {
                const draftText = text;
                const draftAttachments = attachments;
                const ok = await restartSession(sid, opts);
                if (ok && (draftText || draftAttachments.length > 0)) {
                  useStore.getState().prefillComposer(draftText, draftAttachments);
                }
                return ok;
              }}
              setModel={setModel}
              closePopup={() => setPopup(null)}
              onRefresh={refreshSeatLists}
              refreshing={seatRefreshing}
            />
          )}
          {popup === "mode" && (
            <div>
              <div className="composer-popup-title">{t("切换模式")}</div>
              {session.modes.map((m) => (
                <button
                  key={m.id}
                  className={`composer-select-row ${session.currentMode === m.id ? "selected" : ""}`}
                  onClick={() => {
                    void setMode(m.id);
                    setPopup(null);
                  }}
                >
                  {t(m.name ?? m.id)}
                </button>
              ))}
            </div>
          )}
          {popupError && <div className="composer-error">{popupError}</div>}
        </div>
      )}
      <div className="composer-hint">
        {session.meta.archived
          ? isWorkflowKernel
            ? t("历史记录只读。可对提问或运行点「再次提问」新建运行；或先「恢复会话」。")
            : t("历史会话仅本地展示；点击「恢复上下文」后才能继续发送。")
          : t("内核在本机以当前项目目录运行；文件修改与命令执行前可能需要授权。")}
      </div>
    </footer>
  );
}
