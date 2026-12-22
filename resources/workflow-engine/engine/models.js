/**
 * Workflow Engine Models
 * TypeScript rewrite of workflow-wise engine/models.py
 */
// ============================================================================
// Enums
// ============================================================================
export var WorkflowStatus;
(function (WorkflowStatus) {
    WorkflowStatus["Draft"] = "draft";
    WorkflowStatus["Proposed"] = "proposed";
    WorkflowStatus["Reviewing"] = "reviewing";
    WorkflowStatus["Approved"] = "approved";
    WorkflowStatus["Running"] = "running";
    WorkflowStatus["Completed"] = "completed";
    WorkflowStatus["Failed"] = "failed";
    WorkflowStatus["Aborted"] = "aborted";
    WorkflowStatus["Rejected"] = "rejected";
})(WorkflowStatus || (WorkflowStatus = {}));
export var TaskStatus;
(function (TaskStatus) {
    TaskStatus["Pending"] = "pending";
    TaskStatus["InProgress"] = "in_progress";
    TaskStatus["Completed"] = "completed";
    TaskStatus["Failed"] = "failed";
    TaskStatus["Skipped"] = "skipped";
    /** 活图 supersede：输出保留，不再参与调度 */
    TaskStatus["Superseded"] = "superseded";
})(TaskStatus || (TaskStatus = {}));
export var DispatchStatus;
(function (DispatchStatus) {
    DispatchStatus["Queued"] = "queued";
    DispatchStatus["Running"] = "running";
    DispatchStatus["Succeeded"] = "succeeded";
    DispatchStatus["Failed"] = "failed";
})(DispatchStatus || (DispatchStatus = {}));
export var StepType;
(function (StepType) {
    StepType["Script"] = "script";
    StepType["Task"] = "task";
    StepType["LLM"] = "llm";
    StepType["Approval"] = "approval";
    StepType["SubWorkflow"] = "sub_workflow";
    StepType["CollabPeer"] = "collab_peer";
    StepType["Use"] = "use";
    StepType["DocEdit"] = "doc_edit";
    StepType["Knowledge"] = "knowledge";
})(StepType || (StepType = {}));
export var TriggerType;
(function (TriggerType) {
    TriggerType["Manual"] = "manual";
    TriggerType["Cron"] = "cron";
    TriggerType["Event"] = "event";
})(TriggerType || (TriggerType = {}));
/** `knowledge` 步骤可声明的检索层；`remote` 保留但 Host 侧 fail-closed。 */
export const KNOWLEDGE_SCOPES = ['project', 'global', 'team', 'remote', 'all'];
export const ON_FAILURE_POLICIES = [
    'fail',
    'skip',
    'compensate',
    'heal',
];
export function isOnFailurePolicy(value) {
    return ON_FAILURE_POLICIES.includes(value);
}
/** Current on-disk Run JSON schema version written by this package. */
export const RUN_SCHEMA_VERSION = 1;
/** Canonical workflow document version accepted by the parser. */
export const WORKFLOW_API_VERSION = 'workflow-wise/v1';

/**
 * `spec.grants[].onMissing` —— 资源缺失/未授权时的降级策略。
 * `deny`（默认）= 阻断启动；`skip` = 跳过该步骤并告警；`require-approval` = 转人工确认。
 */
