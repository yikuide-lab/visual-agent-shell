import type { AllowedProgram, KernelAvailability, KernelId } from "./protocol";
import { isBuiltinKernelId, isCustomKernelId } from "./protocol";
import type { CustomKernelEntry } from "./settings";

/**
 * 内核注册表：内置内核 + 用户自定义 ACP 描述符。
 *
 * 安全边界：内核程序名固定（见 main/kernels/launch-kernel.ts），设置只能
 * 追加参数与环境变量，不能替换可执行程序本身。自定义内核的 program 必须
 * 属于 AllowedProgram 白名单。
 */
export interface KernelArgPreset {
  /** 模板名（中文原文，经 t() 翻译；新增需登记 tests/i18n.test.ts 的 DYNAMIC_T_KEYS） */
  label: string;
  /** 点击后追加到附加参数的 argv 片段（自动去重） */
  args: string[];
}

export interface KernelDescriptor {
  kernel: KernelId;
  label: string;
  protocol: "acp" | "pi-rpc" | "builtin" | "workflow-acp" | "claude-stream" | "codex-json" | "gemini-cli";
  /** 展示/探测用默认程序名（与启动器内固定程序名一致） */
  program: AllowedProgram | string;
  defaultArgs: (opts: { cwd: string }) => string[];
  hint: string;
  homepage: string;
  /** 未安装/未登录时的终端指引（登录引导） */
  loginHint?: string;
  /** 常用启动参数模板：设置页一键选用（追加到附加参数，自动去重） */
  argPresets?: KernelArgPreset[];
}

