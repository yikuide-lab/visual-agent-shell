/**
 * Default and script-capable workflow executors.
 */
import { spawn } from 'node:child_process';
import { DispatchStatus, StepType } from './models.js';
import { resolveScriptCwd } from './script-policy.js';
import { sanitizeScriptEnv } from './script-env.js';
import { substWorkflowText } from './prompt-subst.js';
/** Create an executor that runs script steps in a shell and optional Host hooks. */
export function createDesktopExecutor(options = {}) {
    const jobs = new Map();
    const shell = options.shell ?? (process.platform === 'win32' ? 'cmd.exe' : '/bin/bash');
    const useShellFlag = process.platform === 'win32' ? '/c' : '-c';
    const hooks = options.hooks ?? {};
    const scriptPolicy = options.scriptPolicy ?? 'allow';
    return {
        async submit(dispatchId, step, context) {
            const startedAt = new Date().toISOString();
            const controller = new AbortController();
            jobs.set(dispatchId, {
                stepId: step.id,
                status: DispatchStatus.Running,
                startedAt,
                controller,
            });
            const requestedCwd = (context.env?.WORKSPACE_ROOT)
                ?? (typeof context.env?.cwd === 'string' ? context.env.cwd : undefined)
                ?? options.cwd
                ?? process.cwd();
            const workspaceRoot = typeof context.env?.WORKSPACE_ROOT === 'string'
                ? context.env.WORKSPACE_ROOT
                : undefined;
            void Promise.resolve()
                .then(() => {
                const cwd = step.type === StepType.Script
                    ? resolveScriptCwd(scriptPolicy, requestedCwd, workspaceRoot)
                    : requestedCwd;
                return runStep(step, context, cwd, shell, useShellFlag, hooks, controller.signal);
            })
                .then((outcome) => {
                const job = jobs.get(dispatchId);
                if (!job || job.status !== DispatchStatus.Running)
                    return;
                jobs.set(dispatchId, {
                    ...job,
                    status: outcome.ok ? DispatchStatus.Succeeded : DispatchStatus.Failed,
                    result: outcome.output,
                    error: outcome.error,
                    completedAt: new Date().toISOString(),
                });
            })
                .catch((error) => {
                const job = jobs.get(dispatchId);
                if (!job || job.status !== DispatchStatus.Running)
                    return;
                jobs.set(dispatchId, {
                    ...job,
                    status: DispatchStatus.Failed,
                    error: error instanceof Error ? error.message : String(error),
                    completedAt: new Date().toISOString(),
                });
            });
        },
        async poll(dispatchId) {
            const job = jobs.get(dispatchId);
            if (!job) {
                return {
                    id: dispatchId,
                    stepId: '',
                    status: DispatchStatus.Failed,
                    error: `Unknown dispatch: ${dispatchId}`,
                };
            }
            return {
                id: dispatchId,
                stepId: job.stepId,
                status: job.status,
                startedAt: job.startedAt,
                completedAt: job.completedAt,
                result: job.result,
                error: job.error,
            };
        },
        async abort(dispatchId) {
            const job = jobs.get(dispatchId);
            if (!job || job.status !== DispatchStatus.Running)
                return;
            job.controller.abort();
            jobs.set(dispatchId, {
                ...job,
                status: DispatchStatus.Failed,
                error: 'aborted',
                completedAt: new Date().toISOString(),
            });
        },
    };
}
async function runStep(step, context, cwd, shell, useShellFlag, hooks, signal) {
    if (signal.aborted)
        return { ok: false, error: 'aborted' };
    switch (step.type) {
        case StepType.Script: {
            if (!step.run)
                return { ok: false, error: 'Script step missing run' };
            // 预替换 $STEP / $PARAM（未知 $localShellVar 保留给 shell）
            const run = substWorkflowText(step.run, context.params, context.stepOutputs);
            return runShellCommand(run, {
                cwd,
                // 剥离凭据类环境变量后再交给子进程。
                // 注意这是纵深防御而非沙箱 —— script 步骤本就是任意代码执行，
                // 真正的开关是 scriptPolicy=deny（见 script-env.js 顶部说明）。
                env: sanitizeScriptEnv({ ...process.env, ...context.env }, step.env),
                timeoutMs: (step.timeout ?? 600) * 1000,
                shell,
                useShellFlag,
                signal,
            });
        }
        case StepType.Task: {
            if (hooks.runTask)
                return hooks.runTask(step, context, cwd, signal);
            return {
                ok: false,
                error: 'Task steps require a Host-bound agent executor (llm/agents services).',
            };
        }
        case StepType.LLM: {
            if (hooks.runLlm)
                return hooks.runLlm(step, context, cwd, signal);
            return {
                ok: false,
                error: 'LLM steps require a Host-bound model executor (llm service).',
            };
        }
        case StepType.SubWorkflow:
            if (hooks.runSubWorkflow)
                return hooks.runSubWorkflow(step, context, signal);
            return {
                ok: false,
                error: `Sub-workflow "${step.ref ?? ''}" requires a nested-run executor hook.`,
            };
        case StepType.Approval:
            return { ok: true, output: { skipped: true } };
        case StepType.DocEdit:
            if (hooks.runDocEdit)
                return hooks.runDocEdit(step, context, cwd, signal);
            return {
                ok: false,
                error: 'Doc edit steps require a Host-bound model executor.',
            };
        case StepType.Knowledge: {
            // 只读知识检索：query 与 script.run / use.with.prompt 同一套变量替换。
            const stepForHook = typeof step.query === 'string'
                ? { ...step, query: substWorkflowText(step.query, context.params, context.stepOutputs) }
                : step;
            if (hooks.runKnowledge)
                return hooks.runKnowledge(stepForHook, context, cwd, signal);
            return {
                ok: false,
                error: 'Knowledge steps require a Host-bound knowledge hook.',
            };
        }
        case StepType.Use:
            // 资源使用：授权判定**不在引擎**，由 Host 的 runUse hook 内的
            // invokeResource 完成。引擎只负责调度与传参（引擎拿不到分层授权状态）。
            if (hooks.runUse) {
                // with.prompt 里的 {{ step.output }} 必须先替换 —— 与 script.run / llm.prompt
                // 同一套 substWorkflowText，否则工作流写 `{{ facts.output }}` 到了宿主
                // 还是字面量，agent 收到一串花括号。
                const with_ = step.with && typeof step.with === 'object' ? step.with : {};
                const stepForHook = typeof with_.prompt === 'string'
                    ? {
                        ...step,
                        with: {
                            ...with_,
                            prompt: substWorkflowText(with_.prompt, context.params, context.stepOutputs),
                        },
                    }
                    : step;
                return hooks.runUse(stepForHook, context, cwd, signal);
            }
            return {
                ok: false,
                error: 'Use steps require a Host-bound runUse hook (resource authorization lives in the Host).',
            };
        case StepType.CollabPeer:
            if (hooks.runCollabPeer)
                return hooks.runCollabPeer(step, context, cwd, signal);
            return {
                ok: false,
                error: 'Collab peer steps require a Host-bound runCollabPeer hook.',
            };
        default:
            return { ok: false, error: `Unsupported step type: ${String(step.type)}` };
    }
}
function runShellCommand(command, opts) {
    return new Promise((resolve) => {
        if (opts.signal.aborted) {
            resolve({ ok: false, error: 'aborted' });
            return;
        }
        const isWindows = process.platform === 'win32';
        const child = spawn(opts.shell, [opts.useShellFlag, command], {
            cwd: opts.cwd,
            env: opts.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            // Own process group on POSIX so abort/timeout can reap grandchildren.
            detached: !isWindows,
        });
        let stdout = '';
        let stderr = '';
        let settled = false;
        let killTimer;
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            opts.signal.removeEventListener('abort', onAbort);
            resolve(outcome);
        };
        /** SIGTERM the shell (and its process group on POSIX), escalating to SIGKILL. */
        const terminate = () => {
            if (isWindows) {
                child.kill();
                return;
            }
            const pid = child.pid;
            if (pid === undefined)
                return;
            try {
                process.kill(-pid, 'SIGTERM');
            }
            catch {
                child.kill('SIGTERM');
            }
            // Keep escalating even after settle() — the promise can resolve before the
            // process group is actually gone.
            if (!killTimer) {
                killTimer = setTimeout(() => {
                    try {
                        process.kill(-pid, 'SIGKILL');
                    }
                    catch {
                        child.kill('SIGKILL');
                    }
                }, 2_000);
            }
        };
        const onAbort = () => {
            terminate();
            settle({ ok: false, error: 'aborted', output: { stdout, stderr } });
        };
        opts.signal.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => {
            terminate();
            settle({ ok: false, error: `Timed out after ${opts.timeoutMs}ms`, output: { stdout, stderr } });
        }, opts.timeoutMs);
        child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
        child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
        child.on('error', (error) => {
            settle({ ok: false, error: error.message, output: { stdout, stderr } });
        });
        child.on('close', (code) => {
            // Natural exit — no need to escalate.
            if (killTimer) {
                clearTimeout(killTimer);
                killTimer = undefined;
            }
            const output = { stdout: stdout.slice(0, 32_000), stderr: stderr.slice(0, 32_000), exitCode: code };
            if (code === 0)
                settle({ ok: true, output });
            else {
                const errTail = stderr.trim().slice(0, 300);
                settle({
                    ok: false,
                    error: errTail ? `Exit code ${code}: ${errTail}` : `Exit code ${code}`,
                    output,
                });
            }
        });
    });
}