export const GRANT_ON_MISSING = ['deny', 'skip', 'require-approval'];
/** Legacy aliases normalized to {@link WORKFLOW_API_VERSION}. */
export const WORKFLOW_API_VERSION_ALIASES = ['wfwise.io/v1'];
// ============================================================================
// DSL Parser
// ============================================================================
function stepFieldError(id, field, expected) {
    return new Error(`Step "${id}" field "${field}" must be ${expected}`);
}
function optionalString(raw, id, field) {
    const value = raw[field];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'string')
        throw stepFieldError(id, field, 'a string');
    return value;
}
function optionalNonNegNumber(raw, id, field) {
    const value = raw[field];
    if (value === undefined)
        return undefined;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw stepFieldError(id, field, 'a non-negative number');
    }
    return value;
}
function optionalStringArray(raw, id, field) {
    const value = raw[field];
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
        throw stepFieldError(id, field, 'an array of strings');
    }
    return value;
}
function optionalStringRecord(raw, id, field) {
    const value = raw[field];
    if (value === undefined)
        return undefined;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw stepFieldError(id, field, 'a string mapping');
    }
    for (const [key, item] of Object.entries(value)) {
        if (typeof item !== 'string') {
            throw stepFieldError(id, `${field}.${key}`, 'a string');
        }
    }
    return value;
}
/** Narrow a raw YAML step object to a typed {@link Step}, failing loudly on wrong field types. */
function normalizeStep(raw) {
    const id = raw.id;
    const step = {
        id,
        type: raw.type,
    };
    const deps = optionalStringArray(raw, id, 'deps');
    if (deps)
        step.deps = deps;
    const retries = optionalNonNegNumber(raw, id, 'retries');
    if (retries !== undefined)
        step.retries = retries;
    // use 步骤：资源 URI + 动作 + 参数（原样保留，校验交给 validateWorkflow）
    if (raw.type === 'use') {
        if (typeof raw.resource !== 'string' || !raw.resource.trim())
            throw stepFieldError(id, 'resource', 'use steps require "resource"');
        step.resource = raw.resource.trim();
        if (raw.action !== undefined) {
            if (raw.action !== 'discover' && raw.action !== 'invoke')
                throw stepFieldError(id, 'action', 'use action must be discover or invoke');
            step.action = raw.action;
        }
        if (raw.with !== undefined) {
            if (typeof raw.with !== 'object' || raw.with === null || Array.isArray(raw.with))
                throw stepFieldError(id, 'with', 'use steps require "with" to be an object');
            step.with = raw.with;
        }
    }
    // knowledge 步骤：只读知识库检索（query 支持 {{ }} / $step.output 变量替换）
    if (raw.type === 'knowledge') {
        const query = optionalString(raw, id, 'query');
        if (query !== undefined)
            step.query = query;
        const scope = raw.scope;
        if (scope !== undefined) {
            if (typeof scope === 'string') {
                step.scope = scope;
            }
            else if (Array.isArray(scope) && scope.length > 0 && scope.every((item) => typeof item === 'string')) {
                step.scope = scope;
            }
            else {
                throw stepFieldError(id, 'scope', 'a string or a non-empty array of strings');
            }
        }
        const limit = optionalNonNegNumber(raw, id, 'limit');
        if (limit !== undefined)
            step.limit = limit;
        const tags = optionalStringArray(raw, id, 'tags');
        if (tags)
            step.tags = tags;
    }
    // 跨机器执行：dispatch=awf-executor（仅 llm/task；缺省 local）
    const dispatch = optionalString(raw, id, 'dispatch');
    if (dispatch !== undefined) {
        const normalized = dispatch.trim();
        if (normalized !== 'local' && normalized !== 'awf-executor') {
            throw stepFieldError(id, 'dispatch', 'local or awf-executor');
        }
        step.dispatch = normalized;
    }
    // 期 4：workspace=isolated 由壳为每个并行 llm/task 步分配独立工作树。
    // shared（缺省）沿用运行 cwd；script/use/knowledge 等无文件树语义，只接受 shared。
    if (raw.workspace !== undefined) {
        if (raw.workspace !== 'shared' && raw.workspace !== 'isolated') {
            throw stepFieldError(id, 'workspace', 'shared or isolated');
        }
        if (raw.workspace === 'isolated' && raw.type !== 'llm' && raw.type !== 'task') {
            throw stepFieldError(id, 'workspace', 'isolated is only supported on llm/task steps');
        }
        step.workspace = raw.workspace;
    }
    if (raw.dispatch_options !== undefined) {
        const opts = raw.dispatch_options;
        if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) {
            throw stepFieldError(id, 'dispatch_options', 'an object');
        }
        const parsed = {};
        if (opts.labels !== undefined) {
            if (opts.labels === null || typeof opts.labels !== 'object' || Array.isArray(opts.labels)) {
                throw stepFieldError(id, 'dispatch_options.labels', 'a string mapping');
            }
            for (const [key, value] of Object.entries(opts.labels)) {
                if (typeof value !== 'string') {
                    throw stepFieldError(id, `dispatch_options.labels.${key}`, 'a string');
                }
            }
            parsed.labels = opts.labels;
        }
        if (opts.deadline_sec !== undefined) {
            if (typeof opts.deadline_sec !== 'number' || !Number.isFinite(opts.deadline_sec)) {
                throw stepFieldError(id, 'dispatch_options.deadline_sec', 'a number');
            }
            parsed.deadline_sec = opts.deadline_sec;
        }
        if (opts.permission_policy !== undefined) {
            if (typeof opts.permission_policy !== 'string') {
                throw stepFieldError(id, 'dispatch_options.permission_policy', 'a string');
            }
            parsed.permission_policy = opts.permission_policy;
        }
        step.dispatch_options = parsed;
    }
    const onFailure = raw.on_failure;
    if (onFailure !== undefined) {
        if (!isOnFailurePolicy(onFailure)) {
            throw stepFieldError(id, 'on_failure', 'fail, skip, compensate, or heal');
        }
        step.on_failure = onFailure;
    }
    const compensation = raw.compensation;
    if (compensation !== undefined) {
        if (compensation === null || typeof compensation !== 'object' || Array.isArray(compensation)) {
            throw stepFieldError(id, 'compensation', 'an object with "run"');
        }
        const comp = compensation;
        const compRun = comp.run;
        if (typeof compRun !== 'string') {
            throw stepFieldError(id, 'compensation.run', 'a string');
        }
        const compEnv = comp.env === undefined
            ? undefined
            : (() => {
                if (comp.env === null || typeof comp.env !== 'object' || Array.isArray(comp.env)) {
                    throw stepFieldError(id, 'compensation.env', 'a string mapping');
                }
                for (const [key, item] of Object.entries(comp.env)) {
                    if (typeof item !== 'string') {
                        throw stepFieldError(id, `compensation.env.${key}`, 'a string');
                    }
                }
                return comp.env;
            })();
        step.compensation = { run: compRun, ...(compEnv ? { env: compEnv } : {}) };
    }
    const run = optionalString(raw, id, 'run');
    if (run !== undefined)
        step.run = run;
    const env = optionalStringRecord(raw, id, 'env');
    if (env)
        step.env = env;
    const timeout = optionalNonNegNumber(raw, id, 'timeout');
    if (timeout !== undefined)
        step.timeout = timeout;
    const inputs = raw.inputs;
    if (inputs !== undefined) {
        if (inputs === null || typeof inputs !== 'object' || Array.isArray(inputs)) {
            throw stepFieldError(id, 'inputs', 'an object');
        }
        step.inputs = inputs;
    }
    const outputs = optionalStringArray(raw, id, 'outputs');
    if (outputs)
        step.outputs = outputs;
    const acceptance = optionalStringArray(raw, id, 'acceptance');
    if (acceptance)
        step.acceptance = acceptance;
    const harness = optionalString(raw, id, 'harness');
    if (harness !== undefined)
        step.harness = harness;
    const role = optionalString(raw, id, 'role');
    if (role !== undefined)
        step.role = role;
    const capability = optionalString(raw, id, 'capability');
    if (capability !== undefined)
        step.capability = capability;
    // nr0f：domain×difficulty×role 路由三元组（resolveStepRoute 透传给 pickRoute）
    const domain = optionalString(raw, id, 'domain');
    if (domain !== undefined)
        step.domain = domain;
    const difficulty = optionalString(raw, id, 'difficulty');
    if (difficulty !== undefined)
        step.difficulty = difficulty;
    const prompt = optionalString(raw, id, 'prompt');
    if (prompt !== undefined)
        step.prompt = prompt;
    const model = optionalString(raw, id, 'model');
    if (model !== undefined)
        step.model = model;
    // task 步骤的 ephemeral 权限策略：缺省 auto；readonly 仅放行读类工具。
    const permissionPolicy = raw.permissionPolicy;
    if (permissionPolicy !== undefined) {
        if (permissionPolicy !== 'auto' && permissionPolicy !== 'readonly') {
            throw stepFieldError(id, 'permissionPolicy', 'auto or readonly');
        }
        step.permissionPolicy = permissionPolicy;
    }
    const maxTokens = optionalNonNegNumber(raw, id, 'maxTokens');
    if (maxTokens !== undefined)
        step.maxTokens = maxTokens;
    const question = optionalString(raw, id, 'question');
    if (question !== undefined)
        step.question = question;
    const options = optionalStringArray(raw, id, 'options');
    if (options)
        step.options = options;
    const pass = optionalStringArray(raw, id, 'pass');
    if (pass)
        step.pass = pass;
    const ref = optionalString(raw, id, 'ref');
    if (ref !== undefined)
        step.ref = ref;
    if (raw.unify_output !== undefined) {
        if (typeof raw.unify_output !== 'boolean') {
            throw stepFieldError(id, 'unify_output', 'a boolean');
        }
        if (raw.unify_output)
            step.unify_output = true;
    }
    const peer = raw.peer;
    if (peer !== undefined) {
        if (peer === null || typeof peer !== 'object' || Array.isArray(peer)) {
            throw stepFieldError(id, 'peer', 'an object');
        }
        const peerRaw = peer;
        const kind = peerRaw.kind;
        if (kind !== undefined) {
            if (typeof kind !== 'string') {
                throw stepFieldError(id, 'peer.kind', 'a string');
            }
            if (kind !== 'session' && kind !== 'agent' && kind !== 'workflow') {
                throw stepFieldError(id, 'peer.kind', 'session, agent, or workflow');
            }
        }
        const jid = typeof peerRaw.jid === 'string' ? peerRaw.jid : undefined;
        if (peerRaw.jid !== undefined && jid === undefined) {
            throw stepFieldError(id, 'peer.jid', 'a string');
        }
        const role = typeof peerRaw.role === 'string' ? peerRaw.role : undefined;
        if (peerRaw.role !== undefined && role === undefined) {
            throw stepFieldError(id, 'peer.role', 'a string');
        }
        const goals = peerRaw.goals;
        if (goals !== undefined) {
            if (!Array.isArray(goals) || goals.some((item) => typeof item !== 'string')) {
                throw stepFieldError(id, 'peer.goals', 'an array of strings');
            }
        }
        const grant = peerRaw.grant;
        if (grant !== undefined) {
            if (!Array.isArray(grant) || grant.some((item) => typeof item !== 'string')) {
                throw stepFieldError(id, 'peer.grant', 'an array of strings');
            }
        }
        const slot = typeof peerRaw.slot === 'string' ? peerRaw.slot : undefined;
        if (peerRaw.slot !== undefined && slot === undefined) {
            throw stepFieldError(id, 'peer.slot', 'a string');
        }
        const quorum = peerRaw.quorum;
        if (quorum !== undefined) {
            if (typeof quorum !== 'number' || !Number.isFinite(quorum) || quorum < 0) {
                throw stepFieldError(id, 'peer.quorum', 'a non-negative number');
            }
        }
        const heartbeatMs = peerRaw.heartbeatMs;
        if (heartbeatMs !== undefined) {
            if (typeof heartbeatMs !== 'number' || !Number.isFinite(heartbeatMs) || heartbeatMs < 0) {
                throw stepFieldError(id, 'peer.heartbeatMs', 'a non-negative number');
            }
        }
        const offlineGraceMs = peerRaw.offlineGraceMs;
        if (offlineGraceMs !== undefined) {
            if (typeof offlineGraceMs !== 'number' || !Number.isFinite(offlineGraceMs) || offlineGraceMs < 0) {
                throw stepFieldError(id, 'peer.offlineGraceMs', 'a non-negative number');
            }
        }
        const rejoin = peerRaw.rejoin;
        if (rejoin !== undefined) {
            if (rejoin !== 'resume' && rejoin !== 'replace' && rejoin !== 'reject') {
                throw stepFieldError(id, 'peer.rejoin', 'resume, replace, or reject');
            }
        }
        const open = peerRaw.open;
        if (open !== undefined && typeof open !== 'boolean') {
            throw stepFieldError(id, 'peer.open', 'a boolean');
        }
        step.peer = {
            ...(kind !== undefined ? { kind: kind } : {}),
            ...(jid !== undefined ? { jid } : {}),
            ...(role !== undefined ? { role } : {}),
            ...(Array.isArray(goals) ? { goals: goals } : {}),
            ...(Array.isArray(grant) ? { grant: grant } : {}),
            ...(open !== undefined ? { open } : {}),
            ...(slot !== undefined ? { slot } : {}),
            ...(typeof quorum === 'number' ? { quorum } : {}),
            ...(typeof heartbeatMs === 'number' ? { heartbeatMs } : {}),
            ...(typeof offlineGraceMs === 'number' ? { offlineGraceMs } : {}),
            ...(rejoin !== undefined ? { rejoin: rejoin } : {}),
        };
    }
    if (raw.ui !== undefined) {
        if (raw.ui === null || typeof raw.ui !== 'object' || Array.isArray(raw.ui)) {
            throw stepFieldError(id, 'ui', 'an object with numeric x/y');
        }
        const ui = raw.ui;
        if (typeof ui.x === 'number' && typeof ui.y === 'number') {
            step.ui = { x: ui.x, y: ui.y };
        }
        else {
            throw stepFieldError(id, 'ui', 'an object with numeric x/y');
        }
    }
    return step;
}
export async function parseWorkflow(content) {
    // Dynamic import for YAML parsing (ESM compatible)
    const yaml = await import('js-yaml');
    const doc = yaml.default.load(content);
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
        throw new Error('Workflow document must be a YAML mapping');
    }
    const root = doc;
    // Validate apiVersion (accept legacy alias used by early examples/UI)
    const apiVersion = typeof root.apiVersion === 'string' ? root.apiVersion : '';
    const normalizedApiVersion = WORKFLOW_API_VERSION_ALIASES.includes(apiVersion)
        ? WORKFLOW_API_VERSION
        : apiVersion;
    if (normalizedApiVersion !== WORKFLOW_API_VERSION) {
        throw new Error(`Unsupported apiVersion: ${root.apiVersion}`);
    }
    // Validate kind
    if (root.kind !== 'Workflow') {
        throw new Error(`Unsupported kind: ${root.kind}`);
    }
    // Parse metadata
    if (!root.metadata || typeof root.metadata !== 'object') {
        throw new Error('metadata is required');
    }
    const meta = root.metadata;
    if (typeof meta.name !== 'string') {
        throw new Error('metadata.name is required and must be a string');
    }
    const uid = typeof meta.uid === 'string' && meta.uid.trim()
        ? meta.uid.trim()
        : undefined;
    // Parse spec
    if (!root.spec || typeof root.spec !== 'object') {
        throw new Error('spec is required');
    }
    const spec = root.spec;
    if (!Array.isArray(spec.steps)) {
        throw new Error('spec.steps must be an array');
    }
    const labelsPeek = (meta.labels && typeof meta.labels === 'object') ? meta.labels : {};
    const dynamicPeek = (spec.dynamic && typeof spec.dynamic === 'object') ? spec.dynamic : {};
    const supervisorPeek = (spec.supervisor && typeof spec.supervisor === 'object') ? spec.supervisor : {};
    // 空图仅认显式无种子 knobs（与产品「常规 | 无种子」对齐；监督者启用≠无种子）
    const supervisorSeedless = supervisorPeek.seedless === true || supervisorPeek.seedless === 'true';
    const allowEmpty = labelsPeek['vas-dynamic'] === 'seedless' || labelsPeek['vas-dynamic'] === true
        || dynamicPeek.mode === 'seedless' || dynamicPeek.seedless === true
        || supervisorSeedless;
    if (spec.steps.length === 0 && !allowEmpty) {
        const supervisorOn = labelsPeek['vas-supervisor'] === 'on' || labelsPeek['vas-supervisor'] === true
            || supervisorPeek.enabled === true || supervisorPeek.enabled === 'true';
        throw new Error(supervisorOn
            ? 'spec.steps is empty: supervisor-on alone is not seedless; set vas-dynamic=seedless (or dynamic.mode / supervisor.seedless), or add steps'
            : 'spec.steps must be a non-empty array (or enable seedless dynamic: vas-dynamic=seedless)');
    }
    // Parse steps
    const steps = spec.steps.map((raw) => {
        if (typeof raw.id !== 'string') {
            throw new Error('Each step must have an "id" string');
        }
        if (typeof raw.type !== 'string') {
            throw new Error(`Step "${raw.id}" must have a "type" string`);
        }
        if (!Object.values(StepType).includes(raw.type)) {
            throw new Error(`Step "${raw.id}" has invalid type: ${raw.type}`);
        }
        return normalizeStep(raw);
    });
    // 工作流 hook 链：形状校验 + 裁剪；空数组不落盘
    const hooks = sanitizeWorkflowHooks(spec.hooks);
    // per-run 成本预算：sanitize 风格（非法字段静默丢弃）；全非法则整体不落
    const budget = sanitizeWorkflowBudget(spec.budget);
    // Build Workflow object
    const workflow = {
        apiVersion: normalizedApiVersion,
        kind: root.kind,
        metadata: {
            name: meta.name,
            ...(uid ? { uid } : {}),
            ...(typeof meta.title === 'string' ? { title: meta.title } : {}),
            ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
            ...(typeof meta.version === 'string' ? { version: meta.version } : {}),
            ...(meta.labels && typeof meta.labels === 'object' ? { labels: meta.labels } : {}),
            ...(Array.isArray(meta.requires)
                ? { requires: meta.requires.filter((r) => typeof r === 'string') }
                : {}),
        },
        spec: {
            ...(spec.trigger && typeof spec.trigger === 'object' ? { trigger: spec.trigger } : {}),
            ...(typeof spec.max_concurrency === 'number' ? { max_concurrency: spec.max_concurrency } : {}),
            ...(Array.isArray(spec.resources) ? { resources: spec.resources } : {}),
            ...(Array.isArray(spec.grants) ? { grants: spec.grants } : {}),
            ...(spec.supervisor && typeof spec.supervisor === 'object' ? { supervisor: spec.supervisor } : {}),
            ...(spec.dynamic && typeof spec.dynamic === 'object' ? { dynamic: spec.dynamic } : {}),
            ...(hooks.length > 0 ? { hooks } : {}),
            ...(budget ? { budget } : {}),
            steps,
        },
    };
    return workflow;
}
/** Serialize a workflow document to canonical YAML. */
export async function serializeWorkflow(workflow) {
    const yaml = await import('js-yaml');
    const doc = {
        ...workflow,
        apiVersion: WORKFLOW_API_VERSION,
        kind: 'Workflow',
    };
    return yaml.default.dump(doc, { lineWidth: 100, noRefs: true });
}
/**
 * `spec.grants[]` —— 工作流声明「我需要哪些资源」。
 *
 * 语义边界（**安全硬约束，改动前先读**）：grants 是**需求声明**，不是**授权请求**。
 * 引擎与判定层都**不会**因为某条 grant 而授予权限 —— 实际授权来自
 * builtin/global/project/session 分层（`src/shared/resource-grants.ts`）。
 * grants 只被 preflight 拿去比对，报 `grant_missing` / `resource_missing`。
 * 因此本处只校验**语法**，不碰任何授权判定。
 *
 * @param {unknown} workflow
 * @returns {{ ok: boolean, grants: object[], errors: object[] }}
 */