export const KERNEL_DESCRIPTORS: KernelDescriptor[] = [
  {
    kernel: "pi",
    label: "pi",
    protocol: "pi-rpc",
    program: "pi",
    defaultArgs: () => ["--mode", "rpc"],
    hint: "npm install -g @earendil-works/pi-coding-agent",
    homepage: "https://github.com/badlogic/pi-mono",
    loginHint: "在终端运行 `pi` 完成首次配置/登录（API key 等，见 github.com/badlogic/pi-mono）",
  },
  {
    kernel: "dsh",
    label: "DeepSeek Harness (dsh)",
    protocol: "acp",
    program: "dsh",
    defaultArgs: () => ["--profile", "acp"],
    hint: "安装 DeepSeek Harness CLI（bin: dsh）后重启本应用",
    homepage: "https://github.com/deepseek-ai/deepseek-harness",
    loginHint: "在终端运行 `dsh` 完成 DeepSeek 账号登录后重试",
  },
  {
    kernel: "kimi",
    label: "Kimi CLI",
    protocol: "acp",
    program: "kimi",
    defaultArgs: () => ["acp"],
    hint: "uv tool install --python 3.13 kimi-cli，参考 https://moonshotai.github.io/kimi-code/",
    homepage: "https://moonshotai.github.io/kimi-code/",
    loginHint: "在终端运行 `kimi` 按提示完成 Moonshot 账号登录后重试",
    argPresets: [
      { label: "自动批准全部操作（--yolo）", args: ["--yolo"] },
    ],
  },
  {
    kernel: "opencode",
    label: "OpenCode CLI",
    protocol: "acp",
    program: "opencode",
    defaultArgs: () => ["acp"],
    hint: "curl -fsSL https://opencode.ai/install | bash",
    homepage: "https://opencode.ai",
    loginHint: "在终端运行 `opencode auth login` 完成登录后重试",
  },
  {
    kernel: "workflow",
    label: "Workflow（VAS 引擎）",
    protocol: "workflow-acp",
    program: "node",
    defaultArgs: () => ["resources/workflow-agent.mjs"],
    hint: "VAS 内嵌引擎：workflow-wise/v1 真实执行面（DAG/门禁/子流程/transcript），无需 dsh CLI",
    homepage: "",
  },
  {
    kernel: "llm",
    label: "直连模型",
    protocol: "builtin",
    program: "node",
    defaultArgs: () => [],
    hint: "不启动 CLI 内核：直接调用「模型与套餐」里的 provider/model，纯对话无工具。需至少配置一个已启用套餐。",
    homepage: "",
    loginHint: "在设置「模型与套餐」添加并启用 provider，填写 API Key / Base URL 与模型表",
  },
  {
    kernel: "claude",
    label: "Claude Code",
    protocol: "claude-stream",
    program: "claude",
    defaultArgs: () => ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
    hint: "npm install -g @anthropic-ai/claude-code（国内套餐经「模型与套餐」路由）",
    homepage: "https://claude.com/product/claude-code",
    loginHint: "在终端运行 `claude` 完成官方登录，或在设置「模型与套餐」绑定套餐（ANTHROPIC_BASE_URL/AUTH_TOKEN 自动注入）",
    argPresets: [
      { label: "跳过权限确认（--dangerously-skip-permissions）", args: ["--dangerously-skip-permissions"] },
    ],
  },
  {
    kernel: "codex",
    label: "Codex CLI",
    protocol: "codex-json",
    program: "codex",
    defaultArgs: () => [],
    hint: "npm install -g @openai/codex（套餐经 OPENAI_BASE_URL 路由，见「模型与套餐」）",
    homepage: "https://developers.openai.com/codex/cli",
    loginHint: "在终端运行 `codex login`，或绑定套餐（OPENAI_BASE_URL/OPENAI_API_KEY 自动注入）",
    argPresets: [
      { label: "全自动模式（--full-auto）", args: ["--full-auto"] },
      { label: "只读沙箱（--sandbox read-only）", args: ["--sandbox", "read-only"] },
      { label: "工作区可写沙箱（--sandbox workspace-write）", args: ["--sandbox", "workspace-write"] },
    ],
  },
  {
    kernel: "gemini",
    label: "Gemini CLI",
    protocol: "gemini-cli",
    program: "gemini",
    defaultArgs: () => [],
    hint: "npm install -g @google/gemini-cli（单轮模式；套餐路由支持有限，见文档）",
    homepage: "https://github.com/google-gemini/gemini-cli",
    loginHint: "设置 GEMINI_API_KEY（终端 `export GEMINI_API_KEY=...` 后重启本应用），或经 ~/.gemini/settings.json 配置自定义 provider",
    argPresets: [
      { label: "自动批准全部操作（--yolo）", args: ["--yolo"] },
      { label: "沙箱模式（--sandbox）", args: ["--sandbox"] },
      { label: "调试输出（--debug）", args: ["--debug"] },
    ],
  },
  {
    kernel: "qwen",
    label: "Qwen Code",
    protocol: "gemini-cli",
    program: "qwen",
    defaultArgs: () => [],
    hint: "npm install -g @qwen-code/qwen-code（OpenAI 兼容 env 路由，见「模型与套餐」）",
    homepage: "https://github.com/QwenLM/qwen-code",
    loginHint: "绑定套餐（OPENAI_BASE_URL/OPENAI_API_KEY 自动注入）或参考 qwen-code 官方配置",
    argPresets: [
      { label: "自动批准全部操作（--yolo）", args: ["--yolo"] },
      { label: "沙箱模式（--sandbox）", args: ["--sandbox"] },
    ],
  },
  {
    kernel: "agy",
    label: "Antigravity CLI (agy)",
    protocol: "acp",
    program: "agy",
    defaultArgs: () => ["acp"],
    hint: "安装 Google Antigravity CLI（bin: agy），参考 https://antigravity.google",
    homepage: "https://antigravity.google",
    loginHint: "在终端运行 `agy acp --login` 完成 Google 账号登录后重试",
    argPresets: [
      { label: "沙箱模式（--sandbox）", args: ["--sandbox"] },
      { label: "跳过权限确认（--dangerously-skip-permissions）", args: ["--dangerously-skip-permissions"] },
    ],
  },
  {
    kernel: "cursor",
    label: "Cursor Agent",
    protocol: "acp",
    program: "cursor-agent",
    defaultArgs: () => ["acp"],
    hint: "curl https://cursor.com/install -fsS | bash（bin: cursor-agent）",
    homepage: "https://cursor.com",
    loginHint: "在终端运行 `cursor-agent login` 完成登录后重试（可用 `cursor-agent status` 检查）",
  },
];

export function customToDescriptor(entry: CustomKernelEntry): KernelDescriptor {
  return {
    kernel: entry.id,
    label: entry.label,
    protocol: "acp",
    program: entry.program,
    defaultArgs: () => [...entry.defaultArgs],
    hint: entry.hint ?? `自定义 ACP：${entry.program} ${entry.defaultArgs.join(" ")}`,
    homepage: "",
  };
}

/** 内置 + 已启用的自定义内核描述符。 */
export function allDescriptors(custom: CustomKernelEntry[] = []): KernelDescriptor[] {
  const customs = custom.filter((c) => c.enabled).map(customToDescriptor);
  return [...KERNEL_DESCRIPTORS, ...customs];
}

export function descriptorFor(
  kernel: KernelId,
  custom: CustomKernelEntry[] = [],
): KernelDescriptor {
  const found = allDescriptors(custom).find((d) => d.kernel === kernel);
  if (!found) throw new Error(`未知内核: ${kernel}`);
  return found;
}

/** 内置内核的默认 spawn 程序。 */
export function builtinProgram(kernel: KernelId): AllowedProgram | undefined {
  switch (kernel) {
    case "pi":
      return "pi";
    case "dsh":
      return "dsh";
    case "kimi":
      return "kimi";
    case "opencode":
      return "opencode";
    case "claude":
      return "claude";
    case "codex":
      return "codex";
    case "gemini":
      return "gemini";
    case "qwen":
      return "qwen";
    case "agy":
      return "agy";
    case "cursor":
      return "cursor-agent";
    case "workflow":
    case "llm":
      return "node";
    default:
      return undefined;
  }
}

