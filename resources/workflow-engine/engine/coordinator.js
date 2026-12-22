/**
 * Workflow Coordinator
 * TypeScript rewrite of workflow-wise coordinator/loop.ts
 * Event-driven tick loop for dispatching tasks within concurrency budgets
 */
import { EventEmitter } from 'node:events';
import { WorkflowStatus, TaskStatus, StepType, DispatchStatus, } from './models.js';
import { createRun, computeReady, dispatchTask, dispatchCompensation, settleDispatch, resetTaskAfterHeal, failTaskAndSkipUnreachable, transitionWorkflow, isRunComplete, isAwaitingGrowth, markAborted, resolveGate, resolveCollabJoinGate, resolveEffectiveConcurrency, DEFAULT_FAILURE_POLICY, patchPendingWorkflow, patchLiveWorkflow, } from './engine.js';
import { extractSharedPatch, mergeSharedVision } from './shared-vision.js';
/**
 * First string-valued param among `keys`, in priority order.
 * Used to map run params onto well-known env vars (PROMPT / PROBLEM).
 */
export function pickParam(params, keys) {
    if (!params)
        return undefined;
    for (const key of keys) {
        const value = params[key];
        if (typeof value === 'string')
            return value;
    }
    return undefined;
}
/** Env vars derived from run params for script/LLM steps. */
export function buildStepEnv(params) {
    const env = {};
    const workspaceRoot = params?.workspaceRoot;
    if (typeof workspaceRoot === 'string')
        env.WORKSPACE_ROOT = workspaceRoot;
    const sessionId = params?.sessionId;
    if (typeof sessionId === 'string')
        env.SESSION_ID = sessionId;
    // 透传全部标量 params，供脚本 `$DOCUMENT` / `$BRANCH` 等 shell 展开
    for (const [key, value] of Object.entries(params ?? {})) {
        if (key === 'workflows')
            continue; // 嵌套 YAML 映射，勿进环境
        if (typeof value === 'string') {
            env[key] = value;
            const upper = key.toUpperCase();
            if (upper !== key && env[upper] === undefined)
                env[upper] = value;
        }
        else if (typeof value === 'number' || typeof value === 'boolean') {
            env[key] = String(value);
        }
    }
    const prompt = pickParam(params, ['PROMPT', 'prompt', 'PROBLEM', 'problem', 'QUESTION', 'question']);
    if (prompt !== undefined)
        env.PROMPT = prompt;
    const problem = pickParam(params, ['PROBLEM', 'problem', 'QUESTION', 'question', 'PROMPT', 'prompt']);
    if (problem !== undefined) {
        env.PROBLEM = problem;
        env.QUESTION = problem;
    }
    return env;
}
// ============================================================================
// Coordinator
// ============================================================================
export class Coordinator extends EventEmitter {
    /** Typed event contract — see {@link CoordinatorEvents}. */
    on(event, listener) {
        return super.on(event, listener);
    }
    emit(event, ...args) {
        return super.emit(event, ...args);
    }
    state = null;
    options;
    stats = { ticks: 0, dispatches: 0, settlements: 0, errors: 0 };
    tickTimer = null;
    running = false;
    /** Run-level shared vision blackboard. */
    shared = {};
    constructor(options = {}) {
        super();
        this.options = {
            maxConcurrency: options.maxConcurrency ?? 4,
            tickInterval: options.tickInterval ?? 1000,
            heartbeatTimeout: options.heartbeatTimeout ?? 900_000,
            failurePolicy: options.failurePolicy ?? { ...DEFAULT_FAILURE_POLICY },
            // 可选注入时钟（测试即规范 4.5）：() => epoch ms；缺省真实时钟，行为不变
            now: options.now ?? Date.now,
            ...(options.onHeal ? { onHeal: options.onHeal } : {}),
            // 工作流 hook 链（Host 注入；未注入 = 无 hook，零开销）
            ...(options.hookGate ? { hookGate: options.hookGate } : {}),
        };
    }
    /** Update global failure defaults (retries / on_failure) for subsequent settles. */
    setFailurePolicy(policy) {
        this.options.failurePolicy = {
            ...this.options.failurePolicy,
            ...policy,
        };
    }
    setOnHeal(onHeal) {
        if (onHeal)
            this.options.onHeal = onHeal;
        else
            delete this.options.onHeal;
    }
    /**
     * Initialize the coordinator with a run
     */
    async init(workflow, executor, params, lineage) {
        if (typeof workflow.spec.max_concurrency === 'number' && workflow.spec.max_concurrency > 0) {
            this.options.maxConcurrency = workflow.spec.max_concurrency;
        }
        const run = createRun(workflow, params, lineage?.coordinatorId ?? `coord-${Date.now().toString(36)}`, {
            ...(lineage?.parentRunId ? { parentRunId: lineage.parentRunId } : {}),
            ...(lineage?.rootRunId ? { rootRunId: lineage.rootRunId } : {}),
        });
        this.state = { run, workflow, executor };
        this.stats = { ticks: 0, dispatches: 0, settlements: 0, errors: 0 };
        this.shared = {};
        return run;
    }
    /**
     * Resume from an existing run state
     */
    async resume(workflow, run, executor) {
        this.state = { run, workflow, executor };
        this.shared = { ...(run.shared ?? {}) };
    }
    /**
     * Supervisor 动态改图（兼容）：仅 Pending。成功后触发 tick。
     * @returns {{ ok: true, rationale?: string } | { ok: false, error: string }}
     */
    applySupervisorPatch(patch) {
        if (!this.state)
            return { ok: false, error: 'coordinator not initialized' };
        if (this.healing)
            return { ok: false, error: 'heal in progress' };
        try {
            const next = patchPendingWorkflow(this.state.run, this.state.workflow, patch ?? {});
            this.state = { ...this.state, run: next.run, workflow: next.workflow };
            this.emit('spec:patched', patch?.rationale ?? '', next.workflow.spec.steps.map((s) => s.id));
            void this.safeTick();
            return { ok: true, rationale: typeof patch?.rationale === 'string' ? patch.rationale : undefined };
        }
        catch (err) {
            return { ok: false, error: String(err?.message ?? err) };
        }
    }
    /**
     * Abort in-flight dispatches for a step and reset task to Pending（供活图 rewrite/remove）。
     */
    async abortStep(stepId) {
        if (!this.state)
            return { ok: false, error: 'coordinator not initialized' };
        const task = this.state.run.tasks[stepId];
        if (!task)
            return { ok: false, error: `task not found: ${stepId}` };
        const { executor } = this.state;
        for (const dispatch of task.dispatches) {
            if (dispatch.status === DispatchStatus.Queued || dispatch.status === DispatchStatus.Running) {
                try {
                    await executor.abort(dispatch.id);
                }
                catch {
                    /* best-effort */
                }
            }
        }
        this.state.run = {
            ...this.state.run,
            tasks: {
                ...this.state.run.tasks,
                [stepId]: {
                    ...task,
                    status: TaskStatus.Pending,
                    dispatches: [],
                },
            },
        };
        return { ok: true };
    }
    /**
     * 活图改图：对 Running 的 remove/rewrite 先 abort，再 patchLiveWorkflow。
     */
    async applyLivePatch(patch) {
        if (!this.state)
            return { ok: false, error: 'coordinator not initialized' };
        if (this.healing)
            return { ok: false, error: 'heal in progress' };
        const p = patch ?? {};
        const remove = Array.isArray(p.remove) ? p.remove : [];
        const rewrite = Array.isArray(p.rewrite) ? p.rewrite : [];
        const supersede = Array.isArray(p.supersede) ? p.supersede : [];
        const needAbort = new Set();
        for (const id of [...remove, ...rewrite.map((s) => s?.id).filter(Boolean), ...supersede]) {
            if (this.state.run.tasks[id]?.status === TaskStatus.InProgress)
                needAbort.add(id);
        }
        for (const id of needAbort) {
            const r = await this.abortStep(id);
            if (!r.ok)
                return { ok: false, error: r.error ?? `abort failed: ${id}` };
        }
        try {
            const next = patchLiveWorkflow(this.state.run, this.state.workflow, p, {
                abortedRunning: needAbort,
            });
            this.state = { ...this.state, run: next.run, workflow: next.workflow };
            this.emit('spec:patched', p?.rationale ?? '', next.workflow.spec.steps.map((s) => s.id));
            void this.safeTick();
            return { ok: true, rationale: typeof p?.rationale === 'string' ? p.rationale : undefined };
        }
        catch (err) {
            return { ok: false, error: String(err?.message ?? err) };
        }
    }
    /** Current workflow snapshot (for supervisor / topology emit). */
    getWorkflow() {
        return this.state?.workflow;
    }
    /** Prevent overlapping async ticks from double-dispatching. */
    ticking = false;
    tickPending = false;
    /** True while onHeal is in flight — skip new dispatches until it returns. */
    healing = false;
    /**
     * Agent 在 await 监督者期间置 true，避免 settle 同 tick 内过早 completed
     *（空图另由 isAwaitingGrowth 挡住）。
     */
    growthHold = false;
    setGrowthHold(hold) {
        this.growthHold = !!hold;
    }
    /**
     * 预算门：超限期间置 true，暂停**新派发**（在途 dispatch 照常轮询结算），
     * 等用户经 resolve_gate 决议后由壳层解除。
     */
    dispatchHold = false;
    setDispatchHold(hold) {
        this.dispatchHold = !!hold;
    }
    /**
     * Start the tick loop
     */
    start() {
        if (this.running)
            return;
        this.running = true;
        this.tickTimer = setInterval(() => {
            void this.safeTick();
        }, this.options.tickInterval);
    }
    /**
     * Stop the tick loop
     */
    stop() {
        if (this.tickTimer) {
            clearInterval(this.tickTimer);
            this.tickTimer = null;
        }
        this.running = false;
        this.tickPending = false;
        this.healing = false;
        this.growthHold = false;
    }
    /** Serialize ticks so interval callbacks cannot overlap. */
    async safeTick() {
        if (this.ticking) {
            this.tickPending = true;
            return;
        }
        this.ticking = true;
        try {
            do {
                this.tickPending = false;
                if (!this.running || !this.state)
                    break;
                await this.tick();
            } while (this.tickPending && this.running);
        }
        finally {
            this.ticking = false;
        }
    }
    /**
     * Abort in-flight dispatches, stop the tick loop, and mark the live run aborted.
     */
    async abortRun(reason) {
        if (!this.state)
            return null;
        const { run, executor } = this.state;
        const abortIds = [];
        for (const task of Object.values(run.tasks)) {
            for (const dispatch of task.dispatches) {
                if (dispatch.status === DispatchStatus.Queued
                    || dispatch.status === DispatchStatus.Running) {
                    abortIds.push(dispatch.id);
                }
            }
        }
        await Promise.all(abortIds.map(async (dispatchId) => {
            try {
                await executor.abort(dispatchId);
            }
            catch {
                // Best-effort: continue marking the run aborted even if one abort fails.
            }
        }));
        this.stop();
        const updated = markAborted(run, reason);
        this.state = { ...this.state, run: updated };
        return updated;
    }
    /**
     * Single tick - main coordination logic
     */
    async tick() {
        if (!this.state) {
            throw new Error('Coordinator not initialized');
        }
        this.stats.ticks++;
        this.emit('tick:start', { ...this.stats });
        try {
            // 1. Compute ready tasks
            const readySteps = computeReady(this.state.run, this.state.workflow);
            // 2. Dispatch ready tasks within concurrency budget (paused during heal / budget hold)
            if (!this.healing && !this.dispatchHold) {
                const runningCount = Object.values(this.state.run.tasks).filter(t => t.status === TaskStatus.InProgress).length;
                const concurrencyLimit = resolveEffectiveConcurrency(this.state.workflow, this.options.maxConcurrency);
                const availableSlots = concurrencyLimit - runningCount;
                for (const stepId of readySteps.slice(0, availableSlots)) {
                    const step = this.state.workflow.spec.steps.find(s => s.id === stepId);
                    if (!step)
                        continue;
                    // Skip approval / collab join steps until their gate is resolved
                    if (step.type === StepType.Approval || step.type === StepType.CollabPeer) {
                        const gate = this.state.run.gates[stepId];
                        if (gate && !gate.resolved) {
                            continue;
                        }
                    }
                    try {
                        // step.check：派发前拦截。
                        // deny = 步骤判失败并跳过不可达下游；patch = 仅本次派发改写参数（不改活图）
                        let dispatchStep = step;
                        if (this.options.hookGate?.has?.('step.check')) {
                            const d = await this.options.hookGate.run('step.check', {
                                runId: this.state.run.id,
                                stepId,
                                stepType: step.type,
                                step,
                            });
                            if (d?.decision === 'deny') {
                                this.state.run = failTaskAndSkipUnreachable(this.state.run, this.state.workflow, stepId, `step.check denied: ${d.reason ?? 'hook'}`);
                                this.emit('task:hook', stepId, { event: 'step.check', decision: 'deny', reason: d.reason });
                                continue;
                            }
                            if (d?.patch && typeof d.patch === 'object' && Object.keys(d.patch).length > 0) {
                                const merged = { ...step, ...d.patch };
                                dispatchStep = {
                                    ...merged,
                                    id: step.id,
                                    type: step.type,
                                    ...(step.deps ? { deps: step.deps } : {}),
                                };
                                this.emit('task:hook', stepId, { event: 'step.check', decision: 'modify', patchKeys: Object.keys(d.patch) });
                            }
                        }
                        const { run: updatedRun, dispatchId } = dispatchTask(this.state.run, stepId, concurrencyLimit, { now: this.options.now() });
                        this.state.run = updatedRun;
                        this.stats.dispatches++;
                        this.emit('task:dispatch', stepId, dispatchId);
                        const stepOutputs = {};
                        for (const depId of step.deps ?? []) {
                            const depTask = this.state.run.tasks[depId];
                            if (depTask?.result !== undefined) {
                                stepOutputs[depId] = depTask.result;
                                continue;
                            }
                            const succeeded = depTask?.dispatches
                                .slice()
                                .reverse()
                                .find(dispatch => dispatch.status === 'succeeded' && dispatch.result !== undefined);
                            if (succeeded?.result !== undefined)
                                stepOutputs[depId] = succeeded.result;
                        }
                        const stepEnv = buildStepEnv(this.state.run.params);
                        // 供 script（如 save_markdown.py --source-step）读取上游步骤产出
                        if (Object.keys(stepOutputs).length > 0) {
                            try {
                                stepEnv.STEP_OUTPUTS = JSON.stringify(stepOutputs);
                            }
                            catch {
                                // ignore non-serializable outputs
                            }
                        }
                        if (typeof this.state.run.id === 'string')
                            stepEnv.WORKFLOW_RUN_ID = this.state.run.id;
                        const context = {
                            runId: this.state.run.id,
                            workflow: this.state.workflow,
                            stateDir: '.',
                            dispatchId,
                            env: stepEnv,
                            params: this.state.run.params,
                            ...(Object.keys(stepOutputs).length > 0 ? { stepOutputs } : {}),
                            ...(Object.keys(this.shared).length > 0 ? { shared: { ...this.shared } } : {}),
                        };
                        this.state.executor.submit(dispatchId, dispatchStep, context).catch(error => {
                            this.emit('error', error);
                        });
                    }
                    catch (error) {
                        this.stats.errors++;
                        this.emit('error', error instanceof Error ? error : new Error(String(error)));
                    }
                }
            }
            // 3. Poll for completed dispatches (fail only past per-step timeout / stall ceiling)
            for (const [stepId, task] of Object.entries(this.state.run.tasks)) {
                if (task.status !== TaskStatus.InProgress)
                    continue;
                const step = this.state.workflow.spec.steps.find((s) => s.id === stepId);
                for (const dispatch of task.dispatches) {
                    if (dispatch.status !== 'queued' && dispatch.status !== 'running')
                        continue;
                    try {
                        const startedMs = dispatch.startedAt ? Date.parse(dispatch.startedAt) : NaN;
                        const limitMs = resolveDispatchTimeLimitMs(step, this.options.heartbeatTimeout);
                        const hung = Number.isFinite(startedMs)
                            && (this.options.now() - startedMs) > limitMs;
                        if (hung) {
                            try {
                                await this.state.executor.abort(dispatch.id);
                            }
                            catch {
                                // continue settling as timeout failure
                            }
                            const result = {
                                success: false,
                                error: `dispatch timeout after ${limitMs}ms`,
                            };
                            await this.settleWithHooks(stepId, dispatch.id, result);
                            continue;
                        }
                        const updatedDispatch = await this.state.executor.poll(dispatch.id);
                        if (updatedDispatch.status === 'succeeded' || updatedDispatch.status === 'failed') {
                            const result = {
                                success: updatedDispatch.status === 'succeeded',
                                output: updatedDispatch.result,
                                error: updatedDispatch.error,
                                cost: updatedDispatch.cost,
                            };
                            await this.settleWithHooks(stepId, dispatch.id, result);
                        }
                    }
                    catch (error) {
                        this.stats.errors++;
                        this.emit('error', error instanceof Error ? error : new Error(String(error)));
                    }
                }
            }
            // 4. Check if run is complete（空图 / 监督者生长窗口内不收尾）
            if (isRunComplete(this.state.run)
                && !this.growthHold
                && !isAwaitingGrowth(this.state.run, this.state.workflow)) {
                const hasFailures = Object.values(this.state.run.tasks).some(t => t.status === TaskStatus.Failed);
                this.state.run = transitionWorkflow(this.state.run, hasFailures ? WorkflowStatus.Failed : WorkflowStatus.Completed);
                this.stop();
                this.emit(hasFailures ? 'run:fail' : 'run:complete', this.state.run);
            }
        }
        catch (error) {
            this.stats.errors++;
            this.emit('error', error instanceof Error ? error : new Error(String(error)));
        }
        this.emit('tick:end', { ...this.stats });
        return { ...this.stats };
    }
    /**
     * step.settle：结算前拦截。
     * deny = 翻转为失败；patch = 按字段白名单改写 success/output/error/cost。
     */
    async settleWithHooks(stepId, dispatchId, result) {
        let finalResult = result;
        if (this.options.hookGate?.has?.('step.settle')) {
            const d = await this.options.hookGate.run('step.settle', {
                runId: this.state.run.id,
                stepId,
                dispatchId,
                success: result.success,
                error: result.error,
            });
            if (d?.decision === 'deny') {
                finalResult = { success: false, error: `step.settle denied: ${d.reason ?? 'hook'}` };
                this.emit('task:hook', stepId, { event: 'step.settle', decision: 'deny', reason: d.reason, dispatchId });
            }
            else if (d?.patch && typeof d.patch === 'object' && Object.keys(d.patch).length > 0) {
                finalResult = { ...result };
                if (typeof d.patch.success === 'boolean')
                    finalResult.success = d.patch.success;
                if (d.patch.output !== undefined)
                    finalResult.output = d.patch.output;
                if (typeof d.patch.error === 'string')
                    finalResult.error = d.patch.error;
                if (typeof d.patch.cost === 'number')
                    finalResult.cost = d.patch.cost;
                this.emit('task:hook', stepId, { event: 'step.settle', decision: 'modify', patchKeys: Object.keys(d.patch), dispatchId });
            }
        }
        const settlement = settleDispatch(this.state.run, dispatchId, finalResult, {
            workflow: this.state.workflow,
            defaults: this.options.failurePolicy,
        });
        await this.applySettlement(settlement, stepId, dispatchId, finalResult);
    }
    async applySettlement(settlement, stepId, dispatchId, result) {
        if (!this.state)
            return;
        this.state.run = settlement.run;
        this.stats.settlements++;
        if (settlement.pendingCompensation) {
            const { stepId: compensateStepId, compensation } = settlement.pendingCompensation;
            try {
                const { run: withDispatch, dispatchId: compensateId } = dispatchCompensation(this.state.run, compensateStepId, { now: this.options.now() });
                this.state.run = withDispatch;
                const compensateStep = {
                    id: compensateStepId,
                    type: StepType.Script,
                    run: compensation.run,
                    ...(compensation.env ? { env: compensation.env } : {}),
                };
                const compensateContext = {
                    runId: this.state.run.id,
                    workflow: this.state.workflow,
                    stateDir: '.',
                    dispatchId: compensateId,
                    env: {
                        ...buildStepEnv(this.state.run.params),
                        ...(compensation.env ?? {}),
                    },
                    params: this.state.run.params,
                };
                this.emit('task:dispatch', compensateStepId, compensateId);
                this.state.executor.submit(compensateId, compensateStep, compensateContext).catch((error) => {
                    this.emit('error', error);
                });
            }
            catch (error) {
                this.stats.errors++;
                this.emit('error', error instanceof Error ? error : new Error(String(error)));
            }
        }
        if (settlement.pendingHeal) {
            await this.handlePendingHeal(settlement.pendingHeal.stepId, settlement.pendingHeal.originalError);
        }
        if (result.success) {
            let patch = extractSharedPatch(result.output);
            // shared.merge：黑板合并前拦截（deny = 丢弃该 patch；patch = 改写字段）
            if (patch && this.options.hookGate?.has?.('shared.merge')) {
                const d = await this.options.hookGate.run('shared.merge', {
                    runId: this.state.run.id,
                    stepId,
                    patch,
                });
                if (d?.decision === 'deny') {
                    patch = null;
                    this.emit('task:hook', stepId, { event: 'shared.merge', decision: 'deny', reason: d.reason });
                }
                else if (d?.patch && typeof d.patch === 'object' && Object.keys(d.patch).length > 0) {
                    patch = { ...patch, ...d.patch };
                    this.emit('task:hook', stepId, { event: 'shared.merge', decision: 'modify', patchKeys: Object.keys(d.patch) });
                }
            }
            if (patch) {
                this.shared = mergeSharedVision(this.shared, patch);
                this.state.run = {
                    ...this.state.run,
                    shared: { ...this.shared },
                };
            }
        }
        this.emit('task:settle', stepId, dispatchId, result);
    }
    async handlePendingHeal(stepId, originalError) {
        if (!this.state)
            return;
        const error = originalError ?? this.state.run.tasks[stepId]?.error ?? 'step failed';
        if (!this.options.onHeal) {
            this.state.run = failTaskAndSkipUnreachable(this.state.run, this.state.workflow, stepId, error);
            this.emit('task:heal', { stepId, phase: 'fail', error: 'heal handler unavailable' });
            return;
        }
        this.healing = true;
        this.emit('task:heal', { stepId, phase: 'start' });
        try {
            const outcome = await this.options.onHeal({
                run: this.state.run,
                workflow: this.state.workflow,
                stepId,
                error,
            });
            if ('error' in outcome) {
                this.state.run = failTaskAndSkipUnreachable(this.state.run, this.state.workflow, stepId, outcome.error);
                this.emit('task:heal', { stepId, phase: 'fail', error: outcome.error });
                return;
            }
            this.state.workflow = outcome.workflow;
            this.state.run = resetTaskAfterHeal(this.state.run, stepId);
            this.emit('task:heal', { stepId, phase: 'apply' });
        }
        catch (caught) {
            const message = caught instanceof Error ? caught.message : String(caught);
            this.state.run = failTaskAndSkipUnreachable(this.state.run, this.state.workflow, stepId, message);
            this.emit('task:heal', { stepId, phase: 'fail', error: message });
            this.stats.errors++;
            this.emit('error', caught instanceof Error ? caught : new Error(message));
        }
        finally {
            this.healing = false;
        }
    }
    /**
     * Run until no more tasks can be dispatched
     */
    async runUntilIdle() {
        if (!this.state) {
            throw new Error('Coordinator not initialized');
        }
        let previousStats = { ...this.stats };
        let stableCount = 0;
        while (stableCount < 3) {
            await this.tick();
            if (this.stats.dispatches === previousStats.dispatches &&
                this.stats.settlements === previousStats.settlements) {
                stableCount++;
            }
            else {
                stableCount = 0;
                previousStats = { ...this.stats };
            }
            if (isRunComplete(this.state.run))
                break;
        }
        return this.state.run;
    }
    /**
     * Get current run state
     */
    getRun() {
        return this.state?.run ?? null;
    }
    /**
     * Get statistics
     */
    getStats() {
        return { ...this.stats };
    }
    /**
     * Resolve an approval gate (delegates to engine.resolveGate).
     */
    resolveGate(stepId, decision, resolvedBy, token) {
        if (!this.state) {
            throw new Error('Coordinator not initialized');
        }
        this.state.run = resolveGate(this.state.run, stepId, decision, resolvedBy, token, {
            workflow: this.state.workflow,
        });
    }
    /** Resolve a collab join gate (task stays pending until dispatch). */
    resolveCollabJoinGate(stepId, token, resolvedBy) {
        if (!this.state) {
            throw new Error('Coordinator not initialized');
        }
        this.state.run = resolveCollabJoinGate(this.state.run, stepId, token, resolvedBy);
    }
}
/** Per-dispatch wall-clock limit: step.timeout, else script default 600s, else heartbeat ceiling. */
export function resolveDispatchTimeLimitMs(step, heartbeatTimeoutMs) {
    if (typeof step?.timeout === 'number' && step.timeout > 0) {
        return step.timeout * 1000;
    }
    if (step?.type === StepType.Script) {
        return 600_000;
    }
    return Math.max(1, heartbeatTimeoutMs);
}
