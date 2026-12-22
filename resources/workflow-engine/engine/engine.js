/**
 * Workflow Execution Engine
 * TypeScript rewrite of workflow-wise engine/engine.ts
 */
import { randomUUID } from 'node:crypto';
import { WorkflowStatus, TaskStatus, DispatchStatus, StepType, RUN_SCHEMA_VERSION, } from './models.js';
/**
 * Effective dispatch concurrency for a workflow run.
 * Takes the minimum of coordinator default, spec.max_concurrency, and
 * resources named/typed `concurrency` with a numeric limit.
 */
export function resolveEffectiveConcurrency(workflow, fallback) {
    let limit = Math.max(1, fallback);
    if (typeof workflow.spec.max_concurrency === 'number' && workflow.spec.max_concurrency >= 1) {
        limit = Math.min(limit, workflow.spec.max_concurrency);
    }
    for (const resource of workflow.spec.resources ?? []) {
        if ((resource.name === 'concurrency' || resource.type === 'concurrency')
            && typeof resource.limit === 'number'
            && resource.limit >= 1) {
            limit = Math.min(limit, resource.limit);
        }
    }
    return limit;
}
export const DEFAULT_FAILURE_POLICY = {
    defaultRetries: 2,
    defaultOnFailure: 'fail',
};
export function resolveRetryLimit(step, defaults = DEFAULT_FAILURE_POLICY) {
    const retries = typeof step?.retries === 'number' && step.retries >= 0
        ? step.retries
        : defaults.defaultRetries;
    return retries + 1; // total failed attempts before failback
}
export function resolveOnFailure(step, defaults = DEFAULT_FAILURE_POLICY) {
    return step?.on_failure ?? defaults.defaultOnFailure;
}
// ============================================================================
// State Transitions
// ============================================================================
const VALID_TRANSITIONS = {
    [WorkflowStatus.Draft]: [WorkflowStatus.Proposed],
    [WorkflowStatus.Proposed]: [WorkflowStatus.Reviewing, WorkflowStatus.Rejected],
    [WorkflowStatus.Reviewing]: [WorkflowStatus.Approved, WorkflowStatus.Rejected],
    [WorkflowStatus.Approved]: [WorkflowStatus.Running],
    [WorkflowStatus.Running]: [WorkflowStatus.Completed, WorkflowStatus.Failed, WorkflowStatus.Aborted],
    [WorkflowStatus.Completed]: [],
    [WorkflowStatus.Failed]: [WorkflowStatus.Running], // can retry
    [WorkflowStatus.Aborted]: [],
    [WorkflowStatus.Rejected]: [WorkflowStatus.Draft], // can revise
};
export function canTransition(from, to) {
    return VALID_TRANSITIONS[from]?.includes(to) ?? false;
}
export function transitionWorkflow(run, to, error) {
    if (!canTransition(run.status, to)) {
        throw new Error(`Invalid transition: ${run.status} -> ${to}`);
    }
    const now = new Date().toISOString();
    const updated = {
        ...run,
        status: to,
        ...(error !== undefined ? { error } : {}),
    };
    if (to === WorkflowStatus.Completed || to === WorkflowStatus.Failed || to === WorkflowStatus.Aborted) {
        updated.completedAt = now;
    }
    return updated;
}
// ============================================================================
// Run Management
// ============================================================================
export function createRun(workflow, params, coordinatorId, lineage) {
    const runId = `run-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const tasks = {};
    const gates = {};
    // Initialize tasks for each step
    for (const step of workflow.spec.steps) {
        tasks[step.id] = {
            id: `task-${step.id}`,
            stepId: step.id,
            status: TaskStatus.Pending,
            dispatches: [],
        };
        // Initialize gates for approval steps
        if (step.type === StepType.Approval) {
            gates[step.id] = buildApprovalGate(step);
        }
        // Open collab_peer slots wait for join before dispatch
        if (step.type === StepType.CollabPeer && collabPeerNeedsJoinGate(step)) {
            gates[step.id] = buildCollabJoinGate(step);
        }
    }
    const parentRunId = lineage?.parentRunId;
    const rootRunId = lineage?.rootRunId ?? parentRunId;
    return {
        id: runId,
        workflowName: workflow.metadata.name,
        status: WorkflowStatus.Running,
        params,
        tasks,
        gates,
        livePatchCount: 0,
        startedAt: new Date().toISOString(),
        coordinatorId,
        schemaVersion: RUN_SCHEMA_VERSION,
        ...(parentRunId ? { parentRunId } : {}),
        ...(rootRunId ? { rootRunId } : {}),
    };
}
// ============================================================================
// Ready Set Computation
// ============================================================================
/**
 * Compute the set of tasks that are ready to execute.
 * A task is ready when:
 * 1. Its status is Pending
 * 2. All dependencies are Completed or Skipped (skip/compensate failback)
 */
export function computeReady(run, workflow) {
    const ready = [];
    for (const step of workflow.spec.steps) {
        const task = run.tasks[step.id];
        if (!task || task.status !== TaskStatus.Pending)
            continue;
        // Check if all dependencies are satisfied
        const deps = step.deps ?? [];
        const allDepsSatisfied = deps.every(depId => {
            const depTask = run.tasks[depId];
            return depTask?.status === TaskStatus.Completed
                || depTask?.status === TaskStatus.Skipped
                || depTask?.status === TaskStatus.Superseded;
        });
        if (allDepsSatisfied) {
            ready.push(step.id);
        }
    }
    return ready;
}
/** Mark pending tasks unreachable because a hard-failed dependency will never complete. */
export function skipUnreachableTasks(run, workflow) {
    let tasks = run.tasks;
    let changed = true;
    while (changed) {
        changed = false;
        const next = { ...tasks };
        for (const step of workflow.spec.steps) {
            const task = next[step.id];
            if (!task || task.status !== TaskStatus.Pending)
                continue;
            const deps = step.deps ?? [];
            const blockedByFailure = deps.some((depId) => next[depId]?.status === TaskStatus.Failed);
            if (!blockedByFailure)
                continue;
            next[step.id] = {
                ...task,
                status: TaskStatus.Skipped,
                error: task.error ?? 'skipped: dependency failed',
                completedAt: new Date().toISOString(),
            };
            changed = true;
        }
        tasks = next;
    }
    if (tasks === run.tasks)
        return run;
    return { ...run, tasks };
}
// ============================================================================
// Task Dispatch
// ============================================================================
export function dispatchTask(run, stepId, concurrencyBudget, options) {
    const task = run.tasks[stepId];
    if (!task) {
        throw new Error(`Task not found: ${stepId}`);
    }
    if (task.status !== TaskStatus.Pending) {
        throw new Error(`Task ${stepId} is not pending (status: ${task.status})`);
    }
    // Check concurrency budget
    const runningCount = Object.values(run.tasks).filter(t => t.status === TaskStatus.InProgress).length;
    if (runningCount >= concurrencyBudget) {
        throw new Error(`Concurrency budget exceeded: ${runningCount}/${concurrencyBudget}`);
    }
    const failedAttempts = task.dispatches.filter((d) => d.phase !== 'compensate' && d.status === DispatchStatus.Failed).length;
    const attempt = failedAttempts + 1;
    // 可选注入时钟（测试即规范 4.5：虚拟时间推进）；缺省真实时钟，行为不变
    const nowMs = options?.now ?? Date.now();
    const dispatchId = `dispatch-${nowMs}-${randomUUID().slice(0, 8)}`;
    const dispatch = {
        id: dispatchId,
        stepId,
        status: DispatchStatus.Queued,
        attempt,
        phase: 'execute',
        startedAt: new Date(nowMs).toISOString(),
    };
    const updatedRun = {
        ...run,
        tasks: {
            ...run.tasks,
            [stepId]: {
                ...task,
                status: TaskStatus.InProgress,
                dispatches: [...task.dispatches, dispatch],
            },
        },
    };
    return { run: updatedRun, dispatchId };
}
export function settleDispatch(run, dispatchId, result, options) {
    // Find the task containing this dispatch
    let targetTask;
    let targetStepId;
    let settledDispatch;
    for (const [stepId, task] of Object.entries(run.tasks)) {
        const dispatch = task.dispatches.find(d => d.id === dispatchId);
        if (dispatch) {
            targetTask = task;
            targetStepId = stepId;
            settledDispatch = dispatch;
            break;
        }
    }
    if (!targetTask || !targetStepId || !settledDispatch) {
        throw new Error(`Dispatch not found: ${dispatchId}`);
    }
    const workflow = options.workflow;
    const defaults = options.defaults ?? DEFAULT_FAILURE_POLICY;
    const step = workflow.spec.steps.find((entry) => entry.id === targetStepId);
    // Update dispatch status
    const dispatches = targetTask.dispatches.map(d => {
        if (d.id !== dispatchId)
            return d;
        return {
            ...d,
            status: result.success ? DispatchStatus.Succeeded : DispatchStatus.Failed,
            completedAt: new Date().toISOString(),
            result: result.output,
            error: result.error,
            cost: result.cost,
        };
    });
    // Compensation phase settles to Skipped (ok) or Failed (compensate failed)
    if (settledDispatch.phase === 'compensate') {
        const updatedTask = {
            ...targetTask,
            dispatches,
            status: result.success ? TaskStatus.Skipped : TaskStatus.Failed,
            error: result.success
                ? (targetTask.error ?? 'compensated after failure')
                : (result.error ?? 'compensation failed'),
            completedAt: new Date().toISOString(),
            ...(result.success ? { result: result.output } : {}),
        };
        let nextRun = {
            ...run,
            tasks: {
                ...run.tasks,
                [targetStepId]: updatedTask,
            },
        };
        if (!result.success) {
            nextRun = skipUnreachableTasks(nextRun, workflow);
        }
        return { run: nextRun };
    }
    const failedAttempts = dispatches.filter((d) => d.phase !== 'compensate' && d.status === DispatchStatus.Failed).length;
    const retryLimit = resolveRetryLimit(step, defaults);
    const onFailure = resolveOnFailure(step, defaults);
    if (result.success) {
        const updatedTask = {
            ...targetTask,
            dispatches,
            status: TaskStatus.Completed,
            result: result.output,
            completedAt: new Date().toISOString(),
        };
        return {
            run: {
                ...run,
                tasks: {
                    ...run.tasks,
                    [targetStepId]: updatedTask,
                },
            },
        };
    }
    // Still within retry budget → Pending for another attempt
    if (failedAttempts < retryLimit) {
        const updatedTask = {
            ...targetTask,
            dispatches,
            status: TaskStatus.Pending,
            error: result.error,
        };
        return {
            run: {
                ...run,
                tasks: {
                    ...run.tasks,
                    [targetStepId]: updatedTask,
                },
            },
        };
    }
    // Exhausted retries → apply failback policy
    if (onFailure === 'skip') {
        const updatedTask = {
            ...targetTask,
            dispatches,
            status: TaskStatus.Skipped,
            error: result.error ?? 'skipped after retries exhausted',
            completedAt: new Date().toISOString(),
        };
        return {
            run: {
                ...run,
                tasks: {
                    ...run.tasks,
                    [targetStepId]: updatedTask,
                },
            },
        };
    }
    if (onFailure === 'compensate' && step?.compensation?.run) {
        const updatedTask = {
            ...targetTask,
            dispatches,
            status: TaskStatus.InProgress,
            error: result.error,
        };
        return {
            run: {
                ...run,
                tasks: {
                    ...run.tasks,
                    [targetStepId]: updatedTask,
                },
            },
            pendingCompensation: {
                stepId: targetStepId,
                compensation: step.compensation,
                ...(result.error ? { originalError: result.error } : {}),
            },
        };
    }
    if (onFailure === 'heal' && (targetTask.healAttempts ?? 0) < 1) {
        const updatedTask = {
            ...targetTask,
            dispatches,
            status: TaskStatus.InProgress,
            error: result.error,
        };
        return {
            run: {
                ...run,
                tasks: {
                    ...run.tasks,
                    [targetStepId]: updatedTask,
                },
            },
            pendingHeal: {
                stepId: targetStepId,
                ...(result.error ? { originalError: result.error } : {}),
            },
        };
    }
    // fail (default) — also when compensate requested without compensation payload,
    // heal already used this run, or heal requested without a coordinator handler.
    const updatedTask = {
        ...targetTask,
        dispatches,
        status: TaskStatus.Failed,
        error: result.error,
        completedAt: new Date().toISOString(),
    };
    const nextRun = skipUnreachableTasks({
        ...run,
        tasks: {
            ...run.tasks,
            [targetStepId]: updatedTask,
        },
    }, workflow);
    return { run: nextRun };
}
/** Merge the healed step (same id) from AI output into the live workflow snapshot. */
export function applyStepHeal(workflow, stepId, healed) {
    const incoming = healed.spec.steps.find((step) => step.id === stepId);
    if (!incoming) {
        throw new Error(`Healed workflow is missing step "${stepId}"`);
    }
    return {
        ...workflow,
        metadata: {
            ...healed.metadata,
            ...workflow.metadata,
            name: workflow.metadata.name,
            ...(workflow.metadata.uid ? { uid: workflow.metadata.uid } : {}),
        },
        spec: {
            ...workflow.spec,
            steps: workflow.spec.steps.map((step) => (step.id === stepId ? incoming : step)),
        },
    };
}
/** Reset a healed step to Pending so the coordinator can dispatch it again. */
export function resetTaskAfterHeal(run, stepId) {
    const task = run.tasks[stepId];
    if (!task)
        throw new Error(`Task not found: ${stepId}`);
    const { completedAt: _completedAt, ...rest } = task;
    return {
        ...run,
        tasks: {
            ...run.tasks,
            [stepId]: {
                ...rest,
                status: TaskStatus.Pending,
                healAttempts: (task.healAttempts ?? 0) + 1,
            },
        },
    };
}
/** Hard-fail a step and skip dependents blocked by that failure. */
export function failTaskAndSkipUnreachable(run, workflow, stepId, error) {
    const task = run.tasks[stepId];
    if (!task)
        throw new Error(`Task not found: ${stepId}`);
    return skipUnreachableTasks({
        ...run,
        tasks: {
            ...run.tasks,
            [stepId]: {
                ...task,
                status: TaskStatus.Failed,
                error: error ?? task.error,
                completedAt: new Date().toISOString(),
            },
        },
    }, workflow);
}
/** 活图护栏默认值。 */
export const DEFAULT_LIVE_GUARDS = {
    maxSteps: 64,
    maxPatchesPerRun: 32,
    maxAddsPerPatch: 8,
};

/** 从 workflow.spec.supervisor 读取护栏。 */
export function readLiveGuards(workflow) {
    const sup = workflow?.spec?.supervisor ?? {};
    const dyn = workflow?.spec?.dynamic ?? {};
    const num = (v, fallback) => (typeof v === 'number' && v >= 1 ? Math.floor(v) : fallback);
    return {
        maxSteps: num(sup.maxSteps ?? dyn.maxSteps, DEFAULT_LIVE_GUARDS.maxSteps),
        maxPatchesPerRun: num(sup.maxPatchesPerRun ?? dyn.maxPatchesPerRun, DEFAULT_LIVE_GUARDS.maxPatchesPerRun),
        maxAddsPerPatch: num(sup.maxAddsPerPatch ?? dyn.maxAddsPerPatch, DEFAULT_LIVE_GUARDS.maxAddsPerPatch),
    };
}

function assertNoCycle(steps) {
    const indeg = new Map();
    const children = new Map();
    for (const s of steps) {
        indeg.set(s.id, 0);
        children.set(s.id, []);
    }
    for (const s of steps) {
        for (const d of s.deps ?? []) {
            if (!indeg.has(d))
                throw new Error(`Unknown dependency "${d}" on step "${s.id}"`);
            indeg.set(s.id, (indeg.get(s.id) ?? 0) + 1);
            children.get(d).push(s.id);
        }
    }
    const queue = [...indeg.entries()].filter(([, n]) => n === 0).map(([id]) => id);
    let seen = 0;
    while (queue.length) {
        const id = queue.shift();
        seen += 1;
        for (const c of children.get(id) ?? []) {
            const next = (indeg.get(c) ?? 1) - 1;
            indeg.set(c, next);
            if (next === 0)
                queue.push(c);
        }
    }
    if (seen !== steps.length)
        throw new Error('Supervisor patch introduces a cycle');
}

/**
 * 活图动态改图（无种子生成式）。
 * patch = { add?, rewrite?, remove?, supersede?, rationale? }
 * opts.abortedRunning = 已 abort 的 Running stepId 集合，允许对其 remove/rewrite。
 * opts.pendingOnly = true 时退化为仅 Pending（兼容旧行为）。
 */
export function patchLiveWorkflow(run, workflow, patch, opts = {}) {
    const pendingOnly = opts.pendingOnly === true;
    const abortedRunning = opts.abortedRunning instanceof Set
        ? opts.abortedRunning
        : new Set(Array.isArray(opts.abortedRunning) ? opts.abortedRunning : []);
    const guards = readLiveGuards(workflow);
    const add = Array.isArray(patch?.add) ? patch.add : [];
    const rewrite = Array.isArray(patch?.rewrite) ? patch.rewrite : [];
    const remove = Array.isArray(patch?.remove) ? patch.remove.filter((id) => typeof id === 'string') : [];
    const supersede = Array.isArray(patch?.supersede)
        ? patch.supersede.filter((id) => typeof id === 'string')
        : [];
    if (add.length > guards.maxAddsPerPatch) {
        throw new Error(`Patch adds ${add.length} steps (maxAddsPerPatch=${guards.maxAddsPerPatch})`);
    }
    const patchCount = (run.livePatchCount ?? 0) + 1;
    if (patchCount > guards.maxPatchesPerRun) {
        throw new Error(`livePatchCount ${patchCount} exceeds maxPatchesPerRun=${guards.maxPatchesPerRun}`);
    }
    let steps = [...(workflow.spec.steps ?? [])];
    const tasks = { ...run.tasks };
    const gates = { ...run.gates };
    const canMutateRunning = (id) => !pendingOnly && abortedRunning.has(id);
    const isPending = (id) => tasks[id]?.status === TaskStatus.Pending;
    for (const id of supersede) {
        const task = tasks[id];
        if (!task)
            continue;
        if (pendingOnly) {
            throw new Error(`Cannot supersede in pendingOnly mode: "${id}"`);
        }
        if (task.status === TaskStatus.InProgress && !canMutateRunning(id)) {
            throw new Error(`Cannot supersede running step "${id}" without abort`);
        }
        if (task.status === TaskStatus.Pending) {
            throw new Error(`Use remove for pending step "${id}", not supersede`);
        }
        tasks[id] = {
            ...task,
            status: TaskStatus.Superseded,
            completedAt: task.completedAt ?? new Date().toISOString(),
        };
        steps = steps.map((s) => ({
            ...s,
            deps: (s.deps ?? []).filter((d) => d !== id),
        }));
    }
    for (const id of remove) {
        const task = tasks[id];
        if (!task)
            continue;
        if (task.status === TaskStatus.Completed || task.status === TaskStatus.Superseded) {
            throw new Error(`Cannot remove completed/superseded step "${id}"; use supersede`);
        }
        if (task.status === TaskStatus.Failed || task.status === TaskStatus.Skipped) {
            throw new Error(`Cannot remove terminal step "${id}" (${task.status}); use supersede`);
        }
        if (task.status === TaskStatus.InProgress) {
            if (!canMutateRunning(id)) {
                throw new Error(`Cannot remove running step "${id}" without abort`);
            }
        }
        else if (task.status !== TaskStatus.Pending) {
            throw new Error(`Cannot remove step "${id}" (${task.status})`);
        }
        steps = steps.filter((s) => s.id !== id);
        delete tasks[id];
        delete gates[id];
        steps = steps.map((s) => ({
            ...s,
            deps: (s.deps ?? []).filter((d) => d !== id),
        }));
    }
    for (const incoming of rewrite) {
        if (!incoming || typeof incoming.id !== 'string')
            continue;
        const task = tasks[incoming.id];
        if (!task) {
            throw new Error(`Rewrite target missing task: ${incoming.id}`);
        }
        if (task.status === TaskStatus.Completed || task.status === TaskStatus.Superseded) {
            throw new Error(`Cannot rewrite completed step "${incoming.id}"; supersede and add a new id`);
        }
        if (task.status === TaskStatus.InProgress) {
            if (!canMutateRunning(incoming.id)) {
                throw new Error(`Cannot rewrite running step "${incoming.id}" without abort`);
            }
            tasks[incoming.id] = { ...task, status: TaskStatus.Pending, dispatches: [] };
        }
        else if (task.status !== TaskStatus.Pending) {
            throw new Error(`Cannot rewrite step "${incoming.id}" (${task.status})`);
        }
        const idx = steps.findIndex((s) => s.id === incoming.id);
        if (idx < 0)
            throw new Error(`Rewrite target missing: ${incoming.id}`);
        const merged = { ...steps[idx], ...incoming, id: incoming.id };
        if (Array.isArray(incoming.deps)) {
            for (const d of incoming.deps) {
                const depTask = tasks[d];
                if (!depTask && !steps.some((s) => s.id === d)) {
                    throw new Error(`Unknown dependency "${d}" on rewrite "${incoming.id}"`);
                }
                if (depTask?.status === TaskStatus.InProgress) {
                    throw new Error(`Cannot depend on running step "${d}"`);
                }
            }
        }
        steps[idx] = merged;
        if (merged.type === StepType.Approval || merged.type === 'approval') {
            gates[incoming.id] = buildApprovalGate(merged);
        }
    }
    for (const incoming of add) {
        if (!incoming || typeof incoming.id !== 'string')
            continue;
        if (steps.some((s) => s.id === incoming.id) || tasks[incoming.id]) {
            throw new Error(`Cannot add duplicate step "${incoming.id}"`);
        }
        const deps = Array.isArray(incoming.deps) ? incoming.deps : [];
        for (const d of deps) {
            const depTask = tasks[d];
            const depStep = steps.find((s) => s.id === d);
            if (!depTask && !depStep) {
                throw new Error(`Unknown dependency "${d}" on step "${incoming.id}"`);
            }
            if (depTask?.status === TaskStatus.InProgress) {
                throw new Error(`Cannot depend on running step "${d}"`);
            }
            if (depTask?.status === TaskStatus.Failed) {
                throw new Error(`Cannot depend on failed step "${d}"`);
            }
        }
        const step = {
            ...incoming,
            id: incoming.id,
            type: incoming.type ?? 'llm',
            deps,
        };
        steps.push(step);
        tasks[step.id] = {
            id: `task-${step.id}`,
            stepId: step.id,
            status: TaskStatus.Pending,
            dispatches: [],
        };
        if (step.type === StepType.Approval || step.type === 'approval') {
            gates[step.id] = buildApprovalGate(step);
        }
    }
    if (steps.length > guards.maxSteps) {
        throw new Error(`Workflow would have ${steps.length} steps (maxSteps=${guards.maxSteps})`);
    }
    assertNoCycle(steps);
    return {
        run: { ...run, tasks, gates, livePatchCount: patchCount },
        workflow: { ...workflow, spec: { ...workflow.spec, steps } },
    };
}

/**
 * Supervisor 动态改图（兼容）：仅 Pending。内部走 patchLiveWorkflow({ pendingOnly: true })。
 */
export function patchPendingWorkflow(run, workflow, patch) {
    return patchLiveWorkflow(run, workflow, patch, { pendingOnly: true });
}
/** Allocate a compensation dispatch on an in-progress failed task. */
export function dispatchCompensation(run, stepId, options) {
    const task = run.tasks[stepId];
    if (!task)
        throw new Error(`Task not found: ${stepId}`);
    if (task.status !== TaskStatus.InProgress) {
        throw new Error(`Task ${stepId} is not in progress for compensation`);
    }
    const nowMs = options?.now ?? Date.now();
    const dispatchId = `dispatch-compensate-${nowMs}-${randomUUID().slice(0, 8)}`;
    const dispatch = {
        id: dispatchId,
        stepId,
        status: DispatchStatus.Queued,
        attempt: task.dispatches.length + 1,
        phase: 'compensate',
        startedAt: new Date(nowMs).toISOString(),
    };
    return {
        run: {
            ...run,
            tasks: {
                ...run.tasks,
                [stepId]: {
                    ...task,
                    dispatches: [...task.dispatches, dispatch],
                },
            },
        },
        dispatchId,
    };
}
// ============================================================================
// Gate Operations
// ============================================================================
export function createGate(run, workflow, stepId) {
    const step = findStep(workflow, stepId);
    if (!step) {
        throw new Error(`Step not found: ${stepId}`);
    }
    const gate = buildApprovalGate(step);
    return {
        run: {
            ...run,
            gates: {
                ...run.gates,
                [stepId]: gate,
            },
        },
        gate,
    };
}
/** Build an approval gate document from a workflow step definition. */
export function buildApprovalGate(step) {
    if (step.type !== StepType.Approval) {
        throw new Error(`Step ${step.id} is not an approval step`);
    }
    const options = step.options ?? ['approved', 'rejected'];
    return {
        id: `gate-${step.id}`,
        stepId: step.id,
        kind: 'approval',
        question: step.question ?? 'Approve?',
        options,
        pass: resolveGatePassDecisions(options, step.pass),
        token: randomUUID(),
    };
}
/** True when an open collab_peer slot must wait for a join before dispatch. */
export function collabPeerNeedsJoinGate(step) {
    return step.type === StepType.CollabPeer
        && !!step.peer
        && step.peer.open !== false
        && !step.peer.jid;
}
/** Build a collab join gate for an open, unbound collab_peer step. */
export function buildCollabJoinGate(step) {
    if (step.type !== StepType.CollabPeer) {
        throw new Error(`Step ${step.id} is not a collab_peer step`);
    }
    if (!step.peer) {
        throw new Error(`Step ${step.id} is missing peer`);
    }
    const slot = step.peer.slot ?? step.id;
    return {
        id: `gate-${step.id}`,
        stepId: step.id,
        kind: 'collab_join',
        question: `Waiting for peer join (slot=${slot})`,
        options: ['joined'],
        pass: ['joined'],
        token: randomUUID(),
    };
}
/**
 * Decisions that complete an approval gate.
 * Prefer explicit `pass`; else `approved` when listed; else the first option.
 */
export function resolveGatePassDecisions(options, pass) {
    if (pass && pass.length > 0) {
        return [...pass];
    }
    if (options.includes('approved'))
        return ['approved'];
    if (options[0])
        return [options[0]];
    return ['approved'];
}
/** Whether a gate decision should mark the approval task completed. */
export function isGatePass(gate, decision) {
    const pass = resolveGatePassDecisions(gate.options, gate.pass);
    return pass.includes(decision);
}
/**
 * Single source of truth for gate resolution (live coordinator + offline paths).
 * A failing decision cascades `skipUnreachableTasks` when `workflow` is provided.
 */
export function resolveGate(run, stepId, decision, resolvedBy, token, options) {
    const gate = run.gates[stepId];
    if (!gate) {
        throw new Error(`Gate not found: ${stepId}`);
    }
    if (gate.token !== token) {
        throw new Error('Invalid gate token');
    }
    if (gate.resolved) {
        throw new Error(`Gate ${stepId} already resolved`);
    }
    const updatedGate = {
        ...gate,
        resolved: decision,
        resolvedBy,
        resolvedAt: new Date().toISOString(),
    };
    const task = run.tasks[stepId];
    const passed = isGatePass(gate, decision);
    const newTaskStatus = passed
        ? TaskStatus.Completed
        : TaskStatus.Failed;
    const updated = {
        ...run,
        gates: {
            ...run.gates,
            [stepId]: updatedGate,
        },
        tasks: {
            ...run.tasks,
            [stepId]: {
                ...task,
                status: newTaskStatus,
                result: decision,
                completedAt: new Date().toISOString(),
            },
        },
    };
    if (!passed && options?.workflow) {
        return skipUnreachableTasks(updated, options.workflow);
    }
    return updated;
}
/**
 * Resolve a collab join gate without completing the step task.
 * The coordinator can dispatch runCollabPeer once the gate is resolved.
 */
export function resolveCollabJoinGate(run, stepId, token, resolvedBy) {
    const gate = run.gates[stepId];
    if (!gate) {
        throw new Error(`Gate not found: ${stepId}`);
    }
    if (gate.kind !== 'collab_join') {
        throw new Error(`Gate ${stepId} is not a collab join gate`);
    }
    if (gate.token !== token) {
        throw new Error('Invalid gate token');
    }
    if (gate.resolved) {
        throw new Error(`Gate ${stepId} already resolved`);
    }
    const updatedGate = {
        ...gate,
        resolved: 'joined',
        resolvedBy,
        resolvedAt: new Date().toISOString(),
    };
    return {
        ...run,
        gates: {
            ...run.gates,
            [stepId]: updatedGate,
        },
    };
}
// ============================================================================
// Abort & Compensation
// ============================================================================
export function markAborted(run, reason) {
    const now = new Date().toISOString();
    const tasks = {};
    for (const [stepId, task] of Object.entries(run.tasks)) {
        if (task.status === TaskStatus.InProgress || task.status === TaskStatus.Pending) {
            tasks[stepId] = {
                ...task,
                status: TaskStatus.Skipped,
                completedAt: now,
            };
        }
        else {
            tasks[stepId] = task;
        }
    }
    return {
        ...run,
        status: WorkflowStatus.Aborted,
        tasks,
        completedAt: now,
        error: reason,
    };
}
// ============================================================================
// Helpers
// ============================================================================
function findStep(workflow, stepId) {
    return workflow.spec.steps.find((step) => step.id === stepId);
}
export function isRunComplete(run) {
    const tasks = Object.values(run.tasks);
    // 空图：尚未生长，不算完成（等监督者首包 patch）
    if (tasks.length === 0)
        return false;
    return tasks.every(t => t.status === TaskStatus.Completed ||
        t.status === TaskStatus.Failed ||
        t.status === TaskStatus.Skipped ||
        t.status === TaskStatus.Superseded);
}

/**
 * 是否仍在等待监督者生长：空图且未触顶护栏时为 true。
 * 全部终态后的再生长由 agent 用 growthHold 挡住完成竞态。
 */
export function isAwaitingGrowth(run, workflow) {
    const tasks = Object.values(run.tasks ?? {});
    if (tasks.length === 0) {
        const guards = readLiveGuards(workflow);
        if ((run.livePatchCount ?? 0) >= guards.maxPatchesPerRun)
            return false;
        return true;
    }
    return false;
}
export function getRunProgress(run) {
    const tasks = Object.values(run.tasks);
    return {
        total: tasks.length,
        completed: tasks.filter(t => t.status === TaskStatus.Completed).length,
        failed: tasks.filter(t => t.status === TaskStatus.Failed).length,
    };
}
