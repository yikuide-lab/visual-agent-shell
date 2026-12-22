/**
 * 工作流内核事件契约注册表—— workflow 域事件的全集与字段 shape 的单一事实来源。
 *
 * 覆盖两个面：
 * - agentEvents：内核经 ACP `agent/event` 通知推给壳层的事件（对齐 src/shared/protocol.ts 的
 *   WorkflowAgentEvent；生成产物 src/shared/workflow-events.d.ts 被 protocol.ts 引用）。
 * - transcriptEvents：内核经 appendTranscriptEvent 落盘的 JSONL 记录（runs/<runId>.transcript.jsonl）。
 *
 * 「代码为源」的约束方式：tests/workflow-events-contract.test.ts 静态扫描
 * resources/workflow-agent.mjs 的 appendTranscriptEvent/agentEvent 事件字面量，与本文档互相钉死；
 * 生成产物（schemas/workflow-events.schema.json + src/shared/workflow-events.d.ts）由
 * scripts/gen-workflow-events.mjs 从本注册表产出，drift 检查：npm run check:workflow-events。
 *
 * 字段描述 DSL（纯数据，供生成器消费）：
 *   { type: "string" | "number" | "boolean" | "unknown" | "record" | "object",
 *     optional?: true,          // 缺省 = required
 *     nullable?: true,          // 值可为 null（required 但可空）
 *     enum?: string[],          // 字符串字面量并集
 *     ref?: "ShapeName",        // 引用 shapes 里的命名结构
 *     items?: "string" | "ShapeName",  // 数组元素
 *     fields?: {...},           // type=object 时的内联子字段
 *     desc?: "..." }            // 生成注释 / schema description
 * computed: true 表示事件名由代码拼接（如 kind === "task" ? "task.request" : "llm.request"），
 * 静态扫描取不到字面量，仅由注册表枚举。
 */

const ATTR_FIELDS = {
  stepId: { type: "string", desc: "步骤 id（4.2 归因）" },
  dispatchId: { type: "string", desc: "单次派发 id（4.2 归因；4.2 起的记录必填）" },
  model: { type: "string", optional: true, desc: "派发时解析出的模型（4.2 归因；不可得则缺省）" },
  provider: { type: "string", optional: true, desc: "派发时解析出的 provider（4.2 归因）" },
};

const LLM_REQUEST_DATA = {
  prompt: { type: "string", desc: "组合后的完整 prompt（截断至 16k）" },
  modelRoute: { type: "string", optional: true, desc: "路由标签（host route 名或 provider/model）" },
  taskKernel: { type: "string", optional: true, desc: "task 步骤的聊天内核钩子" },
  taskModel: { type: "string", optional: true, nullable: true, desc: "task 步骤钉死的模型" },
  capability: { type: "string", optional: true, nullable: true, desc: "步骤声明的 capability" },
  tier: { type: "string", desc: "本次路由所依据的难度档（可解释）" },
};

const LLM_RESPONSE_DATA = {
  output: { type: "string", desc: "结构化产出的 JSON 串（截断至 16k）" },
  modelRoute: { type: "string", optional: true },
  taskKernel: { type: "string", optional: true },
  taskModel: { type: "string", optional: true, nullable: true },
};

