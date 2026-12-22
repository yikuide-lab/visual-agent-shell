/**
 * AWF 跨仓调度预留字段。
 *
 * 背景：DAG 调度器不在本仓——执行在 AWF 平台侧（awf-remote-run 轮询），
 * 桌面端是 designer + 观察者 + 节点（awf-node）。模型分化为深度思考型/实时响应型后，
 * 调度必须知道每一步要哪一类模型；而这信息一半在平台、一半在节点配置。
 * 若等策略定下来再补协议，改动成本会随平台侧代码增长而升高——这是最大的隐性架构债。
 *
 * 本文件只做**透传不消费**：定义字段、校验、随注册/运行载荷带出去，
 * 平台侧当前不会据此调度。等平台与桌面两侧都就绪后再启用消费逻辑。
 *
 * 命名与 CWF capability 体系保持一致（用 latencyClass 而非另起一套「mode」语义），
 * 避免出现第二套路由词汇。
 */
import type { LatencyClass } from "./providers";

export const LATENCY_CLASSES: readonly LatencyClass[] = ["realtime", "balanced", "deliberative"] as const;

export function isLatencyClass(v: unknown): v is LatencyClass {
  return typeof v === "string" && (LATENCY_CLASSES as readonly string[]).includes(v);
}

/**
 * 节点级调度策略（本机作为 executor 的偏好）。
 *
 * 语义留给平台侧消费；当前仅随注册载荷透传。字段全为可选，
 * 老平台/老节点不传时行为与今天完全一致（向后兼容）。
 */
export interface NodeSchedulingPolicy {
  /**
   * 各类模型的并发上限；缺省 = 不额外限制（仍受顶层 concurrency 约束）。
   * 例：{ realtime: 4, deliberative: 1 } —— 深度档串行，实时档放开。
   */
  classConcurrency?: Partial<Record<LatencyClass, number>>;
  /**
   * 深度思考档慢节点与快节点隔离：置 true 时 deliberative 任务不与其它档共享槽位。
   * 隔离的代价是总吞吐下降，换来的是实时档 TTFT 不被深度回合拖住。
   */
  isolateDeliberative?: boolean;
  /** 本节点愿意承接的模型类别；缺省 = 全接。 */
  acceptClasses?: LatencyClass[];
}

/** 运行级调度提示（per-run）。 */
export interface RunSchedulingHint {
  /** 期望的模型类别；平台若不支持应忽略而非报错（向后兼容的关键）。 */
  preferredClass?: LatencyClass;
  /** 深度档的等待预算（毫秒）；超预算平台可路由到更快节点。 */
  slowBudgetMs?: number;
}

function intOrUndef(v: unknown, max = 64): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  const n = Math.floor(v);
  if (n < 0 || n > max) return undefined;
  return n;
}

/** 校验并归一节点策略：丢弃非法项而非整体拒绝（平台容错优先于本地严格性）。 */
export function sanitizeNodeSchedulingPolicy(raw: unknown): NodeSchedulingPolicy | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;

  let classConcurrency: NodeSchedulingPolicy["classConcurrency"];
  if (o.classConcurrency && typeof o.classConcurrency === "object" && !Array.isArray(o.classConcurrency)) {
    const src = o.classConcurrency as Record<string, unknown>;
    const out: NonNullable<NodeSchedulingPolicy["classConcurrency"]> = {};
    for (const cls of LATENCY_CLASSES) {
      const n = intOrUndef(src[cls]);
      if (n != null) out[cls] = n;
    }
    if (Object.keys(out).length) classConcurrency = out;
  }

  let acceptClasses: LatencyClass[] | undefined;
  if (Array.isArray(o.acceptClasses)) {
    const list = o.acceptClasses.filter(isLatencyClass);
    acceptClasses = list.length ? [...new Set(list)] : undefined;
  }

  const out: NodeSchedulingPolicy = {};
  if (classConcurrency) out.classConcurrency = classConcurrency;
  if (o.isolateDeliberative === true) out.isolateDeliberative = true;
  if (acceptClasses) out.acceptClasses = acceptClasses;
  return Object.keys(out).length ? out : undefined;
}

/** 校验运行提示；同样「丢弃非法项而非整体拒绝」。 */
export function sanitizeRunSchedulingHint(raw: unknown): RunSchedulingHint | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  const out: RunSchedulingHint = {};
  if (isLatencyClass(o.preferredClass)) out.preferredClass = o.preferredClass;
  const budget = intOrUndef(o.slowBudgetMs, 24 * 3600_000);
  if (budget != null) out.slowBudgetMs = budget;
  return Object.keys(out).length ? out : undefined;
}

/**
 * 转成平台可接受的 JSON 负载形状。
 * 当前状态：**仅透传，平台未消费**——平台应忽略未知 label。
 */
export function schedulingToLabels(policy: NodeSchedulingPolicy | undefined): Record<string, string> {
  if (!policy) return {};
  const out: Record<string, string> = {};
  if (policy.isolateDeliberative) out["vas-isolate-deliberative"] = "true";
  if (policy.acceptClasses?.length) out["vas-accept-classes"] = policy.acceptClasses.join(",");
  if (policy.classConcurrency) {
    const parts = LATENCY_CLASSES.filter((c) => policy.classConcurrency?.[c] != null).map(
      (c) => `${c}:${policy.classConcurrency![c]}`,
    );
    if (parts.length) out["vas-class-concurrency"] = parts.join(",");
  }
  return out;
}