export function validateWorkflowGrants(workflow) {
    const errors = [];
    const grants = [];
    const raw = workflow?.spec?.grants;
    if (raw === undefined || raw === null)
        return { ok: true, grants, errors };
    if (!Array.isArray(raw)) {
        errors.push({
            path: 'spec.grants',
            message: 'spec.grants must be an array',
            severity: 'error',
            code: 'grant_malformed',
        });
        return { ok: false, grants, errors };
    }
    if (raw.length > 64) {
        errors.push({
            path: 'spec.grants',
            message: 'spec.grants must have at most 64 entries',
            severity: 'error',
            code: 'grant_malformed',
        });
        return { ok: false, grants, errors };
    }
    raw.forEach((entry, i) => {
        const at = `spec.grants[${i}]`;
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            errors.push({
                path: at,
                message: 'Each grant must be an object',
                severity: 'error',
                code: 'grant_malformed',
            });
            return;
        }
        const bad = (message) => errors.push({ path: at, message, severity: 'error', code: 'grant_malformed' });
        if (typeof entry.resource !== 'string' || !entry.resource.trim()) {
            bad('grant.resource must be a non-empty string');
            return;
        }
        if (entry.resource.length > 256)
            bad('grant.resource must be <= 256 chars');
        if (entry.reason !== undefined && typeof entry.reason !== 'string')
            bad('grant.reason must be a string');
        if (entry.ops !== undefined) {
            if (!Array.isArray(entry.ops) || entry.ops.some((o) => typeof o !== 'string' || !o.trim()))
                bad('grant.ops must be an array of non-empty strings');
        }
        if (entry.maxCalls !== undefined && (typeof entry.maxCalls !== 'number' || !Number.isInteger(entry.maxCalls) || entry.maxCalls < 1))
            bad('grant.maxCalls must be a positive integer');
        if (entry.distance !== undefined && entry.distance !== 'local' && entry.distance !== 'remote')
            bad('grant.distance must be "local" or "remote"');
        if (entry.trust !== undefined && entry.trust !== 'signed')
            bad('grant.trust must be "signed"');
        if (entry.onMissing !== undefined && !GRANT_ON_MISSING.includes(entry.onMissing))
            bad(`grant.onMissing must be one of ${GRANT_ON_MISSING.join(', ')}`);
        grants.push({ ...entry });
    });
    return { ok: errors.length === 0, grants, errors };
}

