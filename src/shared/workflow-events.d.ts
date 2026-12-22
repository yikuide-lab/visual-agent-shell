/** AUTO-GENERATED from resources/workflow-events.mjs by scripts/gen-workflow-events.mjs. Do not edit by hand; rebuild: npm run gen:workflow-events (check drift: npm run check:workflow-events). */

/** 工作流 Run 状态（对齐 VAS 内嵌引擎 Coordinator；awaiting_input = 预算门等用户决议） */
export type WorkflowRunStatus = "pending" | "running" | "completed" | "failed" | "cancelled" | "awaiting_gate" | "awaiting_input";

/** 工作流步骤状态 */
export type WorkflowStepStatus = "pending" | "queued" | "running" | "succeeded" | "failed" | "skipped" | "superseded" | "cancelled";

/** 拓扑/状态快照里的步骤条目（stepsSnapshot） */
export interface WorkflowStepInfo {
  id: string;
  type?: string;
  status: WorkflowStepStatus;
  title?: string;
  error?: string;
  /** 拓扑依赖（鸟瞰 / 动态改图用；缺省 = 未知） */
  deps?: string[];
  /** YAML role（拓扑节点展示） */
  role?: string;
  capability?: string;
  /** YAML 钉死 model */
  model?: string;
  /** 运行时解析出的物理路由 provider/model */
  modelRoute?: string;
  /** 本步正文已收成单一叙述，交付报告不再附模型路由 */
  unifyOutput?: boolean;
  /** 子工作流引用（type=sub_workflow） */
  ref?: string;
}

/** approval / 监督者改图 / 预算门 / collab join 的统一门禁请求 */
export interface WorkflowGateRequest {
  id: string;
  runId: string;
  /** approval 步骤 id；合成门为 __supervisor_patch__ / __budget__ */
  stepId: string;
  question: string;
  options: string[];
  token?: string;
  /** 门禁类别（collab_join / budget）；缺省 = approval */
  kind?: string;
}

/** 监督者 patch 明细；缺省时 UI 用前后 step id 推断增删 */
export interface WorkflowPatchDiff {
  add: string[];
  remove: string[];
  rewrite: string[];
  supersede?: string[];
}

/** run 级预算用量（4.3；本地估算，不作计费依据） */
export interface BudgetUsage {
  /** prompt/产出的本地估算 token 累计 */
  tokens: number;
  /** settle 结果上报的 cost 累计 */
  cost: number;
}

/** 单个触顶维度（4.3） */
export interface BudgetOver {
  kind: "tokens" | "cost";
  used: number;
  limit: number;
}

/** 工作流内核经 ACP agent/event 推送的事件（含各内核共用的 notify）。 */
export type WorkflowAgentEvent =
  /** 通用通知（各内核共用；工作流内核用于监督者/预算等告警） */
  | {
    type: "notify";
    level: "info" | "warning" | "error";
    message: string;
    /** 结构化错误/提示码（如 no_route），供渲染端展示对应操作按钮 */
    code?: string;
  }
  /** Run 启动（含初始拓扑） */
  | {
    type: "workflow.run.started";
    runId: string;
    workflowName?: string;
    maxConcurrency?: number;
    /** 启动时完整拓扑（含 deps），供鸟瞰图 */
    topology?: WorkflowStepInfo[];
    /** 启动时动态模式快照；设计器中途改 YAML 不影响已启动 Run */
    dynamicMode?: "conventional" | "seedless";
  }
  /** Run 状态/步骤快照刷新 */
  | {
    type: "workflow.run.updated";
    runId: string;
    status: WorkflowRunStatus;
    steps?: WorkflowStepInfo[];
  }
  | {
    type: "workflow.run.completed";
    runId: string;
    status: WorkflowRunStatus;
  }
  | {
    type: "workflow.run.failed";
    runId: string;
    error: string;
  }
  /** 监督者/宿主活图改图已应用 */
  | {
    type: "workflow.spec.patched";
    runId: string;
    rationale?: string;
    steps: WorkflowStepInfo[];
    diff?: WorkflowPatchDiff;
  }
  | {
    type: "workflow.step.dispatched";
    runId: string;
    stepId: string;
    dispatchId: string;
    stepType?: string;
  }
  | {
    type: "workflow.step.settled";
    runId: string;
    stepId: string;
    dispatchId: string;
    status: WorkflowStepStatus;
    output?: unknown;
    error?: string;
  }
  /** step.check hook 在派发前拒绝该步骤（步骤判失败，下游跳过） */
  | {
    type: "workflow.step.blocked";
    runId: string;
    stepId: string;
    reason?: string;
  }
  /** Shared Vision 黑板快照 */
  | {
    type: "workflow.shared.updated";
    runId: string;
    shared: Record<string, unknown>;
  }
  | {
    type: "workflow.gate.requested";
    request: WorkflowGateRequest;
  }
  | {
    type: "workflow.gate.resolved";
    gateId: string;
    decision: string | null;
    /** gate.resolve hook 自动决议时标记来源 */
    by?: "hook";
  }
  | {
    type: "workflow.capabilities";
    stepTypes: string[];
    features?: string[];
  }
  /** collab_peer 步骤完成 peer 绑定（闭槽立即 / 开槽 join gate 放行后） */
  | {
    type: "workflow.collab.peer.bound";
    runId: string;
    stepId: string;
    loopId: string;
    slot: string;
    jid: string;
    kind: string;
    grant: string[];
  };

