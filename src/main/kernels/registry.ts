import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EffortLevel, KernelId, KernelAvailability, KernelAdapter, SessionStartOptions } from "../../shared/protocol";
import { claudeEffortWire } from "../../shared/effort-map";
import { isCustomKernelId } from "../../shared/protocol";
import {
  allDescriptors,
  descriptorFor,
  resolveProgram,
  toAvailability,
} from "../../shared/kernels";
import type { KernelSettings, Settings } from "../settings";
import { isKernelEnabledInSettings } from "../settings";
import { catalogModelsForKernel, isForeignProviderRoute } from "./model-catalog";
import { AcpKernelAdapter } from "./acp/adapter";
import { PiKernelAdapter } from "./pi/adapter";
import { ClaudeKernelAdapter } from "./claude/adapter";
import { CodexKernelAdapter } from "./codex/adapter";
import { GeminiCliKernelAdapter } from "./geminicli/adapter";
import { LlmKernelAdapter } from "./llm/adapter";
import { effectivePath, resolveProgramInPath } from "./login-path";
import { discoverSkills, syncClaudeSkillPluginPack, syncSkillBundle } from "../skills";
import { skillsInjectionMode } from "../../shared/skills-inject";
import { defaultWorkflowSettings, normalizeWorkflowSettings } from "../../shared/workflow-settings";
import {
  buildWorkflowLlmRoutes,
  serializeWorkflowLlmRoutes,
} from "../workflow-llm";
import { coerceGatewayRoute } from "../../shared/gateway-route-coerce";

/**
 * 内核注册表：探测可用性、构造启动参数、创建适配器。
 *
 * 程序名固定（launch-kernel.ts）；这里只决定“参数与环境变量”。
 * workflow 用系统 node 运行随包分发的 resources/workflow-agent.mjs。
 * 自定义内核合并 settings.customKernels，program 仍走白名单字面量。
 */
/**
 * 探测内核可用性。
 * `includeInternal` 保留为兼容参数（产品面已无内部演示内核），无过滤效果。
 */
export function probeKernels(
  settings: Settings,
  pathEnv: string = effectivePath(),
  _opts?: { includeInternal?: boolean },
): KernelAvailability[] {
  const descriptors = allDescriptors(settings.customKernels ?? []);
  return descriptors.map((d) => {
    let avail: KernelAvailability;
    try {
      if (d.kernel === "agy") {
        // 官方原生 `agy acp`；第三方 agy-acp 仅保留白名单供自定义内核，不再优先。
        const resolved = resolveProgramInPath("agy", pathEnv, { platform: process.platform });
        avail = resolved
          ? toAvailability(d, { available: true, resolvedPath: resolved })
          : toAvailability(d, { available: false });
      } else if (d.kernel === "cursor") {
        // 只认 cursor-agent，避免 PATH 上无关的 `agent` 误报可用。
        const resolved = resolveProgramInPath("cursor-agent", pathEnv, { platform: process.platform });
        avail = resolved
          ? toAvailability(d, { available: true, resolvedPath: resolved })
          : toAvailability(d, { available: false });
      } else {
        const resolved = resolveInPath(d.program, pathEnv);
        avail = toAvailability(d, { available: true, resolvedPath: resolved });
      }
    } catch {
      avail = toAvailability(d, { available: false });
    }
    // 设置禁用优先于 PATH 探测与内置恒可用（workflow/llm）
    if (!isKernelEnabledInSettings(settings, d.kernel)) {
      return {
        ...avail,
        available: false,
        hint: "已在设置中禁用",
      };
    }
    return avail;
  });
}

function resolveInPath(program: string, envPath: string): string {
  if (path.isAbsolute(program)) {
    fs.accessSync(program, fs.constants.X_OK);
    return program;
  }
  const resolved = resolveProgramInPath(program, envPath, { platform: process.platform });
  if (resolved) return resolved;
  throw new Error("not found");
}

/** 测试 ACP 夹具脚本（非产品内核；开发期在项目根；打包后在 resources）。 */
export function mockAgentFile(appRoot: string, isPackaged: boolean, resourcesPath: string): string {
  return isPackaged
    ? path.join(resourcesPath, "mock-agent.mjs")
    : path.join(appRoot, "resources", "mock-agent.mjs");
}

/** 真工作流内核 agent（引擎 vendored 于同目录 workflow-engine/，经 import 解析）。 */
export function workflowAgentFile(
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
): string {
  return isPackaged
    ? path.join(resourcesPath, "workflow-agent.mjs")
    : path.join(appRoot, "resources", "workflow-agent.mjs");
}