/**
 * `spec.hooks[]` —— 工作流引擎可拦截点。
 *
 * 事件面：step.check（派发前 deny/改参数）、step.settle（结算前 deny/改写结果）、
 * gate.resolve（决议前，可自动决议）、shared.merge（黑板合并前，可改写 patch）。
 * 执行复用壳层 hooks runner 协议（`resources/hook-runner.mjs` 哨兵行决策）；
 * 程序白名单与失败策略在 runner 侧执行，此处只做形状校验（非法条目静默丢弃）。
 */
export const WORKFLOW_HOOK_EVENTS = ['step.check', 'step.settle', 'gate.resolve', 'shared.merge'];

/**
 * `spec.budget` —— 单次 Run 的成本预算。
 *
 * 形状：{ maxTokens?, maxCost? }，两者皆可选但至少一项合法才保留。
 * 计量口径（壳层 workflow-agent 执行）：tokens 为 prompt/产出的本地估算（非计费依据），
 * cost 为 settle 结果上报的 cost 累计。超限 → 转 awaiting_input 等用户决议，不静默失败。
 * 与 sanitizeWorkflowHooks 同风格：非法字段静默丢弃，不阻断解析。
 */
export function sanitizeWorkflowBudget(raw) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
        return undefined;
    const read = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
    const maxTokens = read(raw.maxTokens);
    const maxCost = read(raw.maxCost);
    if (maxTokens === undefined && maxCost === undefined)
        return undefined;
    return {
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        ...(maxCost !== undefined ? { maxCost } : {}),
    };
}

