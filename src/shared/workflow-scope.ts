/**
 * 工作流作用域（scope）寻址与列表合并 —— 纯逻辑层，无 IO。
 *
 * 现状：所有工作流操作都绑死 `{cwd, name}` → `<cwd>/.vca/workflows/<name>.yaml`，
 * 全局库（内置模板 / userData/workflow-user-templates）只能「应用」拷贝进项目才可跑。
 * 本模块引入显式作用域，让「全局可运行」成为一等公民：
 *
 * - **project 作用域**：`<cwd>/.vca/workflows/<name>.yaml`（行为不变，零回归）
 * - **global 作用域**：`<userData>/workflow-global/<name>.yaml`（新增，可直接运行）
 *
 * 设计决策（产品已确认）：
 * 1. **cwd 语义 = 运行时绑定项目**：全局工作流本身不带 cwd，跑起来前绑定一个
 *    目标项目（当前活动项目或用户选择），产物/记忆落在该项目 —— 与 automation
 *    既有的 cwd 字段同构，不引入第二套语义。
 * 2. **同名 = 项目优先 + 分区标注**：合并列表时同名以 project 为准，但两条都
 *    保留并标 source，绝不静默丢弃全局版本（用户可能就想跑全局那份）。
 * 3. **寻址用判别联合而非散装字符串**：避免 `scope` 传错/漏传时静默走错库。
 *
 * 落盘边界交给 main 层（readWithinCwd 等既有防护），本文件只回答「该去哪个库」。
 */

/** 工作流作用域。project=项目私有；global=全局可运行库。 */
export type WorkflowScope = "project" | "global";

/** 一个工作流引用：跨作用域统一寻址用的判别联合。 */
export type WorkflowRef =
  | { scope: "project"; name: string; cwd: string }
  | { scope: "global"; name: string };

/** 合并列表里的一条：带来源标注，供 UI 分区显示。 */
export interface ScopedWorkflow {
  name: string;
  scope: WorkflowScope;
  /** project 条目携带所属项目目录；global 无。 */
  cwd?: string;
  /** 同名冲突时是否为「生效项」（project 优先）。UI 应据此标注。 */
  effective: boolean;
  /** 同名冲突时被遮蔽的那一条（全局被项目遮蔽时为 true）。 */
  shadowed: boolean;
  /**
   * 是否可作运行默认 / 选择器候选项。
   * 缺省 true；由列表层从 metadata.enabled 注解（存量无字段 = 启用）。
   */
  enabled: boolean;
}

/**
 * 项目作用域的目录相对路径（与既有实现一致，勿改）。
 */
export const PROJECT_WORKFLOW_DIR = ".vca/workflows";

/**
 * **工作流文件名**的合法性正则 —— 全项目唯一的文件名口径。
 *
 * 为什么允许点号：文件名只是落盘**句柄**，不是工作流的身份 —— 身份是 YAML 内部的
 * `metadata.name`（引擎另有规范）。而 AWF 导入（awf.ts writeImportedYaml 的 safeStem）
 * 刻意保留点号，若此处禁点号就会出现「导入成功却在列表里点不开」的缺陷。
 *
 * 长度上限 121（含首字符）：与 automations 的存量口径一致，统一后存量规则零影响。
 * 安全边界：不允许 `/`（挡路径穿越）、首字符必须字母数字（挡 `.`/`..` 与隐藏文件）。
 */
export const WORKFLOW_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

export function isValidWorkflowName(name: unknown): name is string {
  return typeof name === "string" && WORKFLOW_NAME_RE.test(name);
}

/**
 * 路径穿越的补充防线：即便正则被绕过，落盘前也应确认解析后的路径仍在库目录内。
 * 与 WORKFLOW_NAME_RE 互为纵深，不互相替代。
 */
export function isSafeWorkflowStem(name: unknown): name is string {
  return (
    isValidWorkflowName(name) &&
    name !== "." &&
    name !== ".." &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0")
  );
}

/** 全局可运行库的目录名（相对 userData）。 */
export const GLOBAL_WORKFLOW_DIR = "workflow-global";

export function globalWorkflowDir(userData: string, sep = "/"): string {
  return [userData, GLOBAL_WORKFLOW_DIR].join(sep);
}

export function projectWorkflowPath(cwd: string, name: string, sep = "/"): string {
  return [cwd, PROJECT_WORKFLOW_DIR, `${name}.yaml`].join(sep);
}

