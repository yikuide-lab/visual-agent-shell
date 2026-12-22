import type { AgentEvent } from "../shared/protocol";

/**
 * 判断事件是否为高频流式 chunk（token 级输出）。
 * 类似 Claude Code 流式更新策略，对高频文本/思考增量做合帧防抖与缓冲，
 * 避免每一字符触发全量组件重绘与布局抖动。
 */
export function isHighFrequencyStreamEvent(event: AgentEvent): boolean {
  return event.type === "assistant.chunk" || event.type === "thought.chunk";
}

/**
 * 判断事件是否为应立即透传的生命周期/交互类关键事件（0 延迟直接 flush）。
 * 除高频流式 chunk（assistant.chunk / thought.chunk）外，所有事件（生命周期、权限、工具、状态等）
 * 均应立即透传，避免 UI 交互与状态指示出现迟滞。
 */
export function isImmediateLifecycleEvent(event: AgentEvent): boolean {
  return !isHighFrequencyStreamEvent(event);
}

export interface StreamEnvelope {
  sessionId: string;
  event: AgentEvent;
}

/**
 * 合并连续同会话同类型的流式文本 chunk（UI 防抖）。
 * 例如将连续到达的多个单字符 assistant.chunk 合并为一个多字符 chunk，
 * 使状态归约复杂度由 O(chunks × items) 降至 O(1 × items)，
 * 并将 Zustand 订阅通知及 React 渲染降到每帧最多 1 次。
 */
export function coalesceAgentEvents(envelopes: StreamEnvelope[]): StreamEnvelope[] {
  if (envelopes.length <= 1) return envelopes;

  const out: StreamEnvelope[] = [];
  let pending: {
    sessionId: string;
    type: "assistant.chunk" | "thought.chunk";
    text: string;
  } | null = null;

  const flushPending = (): void => {
    if (pending) {
      out.push({
        sessionId: pending.sessionId,
        event: {
          type: pending.type,
          text: pending.text,
        } as AgentEvent,
      });
    }
    pending = null;
  };

  for (const env of envelopes) {
    const e = env.event;
    if (e.type === "assistant.chunk" || e.type === "thought.chunk") {
      if (
        pending &&
        pending.sessionId === env.sessionId &&
        pending.type === e.type
      ) {
        pending.text += e.text;
      } else {
        flushPending();
        pending = {
          sessionId: env.sessionId,
          type: e.type,
          text: e.text,
        };
      }
    } else {
      flushPending();
      out.push(env);
    }
  }

  flushPending();
  return out;
}

export interface StreamBatcherOptions {
  /** 触发合帧批量冲刷的回调 */
  onFlush: (batch: StreamEnvelope[]) => void;
  /** 后台节流最大等待时间（ms，默认 32ms 对应 ~30fps 兜底） */
  maxIntervalMs?: number;
  /** 队列事件阈值，达到此数量立即冲刷避免积压（默认 100） */
  maxQueueSize?: number;
}

export interface StreamBatcher {
  /** 推入事件 */
  push: (envelope: StreamEnvelope) => void;
  /** 立即冲刷当前积压队列 */
  flush: () => void;
  /** 销毁并清除定时器 */
  dispose: () => void;
  /** 当前积压数量 */
  pendingCount: () => number;
}

/**
 * 创建类似 Claude Code 的流式 token 防抖与合帧批处理器。
 * - 高频 chunk：按 requestAnimationFrame 合帧，32ms 定时器兜底；
 * - 关键生命周期事件：立即冲刷（0ms 响应用户与内核交互）；
 * - 冲刷时对同一会话的连续 chunk 自动合并，消除频繁状态分裂与 UI 抖动。
 */
export function createStreamBatcher(options: StreamBatcherOptions): StreamBatcher {
  const { onFlush, maxIntervalMs = 32, maxQueueSize = 100 } = options;

  let queue: StreamEnvelope[] = [];
  let scheduled = false;
  let rafId = 0;
  let timerId: ReturnType<typeof setTimeout> | undefined;

  const cancelPendingTimers = (): void => {
    if (rafId) {
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      rafId = 0;
    }
    if (timerId !== undefined) {
      clearTimeout(timerId);
      timerId = undefined;
    }
  };

  const flush = (): void => {
    cancelPendingTimers();
    scheduled = false;
    if (queue.length === 0) return;
    const batch = queue;
    queue = [];
    const coalesced = coalesceAgentEvents(batch);
    onFlush(coalesced);
  };

  const scheduleFlush = (): void => {
    if (scheduled) return;
    scheduled = true;
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(flush);
    }
    timerId = setTimeout(flush, maxIntervalMs);
  };

  const push = (envelope: StreamEnvelope): void => {
    queue.push(envelope);

    // 如果到达紧急事件或队列超过阈值，立即冲刷
    if (isImmediateLifecycleEvent(envelope.event) || queue.length >= maxQueueSize) {
      flush();
      return;
    }

    // 高频 chunk：调度合帧防抖
    scheduleFlush();
  };

  const dispose = (): void => {
    cancelPendingTimers();
    queue = [];
    scheduled = false;
  };

  const pendingCount = (): number => queue.length;

  return {
    push,
    flush,
    dispose,
    pendingCount,
  };
}