/** 校验并裁剪 workflow hooks 配置（sanitize；与壳层 sanitizeHooks 同风格）。 */
export function sanitizeWorkflowHooks(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object' || Array.isArray(item))
            continue;
        const r = item;
        // event：字面量或单段 `*` 通配（如 `step.*`）；未知事件永不命中拦截点
        if (typeof r.event !== 'string' || !/^[a-z.*]+$/.test(r.event) || r.event.length > 40)
            continue;
        if (typeof r.program !== 'string' || !r.program.trim() || r.program.length > 64)
            continue;
        if (!Array.isArray(r.args) || r.args.some((a) => typeof a !== 'string') || r.args.length > 16)
            continue;
        const hook = {
            event: r.event,
            program: r.program.trim(),
            args: r.args.map((a) => a.slice(0, 500)),
            enabled: r.enabled !== false,
        };
        if (r.onError === 'fail-open' || r.onError === 'fail-closed')
            hook.onError = r.onError;
        if (typeof r.tier === 'string' && r.tier.trim())
            hook.tier = r.tier.trim().slice(0, 40);
        out.push(hook);
        if (out.length >= 32)
            break;
    }
    return out;
}

/** Local engine capability set — the preflight source for requires gating. */
export function engineCapabilities() {
    return {
        dslVersion: WORKFLOW_API_VERSION,
        stepTypes: Object.values(StepType),
        features: [
            'gate',
            'compensation',
            'heal',
            'sub_workflow',
            'triggers',
            'collab',
            'resourceUse',
            'knowledgeRetrieval',
            'awfDispatch',
            'livePatch',
            'seedlessDynamic',
            'hooks',
            'budget',
            'workspaceIsolated',
        ],
    };
}