export const WORKFLOW_EVENTS_CONTRACT = {
  contractVersion: 1,
  runStatuses: [
    "pending",
    "running",
    "completed",
    "failed",
    "cancelled",
    "awaiting_gate",
    "awaiting_input",
  ],
  stepStatuses: [
    "pending",
    "queued",
    "running",
    "succeeded",
    "failed",
    "skipped",
    "superseded",
    "cancelled",
  ],
  shapes: {
    WorkflowStepInfo: {
      desc: "拓扑/状态快照里的步骤条目（stepsSnapshot）",
      fields: {
        id: { type: "string" },
        type: { type: "string", optional: true },
        status: { type: "string", ref: "WorkflowStepStatus" },
        title: { type: "string", optional: true },
        error: { type: "string", optional: true },
        deps: { type: "string", optional: true, items: "string", desc: "拓扑依赖（鸟瞰 / 动态改图用；缺省 = 未知）" },
        role: { type: "string", optional: true, desc: "YAML role（拓扑节点展示）" },
        capability: { type: "string", optional: true },
        model: { type: "string", optional: true, desc: "YAML 钉死 model" },
        modelRoute: { type: "string", optional: true, desc: "运行时解析出的物理路由 provider/model" },
        unifyOutput: { type: "boolean", optional: true, desc: "本步正文已收成单一叙述，交付报告不再附模型路由" },
        ref: { type: "string", optional: true, desc: "子工作流引用（type=sub_workflow）" },
      },
    },
    WorkflowGateRequest: {
      desc: "approval / 监督者改图 / 预算门 / collab join 的统一门禁请求",
      fields: {
        id: { type: "string" },
        runId: { type: "string" },
        stepId: { type: "string", desc: "approval 步骤 id；合成门为 __supervisor_patch__ / __budget__" },
        question: { type: "string" },
        options: { type: "string", items: "string" },
        token: { type: "string", optional: true },
        kind: { type: "string", optional: true, desc: "门禁类别（collab_join / budget）；缺省 = approval" },
      },
    },
    WorkflowPatchDiff: {
      desc: "监督者 patch 明细；缺省时 UI 用前后 step id 推断增删",
      fields: {
        add: { type: "string", items: "string" },
        remove: { type: "string", items: "string" },
        rewrite: { type: "string", items: "string" },
        supersede: { type: "string", optional: true, items: "string" },
      },
    },
    BudgetUsage: {
      desc: "run 级预算用量（4.3；本地估算，不作计费依据）",
      fields: {
        tokens: { type: "number", desc: "prompt/产出的本地估算 token 累计" },
        cost: { type: "number", desc: "settle 结果上报的 cost 累计" },
      },
    },
    BudgetOver: {
      desc: "单个触顶维度（4.3）",
      fields: {
        kind: { type: "string", enum: ["tokens", "cost"] },
        used: { type: "number" },
        limit: { type: "number" },
      },
    },
  },
  agentEvents: {
    "notify": {
      desc: "通用通知（各内核共用；工作流内核用于监督者/预算等告警）",
      fields: {
        level: { type: "string", enum: ["info", "warning", "error"] },
        message: { type: "string" },
        code: { type: "string", optional: true, desc: "结构化错误/提示码（如 no_route），供渲染端展示对应操作按钮" },
      },
    },
    "workflow.run.started": {
      desc: "Run 启动（含初始拓扑）",
      fields: {
        runId: { type: "string" },
        workflowName: { type: "string", optional: true },
        maxConcurrency: { type: "number", optional: true },
        topology: { type: "object", optional: true, ref: "WorkflowStepInfo", items: "WorkflowStepInfo", desc: "启动时完整拓扑（含 deps），供鸟瞰图" },
        dynamicMode: { type: "string", optional: true, enum: ["conventional", "seedless"], desc: "启动时动态模式快照；设计器中途改 YAML 不影响已启动 Run" },
      },
    },
    "workflow.run.updated": {
      desc: "Run 状态/步骤快照刷新",
      fields: {
        runId: { type: "string" },
        status: { type: "string", ref: "WorkflowRunStatus" },
        steps: { type: "object", optional: true, ref: "WorkflowStepInfo", items: "WorkflowStepInfo" },
      },
    },
    "workflow.run.completed": {
      fields: {
        runId: { type: "string" },
        status: { type: "string", ref: "WorkflowRunStatus" },
      },
    },
    "workflow.run.failed": {
      fields: {
        runId: { type: "string" },
        error: { type: "string" },
      },
    },
    "workflow.spec.patched": {
      desc: "监督者/宿主活图改图已应用",
      fields: {
        runId: { type: "string" },
        rationale: { type: "string", optional: true },
        steps: { type: "object", ref: "WorkflowStepInfo", items: "WorkflowStepInfo" },
        diff: { type: "object", optional: true, ref: "WorkflowPatchDiff" },
      },
    },
    "workflow.step.dispatched": {
      fields: {
        runId: { type: "string" },
        stepId: { type: "string" },
        dispatchId: { type: "string" },
        stepType: { type: "string", optional: true },
      },
    },
    "workflow.step.settled": {
      fields: {
        runId: { type: "string" },
        stepId: { type: "string" },
        dispatchId: { type: "string" },
        status: { type: "string", ref: "WorkflowStepStatus" },
        output: { type: "unknown", optional: true },
        error: { type: "string", optional: true },
      },
    },
    "workflow.step.blocked": {
      desc: "step.check hook 在派发前拒绝该步骤（步骤判失败，下游跳过）",
      fields: {
        runId: { type: "string" },
        stepId: { type: "string" },
        reason: { type: "string", optional: true },
      },
    },
    "workflow.shared.updated": {
      desc: "Shared Vision 黑板快照",
      fields: {
        runId: { type: "string" },
        shared: { type: "record" },
      },
    },
    "workflow.gate.requested": {
      fields: {
        request: { type: "object", ref: "WorkflowGateRequest" },
      },
    },
    "workflow.gate.resolved": {
      fields: {
        gateId: { type: "string" },
        decision: { type: "string", nullable: true },
        by: { type: "string", optional: true, enum: ["hook"], desc: "gate.resolve hook 自动决议时标记来源" },
      },
    },
    "workflow.capabilities": {
      fields: {
        stepTypes: { type: "string", items: "string" },
        features: { type: "string", optional: true, items: "string" },
      },
    },
    "workflow.collab.peer.bound": {
      desc: "collab_peer 步骤完成 peer 绑定（闭槽立即 / 开槽 join gate 放行后）",
      fields: {
        runId: { type: "string" },
        stepId: { type: "string" },
        loopId: { type: "string" },
        slot: { type: "string" },
        jid: { type: "string" },
        kind: { type: "string" },
        grant: { type: "string", items: "string" },
      },
    },
  },
  transcriptEvents: {
    "run.start": {
      desc: "Run 启动（含 lineage 与参数快照）",
      fields: {
        data: {
          type: "object",
          fields: {
            workflowName: { type: "string" },
            parentRunId: { type: "string", optional: true },
            params: { type: "record", optional: true },
            dynamicMode: { type: "string", optional: true, enum: ["conventional", "seedless"] },
            resumeFrom: { type: "string", optional: true },
            retryStepId: { type: "string", optional: true },
          },
        },
      },
    },
    "run.complete": {
      fields: { data: { type: "object", fields: { status: { type: "string", enum: ["completed"] } } } },
    },
    "run.fail": {
      computed: true,
      fields: { data: { type: "object", fields: { error: { type: "string" } } } },
    },
    "run.abort": {
      computed: true,
      fields: { data: { type: "object", fields: { error: { type: "string" } } } },
    },
    "dispatch.submit": {
      desc: "步骤派发（4.2 起带 model/provider 归因）",
      fields: { ...ATTR_FIELDS },
    },
    "dispatch.settle": {
      desc: "派发结算（归因取自派发时刻快照）",
      fields: {
        ...ATTR_FIELDS,
        data: {
          type: "object",
          fields: {
            status: { type: "string", enum: ["succeeded", "failed"] },
            error: { type: "string", optional: true },
          },
        },
      },
    },
    "llm.request": {
      computed: true,
      desc: "llm 步骤 LLM 调用前（组合 prompt 落盘供回放校验）",
      fields: { ...ATTR_FIELDS, dispatchId: { ...ATTR_FIELDS.dispatchId, optional: true }, data: { type: "object", fields: LLM_REQUEST_DATA } },
    },
    "llm.response": {
      computed: true,
      fields: { ...ATTR_FIELDS, dispatchId: { ...ATTR_FIELDS.dispatchId, optional: true }, data: { type: "object", fields: LLM_RESPONSE_DATA } },
    },
    "task.request": {
      computed: true,
      desc: "task 步骤（可带内核钩子）调用前",
      fields: { ...ATTR_FIELDS, dispatchId: { ...ATTR_FIELDS.dispatchId, optional: true }, data: { type: "object", fields: LLM_REQUEST_DATA } },
    },
    "task.response": {
      computed: true,
      fields: { ...ATTR_FIELDS, dispatchId: { ...ATTR_FIELDS.dispatchId, optional: true }, data: { type: "object", fields: LLM_RESPONSE_DATA } },
    },
    "awf.dispatch": {
      desc: "dispatch=awf-executor 步骤提交远端任务（本地中止/创建失败也记录）",
      fields: {
        ...ATTR_FIELDS,
        dispatchId: { ...ATTR_FIELDS.dispatchId, optional: true },
        data: {
          type: "object",
          fields: {
            taskId: { type: "string", optional: true, desc: "平台 executor task id（创建失败时缺省）" },
            externalRef: { type: "string", desc: "幂等键；缺 dispatchId 时不含 dispatch 段" },
            capability: { type: "string", optional: true },
            labels: { type: "record", optional: true, desc: "扁平 string→string；含 cap.<capability>=1" },
            deadlineSec: { type: "number", optional: true, desc: "远端 deadline（30–86400）" },
            status: { type: "string", desc: "done|failed|expired|cancelled|aborted|timeout|error|create-failed" },
          },
        },
      },
    },
    "awf.settle": {
      desc: "远端任务结算（终态映射 / 本地中止 / 超时）",
      fields: {
        ...ATTR_FIELDS,
        dispatchId: { ...ATTR_FIELDS.dispatchId, optional: true },
        data: {
          type: "object",
          fields: {
            taskId: { type: "string", optional: true },
            externalRef: { type: "string" },
            status: { type: "string", desc: "done|failed|expired|cancelled|aborted|timeout|error|create-failed" },
            attempts: { type: "number", desc: "GET 轮询次数" },
            claimedBy: { type: "string", optional: true, desc: "领取任务的执行器标识（平台返回时）" },
            truncated: { type: "boolean", optional: true, desc: "平台截断了 output（64KB）" },
            error: { type: "string", optional: true },
          },
        },
      },
    },
    "hook.deny": {
      computed: true,
      desc: "hook 链 deny 决策落盘",
      fields: {
        stepId: ATTR_FIELDS.stepId,
        dispatchId: { type: "string", optional: true },
        model: ATTR_FIELDS.model,
        provider: ATTR_FIELDS.provider,
        data: {
          type: "object",
          fields: {
            event: { type: "string", desc: "step.check / step.settle / gate.resolve / shared.merge" },
            decision: { type: "string", enum: ["deny"] },
            reason: { type: "string", optional: true },
            patchKeys: { type: "string", optional: true, items: "string" },
          },
        },
      },
    },
    "hook.apply": {
      computed: true,
      desc: "hook 链 modify 决策落盘",
      fields: {
        stepId: ATTR_FIELDS.stepId,
        dispatchId: { type: "string", optional: true },
        model: ATTR_FIELDS.model,
        provider: ATTR_FIELDS.provider,
        data: {
          type: "object",
          fields: {
            event: { type: "string" },
            decision: { type: "string", enum: ["modify"] },
            reason: { type: "string", optional: true },
            patchKeys: { type: "string", optional: true, items: "string" },
          },
        },
      },
    },
    "gate.resolve": {
      desc: "approval / collab join 门禁决议",
      fields: {
        stepId: ATTR_FIELDS.stepId,
        data: {
          type: "object",
          fields: {
            gateId: { type: "string" },
            decision: { type: "string", nullable: true },
            by: { type: "string", optional: true, enum: ["hook"] },
            reason: { type: "string", optional: true },
            kind: { type: "string", optional: true },
            peerJid: { type: "string", optional: true },
            passed: { type: "boolean", optional: true },
          },
        },
      },
    },
    "heal.start": {
      fields: {
        stepId: ATTR_FIELDS.stepId,
        data: { type: "object", fields: { error: { type: "string" } } },
      },
    },
    "heal.apply": {
      fields: { stepId: ATTR_FIELDS.stepId },
    },
    "heal.fail": {
      fields: {
        stepId: ATTR_FIELDS.stepId,
        data: { type: "object", fields: { error: { type: "string" } } },
      },
    },
    "supervisor.route": {
      desc: "监督者路由决策（4.3 起带 effort 档位与理由）",
      fields: {
        data: {
          type: "object",
          fields: {
            tier: { type: "string", enum: ["easy", "standard", "hard"] },
            via: { type: "string" },
            provider: { type: "string", nullable: true },
            model: { type: "string", nullable: true },
            capability: { type: "string", nullable: true },
            effort: { type: "string", optional: true, enum: ["low", "medium", "high"], desc: "tier→VAS effort 五档映射（easy→low / standard→medium / hard→high）" },
            reason: { type: "string", optional: true, desc: "打档理由（可解释）" },
          },
        },
      },
    },
    "supervisor.gate": {
      fields: {
        data: {
          type: "object",
          fields: {
            gateId: { type: "string" },
            rationale: { type: "string", optional: true },
          },
        },
      },
    },
    "supervisor.gate.resolve": {
      fields: {
        data: {
          type: "object",
          fields: {
            gateId: { type: "string" },
            decision: { type: "string", nullable: true },
            applied: { type: "boolean" },
          },
        },
      },
    },
    "supervisor.patch": {
      fields: {
        data: {
          type: "object",
          fields: {
            rationale: { type: "string", optional: true },
            stepIds: { type: "string", items: "string" },
            diff: { type: "object", optional: true, ref: "WorkflowPatchDiff" },
          },
        },
      },
    },
    "review.task.seed": {
      desc: "无种子运行时注入的评审 task 种子",
      fields: {
        data: {
          type: "object",
          fields: {
            kernel: { type: "string", nullable: true },
            model: { type: "string", nullable: true },
            stepId: { type: "string" },
          },
        },
      },
    },
    "collab.peer.bound": {
      fields: {
        stepId: ATTR_FIELDS.stepId,
        data: {
          type: "object",
          fields: {
            loopId: { type: "string" },
            slot: { type: "string" },
            jid: { type: "string" },
            kind: { type: "string" },
            open: { type: "boolean" },
          },
        },
      },
    },
    "budget.exceeded": {
      desc: "settle 边界预算超限，转 awaiting_input（派发暂停，等用户决议）",
      fields: {
        stepId: ATTR_FIELDS.stepId,
        dispatchId: { type: "string", optional: true },
        model: ATTR_FIELDS.model,
        provider: ATTR_FIELDS.provider,
        data: {
          type: "object",
          fields: {
            used: { type: "object", ref: "BudgetUsage" },
            limits: { type: "record", desc: "spec.budget 上限（maxTokens/maxCost）" },
            over: { type: "object", items: "BudgetOver", desc: "全部触顶维度" },
          },
        },
      },
    },
    "budget.resolved": {
      desc: "预算门决议（continue=本次放行；abort=中止 Run）",
      fields: {
        data: {
          type: "object",
          fields: {
            used: { type: "object", ref: "BudgetUsage" },
            limits: { type: "record" },
            decision: { type: "string", nullable: true },
            waived: { type: "boolean", desc: "true = 本次运行不再受预算限制" },
          },
        },
      },
    },
  },
};
