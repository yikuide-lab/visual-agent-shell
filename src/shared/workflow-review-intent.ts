/**
 * 自然语言「评审 / 巡检 / 探索」意图检测与 seedless review-task 种子构造。
 * 纯函数，供渲染层确认 UI 与单测共用；真内核侧消费 params.reviewTask。
 */

export type ReviewIntentKind = "review" | "explore" | "inspect";

export interface ReviewIntentMatch {
  matched: true;
  kind: ReviewIntentKind;
  /** 用户原文（trim） */
  prompt: string;
  /** 若命中路径类目标（如 review /path/file.md） */
  target?: string;
}

export interface ReviewIntentMiss {
  matched: false;
}

export type ReviewIntentResult = ReviewIntentMatch | ReviewIntentMiss;

/** 聊天内核任务钩子声明（写入 run.params.reviewTask + 首步 task）。 */
export interface ReviewTaskSpec {
  kernel: string;
  model?: string;
  prompt: string;
  /** 步骤 id，默认 review-task */
  id?: string;
  target?: string;
  /** 权限策略：评审任务默认 readonly（只放行读类工具）；显式 auto 可恢复历史全放行 */
  permissionPolicy?: "auto" | "readonly";
}

const REVIEW_VERBS =
  /(?:\breview\b|\binspect\b|\bexplore\b|\baudit\b|评审|审查|巡检|检查|审视|浏览|探索|走查)/i;

/** 路径片段：绝对/相对文件或目录 */
const PATH_RE =
  /(?:^|\s)((?:\/|\.\/|\.\.\/)[^\s"'`]+|[A-Za-z]:\\[^\s"'`]+|\S+\.(?:md|txt|ts|tsx|js|jsx|py|go|rs|json|ya?ml))\b/;

/**
 * 检测 NL 是否像「需要文件系统工具的评审/探索」意图。
 * 例：review当前项目 / review /path/file.md / 检查 src/foo.ts / explore the codebase
 */
export function detectReviewIntent(text: string): ReviewIntentResult {
  const prompt = String(text ?? "").trim();
  if (!prompt) return { matched: false };
  // 已是 YAML 工作流：不拦截
  if (prompt.includes("apiVersion: workflow-wise/v1")) return { matched: false };
  if (!REVIEW_VERBS.test(prompt)) return { matched: false };

  let kind: ReviewIntentKind = "review";
  if (/\bexplore\b|探索|浏览/i.test(prompt)) kind = "explore";
  else if (/\binspect\b|检查|审视|走查/i.test(prompt)) kind = "inspect";

  const pathHit = prompt.match(PATH_RE);
  const target = pathHit?.[1]?.trim();

  return {
    matched: true,
    kind,
    prompt,
    ...(target ? { target } : {}),
  };
}

/** 最小无种子 YAML（空 steps + 监督者）；与 workflow-agent seedlessYamlFromNaturalLanguage 对齐。 */
export function seedlessYamlForReviewPrompt(problem: string): string {
  const raw = String(problem ?? "").trim();
  let hash = 0;
  for (let i = 0; i < raw.length; i++) hash = (hash * 33 + raw.charCodeAt(i)) >>> 0;
  const name = `nl-${hash.toString(36).slice(0, 10) || "prompt"}`;
  return `apiVersion: workflow-wise/v1
kind: Workflow
metadata:
  name: ${name}
  labels:
    vas-supervisor: "on"
    vas-dynamic: seedless
spec:
  dynamic:
    mode: seedless
    seedless: true
  supervisor:
    enabled: true
    seedless: true
    requireApproval: false
    capability: analysis
    maxSteps: 32
    maxPatchesPerRun: 24
    maxAddsPerPatch: 6
  steps: []
`;
}

/** 构造监督者/活图首包：带 kernel+model 的 tool-capable task 步。 */
export function buildReviewTaskSeedPatch(spec: ReviewTaskSpec): {
  rationale: string;
  add: Array<Record<string, unknown>>;
} {
  const id = (spec.id ?? "review-task").replace(/[^a-z0-9-]/gi, "-").toLowerCase() || "review-task";
  const prompt =
    spec.prompt.trim() ||
    (spec.target ? `Review and explore: ${spec.target}` : "Review the current project with filesystem tools.");
  const permissionPolicy = spec.permissionPolicy === "auto" ? "auto" : "readonly";
  return {
    rationale: "inject tool-capable review task (user-confirmed kernel)",
    add: [
      {
        id,
        type: "task",
        deps: [],
        prompt,
        capability: "analysis",
        kernel: spec.kernel,
        ...(spec.model ? { model: spec.model } : {}),
        inputs: {
          kernel: spec.kernel,
          ...(spec.model ? { model: spec.model } : {}),
          ...(spec.target ? { target: spec.target } : {}),
          review: true,
          permissionPolicy,
        },
      },
    ],
  };
}

/** 启动 params：problem/prompt + reviewTask（内核在 __seed__ 时注入）。 */
export function buildReviewTaskRunParams(spec: ReviewTaskSpec): Record<string, unknown> {
  const prompt = spec.prompt.trim();
  return {
    problem: prompt,
    prompt,
    PROBLEM: prompt,
    PROMPT: prompt,
    reviewTask: {
      kernel: spec.kernel,
      ...(spec.model ? { model: spec.model } : {}),
      prompt,
      id: spec.id ?? "review-task",
      ...(spec.target ? { target: spec.target } : {}),
      permissionPolicy: spec.permissionPolicy === "auto" ? "auto" : "readonly",
    },
  };
}

/** 适合作为「带工具的评审」候选的内核（排除工作流核与纯 Host-LLM）。 */
export function isReviewTaskKernelCandidate(kernel: string): boolean {
  if (!kernel) return false;
  if (kernel === "workflow" || kernel === "llm") return false;
  return true;
}