/**
 * 无种子 / 活图：允许空 steps，由监督者生长。
 * 仅显式 knobs（labels.vas-dynamic / spec.dynamic / supervisor.seedless）；
 * 监督者启用 + 空图不再隐含无种子（否则产品「常规」无法拒绝空图）。
 */
export function isSeedlessWorkflow(workflow) {
    const labels = workflow?.metadata?.labels ?? {};
    if (labels['vas-dynamic'] === 'seedless' || labels['vas-dynamic'] === true)
        return true;
    const dynamic = workflow?.spec?.dynamic;
    if (dynamic && (dynamic.mode === 'seedless' || dynamic.seedless === true))
        return true;
    const sup = workflow?.spec?.supervisor;
    if (sup && (sup.seedless === true || sup.seedless === 'true'))
        return true;
    return false;
}
export function validateWorkflow(workflow) {
    const errors = [];
    const stepIds = new Set();
    const order = [];
    // Check metadata
    if (!workflow.metadata?.name) {
        errors.push({ path: 'metadata.name', message: 'Name is required', severity: 'error' });
    }
    else if (!/^[a-z0-9-]+$/.test(workflow.metadata.name)) {
        errors.push({ path: 'metadata.name', message: 'Name must be [a-z0-9-]+', severity: 'error' });
    }
    else if (workflow.metadata.name.length > 63) {
        errors.push({ path: 'metadata.name', message: 'Name must be <= 63 chars', severity: 'error' });
    }
    // Capability negotiation: requires must be satisfiable by this engine.
    // Unknown capabilities fail loudly (capability_missing) — never silently skip.
    const available = engineCapabilities();
    for (const cap of workflow.metadata?.requires ?? []) {
        if (!available.stepTypes.includes(cap) && !available.features.includes(cap)) {
            errors.push({
                path: 'metadata.requires',
                message: `Capability not available on this engine: ${cap} (platform-only types may still sync to AWF; see workflow_capabilities / the AWF /api/dsl/capabilities endpoint)`,
                severity: 'error',
                code: 'capability_missing',
            });
        }
    }
    // Resource declarations: only `concurrency` is enforced today.
    // Anything else is accepted for forward compatibility but has no runtime effect.
    for (const resource of workflow.spec.resources ?? []) {
        const isConcurrency = resource.name === 'concurrency' || resource.type === 'concurrency';
        if (!isConcurrency) {
            errors.push({
                path: 'spec.resources',
                message: `Resource "${resource.name ?? resource.type ?? '?'}" is declared but not enforced (only "concurrency" is implemented)`,
                severity: 'warning',
                code: 'resource_unenforced',
            });
        }
        else if (resource.limit !== undefined && (typeof resource.limit !== 'number' || !Number.isFinite(resource.limit) || resource.limit < 1)) {
            errors.push({
                path: 'spec.resources',
                message: `Resource "${resource.name ?? resource.type}" limit must be a positive number`,
                severity: 'error',
            });
        }
    }
    // Resource grants（需求声明；授权不在此处判定 —— 见 validateWorkflowGrants 注释）
    errors.push(...validateWorkflowGrants(workflow).errors);
    // Check steps（seedless 允许空图，由监督者生长）
    if (!workflow.spec?.steps || !Array.isArray(workflow.spec.steps)) {
        errors.push({ path: 'spec.steps', message: 'spec.steps must be an array', severity: 'error' });
        return { ok: false, errors, order };
    }
    if (workflow.spec.steps.length === 0) {
        if (isSeedlessWorkflow(workflow)) {
            errors.push({
                path: 'spec.steps',
                message: 'Empty steps (seedless); supervisor will grow the graph',
                severity: 'warning',
                code: 'seedless_empty',
            });
            return { ok: errors.every((error) => error.severity !== 'error'), errors, order };
        }
        const labels = (workflow.metadata?.labels && typeof workflow.metadata.labels === 'object')
            ? workflow.metadata.labels
            : {};
        const sup = (workflow.spec?.supervisor && typeof workflow.spec.supervisor === 'object')
            ? workflow.spec.supervisor
            : {};
        const supervisorOn = labels['vas-supervisor'] === 'on' || labels['vas-supervisor'] === true
            || sup.enabled === true || sup.enabled === 'true';
        errors.push({
            path: 'spec.steps',
            message: supervisorOn
                ? 'At least one step is required (supervisor-on alone is not seedless; use seedless knobs or UI「无种子动态图」)'
                : 'At least one step is required (or switch to seedless dynamic)',
            severity: 'error',
            code: 'conventional_empty',
        });
        return { ok: errors.every((error) => error.severity !== 'error'), errors, order };
    }
    // Check for duplicate step IDs
    for (const step of workflow.spec.steps) {
        if (stepIds.has(step.id)) {
            errors.push({ path: `spec.steps.${step.id}`, message: 'Duplicate step ID', severity: 'error' });
        }
        stepIds.add(step.id);
    }
    // Check dependencies exist and detect cycles (Kahn's algorithm)
    const inDegree = new Map();
    const adj = new Map();
    for (const step of workflow.spec.steps) {
        inDegree.set(step.id, 0);
        adj.set(step.id, []);
    }
    for (const step of workflow.spec.steps) {
        for (const dep of step.deps ?? []) {
            if (!stepIds.has(dep)) {
                errors.push({
                    path: `spec.steps.${step.id}.deps`,
                    message: `Dependency "${dep}" not found`,
                    severity: 'error',
                });
            }
            else {
                adj.get(dep).push(step.id);
                inDegree.set(step.id, (inDegree.get(step.id) ?? 0) + 1);
            }
        }
    }
    // Kahn's algorithm for topological sort
    const queue = [];
    for (const [id, degree] of inDegree) {
        if (degree === 0)
            queue.push(id);
    }
    while (queue.length > 0) {
        const id = queue.shift();
        order.push(id);
        for (const next of adj.get(id) ?? []) {
            const newDegree = (inDegree.get(next) ?? 1) - 1;
            inDegree.set(next, newDegree);
            if (newDegree === 0)
                queue.push(next);
        }
    }
    // Check for cycles
    if (order.length !== stepIds.size) {
        errors.push({ path: 'spec.steps', message: 'Workflow contains a cycle', severity: 'error' });
    }
    // Validate each step
    for (const step of workflow.spec.steps) {
        validateStep(step, errors);
    }
    return { ok: errors.every((error) => error.severity !== 'error'), errors, order };
}
function validateStep(step, errors) {
    const path = `spec.steps.${step.id}`;
    // Validate step ID
    if (!/^[a-z0-9-]+$/.test(step.id)) {
        errors.push({ path, message: 'Step ID must be [a-z0-9-]+', severity: 'error' });
    }
    // Validate step type
    if (!Object.values(StepType).includes(step.type)) {
        errors.push({ path: `${path}.type`, message: `Invalid step type: ${step.type}`, severity: 'error' });
        return;
    }
    // Shared field types (also covers programmatic construction that bypasses parseWorkflow).
    if (step.run !== undefined && typeof step.run !== 'string') {
        errors.push({ path: `${path}.run`, message: 'run must be a string', severity: 'error' });
    }
    if (step.timeout !== undefined && (typeof step.timeout !== 'number' || !Number.isFinite(step.timeout) || step.timeout < 0)) {
        errors.push({ path: `${path}.timeout`, message: 'timeout must be a non-negative number', severity: 'error' });
    }
    if (step.prompt !== undefined && typeof step.prompt !== 'string') {
        errors.push({ path: `${path}.prompt`, message: 'prompt must be a string', severity: 'error' });
    }
    if (step.question !== undefined && typeof step.question !== 'string') {
        errors.push({ path: `${path}.question`, message: 'question must be a string', severity: 'error' });
    }
    if (step.options !== undefined) {
        if (!Array.isArray(step.options) || step.options.some((o) => typeof o !== 'string')) {
            errors.push({ path: `${path}.options`, message: 'options must be an array of strings', severity: 'error' });
        }
    }
    if (step.pass !== undefined) {
        if (!Array.isArray(step.pass) || step.pass.some((p) => typeof p !== 'string')) {
            errors.push({ path: `${path}.pass`, message: 'pass must be an array of strings', severity: 'error' });
        }
    }
    if (step.ref !== undefined && typeof step.ref !== 'string') {
        errors.push({ path: `${path}.ref`, message: 'ref must be a string', severity: 'error' });
    }
    if (step.env !== undefined) {
        if (step.env === null || typeof step.env !== 'object' || Array.isArray(step.env)) {
            errors.push({ path: `${path}.env`, message: 'env must be a string mapping', severity: 'error' });
        }
    }
    if (step.maxTokens !== undefined && (typeof step.maxTokens !== 'number' || !Number.isFinite(step.maxTokens) || step.maxTokens < 0)) {
        errors.push({ path: `${path}.maxTokens`, message: 'maxTokens must be a non-negative number', severity: 'error' });
    }
    // 跨机器执行声明（仅 llm/task；local 为缺省）
    if (step.dispatch !== undefined) {
        if (step.dispatch !== 'local' && step.dispatch !== 'awf-executor') {
            errors.push({ path: `${path}.dispatch`, message: 'dispatch must be local or awf-executor', severity: 'error' });
        }
        if (step.type !== StepType.LLM && step.type !== StepType.Task) {
            errors.push({
                path: `${path}.dispatch`,
                message: 'Dispatch is only supported on llm/task steps',
                severity: 'error',
            });
        }
    }
    if (step.dispatch_options !== undefined) {
        if (step.dispatch !== 'awf-executor') {
            errors.push({
                path: `${path}.dispatch_options`,
                message: 'dispatch_options requires dispatch=awf-executor',
                severity: 'error',
            });
        }
        const opts = step.dispatch_options;
        if (!opts || typeof opts !== 'object' || Array.isArray(opts)) {
            errors.push({ path: `${path}.dispatch_options`, message: 'dispatch_options must be an object', severity: 'error' });
        }
        else {
            if (opts.labels !== undefined) {
                if (opts.labels === null || typeof opts.labels !== 'object' || Array.isArray(opts.labels)) {
                    errors.push({ path: `${path}.dispatch_options.labels`, message: 'dispatch_options.labels must be a string mapping', severity: 'error' });
                }
                else {
                    for (const [key, value] of Object.entries(opts.labels)) {
                        if (!/^[A-Za-z0-9._:-]{1,64}$/.test(key) || typeof value !== 'string' || value.length > 128) {
                            errors.push({ path: `${path}.dispatch_options.labels.${key}`, message: 'dispatch label keys/values are invalid', severity: 'error' });
                        }
                    }
                }
            }
            if (opts.deadline_sec !== undefined
                && (typeof opts.deadline_sec !== 'number'
                    || !Number.isInteger(opts.deadline_sec)
                    || opts.deadline_sec < 30
                    || opts.deadline_sec > 86400)) {
                errors.push({
                    path: `${path}.dispatch_options.deadline_sec`,
                    message: 'dispatch_options.deadline_sec must be an integer between 30 and 86400',
                    severity: 'error',
                });
            }
            if (opts.permission_policy !== undefined
                && (typeof opts.permission_policy !== 'string' || opts.permission_policy.length > 64)) {
                errors.push({
                    path: `${path}.dispatch_options.permission_policy`,
                    message: 'dispatch_options.permission_policy must be a string of at most 64 chars',
                    severity: 'error',
                });
            }
        }
    }
    // Type-specific validation
    switch (step.type) {
        case StepType.Script:
            if (!step.run) {
                errors.push({ path: `${path}.run`, message: 'Script step requires "run"', severity: 'error' });
            }
            break;
        case StepType.Task:
            if (!step.inputs && !step.run) {
                errors.push({ path, message: 'Task step requires "inputs" or "run"', severity: 'warning' });
            }
            break;
        case StepType.LLM:
            if (!step.prompt) {
                errors.push({ path: `${path}.prompt`, message: 'LLM step requires "prompt"', severity: 'error' });
            }
            break;
        case StepType.Approval:
            if (!step.question) {
                errors.push({ path: `${path}.question`, message: 'Approval step requires "question"', severity: 'error' });
            }
            if (!step.options || step.options.length === 0) {
                errors.push({ path: `${path}.options`, message: 'Approval step requires "options"', severity: 'error' });
            }
            break;
        case StepType.SubWorkflow:
            if (!step.ref) {
                errors.push({ path: `${path}.ref`, message: 'Sub-workflow step requires "ref"', severity: 'error' });
            }
            break;
        case StepType.DocEdit:
            break;
        case StepType.Knowledge: {
            if (!step.query || typeof step.query !== 'string' || !step.query.trim()) {
                errors.push({ path: `${path}.query`, message: 'Knowledge step requires "query"', severity: 'error' });
            }
            if (step.scope !== undefined) {
                const scopes = typeof step.scope === 'string' ? [step.scope] : step.scope;
                const bad = !Array.isArray(scopes)
                    || scopes.length === 0
                    || scopes.some((item) => typeof item !== 'string' || !KNOWLEDGE_SCOPES.includes(item))
                    || (typeof step.scope !== 'string' && scopes.includes('all'));
                if (bad) {
                    errors.push({
                        path: `${path}.scope`,
                        message: 'Knowledge step scope must be project, global, team, remote, or all (all only as a single string)',
                        severity: 'error',
                    });
                }
            }
            if (step.limit !== undefined) {
                if (typeof step.limit !== 'number' || !Number.isInteger(step.limit) || step.limit < 1 || step.limit > 8) {
                    errors.push({
                        path: `${path}.limit`,
                        message: 'Knowledge step limit must be an integer between 1 and 8',
                        severity: 'error',
                    });
                }
            }
            if (step.tags !== undefined
                && (!Array.isArray(step.tags) || step.tags.some((tag) => typeof tag !== 'string'))) {
                errors.push({
                    path: `${path}.tags`,
                    message: 'Knowledge step tags must be an array of strings',
                    severity: 'error',
                });
            }
            break;
        }
        case StepType.Use:
            if (!step.resource || typeof step.resource !== 'string' || !step.resource.trim()) {
                errors.push({ path: `${path}.resource`, message: 'Use step requires "resource"', severity: 'error' });
            }
            if (step.action !== undefined && step.action !== 'discover' && step.action !== 'invoke') {
                errors.push({ path: `${path}.action`, message: 'Use step action must be discover or invoke', severity: 'error' });
            }
            break;
        case StepType.CollabPeer:
            if (!step.peer) {
                errors.push({ path: `${path}.peer`, message: 'Collab peer step requires "peer"', severity: 'error' });
                break;
            }
            if (!step.peer.kind) {
                errors.push({ path: `${path}.peer.kind`, message: 'Collab peer requires "peer.kind"', severity: 'error' });
            }
            else if (!['session', 'agent', 'workflow'].includes(step.peer.kind)) {
                errors.push({
                    path: `${path}.peer.kind`,
                    message: 'peer.kind must be session, agent, or workflow',
                    severity: 'error',
                });
            }
            if (step.peer.open === false) {
                if (!step.peer.jid) {
                    errors.push({
                        path: `${path}.peer.jid`,
                        message: 'Closed peer (open=false) requires "peer.jid"',
                        severity: 'error',
                    });
                }
            }
            else if (!step.peer.slot) {
                errors.push({
                    path: `${path}.peer.slot`,
                    message: 'Open peer requires "peer.slot"',
                    severity: 'error',
                });
            }
            if (step.peer.rejoin !== undefined
                && step.peer.rejoin !== 'resume'
                && step.peer.rejoin !== 'replace'
                && step.peer.rejoin !== 'reject') {
                errors.push({
                    path: `${path}.peer.rejoin`,
                    message: 'peer.rejoin must be resume, replace, or reject',
                    severity: 'error',
                });
            }
            break;
    }
    if (step.retries !== undefined) {
        if (typeof step.retries !== 'number' || !Number.isInteger(step.retries) || step.retries < 0) {
            errors.push({ path: `${path}.retries`, message: 'retries must be a non-negative integer', severity: 'error' });
        }
    }
    if (step.on_failure !== undefined && !isOnFailurePolicy(step.on_failure)) {
        errors.push({
            path: `${path}.on_failure`,
            message: 'on_failure must be fail, skip, compensate, or heal',
            severity: 'error',
        });
    }
    // Validate compensation
    if (step.on_failure === 'compensate' && !step.compensation) {
        errors.push({ path, message: 'on_failure=compensate requires "compensation"', severity: 'error' });
    }
}