export function resolveProgram(
  kernel: KernelId,
  custom: CustomKernelEntry[] = [],
): AllowedProgram {
  const builtin = builtinProgram(kernel);
  if (builtin) return builtin;
  if (isCustomKernelId(kernel)) {
    const entry = custom.find((c) => c.id === kernel && c.enabled);
    if (entry) return entry.program;
  }
  throw new Error(`无法解析内核程序: ${kernel}`);
}

export function isKnownKernelId(v: unknown, custom: CustomKernelEntry[] = []): v is KernelId {
  if (isBuiltinKernelId(v)) return true;
  if (!isCustomKernelId(v)) return false;
  return custom.some((c) => c.id === v && c.enabled);
}

export function toAvailability(
  d: KernelDescriptor,
  probe: { available: boolean; resolvedPath?: string; version?: string },
): KernelAvailability {
  return {
    kernel: d.kernel,
    label: d.label,
    protocol: d.protocol,
    available:
      probe.available ||
      d.kernel === "workflow" ||
      d.kernel === "llm",
    resolvedPath: probe.resolvedPath,
    version: probe.version,
    hint: probe.available ? undefined : d.hint,
    loginHint: d.loginHint,
    defaultCommand: d.program,
  };
}

/**
 * 工作流 task 步可挂载的 ephemeral 内核。
 * 排除 workflow 自身（ephemeral 禁止嵌套 workflow）。
 */
export function isWorkflowEphemeralEligibleKernel(kernel: string): boolean {
  const id = kernel.trim();
  if (!id) return false;
  if (id === "workflow") return false;
  return true;
}

/**
 * 随包恒可用：workflow / llm 在 toAvailability 里即使 PATH 探测失败也算可用。
 * 用户仍可在设置里手动启用或禁用。
 */
export function isBundledAlwaysAvailableKernel(kernel: string): boolean {
  return kernel === "workflow" || kernel === "llm";
}

/**
 * 设置页启用开关是否允许打开。
 * probeKernels 在 settings.enabled=false 时会把 available 盖成 false；
 * 已安装的外部 CLI 仍保留 resolvedPath，因此不能单凭 available 判断未安装。
 */
export function kernelInstalledForToggle(k: {
  kernel: string;
  available: boolean;
  resolvedPath?: string;
}): boolean {
  if (isBundledAlwaysAvailableKernel(k.kernel)) return true;
  if (k.resolvedPath) return true;
  return k.available;
}

/**
 * 未安装（且不是 workflow/llm）却仍为启用时，返回写回 enabled:false 的 kernels 表。
 * 已是 false、自定义内核不改。无需写回时返回 null。
 */
export function disableUninstalledKernels<T extends { enabled?: boolean }>(
  kernels: readonly { kernel: string; available: boolean; resolvedPath?: string }[],
  current: Record<string, T>,
): Record<string, T> | null {
  let changed = false;
  const next: Record<string, T> = { ...current };
  for (const k of kernels) {
    if (k.kernel.startsWith("custom:")) continue;
    if (kernelInstalledForToggle(k)) continue;
    if (current[k.kernel]?.enabled === false) continue;
    next[k.kernel] = { ...current[k.kernel], enabled: false };
    changed = true;
  }
  return changed ? next : null;
}

/**
 * 选择面排序：Workflow 引擎置顶，直连模型第二，其余保持相对顺序。
 */
export function sortKernelsForUi<T extends { kernel: string }>(list: readonly T[]): T[] {
  const rank = (k: string): number => {
    if (k === "workflow") return 0;
    if (k === "llm") return 1;
    return 10;
  };
  return [...list].sort((a, b) => {
    const d = rank(a.kernel) - rank(b.kernel);
    if (d !== 0) return d;
    return 0; // 稳定：同档保持原相对顺序
  });
}

/**
 * 面向用户的内核显示名（返回中文源键或友好名，渲染端可再经 `t()` 翻译）。
 * 优先取传入 kernels 列表的 label → 内置 KERNEL_DESCRIPTORS.label → 剥离 `custom:` 前缀。
 */
export function kernelDisplayName(
  kernel: KernelId | string | undefined,
  kernels?: readonly { kernel: string; label?: string }[],
): string {
  if (!kernel) return "";
  const raw = String(kernel);
  const fromList = kernels?.find((k) => k.kernel === raw)?.label;
  if (fromList && fromList.trim()) return fromList;
  const fromDesc = KERNEL_DESCRIPTORS.find((d) => d.kernel === raw)?.label;
  if (fromDesc && fromDesc.trim()) return fromDesc;
  return raw.startsWith("custom:") ? raw.slice("custom:".length) : raw;
}
