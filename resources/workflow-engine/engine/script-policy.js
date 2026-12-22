/**
 * Script execution policy for Desktop / Host executors（三档）。
 *
 * 早先 `allow` 与 `workspace-only` 最终调用同一个函数，**在有 WORKSPACE_ROOT 时
 * 行为完全相同** —— 三档里有一档是空的，切换设置毫无作用。现按 Claude Code
 * 权限模式的思路把三档做实，每档都有可观测、可测试的差别：
 *
 * | 档位 | 语义 | 行为 |
 * |---|---|---|
 * | `deny` | 禁止脚本步骤 | 直接拒绝（不可信来源工作流的唯一可靠选择） |
 * | `workspace-only` | 脚本可用，但 cwd 锁在工作区内 | 词法 + realpath 双层校验 |
 * | `allow` | 脚本可用且**不设工作区限制** | 只做路径规范化，不做 jail |
 *
 * 默认值是 `workspace-only`（见 shared/workflow-settings.ts），因此把 `allow`
 * 改为真正不设限**不会放宽默认行为**，只影响显式选择 allow 的用户。
 *
 * 注意：`workspace-only` 只约束 **cwd**，不约束脚本能访问什么 —— 脚本仍是
 * `bash -c <正文>` 任意代码执行。要真正的进程级隔离需替换执行器（landlock/
 * seccomp/bwrap），属架构级工程，未实现。参见 script-env.js 顶部的说明。
 */
import { resolveSandboxedCwd } from './path-sandbox.js';
import { resolve } from 'node:path';

/** 归一化策略值；未知值按最保守的 workspace-only 处理（fail-closed）。 */
export function normalizeScriptPolicy(policy) {
    return policy === 'deny' || policy === 'allow' || policy === 'workspace-only'
        ? policy
        : 'workspace-only';
}

/**
 * Resolve script cwd under the active policy.
 * - allow: 不做工作区限制（仅规范化路径）
 * - workspace-only: 必须有 WORKSPACE_ROOT，且 cwd 留在其中（词法 + realpath）
 * - deny: 拒绝所有 script 步骤
 */
export function resolveScriptCwd(policy, requestedCwd, workspaceRoot) {
    const effective = normalizeScriptPolicy(policy);
    if (effective === 'deny') {
        throw new Error('Script steps are disabled by scriptPolicy=deny');
    }
    if (effective === 'workspace-only') {
        if (!workspaceRoot || !workspaceRoot.trim()) {
            throw new Error('Script steps require WORKSPACE_ROOT when scriptPolicy=workspace-only');
        }
        return resolveSandboxedCwd(requestedCwd, workspaceRoot);
    }
    // allow：明确不设限。规范化绝对路径即可，不做 jail —— 这正是与
    // workspace-only 的实质差别（此前两者行为一致，该档形同虚设）。
    return resolve(requestedCwd);
}