export function buildStartArgs(
  kernel: KernelId,
  opts: {
    cwd: string;
    /** 原始项目目录（隔离会话的 cwd 是工作树，但项目级 skills 仍从原项目找） */
    projectCwd?: string;
    model?: string;
    /** VAS effort 档位（claude → --effort 启动参数） */
    effort?: EffortLevel;
    /** 恢复内核侧会话（pi → --session；ACP 走 session/load，不经启动参数） */
    resumeKernelSession?: string;
    /** skills 聚合 bundle 输出目录（kimi --skills-dir）；缺省回落 ~/.visual-agent-shell */
    skillBundleDir?: string;
    /** Claude 会话级 plugin pack 目录（--plugin-dir）；缺省与 skillBundleDir 同级 */
    claudeSkillPluginDir?: string;
    /** 额外插件 skill 根 */
    pluginSkillRoots?: string[];
    /** 本会话允许的 skill（目录绝对路径）；缺省 = 跟随全局 skills.disabled，空数组 = 全禁 */
    skillAllow?: string[];
    /** 会话级 MCP 覆盖（白名单会话：不写用户级内核配置） */
    mcpOverlay?: {
      opencodeConfig?: string;
      claudeMcpConfig?: string;
      kimiHome?: string;
      piAgentDir?: string;
      dshHome?: string;
    };
    /** 真工作流内核：机器级 settings.json 绝对路径（`--settings-file=`） */
    workflowSettingsFile?: string;
  },
  settings: Settings,
  appRoot: string,
  isPackaged: boolean,
  resourcesPath: string,
): { args: string[]; env?: Record<string, string>; program: ReturnType<typeof resolveProgram> } {
  const custom = settings.customKernels ?? [];
  const descriptor = descriptorFor(kernel, custom);
  const user: KernelSettings | undefined = settings.kernels?.[kernel];
  let args = descriptor.defaultArgs({ cwd: opts.cwd });
  let env: Record<string, string> | undefined = user?.env;
  if (kernel === "llm") {
    // Host 直连：不 spawn CLI；把全量 provider 路由注入 env，model 为 providerId/modelId
    const routes = buildWorkflowLlmRoutes(settings.providers, defaultWorkflowSettings(), {
      routeGroups: settings.routeGroups,
      costBias: settings.ui?.modelCostBias,
    });
    const serialized = serializeWorkflowLlmRoutes(routes);
    const intentId = settings.intentRoutes?.activeIntentId?.trim();
    env = {
      VAS_LLM_ROUTES: serialized,
      ...(intentId ? { VAS_ACTIVE_INTENT_ID: intentId } : {}),
      ...(user?.env ?? {}),
    };
    return { args: [], env, program: "node" };
  }
  if (kernel === "workflow") {
    args = [workflowAgentFile(appRoot, isPackaged, resourcesPath)];
    if (opts.workflowSettingsFile) {
      args = [...args, `--settings-file=${opts.workflowSettingsFile}`];
    }
    // collab_peer：与主进程 executeCollabOp 共用 userData/workflow/collab
    const collabDir = opts.workflowSettingsFile
      ? path.join(path.dirname(opts.workflowSettingsFile), "collab")
      : undefined;
    const collabEnv: Record<string, string> = {};
    if (typeof collabDir === "string") {
      collabEnv.WORKFLOW_COLLAB_DIR = collabDir;
    }
    // Host LLM 路由：capabilityBindings × providers → WORKFLOW_LLM_ROUTES
    try {
      let wfSettings = defaultWorkflowSettings();
      if (opts.workflowSettingsFile && fs.existsSync(opts.workflowSettingsFile)) {
        const raw = JSON.parse(fs.readFileSync(opts.workflowSettingsFile, "utf8")) as unknown;
        wfSettings = normalizeWorkflowSettings(raw);
      }
      const routes = buildWorkflowLlmRoutes(settings.providers, wfSettings, {
        routeGroups: settings.routeGroups,
        costBias: settings.ui?.modelCostBias,
      });
      const serialized = serializeWorkflowLlmRoutes(routes);
      const intentId = settings.intentRoutes?.activeIntentId?.trim();
      const intentEnv: Record<string, string> = intentId
        ? { VAS_ACTIVE_INTENT_ID: intentId }
        : {};
      if (serialized !== "{}") {
        // 用户显式 env 优先覆盖注入键
        env = {
          ...collabEnv,
          WORKFLOW_LLM_ROUTES: serialized,
          ...intentEnv,
          ...(user?.env ?? {}),
        };
      } else if (collabDir || intentId) {
        env = { ...collabEnv, ...intentEnv, ...(user?.env ?? {}) };
      }
    } catch {
      // 路由组装失败不阻断启动（回退本地摘要 / WORKFLOW_LLM_CMD）；仍注入 collab 目录
      if (collabDir) env = { ...collabEnv, ...(user?.env ?? {}) };
    }
  }
  // —— 套餐路由：注册表条目按 kind 注入 ——
  // anthropic 条目 → claude（ANTHROPIC_*）；openai-compatible → codex/qwen/gemini
  // （OPENAI_*）。kind 不匹配 / 条目禁用 / 无 key / 无 baseURL：不注入。用户显式 env 优先。
  // 模型：未显式配 kernels[k].model 时取条目 defaultModelId。
  // OpenCode Go / Command Code：按 model 纠偏 baseURL/kind 后再匹配内核（避免错端点注入）。
  const isForeign = isForeignProviderRoute(kernel, opts.model, settings);
  let effectiveModel = isForeign ? undefined : opts.model;
  const isProviderKernel = kernel === "claude" || kernel === "codex" || kernel === "gemini" || kernel === "qwen";
  if (isProviderKernel && user?.provider) {
    const entry = settings.providers?.[user.provider];
    if (entry && entry.enabled && entry.options.apiKey && entry.options.baseURL) {
      const fallbackModel =
        (entry.defaultModelId && entry.models?.[entry.defaultModelId]?.enabled !== false
          ? entry.defaultModelId
          : undefined) ??
        Object.keys(entry.models ?? {}).find((id) => entry.models?.[id]?.enabled !== false) ??
        "";
      // 显式模型若已禁用则回落到启用默认
      if (
        effectiveModel &&
        entry.models?.[effectiveModel] !== undefined &&
        entry.models[effectiveModel]?.enabled === false
      ) {
        effectiveModel = fallbackModel || undefined;
      }
      const modelForCoerce = effectiveModel || fallbackModel || "";
      const coerced = coerceGatewayRoute({
        kind: entry.kind,
        baseURL: entry.options.baseURL,
        model: modelForCoerce,
      });
      const kindMatches =
        (coerced.kind === "anthropic" && kernel === "claude") ||
        (coerced.kind === "openai-compatible" &&
          (kernel === "codex" || kernel === "qwen" || kernel === "gemini"));
      if (kindMatches) {
        const injected: Record<string, string> =
          coerced.kind === "anthropic"
            ? { ANTHROPIC_BASE_URL: coerced.baseURL, ANTHROPIC_AUTH_TOKEN: entry.options.apiKey }
            : { OPENAI_BASE_URL: coerced.baseURL, OPENAI_API_KEY: entry.options.apiKey };
        env = { ...injected, ...(user?.env ?? {}) };
        if (!effectiveModel) {
          effectiveModel = fallbackModel || undefined;
        }
      }
    }
  }

  // --model 是 pi/claude 的启动参数；ACP 内核的模型选择走 session/set_model；
  // codex/gemini/qwen 的 model 由各自适配器在每回合 spawn 时使用（opts.model 透传）
  if (effectiveModel && (kernel === "pi" || kernel === "claude")) {
    args = [...args, "--model", effectiveModel];
  }
  if (opts.effort && kernel === "claude") {
    args = [...args, "--effort", claudeEffortWire(opts.effort)];
  }
  // 会话恢复：pi 用 --session、claude 用 --resume；ACP 内核由适配器发 session/load；
  // codex 适配器把 resumeKernelSession 当 thread id（exec resume）
  if (opts.resumeKernelSession && kernel === "pi") {
    args = [...args, "--session", opts.resumeKernelSession];
  }
  if (opts.resumeKernelSession && kernel === "claude") {
    args = [...args, "--resume", opts.resumeKernelSession];
  }
  args = [...args, ...(user?.args ?? [])];
  if (opts.mcpOverlay?.claudeMcpConfig && kernel === "claude") {
    args = [...args, "--mcp-config", opts.mcpOverlay.claudeMcpConfig];
  }
  if (opts.mcpOverlay?.opencodeConfig && kernel === "opencode") {
    env = { ...(env ?? {}), OPENCODE_CONFIG: opts.mcpOverlay.opencodeConfig };
  }
  if (opts.mcpOverlay?.kimiHome && kernel === "kimi") {
    env = { ...(env ?? {}), KIMI_CODE_HOME: opts.mcpOverlay.kimiHome };
  }
  if (opts.mcpOverlay?.piAgentDir && kernel === "pi") {
    env = { ...(env ?? {}), PI_CODING_AGENT_DIR: opts.mcpOverlay.piAgentDir };
  }
  if (opts.mcpOverlay?.dshHome && kernel === "dsh") {
    env = { ...(env ?? {}), DSH_HOME: opts.mcpOverlay.dshHome };
  }

  // Skills 注入（见 shared/skills-inject.ts 矩阵）：仅对有官方通道的内核真实注入
  const injectMode = skillsInjectionMode(kernel);
  if (injectMode !== "none") {
    const discovered = discoverSkills({
      home: os.homedir(),
      projectCwd: opts.projectCwd ?? opts.cwd,
      extraRoots: settings.skills?.extraRoots ?? [],
      pluginSkillRoots: opts.pluginSkillRoots ?? [],
      disabled: settings.skills?.disabled ?? [],
    }).filter((s) => s.enabled);
    // 会话级白名单：缺省跟随全局；非缺省时按 skill 目录路径取交集
    const enabledSkills =
      opts.skillAllow === undefined
        ? discovered
        : discovered.filter((s) => opts.skillAllow!.includes(s.id));
    if (injectMode === "pi-skill") {
      for (const sk of enabledSkills) {
        args = [...args, "--skill", sk.id];
      }
    } else if (injectMode === "kimi-skills-dir" && enabledSkills.length > 0) {
      const bundleDir =
        opts.skillBundleDir ?? path.join(os.homedir(), ".visual-agent-shell", "skills-bundle");
      args = [...args, "--skills-dir", syncSkillBundle(enabledSkills, bundleDir)];
    } else if (injectMode === "claude-plugin-dir" && enabledSkills.length > 0) {
      const packDir =
        opts.claudeSkillPluginDir ??
        (opts.skillBundleDir
          ? path.join(path.dirname(opts.skillBundleDir), "claude-skills-plugin")
          : path.join(os.homedir(), ".visual-agent-shell", "claude-skills-plugin"));
      args = [...args, "--plugin-dir", syncClaudeSkillPluginPack(enabledSkills, packDir)];
    }
  }

  if (kernel === "agy") {
    // `--settings` 是全局 flag，必须在 `acp` 子命令之前；其余（含 --sandbox）挂在 acp 后。
    const before: string[] = [];
    const after: string[] = [];
    const userArgs = user?.args ?? [];
    for (let i = 0; i < userArgs.length; i += 1) {
      const a = userArgs[i];
      if (a === "--settings" && i + 1 < userArgs.length) {
        before.push(a, userArgs[i + 1]);
        i += 1;
      } else if (a.startsWith("--settings=")) {
        before.push(a);
      } else {
        after.push(a);
      }
    }
    args = [...before, "acp", ...after];
    return { args, env, program: "agy" };
  }

  if (kernel === "cursor") {
    args = ["acp", ...(user?.args ?? [])];
    return { args, env, program: "cursor-agent" };
  }

  return { args, env, program: resolveProgram(kernel, custom) };
}