/** 工作流 transcript JSONL 记录（appendTranscriptEvent 落盘）。 */
export type WorkflowTranscriptEvent =
  /** Run 启动（含 lineage 与参数快照） */
  | {
    type: "run.start";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      workflowName: string;
      parentRunId?: string;
      params?: Record<string, unknown>;
      dynamicMode?: "conventional" | "seedless";
      resumeFrom?: string;
      retryStepId?: string;
    };
  }
  | {
    type: "run.complete";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      status: "completed";
    };
  }
  | {
    type: "run.fail";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      error: string;
    };
  }
  | {
    type: "run.abort";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      error: string;
    };
  }
  /** 步骤派发（4.2 起带 model/provider 归因） */
  | {
    type: "dispatch.submit";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
  }
  /** 派发结算（归因取自派发时刻快照） */
  | {
    type: "dispatch.settle";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      status: "succeeded" | "failed";
      error?: string;
    };
  }
  /** llm 步骤 LLM 调用前（组合 prompt 落盘供回放校验） */
  | {
    type: "llm.request";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      /** 组合后的完整 prompt（截断至 16k） */
      prompt: string;
      /** 路由标签（host route 名或 provider/model） */
      modelRoute?: string;
      /** task 步骤的聊天内核钩子 */
      taskKernel?: string;
      /** task 步骤钉死的模型 */
      taskModel?: string | null;
      /** 步骤声明的 capability */
      capability?: string | null;
      /** 本次路由所依据的难度档（可解释） */
      tier: string;
    };
  }
  | {
    type: "llm.response";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      /** 结构化产出的 JSON 串（截断至 16k） */
      output: string;
      modelRoute?: string;
      taskKernel?: string;
      taskModel?: string | null;
    };
  }
  /** task 步骤（可带内核钩子）调用前 */
  | {
    type: "task.request";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      /** 组合后的完整 prompt（截断至 16k） */
      prompt: string;
      /** 路由标签（host route 名或 provider/model） */
      modelRoute?: string;
      /** task 步骤的聊天内核钩子 */
      taskKernel?: string;
      /** task 步骤钉死的模型 */
      taskModel?: string | null;
      /** 步骤声明的 capability */
      capability?: string | null;
      /** 本次路由所依据的难度档（可解释） */
      tier: string;
    };
  }
  | {
    type: "task.response";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      /** 结构化产出的 JSON 串（截断至 16k） */
      output: string;
      modelRoute?: string;
      taskKernel?: string;
      taskModel?: string | null;
    };
  }
  /** dispatch=awf-executor 步骤提交远端任务（本地中止/创建失败也记录） */
  | {
    type: "awf.dispatch";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      /** 平台 executor task id（创建失败时缺省） */
      taskId?: string;
      /** 幂等键；缺 dispatchId 时不含 dispatch 段 */
      externalRef: string;
      capability?: string;
      /** 扁平 string→string；含 cap.<capability>=1 */
      labels?: Record<string, unknown>;
      /** 远端 deadline（30–86400） */
      deadlineSec?: number;
      /** done|failed|expired|cancelled|aborted|timeout|error|create-failed */
      status: string;
    };
  }
  /** 远端任务结算（终态映射 / 本地中止 / 超时） */
  | {
    type: "awf.settle";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    /** 单次派发 id（4.2 归因；4.2 起的记录必填） */
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      taskId?: string;
      externalRef: string;
      /** done|failed|expired|cancelled|aborted|timeout|error|create-failed */
      status: string;
      /** GET 轮询次数 */
      attempts: number;
      /** 领取任务的执行器标识（平台返回时） */
      claimedBy?: string;
      /** 平台截断了 output（64KB） */
      truncated?: boolean;
      error?: string;
    };
  }
  /** hook 链 deny 决策落盘 */
  | {
    type: "hook.deny";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      /** step.check / step.settle / gate.resolve / shared.merge */
      event: string;
      decision: "deny";
      reason?: string;
      patchKeys?: string[];
    };
  }
  /** hook 链 modify 决策落盘 */
  | {
    type: "hook.apply";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      event: string;
      decision: "modify";
      reason?: string;
      patchKeys?: string[];
    };
  }
  /** approval / collab join 门禁决议 */
  | {
    type: "gate.resolve";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    data: {
      gateId: string;
      decision: string | null;
      by?: "hook";
      reason?: string;
      kind?: string;
      peerJid?: string;
      passed?: boolean;
    };
  }
  | {
    type: "heal.start";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    data: {
      error: string;
    };
  }
  | {
    type: "heal.apply";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
  }
  | {
    type: "heal.fail";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    data: {
      error: string;
    };
  }
  /** 监督者路由决策（4.3 起带 effort 档位与理由） */
  | {
    type: "supervisor.route";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      tier: "easy" | "standard" | "hard";
      via: string;
      provider: string | null;
      model: string | null;
      capability: string | null;
      /** tier→VAS effort 五档映射（easy→low / standard→medium / hard→high） */
      effort?: "low" | "medium" | "high";
      /** 打档理由（可解释） */
      reason?: string;
    };
  }
  | {
    type: "supervisor.gate";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      gateId: string;
      rationale?: string;
    };
  }
  | {
    type: "supervisor.gate.resolve";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      gateId: string;
      decision: string | null;
      applied: boolean;
    };
  }
  | {
    type: "supervisor.patch";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      rationale?: string;
      stepIds: string[];
      diff?: WorkflowPatchDiff;
    };
  }
  /** 无种子运行时注入的评审 task 种子 */
  | {
    type: "review.task.seed";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      kernel: string | null;
      model: string | null;
      stepId: string;
    };
  }
  | {
    type: "collab.peer.bound";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    data: {
      loopId: string;
      slot: string;
      jid: string;
      kind: string;
      open: boolean;
    };
  }
  /** settle 边界预算超限，转 awaiting_input（派发暂停，等用户决议） */
  | {
    type: "budget.exceeded";
    /** ISO-8601 落盘时间 */
    ts: string;
    /** 步骤 id（4.2 归因） */
    stepId: string;
    dispatchId?: string;
    /** 派发时解析出的模型（4.2 归因；不可得则缺省） */
    model?: string;
    /** 派发时解析出的 provider（4.2 归因） */
    provider?: string;
    data: {
      used: BudgetUsage;
      /** spec.budget 上限（maxTokens/maxCost） */
      limits: Record<string, unknown>;
      /** 全部触顶维度 */
      over: BudgetOver[];
    };
  }
  /** 预算门决议（continue=本次放行；abort=中止 Run） */
  | {
    type: "budget.resolved";
    /** ISO-8601 落盘时间 */
    ts: string;
    data: {
      used: BudgetUsage;
      limits: Record<string, unknown>;
      decision: string | null;
      /** true = 本次运行不再受预算限制 */
      waived: boolean;
    };
  };