export function globalWorkflowPath(userData: string, name: string, sep = "/"): string {
  return [userData, GLOBAL_WORKFLOW_DIR, `${name}.yaml`].join(sep);
}

/** 由引用解析出绝对路径；project 引用必须带 cwd，否则视为无效（返回 null）。 */
export function resolveWorkflowPath(
  ref: WorkflowRef,
  ctx: { cwd?: string; userData: string; sep?: string },
): string | null {
  const sep = ctx.sep ?? "/";
  if (ref.scope === "project") {
    const cwd = ref.cwd || ctx.cwd;
    // project 引用缺 cwd = 无从寻址（正是「全局库不带 cwd」的对偶面），不猜。
    if (!cwd) return null;
    return projectWorkflowPath(cwd, ref.name, sep);
  }
  return globalWorkflowPath(ctx.userData, ref.name, sep);
}

/**
 * 合并项目库与全局库为一张带来源标注的列表。
 *
 * 同名规则（产品确认「项目优先 + 分区标注」）：
 * - project 条目 effective=true（默认运行它）；
 * - 同名 global 条目**不出现在列表行里**，但其存在被记入 `shadowedGlobals`，
 *   供 pickRefByScope 精确取用（用户显式选「跑全局那份」时仍可达）——
 *   这就是「分区标注而不静默丢弃」的落地：UI 不必列两行同名，但显式选择不被堵死。
 * - global 独有条目 effective=true。
 *
 * `projectNames` / `globalNames` 均视为已过滤非法名与 .yaml 后缀的裸名列表。
 */
export function mergeWorkflowLists(
  projectNames: readonly string[],
  globalNames: readonly string[],
  cwd: string,
): ScopedWorkflow[] {
  const project = new Set(projectNames);
  const globals = new Set(globalNames);
  const all = [...new Set([...projectNames, ...globalNames])].sort((a, b) => a.localeCompare(b));
  return all.map((name) => {
    if (project.has(name)) {
      return {
        name,
        scope: "project" as const,
        cwd,
        effective: true,
        shadowed: globals.has(name),
        enabled: true,
      };
    }
    return { name, scope: "global" as const, effective: true, shadowed: false, enabled: true };
  });
}

/** 运行选择器 / 默认可跑列表：跳过 disabled（库面板仍应展示全量）。 */
export function isWorkflowRunnable(w: { enabled?: boolean }): boolean {
  return w.enabled !== false;
}

export function filterRunnableWorkflows<T extends { enabled?: boolean }>(items: readonly T[]): T[] {
  return items.filter(isWorkflowRunnable);
}

/** 列出被项目同名遮蔽、但仍存在于全局库的条目名。 */
export function shadowedGlobalNames(
  projectNames: readonly string[],
  globalNames: readonly string[],
): string[] {
  const project = new Set(projectNames);
  return globalNames.filter((n) => project.has(n)).sort((a, b) => a.localeCompare(b));
}

/**
 * 从合并列表里按名取「生效」的引用（默认运行项）。
 * 项目优先；项目没有该名时回落到全局。都不存在返回 null。
 */
export function pickEffectiveRef(
  merged: readonly ScopedWorkflow[],
  name: string,
): WorkflowRef | null {
  const hit = merged.find((w) => w.name === name && w.effective);
  if (!hit) return null;
  return hit.scope === "project"
    ? { scope: "project", name: hit.name, cwd: hit.cwd ?? "" }
    : { scope: "global", name: hit.name };
}

/**
 * 按名取「精确作用域」的引用（用户显式选全局那份时用）。
 *
 * 全局条目被项目同名遮蔽时不在 merged 行里，故额外接受 `globalNames`
 * （全局库真实名单）做兜底 —— 否则「项目优先」会连带堵死显式选全局的能力。
 */
export function pickRefByScope(
  merged: readonly ScopedWorkflow[],
  name: string,
  scope: WorkflowScope,
  globalNames?: readonly string[],
): WorkflowRef | null {
  const hit = merged.find((w) => w.name === name && w.scope === scope);
  if (hit) {
    return hit.scope === "project"
      ? { scope: "project", name: hit.name, cwd: hit.cwd ?? "" }
      : { scope: "global", name: hit.name };
  }
  if (scope === "global" && globalNames?.includes(name)) {
    return { scope: "global", name };
  }
  return null;
}