export function createAdapter(kernel: KernelId): KernelAdapter {
  if (kernel === "llm") return new LlmKernelAdapter();
  if (kernel === "pi") return new PiKernelAdapter();
  if (kernel === "claude") return new ClaudeKernelAdapter();
  if (kernel === "codex") return new CodexKernelAdapter();
  if (kernel === "gemini" || kernel === "qwen") return new GeminiCliKernelAdapter(kernel);
  if (
    kernel === "workflow" ||
    kernel === "kimi" ||
    kernel === "opencode" ||
    kernel === "dsh" ||
    kernel === "agy" ||
    kernel === "cursor" ||
    isCustomKernelId(kernel)
  ) {
    return new AcpKernelAdapter(kernel);
  }
  throw new Error(`未知内核: ${kernel}`);
}

export function assembleStartOptions(
  kernel: KernelId,
  base: { cwd: string; model?: string; mode?: string; resumeKernelSession?: string },
  startArgs: { args: string[]; env?: Record<string, string>; program: ReturnType<typeof resolveProgram> },
  settings?: Settings,
): SessionStartOptions {
  const isForeign = isForeignProviderRoute(kernel, base.model, settings);
  const effectiveModel = isForeign ? undefined : base.model;
  const catalogModels = settings
    ? catalogModelsForKernel(kernel, settings, effectiveModel)
    : undefined;
  let model = effectiveModel;
  if (kernel === "llm" && !model && catalogModels && catalogModels.length > 0) {
    model = catalogModels[0].id;
  }
  return {
    ...base,
    model,
    kernel,
    args: startArgs.args,
    env: startArgs.env,
    program: startArgs.program,
    catalogModels: catalogModels && catalogModels.length > 0 ? catalogModels : undefined,
  };
}
